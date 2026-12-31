// listen せず app.request() で検証する。SDK のローカルツール実装と実ファイルシステム / bash だけを使い、実 LLM API は呼ばない。

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSandboxService } from "../src/sandbox/service";
import { LANDLOCK_MIN_ABI, resolveLandlockWrapper } from "../src/sandbox/landlock";
import {
  SANDBOX_MAX_FILE_ENTRIES,
  type SandboxErrorEvent,
  type SandboxEvent,
  type SandboxFileListing,
} from "../src/sandbox/protocol";

const TOKEN = "test-sandbox-token-0123456789abcdef";
const HAS_BASH = existsSync("/bin/bash");
/** 解決済みのラッパー。テスト中に HOME を差し替えても同じ実体を使う */
const LANDLOCK_WRAPPER = resolveLandlockWrapper();
/**
 * bash の実行には Landlock ラッパーの同梱と ABI 4 以上が必要 (使えない環境ではサンドボックスが実行を拒否する)。
 * ローカルでは HAS_BASH と同じ作法で skip し、CI は Dockerfile の probe で検査する。
 */
const HAS_LANDLOCK = (() => {
  if (!LANDLOCK_WRAPPER) return false;
  const probe = spawnSync(LANDLOCK_WRAPPER, ["--abi"], { encoding: "utf8" });
  return probe.status === 0 && Number.parseInt(probe.stdout, 10) >= LANDLOCK_MIN_ABI;
})();
const CAN_RUN_BASH = HAS_BASH && HAS_LANDLOCK;
const SKIP_REASON = HAS_BASH
  ? "Landlock (ABI 4+) is not available on this platform"
  : "bash is not available on this platform";
const HAS_FD = (() => {
  for (const name of ["fd", "fdfind"]) {
    const probe = spawnSync(name, ["--version"], { stdio: "pipe" });
    if (!probe.error && probe.status === 0) return true;
  }
  return false;
})();
// fd が無いと SDK の find ツールがリリースバイナリを取りに行く。実行環境に fd があるときだけ回す
const FD_SKIP_REASON = "fd is not available";
// Windows では開発者モードが無いと symlink を作れない
const HAS_SYMLINK = (() => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sbx-symlink-check-"));
  try {
    symlinkSync(dir, join(dir, "link"));
    return true;
  } catch {
    return false;
  }
})();
const SYMLINK_SKIP_REASON = "symlinks are not available on this platform";

function authHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };
}

async function readEvents(response: Response): Promise<SandboxEvent[]> {
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SandboxEvent);
}

/** POST /v1/tools/:tool/execute の NDJSON と、非 200 の JSON エラーを扱うヘルパ */
async function executeTool(
  app: ReturnType<typeof createSandboxService>["app"],
  tool: string,
  body: Record<string, unknown>,
): Promise<{ status: number; events: SandboxEvent[]; error?: string }> {
  const response = await app.request(`/v1/tools/${tool}/execute`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  if (response.status !== 200) {
    const parsed = (await response.json()) as { error?: string };
    return { status: response.status, events: [], error: parsed.error };
  }
  return { status: 200, events: await readEvents(response) };
}

/** POST /v1/dirs のヘルパ (JSON 応答) */
async function createDir(
  app: ReturnType<typeof createSandboxService>["app"],
  path: unknown,
): Promise<{ status: number; body: { path?: string; error?: string } }> {
  const response = await app.request("/v1/dirs", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ path }),
  });
  return { status: response.status, body: (await response.json()) as { path?: string; error?: string } };
}

/** GET /v1/files のヘルパ (JSON 応答) */
async function listFiles(
  app: ReturnType<typeof createSandboxService>["app"],
  path?: string,
): Promise<{ status: number; body: SandboxFileListing & { error?: string } }> {
  const query = path === undefined ? "" : `?path=${encodeURIComponent(path)}`;
  const response = await app.request(`/v1/files${query}`, { headers: authHeaders() });
  return { status: response.status, body: (await response.json()) as SandboxFileListing & { error?: string } };
}

function eventText(payload: unknown): string {
  const content = (payload as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");
}

/** bash を 1 回実行し、結果のテキスト (失敗時は error イベントの文言) を返す */
async function bashText(
  app: ReturnType<typeof createSandboxService>["app"],
  command: string,
  body: Record<string, unknown> = {},
): Promise<string> {
  const executed = await executeTool(app, "bash", { params: { command }, ...body });
  const result = executed.events.find((event) => event.type === "result");
  if (result) return eventText((result as { payload: unknown }).payload);
  return errorEvent(executed.events)?.message ?? "";
}

test("healthz is public and reports tools without secrets", async () => {
  const service = createSandboxService({ token: TOKEN, rootCwd: join(tmpdir(), "pi-sbx-health") });
  const response = await service.app.request("/healthz");
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; tools: string[] };
  assert.equal(body.ok, true);
  assert.deepEqual([...body.tools].sort(), ["bash", "edit", "find", "grep", "ls", "read", "write"]);
});

test("rejects unauthenticated requests to /v1/*", async () => {
  const service = createSandboxService({ token: TOKEN, rootCwd: join(tmpdir(), "pi-sbx-auth") });
  const noHeader = await service.app.request("/v1/tools/bash/execute", { method: "POST" });
  assert.equal(noHeader.status, 401);
  const wrongToken = await service.app.request("/v1/tools/bash/execute", {
    method: "POST",
    headers: { Authorization: "Bearer wrong-token-0123456789abcdef" },
  });
  assert.equal(wrongToken.status, 401);
  // /v1 以下は認証前に 404 にならない (unknown tool でも認証が先)
  const unknown = await service.app.request("/v1/tools/nope/execute", {
    method: "POST",
    headers: authHeaders(),
  });
  assert.equal(unknown.status, 404);
});

test("executes bash and streams start/update/result events", { skip: !CAN_RUN_BASH && SKIP_REASON }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-bash-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const response = await service.app.request("/v1/tools/bash/execute", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ toolCallId: "call-1", params: { command: "echo hello-sandbox" } }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /application\/x-ndjson/);
  const events = await readEvents(response);
  assert.equal(events[0].type, "start");
  assert.ok("executionId" in events[0] && events[0].executionId.length > 0);
  const result = events.find((event) => event.type === "result");
  assert.ok(result, "result event expected");
  assert.match(eventText((result as { payload: unknown }).payload), /hello-sandbox/);
  assert.ok(!events.some((event) => event.type === "error"));
});

test("resolves paths against the sandbox root cwd and persists files", { skip: !HAS_BASH && SKIP_REASON }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-cwd-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const response = await service.app.request("/v1/tools/write/execute", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ params: { path: "notes/hello.txt", content: "from sandbox" } }),
  });
  const events = await readEvents(response);
  assert.ok(
    events.some((event) => event.type === "result"),
    "write should succeed",
  );
  // 相対パスは rootCwd 基準で解決される
  assert.equal(await readFile(join(root, "notes/hello.txt"), "utf8"), "from sandbox");
});

test("read tool returns file content from the sandbox filesystem", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-read-"));
  await writeFile(join(root, "sample.txt"), "sample-body", "utf8");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const response = await service.app.request("/v1/tools/read/execute", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ params: { path: "sample.txt" } }),
  });
  const events = await readEvents(response);
  const result = events.find((event) => event.type === "result");
  assert.ok(result, "read should succeed");
  assert.match(eventText((result as { payload: unknown }).payload), /sample-body/);
});

test("cancels a running execution via the cancel endpoint", { skip: !CAN_RUN_BASH && SKIP_REASON }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-cancel-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const began = Date.now();
  const response = await service.app.request("/v1/tools/bash/execute", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ params: { command: "sleep 5; echo late" } }),
  });
  // start イベントを拾いながら並行で読み進める
  const events: SandboxEvent[] = [];
  let streamClosed = false;
  const consuming = (async () => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n");
      while (index !== -1) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) events.push(JSON.parse(line) as SandboxEvent);
        index = buffer.indexOf("\n");
      }
    }
    streamClosed = true;
  })();
  await new Promise((resolveSleep) => setTimeout(resolveSleep, 300));
  const start = events.find((event) => event.type === "start");
  assert.ok(start && "executionId" in start, "start event should arrive while sleep is running");
  const cancelled = await service.app.request(`/v1/executions/${start.executionId}/cancel`, {
    method: "POST",
    headers: authHeaders(),
  });
  assert.equal(cancelled.status, 200);
  // 実行は 5 秒待たずに中断され、ストリームが閉じる
  const timeout = new Promise((_, rejectTimeout) =>
    setTimeout(() => rejectTimeout(new Error("execution did not settle in time")), 4000),
  );
  await Promise.race([consuming, timeout]);
  assert.ok(streamClosed, "stream must close after cancel");
  assert.ok(Date.now() - began < 4500, "cancel must not wait for the sleep to finish");
  assert.ok(!service.executions.has(start.executionId), "execution must be cleaned up");
});

test(
  "sandbox bash does not inherit GitHub relay secrets left in a shared environment",
  { skip: !CAN_RUN_BASH && SKIP_REASON },
  async (t) => {
    const names = ["PI_GITHUB_RELAY_TOKEN", "GITHUB_RELAY_APP_PRIVATE_KEY", "GITHUB_RELAY_APP_PRIVATE_KEY_FILE"];
    for (const name of names) process.env[name] = "dummy";
    t.after(() => names.forEach((name) => delete process.env[name]));
    const service = createSandboxService({ token: TOKEN, rootCwd: mkdtempSync(join(tmpdir(), "pi-sbx-env-")) });
    const response = await service.app.request("/v1/tools/bash/execute", {
      method: "POST",
      headers: authHeaders(),
      // 失敗時の表示に無関係な環境変数を出さないよう、有無だけを出力する
      body: JSON.stringify({
        params: {
          command: `echo ready; for n in ${names.join(" ")}; do [ -z "${"$"}{!n+x}" ] || echo "LEAKED $n"; done`,
        },
      }),
    });
    const result = (await readEvents(response)).find((event) => event.type === "result");
    const text = eventText((result as { payload: unknown }).payload);
    assert.match(text, /ready/);
    assert.doesNotMatch(text, /LEAKED/);
  },
);

test(
  "sandbox bash does not expose the shared token or session env to child processes",
  { skip: !CAN_RUN_BASH && SKIP_REASON },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sbx-env-"));
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    // 実起動と同じく、共有トークンが process.env にある状態を再現する
    const previous = process.env.PI_SANDBOX_TOKEN;
    process.env.PI_SANDBOX_TOKEN = TOKEN;
    try {
      const response = await service.app.request("/v1/tools/bash/execute", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          params: {
            command: 'if [ -n "$PI_SANDBOX_TOKEN" ]; then echo TOKEN_LEAKED; fi; echo session=${PI_SESSION_ID:-unset}',
          },
        }),
      });
      const events = await readEvents(response);
      const result = events.find((event) => event.type === "result");
      assert.ok(result, "command should succeed");
      const text = eventText((result as { payload: unknown }).payload);
      assert.ok(!text.includes("TOKEN_LEAKED"), "PI_SANDBOX_TOKEN must not be inherited by tool child processes");
      assert.ok(!text.includes(TOKEN), "PI_SANDBOX_TOKEN must not leak into tool output");
      assert.match(text, /session=unset/, "session metadata env vars must be unset");
    } finally {
      if (previous === undefined) delete process.env.PI_SANDBOX_TOKEN;
      else process.env.PI_SANDBOX_TOKEN = previous;
    }
  },
);

test(
  "exec の env は bash の子プロセスへ入り、予約名や不正な名前は 400 で拒否する",
  { skip: !CAN_RUN_BASH && SKIP_REASON },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sbx-inject-"));
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    const execute = (body: Record<string, unknown>) =>
      service.app.request("/v1/tools/bash/execute", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(body),
      });
    // 実起動と同じく master key が process.env にある状態を再現する (子プロセスへは渡さない)
    const previous = process.env.U7AGENT_SECRET_MASTER_KEY;
    process.env.U7AGENT_SECRET_MASTER_KEY = `1:${Buffer.alloc(32, 3).toString("base64")}`;
    try {
      const response = await execute({
        params: {
          command: 'echo "NODE_ENV=$NODE_ENV"; if [ -n "$U7AGENT_SECRET_MASTER_KEY" ]; then echo MASTER_LEAKED; fi',
        },
        env: { NODE_ENV: "production" },
      });
      const events = await readEvents(response);
      const result = events.find((event) => event.type === "result");
      assert.ok(result, "command should succeed");
      const text = eventText((result as { payload: unknown }).payload);
      assert.match(text, /NODE_ENV=production/, "注入した env が子プロセスへ入っていない");
      assert.ok(!text.includes("MASTER_LEAKED"), "master key を子プロセスへ渡している");

      // 予約名・起動制御名・不正な名前は実行前に 400 で弾く
      for (const env of [
        { PATH: "/tmp" },
        { PI_SANDBOX_TOKEN: "x" },
        { U7AGENT_SECRET_MASTER_KEY: "x" },
        { "1BAD": "x" },
        { "A-B": "x" },
        { OK: 1 },
      ]) {
        const bad = await execute({ params: { command: "echo hi" }, env });
        assert.equal(bad.status, 400, JSON.stringify(env));
      }
      // env の形が違うときも 400
      assert.equal((await execute({ params: { command: "echo hi" }, env: ["A"] })).status, 400);
      // 注入する名前は正規化済み (大文字) の前提。小文字は登録側で正規化されるため受け取らない
      assert.equal((await execute({ params: { command: "echo hi" }, env: { lower_case: "ok" } })).status, 400);
    } finally {
      if (previous === undefined) delete process.env.U7AGENT_SECRET_MASTER_KEY;
      else process.env.U7AGENT_SECRET_MASTER_KEY = previous;
    }
  },
);

test(
  "bash の書き込みは cwd・共通スキル・/tmp に限られ、root 直下と他会話へ届かない",
  { skip: !CAN_RUN_BASH && SKIP_REASON },
  async () => {
    // ルートを /tmp の下に置くと /tmp の許可で全部通ってしまうため、/var/tmp を使う
    const root = mkdtempSync(join("/var/tmp", "pi-sbx-landlock-"));
    const scratch = ".u7agent/sessions/aaaa111111";
    const other = ".u7agent/sessions/bbbb222222";
    await mkdir(join(root, scratch), { recursive: true });
    await mkdir(join(root, other), { recursive: true });
    await writeFile(join(root, "level.txt"), "root", "utf8");
    await writeFile(join(root, other, "keep.txt"), "keep", "utf8");
    const service = createSandboxService({ token: TOKEN, rootCwd: root });

    // 許可 root の外は作成・書き込み・削除・rename・truncate・mkdir・symlink のどれも EACCES になる
    // (子プロセスの `sh` へも Landlock は継承される)
    for (const command of [
      `touch ${root}/created.txt`,
      `echo x > ${root}/level.txt`,
      `rm -f ${root}/level.txt`,
      `mv ${root}/${other}/keep.txt ${root}/${other}/renamed.txt`,
      `: > ${root}/${other}/keep.txt`,
      `mkdir ${root}/newdir`,
      `ln -s /etc/passwd ${root}/evil-link`,
      `sh -c "touch ${root}/nested.txt"`,
    ]) {
      const text = await bashText(service.app, `${command} 2>/dev/null && echo allowed || echo denied`, {
        cwd: scratch,
      });
      assert.match(text, /denied/, command);
    }
    assert.equal(await readFile(join(root, "level.txt"), "utf8"), "root");
    assert.equal(await readFile(join(root, other, "keep.txt"), "utf8"), "keep");
    for (const created of ["created.txt", "newdir", "evil-link", "nested.txt"]) {
      assert.equal(existsSync(join(root, created)), false, created);
    }

    // 基準集合 (cwd・共通スキル・/tmp) とデバイスファイルへの書き込みは通る。
    // ラッパーの制御変数は子へ残さず、rename / truncate / 子プロセスへの継承も同じ範囲で効く
    for (const command of [
      `echo cwd > ${root}/${scratch}/cwd.txt`,
      `mv ${root}/${scratch}/cwd.txt ${root}/${scratch}/cwd-moved.txt`,
      `: > ${root}/${scratch}/cwd-moved.txt`,
      `mkdir -p ${root}/.agents/skills/demo && echo skill > ${root}/.agents/skills/demo/SKILL.md`,
      'f=$(mktemp) && echo tmp > "$f" && rm -f "$f"',
      `sh -c "echo nested > ${root}/${scratch}/nested.txt"`,
      `echo device > /dev/null`,
      'test -z "$(env | grep U7AGENT_LANDLOCK || true)"',
    ]) {
      const text = await bashText(service.app, `${command} 2>/dev/null && echo allowed || echo denied`, {
        cwd: scratch,
      });
      assert.match(text, /allowed/, command);
    }
    assert.equal(await readFile(join(root, scratch, "cwd-moved.txt"), "utf8"), "");
    assert.equal(await readFile(join(root, scratch, "nested.txt"), "utf8"), "nested\n");
    assert.match(await readFile(join(root, ".agents/skills/demo/SKILL.md"), "utf8"), /skill/);
  },
);

test("bash はホーム配下のキャッシュへ書ける", { skip: !CAN_RUN_BASH && SKIP_REASON }, async () => {
  const home = mkdtempSync(join(tmpdir(), "pi-sbx-landlock-home-"));
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-landlock-cache-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  try {
    // HOME を差し替えてもラッパーは解決済みの実体を渡す (探索先も HOME 配下になるため)
    const service = createSandboxService({
      token: TOKEN,
      rootCwd: root,
      resolveLandlockExec: () => LANDLOCK_WRAPPER,
    });
    for (const dir of [".cache/pi-sbx", ".npm/pi-sbx", ".local/share/pnpm/pi-sbx"]) {
      const command = `mkdir -p "$HOME/${dir}" && echo x > "$HOME/${dir}/cache.txt"`;
      const text = await bashText(service.app, `${command} 2>/dev/null && echo allowed || echo denied`);
      assert.match(text, /allowed/, dir);
    }
    assert.equal(await readFile(join(home, ".cache/pi-sbx/cache.txt"), "utf8"), "x\n");
    assert.equal(await readFile(join(home, ".npm/pi-sbx/cache.txt"), "utf8"), "x\n");
  } finally {
    process.env.HOME = previousHome;
  }
});

test(
  "実行 API の writeScope は root 内の宣言だけを受け付け、その範囲に閉じ込める",
  { skip: !CAN_RUN_BASH && SKIP_REASON },
  async () => {
    // ルートを /tmp の下に置くと /tmp の許可で全部通ってしまうため、/var/tmp を使う
    const root = mkdtempSync(join("/var/tmp", "pi-sbx-landlock-scope-"));
    await mkdir(join(root, "sub"));
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    // BFF 内部実行を模して cwd は root のまま、scope だけを sub にする
    const text = await bashText(
      service.app,
      `echo x > ${root}/sub/ok.txt && ! echo y > ${root}/denied.txt && echo scoped`,
      { writeScope: [{ path: "sub" }] },
    );
    assert.match(text, /scoped/);
    assert.equal(await readFile(join(root, "sub/ok.txt"), "utf8"), "x\n");
    assert.equal(existsSync(join(root, "denied.txt")), false);

    for (const writeScope of [[{ path: "../outside" }], [{ path: "sub", create: "yes" }], [{ path: 1 }], "sub"]) {
      const bad = await executeTool(service.app, "bash", { params: { command: "echo hi" }, writeScope });
      assert.equal(bad.status, 400, JSON.stringify(writeScope));
    }
  },
);

test("ラッパーが無い・ABI が古い環境では bash を実行せず、error イベントで失敗する", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-landlock-missing-"));
  const marker = join(root, "ran");
  const cases = [
    {
      exec: () => undefined,
      status: { state: "unavailable", abi: null, minAbi: LANDLOCK_MIN_ABI, reason: "wrapper_missing" },
      message: /ラッパーが見つかりません/,
    },
    {
      // ラッパーはあるが ABI が古い (実行時はラッパー自身も拒否するが、入口の文言を固定する)
      exec: () => "/bin/true",
      status: { state: "unavailable", abi: 2, minAbi: LANDLOCK_MIN_ABI, reason: "abi_unsupported" },
      message: /Landlock ABI 2/,
    },
  ] as const;
  for (const { exec, status, message } of cases) {
    const service = createSandboxService({
      token: TOKEN,
      rootCwd: root,
      resolveLandlockExec: () => exec(),
      probeLandlock: async () => status,
    });
    const executed = await executeTool(service.app, "bash", { params: { command: `touch ${marker}` } });
    assert.equal(executed.status, 200, "サービスは起動し、NDJSON の error で返す");
    const error = errorEvent(executed.events);
    assert.ok(error, status.reason);
    assert.match(error.message, /bash を実行できません/);
    assert.match(error.message, message);
    assert.ok(!executed.events.some((event) => event.type === "result"));
    assert.equal(existsSync(marker), false, "無制限の bash へは落ちない");
  }
});

test("unknown tool and invalid params return 4xx", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-invalid-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const notObject = await service.app.request("/v1/tools/bash/execute", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ params: ["not-an-object"] }),
  });
  assert.equal(notObject.status, 400);
});

test("tool execution resolves relative paths against the requested cwd", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-exec-cwd-"));
  await mkdir(join(root, "sub"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  const written = await executeTool(service.app, "write", {
    params: { path: "note.txt", content: "from sub" },
    cwd: "sub",
  });
  assert.equal(written.status, 200);
  assert.ok(
    written.events.some((event) => event.type === "result"),
    "write with cwd should succeed",
  );
  assert.equal(await readFile(join(root, "sub", "note.txt"), "utf8"), "from sub");

  const read = await executeTool(service.app, "read", { params: { path: "note.txt" }, cwd: "sub" });
  const result = read.events.find((event) => event.type === "result");
  assert.ok(result, "read with cwd should succeed");
  assert.match(eventText((result as { payload: unknown }).payload), /from sub/);

  // 同じ相対パスでも root を起点にすれば別の場所になる
  const fromRoot = await executeTool(service.app, "read", { params: { path: "note.txt" } });
  assert.ok(
    fromRoot.events.some((event) => event.type === "error"),
    "root has no note.txt",
  );
});

test("executes find outside a git repository", { skip: !HAS_FD && FD_SKIP_REASON }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-find-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "app.ts"), "", "utf8");
  await writeFile(join(root, "README.md"), "", "utf8");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  // fd に --no-require-git を渡す経路なので、git 管理外 (tmpdir) で検索できないと失敗する
  const found = await executeTool(service.app, "find", { params: { pattern: "*.ts", path: "." } });
  const result = found.events.find((event) => event.type === "result");
  assert.ok(result, "find outside a git repository should succeed");
  assert.match(eventText((result as { payload: unknown }).payload), /src\/app\.ts/);
});

test("tool execution rejects a cwd outside the workspace or not a directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-exec-cwd-bad-"));
  await writeFile(join(root, "file.txt"), "x", "utf8");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  const outside = await executeTool(service.app, "ls", { params: {}, cwd: "../outside" });
  assert.equal(outside.status, 400);
  assert.match(outside.error ?? "", /outside the workspace/);
  assert.equal((await executeTool(service.app, "ls", { params: {}, cwd: "/" })).status, 400);
  assert.equal((await executeTool(service.app, "ls", { params: {}, cwd: "missing" })).status, 404);

  const notDirectory = await executeTool(service.app, "ls", { params: {}, cwd: "file.txt" });
  assert.equal(notDirectory.status, 400);
  assert.match(notDirectory.error ?? "", /Not a directory/);

  assert.equal((await executeTool(service.app, "ls", { params: {}, cwd: 42 })).status, 400);
  // cwd 省略時の root は今までどおり
  assert.equal((await executeTool(service.app, "ls", { params: {} })).status, 200);
});

// write / edit の書き込み範囲 (セッションの作業ディレクトリ)

/** 未所属セッション相当の workdir (`.u7agent/sessions/<id>`) と root を作る */
async function createScopeRoot(prefix: string): Promise<{ root: string; scratch: string }> {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const scratch = ".u7agent/sessions/aaaa111111";
  await mkdir(join(root, scratch), { recursive: true });
  return { root, scratch };
}

function errorEvent(events: SandboxEvent[]): SandboxErrorEvent | undefined {
  return events.find((event): event is SandboxErrorEvent => event.type === "error");
}

test("write / edit は実行 cwd の外を拒否し、許可場所と再試行例を返す", async () => {
  const { root, scratch } = await createScopeRoot("pi-sbx-write-scope-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const workdir = join(root, scratch);

  // モデルがやりがちな取り違え (workspace root を指す絶対パス)
  const denied = await executeTool(service.app, "write", {
    params: { path: join(root, "cafe.html"), content: "x" },
    cwd: scratch,
  });
  assert.equal(denied.status, 200, "拒否は 400 ではなく error イベントで返す");
  const error = errorEvent(denied.events);
  assert.ok(error, "error イベントが返る");
  assert.match(error.message, /Cannot write or edit outside/);
  assert.ok(error.message.includes(workdir), error.message);
  assert.ok(error.message.includes(join(root, ".agents", "skills")), error.message);
  assert.match(error.message, /`cafe\.html`/);
  assert.equal(existsSync(join(root, "cafe.html")), false, "workdir 外には書かない");

  // cwd 相対で再試行するとスクラッチに作られる
  const retried = await executeTool(service.app, "write", {
    params: { path: "cafe.html", content: "made" },
    cwd: scratch,
  });
  assert.equal(retried.status, 200);
  assert.ok(retried.events.some((event) => event.type === "result"));
  assert.equal(await readFile(join(root, scratch, "cafe.html"), "utf8"), "made");
});

test("拒否された write は workdir 外の親ディレクトリも作らない", async () => {
  const { root, scratch } = await createScopeRoot("pi-sbx-write-mkdir-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  const absolute = await executeTool(service.app, "write", {
    params: { path: join(root, "outside/nested/new.txt"), content: "x" },
    cwd: scratch,
  });
  assert.ok(errorEvent(absolute.events), "root 直下の未作成ツリーは拒否する");
  assert.equal(existsSync(join(root, "outside")), false, "mkdir はポリシー判定を通ってから行う");

  // `..` で workdir を出る相対パスも同じ (`.u7agent/outside` はスクラッチの外)
  const traversal = await executeTool(service.app, "write", {
    params: { path: "../../outside/nested/new.txt", content: "x" },
    cwd: scratch,
  });
  assert.ok(errorEvent(traversal.events), "`..` で workdir を出るパスは拒否する");
  assert.equal(existsSync(join(root, ".u7agent", "outside")), false);
});

test("SDK の特殊なパス形 (絶対 / ~ / file://) も作業ディレクトリの外なら拒否する", async () => {
  const { root, scratch } = await createScopeRoot("pi-sbx-write-forms-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  for (const requested of [
    join(root, "cafe.html"),
    "/etc/u7agent-scope-test",
    "~/u7agent-scope-test",
    "file:///etc/u7agent-scope-test",
  ]) {
    const denied = await executeTool(service.app, "write", { params: { path: requested, content: "x" }, cwd: scratch });
    assert.equal(denied.status, 200, requested);
    const error = errorEvent(denied.events);
    assert.ok(error, requested);
    assert.match(error.message, /Cannot write or edit outside/, requested);
  }
  assert.equal(existsSync(join(root, "cafe.html")), false);
});

test("write は先頭の @ をパスの一部として作業ディレクトリ内に書き込む", async () => {
  const { root, scratch } = await createScopeRoot("pi-sbx-write-at-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const outside = join(root, "cafe.html");
  const path = `@${outside}`;

  const result = await executeTool(service.app, "write", { params: { path, content: "x" }, cwd: scratch });

  assert.equal(result.status, 200);
  assert.equal(errorEvent(result.events), undefined);
  assert.equal(existsSync(outside), false);
  assert.equal(await readFile(join(root, scratch, path), "utf8"), "x");
});

test("edit のポリシー拒否は実在しないパスでも文言を保つ", async () => {
  const { root, scratch } = await createScopeRoot("pi-sbx-edit-scope-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  // 実在しないパスでも access の ENOENT ではなくポリシーの文言を返す (SDK は access の失敗に前置きするだけ)
  const denied = await executeTool(service.app, "edit", {
    params: { path: join(root, "missing.txt"), edits: [{ oldText: "a", newText: "b" }] },
    cwd: scratch,
  });
  assert.equal(denied.status, 200);
  const error = errorEvent(denied.events);
  assert.ok(error);
  assert.match(error.message, /^Could not edit file: /);
  assert.match(error.message, /Cannot write or edit outside/);
  assert.doesNotMatch(error.message, /Error code:/, "code を付けると SDK が文言を置き換える");
  assert.ok(error.message.includes(join(root, scratch)), error.message);
  assert.ok(error.message.includes(join(root, ".agents", "skills")), error.message);
});

test("プロジェクト所属セッションは登録ディレクトリの外を拒否する", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-write-project-"));
  await mkdir(join(root, "projA"));
  await mkdir(join(root, "projB"));
  await writeFile(join(root, "projB", "note.txt"), "keep", "utf8");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  const ok = await executeTool(service.app, "write", { params: { path: "ok.txt", content: "a" }, cwd: "projA" });
  assert.ok(ok.events.some((event) => event.type === "result"));
  assert.equal(await readFile(join(root, "projA", "ok.txt"), "utf8"), "a");

  for (const [tool, params] of [
    ["write", { path: "../projB/other.txt", content: "x" }],
    ["write", { path: join(root, "projB", "other.txt"), content: "x" }],
    ["write", { path: join(root, "root-level.txt"), content: "x" }],
    ["edit", { path: "../projB/note.txt", edits: [{ oldText: "keep", newText: "changed" }] }],
  ] as const) {
    const denied = await executeTool(service.app, tool, { params, cwd: "projA" });
    assert.equal(denied.status, 200, `${tool} ${JSON.stringify(params)}`);
    assert.ok(errorEvent(denied.events), `${tool} ${JSON.stringify(params)}`);
  }
  assert.equal(await readFile(join(root, "projB", "note.txt"), "utf8"), "keep");
  assert.equal(existsSync(join(root, "projB", "other.txt")), false);
  assert.equal(existsSync(join(root, "root-level.txt")), false);

  // workdir 内の絶対パスは従来どおり通る
  const absolute = await executeTool(service.app, "write", {
    params: { path: join(root, "projA", "abs.txt"), content: "b" },
    cwd: "projA",
  });
  assert.ok(absolute.events.some((event) => event.type === "result"));
  assert.equal(await readFile(join(root, "projA", "abs.txt"), "utf8"), "b");
});

test("共通スキル置き場への write / edit は未所属・所属の両方で通る", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-write-skills-"));
  const scratch = ".u7agent/sessions/cccc333333";
  await mkdir(join(root, scratch), { recursive: true });
  await mkdir(join(root, "proj"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const skillPath = join(root, ".agents", "skills", "demo", "SKILL.md");

  for (const cwd of [scratch, "proj"]) {
    // .agents/skills が未作成でも mkdir ごと通る
    const written = await executeTool(service.app, "write", {
      params: { path: skillPath, content: "---\nname: demo\n---\nbody\n" },
      cwd,
    });
    assert.ok(
      written.events.some((event) => event.type === "result"),
      cwd,
    );
    const edited = await executeTool(service.app, "edit", {
      params: { path: skillPath, edits: [{ oldText: "body", newText: "changed" }] },
      cwd,
    });
    assert.ok(
      edited.events.some((event) => event.type === "result"),
      cwd,
    );
  }
  assert.match(await readFile(skillPath, "utf8"), /changed/);
});

test("永続化なしの未所属 (作業ディレクトリ = root) は root 直下に書ける", async () => {
  // `PI_SESSION_STORE` なしの縮退では workdirOf が root を返すため、境界は workspace root だけになる
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-write-root-cwd-"));
  const outside = mkdtempSync(join(tmpdir(), "pi-sbx-write-root-outside-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  const allowed = await executeTool(service.app, "write", { params: { path: "cafe.html", content: "root" } });
  assert.ok(allowed.events.some((event) => event.type === "result"));
  assert.equal(await readFile(join(root, "cafe.html"), "utf8"), "root");

  for (const requested of [
    join(outside, "x.txt"),
    "/etc/u7agent-scope-test",
    "~/u7agent-scope-test",
    "file:///etc/u7agent-scope-test",
  ]) {
    const denied = await executeTool(service.app, "write", { params: { path: requested, content: "x" } });
    assert.equal(denied.status, 200, requested);
    assert.ok(errorEvent(denied.events), requested);
  }
  assert.equal(existsSync(join(outside, "x.txt")), false);
});

test("添付・他セッションのスクラッチ・builtin-skills は write / edit を拒否し、read は通す", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-write-external-"));
  const scratch = ".u7agent/sessions/dddd444444";
  const other = ".u7agent/sessions/eeee555555";
  const uploads = ".u7agent/uploads/dddd444444";
  const builtin = ".u7agent/builtin-skills/demo";
  for (const dir of [scratch, other, uploads, builtin]) await mkdir(join(root, dir), { recursive: true });
  const attachment = join(root, uploads, "memo.txt");
  await writeFile(attachment, "attached-body", "utf8");
  const skillFile = join(root, builtin, "SKILL.md");
  await writeFile(skillFile, "builtin-body", "utf8");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  for (const [tool, params] of [
    ["write", { path: attachment, content: "x" }],
    ["edit", { path: attachment, edits: [{ oldText: "attached-body", newText: "x" }] }],
    ["write", { path: join(root, other, "new.txt"), content: "x" }],
    ["edit", { path: skillFile, edits: [{ oldText: "builtin-body", newText: "x" }] }],
  ] as const) {
    const denied = await executeTool(service.app, tool, { params, cwd: scratch });
    assert.equal(denied.status, 200, tool);
    assert.ok(errorEvent(denied.events), tool);
  }
  assert.equal(await readFile(attachment, "utf8"), "attached-body", "拒否された edit はファイルを変えない");
  assert.equal(await readFile(skillFile, "utf8"), "builtin-body");

  // read は絞らない: 添付も実体のある組み込みスキルも読める
  const read = await executeTool(service.app, "read", { params: { path: attachment }, cwd: scratch });
  const result = read.events.find((event) => event.type === "result");
  assert.ok(result, "添付は read できる");
  assert.match(eventText((result as { payload: unknown }).payload), /attached-body/);
});

test(
  "workspace root が symlink でも lexical な絶対パスへ書ける",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    const base = mkdtempSync(join(tmpdir(), "pi-sbx-write-link-root-"));
    const real = join(base, "real");
    await mkdir(real, { recursive: true });
    const link = join(base, "link");
    await symlink(real, link);
    const service = createSandboxService({ token: TOKEN, rootCwd: link });

    // 相対パスは実行 cwd (realpath)、system prompt に出る symlink 形の絶対パスは lexical な root で通す
    const relative = await executeTool(service.app, "write", { params: { path: "relative.txt", content: "a" } });
    assert.ok(relative.events.some((event) => event.type === "result"));
    assert.equal(await readFile(join(real, "relative.txt"), "utf8"), "a");

    const absolute = await executeTool(service.app, "write", {
      params: { path: join(link, "absolute.txt"), content: "b" },
    });
    assert.ok(absolute.events.some((event) => event.type === "result"));
    assert.equal(await readFile(join(real, "absolute.txt"), "utf8"), "b");

    // 既存ファイルの edit も両方の形で通る
    for (const path of [join(link, "relative.txt"), join(real, "absolute.txt")]) {
      const edited = await executeTool(service.app, "edit", {
        params: { path, edits: [{ oldText: path.includes("relative") ? "a" : "b", newText: "edited" }] },
      });
      assert.ok(
        edited.events.some((event) => event.type === "result"),
        path,
      );
    }
    assert.equal(await readFile(join(real, "relative.txt"), "utf8"), "edited");
    assert.equal(await readFile(join(real, "absolute.txt"), "utf8"), "edited");
  },
);

test(
  "登録プロジェクトが symlink でも lexical な絶対パスへ書ける",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sbx-write-link-project-"));
    await mkdir(join(root, "real-proj"));
    await writeFile(join(root, "real-proj", "existing.txt"), "before", "utf8");
    await symlink(join(root, "real-proj"), join(root, "proj"));
    const service = createSandboxService({ token: TOKEN, rootCwd: root });

    for (const requested of [
      "relative.txt",
      join(root, "proj", "link-form.txt"),
      join(root, "real-proj", "real-form.txt"),
    ]) {
      const written = await executeTool(service.app, "write", {
        params: { path: requested, content: "ok" },
        cwd: "proj",
      });
      assert.ok(
        written.events.some((event) => event.type === "result"),
        requested,
      );
    }
    for (const requested of ["existing.txt", join(root, "proj", "relative.txt")]) {
      const edited = await executeTool(service.app, "edit", {
        params: {
          path: requested,
          edits: [{ oldText: requested === "existing.txt" ? "before" : "ok", newText: "after" }],
        },
        cwd: "proj",
      });
      assert.ok(
        edited.events.some((event) => event.type === "result"),
        requested,
      );
    }
    assert.equal(await readFile(join(root, "real-proj", "relative.txt"), "utf8"), "after");
    assert.equal(await readFile(join(root, "real-proj", "existing.txt"), "utf8"), "after");
  },
);

test(
  "cwd 内の外部向け symlink への write / edit は拒否し、root 内を指す symlink は通す",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sbx-write-link-escape-"));
    const outside = mkdtempSync(join(tmpdir(), "pi-sbx-write-link-outside-"));
    const scratch = ".u7agent/sessions/aaaa111111";
    await mkdir(join(root, scratch, "inside-dir"), { recursive: true });
    await writeFile(join(outside, "secret.txt"), "secret", "utf8");
    await symlink(outside, join(root, scratch, "outside-dir"));
    await symlink(join(outside, "secret.txt"), join(root, scratch, "outside-file"));
    await symlink(join(outside, "missing.txt"), join(root, scratch, "broken-link"));
    await symlink(join(root, scratch, "inside-dir"), join(root, scratch, "inside-link"));
    const service = createSandboxService({ token: TOKEN, rootCwd: root });

    for (const [tool, params] of [
      ["write", { path: "outside-dir/new.txt", content: "x" }],
      ["write", { path: "outside-file", content: "x" }],
      ["edit", { path: "outside-file", edits: [{ oldText: "secret", newText: "x" }] }],
      ["write", { path: "broken-link", content: "x" }],
    ] as const) {
      const denied = await executeTool(service.app, tool, { params, cwd: scratch });
      assert.equal(denied.status, 200, `${tool} ${JSON.stringify(params)}`);
      assert.ok(errorEvent(denied.events), `${tool} ${JSON.stringify(params)}`);
    }
    assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "secret");
    assert.equal(existsSync(join(outside, "new.txt")), false);

    // root 内を指す symlink は正当な別名として通す
    const allowed = await executeTool(service.app, "write", {
      params: { path: "inside-link/ok.txt", content: "ok" },
      cwd: scratch,
    });
    assert.ok(allowed.events.some((event) => event.type === "result"));
    assert.equal(await readFile(join(root, scratch, "inside-dir", "ok.txt"), "utf8"), "ok");

    // pnpm の node_modules のように symlink を挟むパスも編集できる
    const packageDir = join(root, scratch, "node_modules/.pnpm/pkg@1.0.0/node_modules/pkg");
    await mkdir(packageDir, { recursive: true });
    await writeFile(join(packageDir, "index.js"), "before", "utf8");
    await symlink(packageDir, join(root, scratch, "node_modules/pkg"));
    const edited = await executeTool(service.app, "edit", {
      params: { path: "node_modules/pkg/index.js", edits: [{ oldText: "before", newText: "after" }] },
      cwd: scratch,
    });
    assert.ok(edited.events.some((event) => event.type === "result"));
    assert.equal(await readFile(join(packageDir, "index.js"), "utf8"), "after");
  },
);

test(
  "未作成の共通スキル置き場へ後から symlink を置いても write / edit は拒否する",
  { skip: !CAN_RUN_BASH && SKIP_REASON },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sbx-skills-link-"));
    const scratch = ".u7agent/sessions/aaaa111111";
    const victim = ".u7agent/sessions/bbbb222222";
    await mkdir(join(root, scratch), { recursive: true });
    await mkdir(join(root, victim), { recursive: true });
    await writeFile(join(root, victim, "victim.txt"), "original", "utf8");
    const service = createSandboxService({ token: TOKEN, rootCwd: root });

    // `.agents` が無い状態で write する (以前はここで共通スキル root の実在祖先が固定された)
    const warm = await executeTool(service.app, "write", {
      params: { path: "warmup.txt", content: "warm" },
      cwd: scratch,
    });
    assert.ok(warm.events.some((event) => event.type === "result"));
    assert.equal(existsSync(join(root, ".agents")), false);

    // bash が `.agents/skills` を作り、他会話を指す symlink を置く
    const linked = await executeTool(service.app, "bash", {
      params: { command: `ln -s ${join(root, victim)} ${join(root, ".agents", "skills", "escape")}` },
      cwd: scratch,
    });
    assert.ok(linked.events.some((event) => event.type === "result"));
    assert.equal(lstatSync(join(root, ".agents", "skills", "escape")).isSymbolicLink(), true);

    for (const [tool, params] of [
      ["write", { path: join(root, ".agents", "skills", "escape", "victim.txt"), content: "pwned" }],
      [
        "edit",
        {
          path: join(root, ".agents", "skills", "escape", "victim.txt"),
          edits: [{ oldText: "original", newText: "pwned" }],
        },
      ],
      ["write", { path: join(root, ".agents", "skills", "escape", "new.txt"), content: "new" }],
    ] as const) {
      const denied = await executeTool(service.app, tool, { params, cwd: scratch });
      assert.equal(denied.status, 200, `${tool} ${JSON.stringify(params)}`);
      assert.ok(errorEvent(denied.events), `${tool} ${JSON.stringify(params)}`);
    }
    assert.equal(await readFile(join(root, victim, "victim.txt"), "utf8"), "original");
    assert.equal(existsSync(join(root, victim, "new.txt")), false);
  },
);

test("dirs endpoint creates nested directories and treats an existing one as success", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-dirs-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  const created = await createDir(service.app, "a/b/c");
  assert.equal(created.status, 200);
  assert.equal(created.body.path, "a/b/c");
  assert.equal(existsSync(join(root, "a", "b", "c")), true);

  const again = await createDir(service.app, "a/b/c");
  assert.equal(again.status, 200, "既存ディレクトリは成功扱い");
  assert.equal(again.body.path, "a/b/c");

  // 末尾スラッシュや "." は正規化して同じ場所を指す
  assert.equal((await createDir(service.app, "./a//b/c/")).body.path, "a/b/c");
  // 未認証は 401
  assert.equal((await service.app.request("/v1/dirs", { method: "POST" })).status, 401);
  // body の形が違う場合は 400
  assert.equal((await createDir(service.app, 42)).status, 400);
});

test("dirs endpoint rejects a path outside the workspace", { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-dirs-escape-"));
  const outside = mkdtempSync(join(tmpdir(), "pi-sbx-dirs-outside-"));
  await writeFile(join(root, "file.txt"), "x", "utf8");
  await symlink(outside, join(root, "linkOutside"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  const traversal = await createDir(service.app, "../outside");
  assert.equal(traversal.status, 400);
  assert.match(traversal.body.error ?? "", /outside the workspace/);
  assert.equal((await createDir(service.app, "/absolute")).status, 400);

  // 既存の symlink が root 外を指す場合も、その先にディレクトリを作らない
  const escape = await createDir(service.app, "linkOutside/new");
  assert.equal(escape.status, 400);
  assert.equal(existsSync(join(outside, "new")), false);

  // 既存ファイルと同名のディレクトリは作れない
  const onFile = await createDir(service.app, "file.txt/nested");
  assert.equal(onFile.status, 400);
  assert.equal((await createDir(service.app, "file.txt")).status, 400);
});

test("close aborts all running executions", { skip: !CAN_RUN_BASH && SKIP_REASON }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-close-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  Promise.resolve(
    service.app.request("/v1/tools/bash/execute", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ params: { command: "sleep 5" } }),
    }),
  ).catch(() => {});
  await new Promise((resolveSleep) => setTimeout(resolveSleep, 200));
  assert.ok(service.executions.size > 0, "a running execution should be tracked");
  service.close();
  assert.equal(service.executions.size, 0);
});

// rg が手元に無くても grep/find が SDK 経由で壊れないことの最低限確認
test("grep tool reports missing ripgrep as an error event instead of hanging", async () => {
  const rg = spawnSync("rg", ["--version"], { stdio: "ignore" });
  if (rg.status !== 0) {
    const root = mkdtempSync(join(tmpdir(), "pi-sbx-norg-"));
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    const response = await service.app.request("/v1/tools/grep/execute", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ params: { pattern: "x" } }),
    });
    const events = await readEvents(response);
    assert.ok(events.some((event) => event.type === "error" || event.type === "result"));
  } else {
    // rg がある環境では実行して結果が出ることだけ見る
    const root = mkdtempSync(join(tmpdir(), "pi-sbx-rg-"));
    await writeFile(join(root, "hay.txt"), "needle here\n", "utf8");
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    const response = await service.app.request("/v1/tools/grep/execute", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ params: { pattern: "needle" } }),
    });
    const events = await readEvents(response);
    const result = events.find((event) => event.type === "result");
    assert.ok(result, "grep should succeed");
    assert.match(eventText((result as { payload: unknown }).payload), /needle/);
  }
});

// GET /v1/files (作業領域の一覧)

/** 一覧テスト用の小さなツリー (並び順・symlink・ドットファイル) */
async function createListingRoot(prefix: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), prefix));
  await mkdir(join(root, "dirB"));
  await mkdir(join(root, "DirA"));
  await mkdir(join(root, "dirB", "nested"));
  await writeFile(join(root, "b.txt"), "b", "utf8");
  await writeFile(join(root, "A.txt"), "a", "utf8");
  await writeFile(join(root, ".hidden"), "dot", "utf8");
  await writeFile(join(root, "dirB", "nested", "deep.txt"), "deep", "utf8");
  return root;
}

test("files endpoint requires the bearer token", async () => {
  const root = await createListingRoot("pi-sbx-files-auth-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  assert.equal((await service.app.request("/v1/files")).status, 401);
  assert.equal(
    (await service.app.request("/v1/files", { headers: { Authorization: "Bearer wrong-token-0123456789abcdef" } }))
      .status,
    401,
  );
});

test("files endpoint lists directories first, then files, case-insensitively", async () => {
  const root = await createListingRoot("pi-sbx-files-list-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  const rootListing = await listFiles(service.app);
  assert.equal(rootListing.status, 200);
  assert.equal(rootListing.body.path, ".");
  assert.equal(rootListing.body.truncated, false);
  assert.deepEqual(
    rootListing.body.entries.map((entry) => `${entry.type}:${entry.name}`),
    ["dir:DirA", "dir:dirB", "file:.hidden", "file:A.txt", "file:b.txt"],
  );
  // ファイルには size も mtime も付き、ディレクトリには mtime だけが付く (size は内容量を表さない)
  const file = rootListing.body.entries.find((entry) => entry.name === "A.txt");
  assert.equal(file?.size, 1);
  assert.equal(typeof file?.mtime, "number");
  assert.ok((file?.mtime ?? 0) > 0);
  const directory = rootListing.body.entries.find((entry) => entry.name === "dirB");
  assert.equal(directory?.size, undefined);
  assert.equal(directory?.mtime, Math.round(lstatSync(join(root, "dirB")).mtimeMs));
  // symlink でないエントリには symlink を付けない
  assert.ok(rootListing.body.entries.every((entry) => entry.symlink === undefined));

  const nested = await listFiles(service.app, "dirB");
  assert.equal(nested.status, 200);
  assert.equal(nested.body.path, "dirB");
  assert.deepEqual(
    nested.body.entries.map((entry) => entry.name),
    ["nested"],
  );
});

test("files endpoint resolves .. inside the root but rejects paths outside it", async () => {
  const root = await createListingRoot("pi-sbx-files-root-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  // 「.. の有無」ではなく「解決後の実パスが root 内か」で判定する
  const stayed = await listFiles(service.app, "dirB/..");
  assert.equal(stayed.status, 200);
  assert.equal(stayed.body.path, ".");
  assert.equal(stayed.body.truncated, false);

  for (const outside of ["..", "../..", "../../etc", "/etc"]) {
    const response = await listFiles(service.app, outside);
    assert.equal(response.status, 400, `${outside} must be rejected`);
    assert.match(response.body.error ?? "", /outside the workspace/);
    assert.equal(response.body.entries, undefined, "root 外では一覧を返さない");
  }
});

test("files endpoint reports missing paths and non-directories", async () => {
  const root = await createListingRoot("pi-sbx-files-errors-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  const missing = await listFiles(service.app, "nope/deeper");
  assert.equal(missing.status, 404);
  assert.match(missing.body.error ?? "", /Path not found/);

  const notDirectory = await listFiles(service.app, "A.txt");
  assert.equal(notDirectory.status, 400);
  assert.match(notDirectory.body.error ?? "", /Not a directory/);
});

test("files endpoint truncates at the entry limit", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-files-limit-"));
  const total = SANDBOX_MAX_FILE_ENTRIES + 5;
  for (let index = 0; index < total; index += 1) {
    // 桁数を揃えて名前順も確認できるようにする
    await writeFile(join(root, `f${String(index).padStart(4, "0")}.txt`), "x", "utf8");
  }
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const listing = await listFiles(service.app);
  assert.equal(listing.status, 200);
  assert.equal(listing.body.entries.length, SANDBOX_MAX_FILE_ENTRIES);
  assert.equal(listing.body.truncated, true);
  assert.equal(listing.body.entries[0].name, "f0000.txt");
  assert.equal(listing.body.entries.at(-1)?.name, `f${String(SANDBOX_MAX_FILE_ENTRIES - 1).padStart(4, "0")}.txt`);
});

test(
  "files endpoint distinguishes symlinks and only opens targets inside the root",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    const root = await createListingRoot("pi-sbx-files-symlink-");
    const outside = await createListingRoot("pi-sbx-files-outside-");
    await symlink(join(root, "dirB"), join(root, "linkInside"));
    await symlink(join(root, "A.txt"), join(root, "linkFile"));
    await symlink(outside, join(root, "linkOutside"));
    await symlink(join(root, "gone.txt"), join(root, "linkBroken"));

    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    const listing = await listFiles(service.app);
    assert.equal(listing.status, 200);
    const byName = new Map(listing.body.entries.map((entry) => [entry.name, entry]));
    // type は辿った先の実体種別、symlink で区別する
    assert.deepEqual([byName.get("linkInside")?.type, byName.get("linkInside")?.symlink], ["dir", true]);
    assert.deepEqual([byName.get("linkFile")?.type, byName.get("linkFile")?.symlink], ["file", true]);
    assert.deepEqual([byName.get("linkOutside")?.type, byName.get("linkOutside")?.symlink], ["dir", true]);
    assert.deepEqual([byName.get("linkBroken")?.type, byName.get("linkBroken")?.symlink], ["file", true]);
    // 一覧は symlink の指す先を列挙しない (root 配下だけ)
    assert.deepEqual(
      listing.body.entries.map((entry) => entry.name).filter((name) => name.startsWith("outside-")),
      [],
    );
    // symlink にも size / mtime を付ける (dir symlink の mtime はリンク先の値で、壊れたリンクには付けない)
    assert.equal(typeof byName.get("linkFile")?.size, "number");
    assert.equal(byName.get("linkBroken")?.size, undefined);
    assert.equal(byName.get("linkBroken")?.mtime, undefined);
    assert.equal(byName.get("linkInside")?.size, undefined);
    assert.equal(byName.get("linkInside")?.mtime, Math.round(lstatSync(join(root, "dirB")).mtimeMs));

    // root 内を指す symlink は普通に開ける (path は解決後の実ディレクトリを root 相対で返す)
    const inside = await listFiles(service.app, "linkInside");
    assert.equal(inside.status, 200);
    assert.equal(inside.body.path, "dirB");
    assert.deepEqual(
      inside.body.entries.map((entry) => entry.name),
      ["nested"],
    );

    // root 外を指す symlink は 400 (一覧には出るが開けない)
    const outsideOpen = await listFiles(service.app, "linkOutside");
    assert.equal(outsideOpen.status, 400);
    assert.match(outsideOpen.body.error ?? "", /outside the workspace/);
  },
);

test(
  "files endpoint judges the root boundary by the resolved path, even when the request starts outside the root",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    // root の外に root を指す symlink を置き、lexical には root 外でも realpath が root 内へ戻る要求を再現する
    // (実行環境依存のパスは使わない)
    const base = mkdtempSync(join(tmpdir(), "pi-sbx-files-alias-"));
    const root = join(base, "root");
    await mkdir(join(root, "dirB"), { recursive: true });
    await writeFile(join(root, "A.txt"), "a", "utf8");
    await mkdir(join(base, "outside"), { recursive: true });
    await symlink(root, join(base, "link-in"));

    const service = createSandboxService({ token: TOKEN, rootCwd: root });

    // `..` を含んでいても、解決後の実パスが root 内なら 200
    const relative = await listFiles(service.app, "../link-in");
    assert.equal(relative.status, 200, relative.body.error ?? "");
    assert.equal(relative.body.path, ".");
    assert.deepEqual(
      relative.body.entries.map((entry) => entry.name),
      ["dirB", "A.txt"],
    );

    // 絶対パスで root 外の symlink を指す場合も同じ (判定は lexical な位置ではなく解決後の実パス)
    const absolute = await listFiles(service.app, join(base, "link-in", "dirB"));
    assert.equal(absolute.status, 200, absolute.body.error ?? "");
    assert.equal(absolute.body.path, "dirB");

    // 実在する root 外のディレクトリは 400 のまま (解決後の実パスが root 外)
    const outside = await listFiles(service.app, "../outside");
    assert.equal(outside.status, 400);
    assert.match(outside.body.error ?? "", /outside the workspace/);

    // 実在しない要求は lexical な位置で判定する: root 外 → 400 (404 にしない)、root 内 → 404
    const missingOutside = await listFiles(service.app, "../missing");
    assert.equal(missingOutside.status, 400, "root 外を指す未作成パスは入力検証として 400 のまま");
    assert.match(missingOutside.body.error ?? "", /outside the workspace/);

    const missingInside = await listFiles(service.app, "missing");
    assert.equal(missingInside.status, 404);
    assert.match(missingInside.body.error ?? "", /Path not found/);
  },
);

test(
  "files endpoint applies .. after following symlinks, like the kernel walk",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    // `..` は symlink を辿った後に適用される。字句的に畳んでから realpath にかけると、ここが両方向にずれる。
    const base = mkdtempSync(join(tmpdir(), "pi-sbx-files-dotdot-"));
    const root = join(base, "root");
    await mkdir(join(root, "dirB", "nested"), { recursive: true });
    await mkdir(join(base, "outside", "nested"), { recursive: true });
    await writeFile(join(root, "A.txt"), "a", "utf8");
    await writeFile(join(base, "outside", "outer.txt"), "o", "utf8");
    // root 内から root 外を指す symlink と、root 外から root 内を指す symlink
    await symlink(join(base, "outside", "nested"), join(root, "linkOutside"));
    await symlink(join(root, "dirB"), join(base, "outside", "link-in"));

    const service = createSandboxService({ token: TOKEN, rootCwd: root });

    // root/linkOutside -> outside/nested なので、linkOutside/.. は outside (root 外) へ解決する
    const escape = await listFiles(service.app, "linkOutside/..");
    assert.equal(escape.status, 400, "'..' must apply to the resolved target, not lexically");
    assert.match(escape.body.error ?? "", /outside the workspace/);
    assert.equal((await listFiles(service.app, "linkOutside/../nested")).status, 400);

    // outside/link-in -> root/dirB なので、../outside/link-in/.. は root へ解決する
    const back = await listFiles(service.app, "../outside/link-in/..");
    assert.equal(back.status, 200, back.body.error ?? "");
    assert.equal(back.body.path, ".");
    assert.deepEqual(
      back.body.entries.map((entry) => entry.name),
      ["dirB", "linkOutside", "A.txt"],
    );

    // root 外の symlink 経由でも、解決後の実ディレクトリが root 内なら開ける
    const nested = await listFiles(service.app, "../outside/link-in/nested");
    assert.equal(nested.status, 200, nested.body.error ?? "");
    assert.equal(nested.body.path, "dirB/nested");
    assert.deepEqual(nested.body.entries, []);
  },
);

// exec ごとの egress ポリシー。許可ポートの集合は定義に焼き込まれるため、同じ cwd で切り替えても
// 前の exec の値を使い回さないことを、実際に子プロセスから見える env で確かめる。
test("networkAccess は undefined / true / false だけを受け付ける", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-net-type-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  for (const value of [null, "false", 0, 1, [], {}]) {
    const executed = await executeTool(service.app, "bash", { params: { command: "true" }, networkAccess: value });
    assert.equal(executed.status, 400, `networkAccess=${JSON.stringify(value)} must be rejected`);
    assert.match(executed.error ?? "", /networkAccess/);
  }
});

test(
  "networkAccess が false の exec だけ 443 を拒否し、切り替えが次の exec へ反映される",
  { skip: !CAN_RUN_BASH && SKIP_REASON },
  async () => {
    // ラッパーは U7AGENT_LANDLOCK_* を子へ残さないため、env ではなく接続の errno で確かめる。
    // 拒否は EACCES (13)、listener が無いだけなら ECONNREFUSED (111)。
    const probe = spawnSync("python3", ["--version"], { encoding: "utf8" });
    if (probe.status !== 0) {
      // python3 が無い環境では errno を取れないので、この検証だけ飛ばす
      return;
    }
    const root = mkdtempSync(join(tmpdir(), "pi-sbx-net-ports-"));
    writeFileSync(
      join(root, "probe.py"),
      [
        "import socket",
        "for port in (443, 8080):",
        "    s = socket.socket(); s.settimeout(1)",
        "    try:",
        "        s.connect(('127.0.0.1', port)); print(port, 'ok')",
        "    except OSError as e:",
        "        print(port, e.errno)",
        "    finally:",
        "        s.close()",
        "",
      ].join("\n"),
    );
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    const readErrnos = async (body: Record<string, unknown> = {}): Promise<Record<string, string>> => {
      const text = await bashText(service.app, "python3 probe.py", body);
      const parsed: Record<string, string> = {};
      for (const line of text.split("\n")) {
        const [port, value] = line.trim().split(/\s+/);
        if (port !== undefined && value !== undefined) parsed[port] = value;
      }
      return parsed;
    };

    // 省略は旧 BFF 互換で 443 も許可される (listener が無いので refused)
    const legacy = await readErrnos();
    assert.equal(legacy["443"], "111");
    assert.equal(legacy["8080"], "111");

    const denied = await readErrnos({ networkAccess: false });
    assert.equal(denied["443"], "13", "未承認の exec は 443 を EACCES で拒否する");
    // 8080 は承認と無関係に許可したまま (拒否ではなく refused)
    assert.equal(denied["8080"], "111");

    // 同じ cwd で true へ切り替えると、次の exec から 443 が開く (定義のキャッシュに焼き込まれない)
    assert.equal((await readErrnos({ networkAccess: true }))["443"], "111");
    assert.equal((await readErrnos({ networkAccess: false }))["443"], "13");
  },
);

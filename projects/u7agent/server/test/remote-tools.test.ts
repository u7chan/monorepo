// createRemoteToolDefinitions がセッションの cwd をサンドボックスの実行要求へ載せることと、
// 組み込みスキルの仮想パスを read だけ BFF 側で返すことの検証 (実サンドボックス・実 LLM なし)。
// 共通 / プロジェクトのスキルは実ファイルなので、ここでは sandbox へ委譲されることも見る。

import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { builtinSkillByName, builtinSkillPath } from "../src/builtin-skills";
import { createSecretMasker } from "../src/redact";
import type { SandboxToolClient } from "../src/sandbox/client";
import { createRemoteToolDefinitions, UnknownRemoteToolError } from "../src/sandbox/remote-tools";

const ROOT = "/workspace";

interface StubCall {
  tool: string;
  params: unknown;
  cwd?: string;
}

function stubClient(): { calls: StubCall[]; client: SandboxToolClient } {
  const calls: StubCall[] = [];
  const client = {
    execute: async (tool: string, input: { params: unknown; cwd?: string }) => {
      calls.push({ tool, params: input.params, cwd: input.cwd });
      return { content: [{ type: "text", text: "ok" }] };
    },
  } as unknown as SandboxToolClient;
  return { calls, client };
}

function readDefinition(client: SandboxToolClient, cwd: string, builtinSkillNames?: string[]) {
  const definitions = createRemoteToolDefinitions({
    cwd,
    rootCwd: ROOT,
    sandboxCwd: "",
    client,
    masker: createSecretMasker([]),
    tools: ["read"],
    ...(builtinSkillNames ? { builtinSkillNames } : {}),
  });
  const read = definitions.find((definition) => definition.name === "read");
  assert.ok(read, "read のリモート定義が作られる");
  return read;
}

async function executeLs(sandboxCwd: string, calls: StubCall[], client: SandboxToolClient): Promise<void> {
  const definitions = createRemoteToolDefinitions({
    cwd: sandboxCwd ? `${ROOT}/${sandboxCwd}` : ROOT,
    rootCwd: ROOT,
    sandboxCwd,
    client,
    masker: createSecretMasker([]),
    tools: ["ls"],
  });
  const ls = definitions.find((definition) => definition.name === "ls");
  assert.ok(ls, "ls のリモート定義が作られる");
  await ls.execute("call-1", { path: "." }, undefined, undefined, { cwd: ROOT } as never);
  assert.equal(calls.length, 1);
}

test("作業フォルダの変数は bash へだけ env として渡し、シークレットは渡さない", async () => {
  const calls: { tool: string; env?: Record<string, string> }[] = [];
  const client = {
    execute: async (tool: string, input: { env?: Record<string, string> }) => {
      calls.push({ tool, ...(input.env ? { env: input.env } : {}) });
      return { content: [{ type: "text", text: "ok" }] };
    },
  } as unknown as SandboxToolClient;
  // 解決源は「変数」だけを返す (シークレットは serve の起動時 env にしか入らない)
  const envForCwd = (cwd: string): Record<string, string> => (cwd === "nested/proj" ? { NODE_ENV: "production" } : {});
  const definitions = createRemoteToolDefinitions({
    cwd: `${ROOT}/nested/proj`,
    rootCwd: ROOT,
    sandboxCwd: "nested/proj",
    client,
    masker: createSecretMasker([]),
    tools: ["bash", "ls"],
    envForCwd,
  });
  for (const name of ["bash", "ls"]) {
    const definition = definitions.find((entry) => entry.name === name);
    assert.ok(definition, `${name} のリモート定義が作られる`);
    await definition.execute("call-1", { command: "printenv", path: "." }, undefined, undefined, {
      cwd: ROOT,
    } as never);
  }
  assert.deepEqual(calls, [{ tool: "bash", env: { NODE_ENV: "production" } }, { tool: "ls" }]);
});

test("bash の promptGuidelines は独立した読み取りチェックを 1 回にまとめさせる", () => {
  const { client } = stubClient();
  const definitions = createRemoteToolDefinitions({
    cwd: ROOT,
    rootCwd: ROOT,
    sandboxCwd: "",
    client,
    masker: createSecretMasker([]),
    tools: ["bash", "read"],
  });
  const bash = definitions.find((definition) => definition.name === "bash");
  const read = definitions.find((definition) => definition.name === "read");
  assert.ok(bash, "bash のリモート定義が作られる");
  const guidelines = (bash.promptGuidelines ?? []).join("\n");
  assert.match(guidelines, /into one bash call/);
  assert.match(guidelines, /Keep each command's output narrow/);
  // SDK の bash 指針 (PI_* 環境変数) は exposeSessionEnvironment=false で落とし、u7agent の指針に置き換える
  assert.doesNotMatch(guidelines, /PI_\*/);
  assert.match((read?.promptGuidelines ?? []).join("\n"), /Use read to examine files/);
});

test("forwards the session cwd to the sandbox request", async () => {
  const { calls, client } = stubClient();
  await executeLs("nested/proj", calls, client);
  assert.deepEqual(calls[0], { tool: "ls", params: { path: "." }, cwd: "nested/proj" });
});

test("omits the cwd for an unassigned session (root)", async () => {
  const { calls, client } = stubClient();
  await executeLs("", calls, client);
  assert.equal(calls[0].cwd, undefined, "root は相対指定を省略し、サンドボックス側の既定に任せる");
});

test("rejects a tool the sandbox does not provide", () => {
  const { client } = stubClient();
  assert.throws(
    () =>
      createRemoteToolDefinitions({
        cwd: ROOT,
        rootCwd: ROOT,
        sandboxCwd: "",
        client,
        masker: createSecretMasker([]),
        tools: ["powershell"],
      }),
    UnknownRemoteToolError,
  );
});

test("read は組み込みスキルの仮想パスをバンドルから返し、サンドボックスへ送らない", async () => {
  const { calls, client } = stubClient();
  const read = readDefinition(client, join(ROOT, "proj"));
  const body = builtinSkillByName("skill-creator")?.body ?? "";

  const result = (await read.execute(
    "call-1",
    { path: builtinSkillPath(ROOT, "skill-creator") },
    undefined,
    undefined,
    { cwd: join(ROOT, "proj") } as never,
  )) as { content: Array<{ type: string; text?: string }> };

  assert.equal(result.content[0]?.text, body);
  assert.equal(calls.length, 0, "仮想パスはサンドボックスへ送らない");
});

test("read は root 相対と cwd 相対の仮想パスも解決する", async () => {
  const body = builtinSkillByName("skill-creator")?.body ?? "";
  for (const requested of [
    ".u7agent/builtin-skills/skill-creator/SKILL.md",
    "./.u7agent/builtin-skills/skill-creator/SKILL.md",
    "../.u7agent/builtin-skills/skill-creator/SKILL.md",
  ]) {
    const { calls, client } = stubClient();
    const read = readDefinition(client, join(ROOT, "proj"));
    const result = (await read.execute("call-1", { path: requested }, undefined, undefined, {} as never)) as {
      content: Array<{ text?: string }>;
    };
    assert.equal(result.content[0]?.text, body, requested);
    assert.equal(calls.length, 0, requested);
  }
});

test("read は仮想パスでも offset / limit を守る", async () => {
  const { client } = stubClient();
  const read = readDefinition(client, ROOT);
  const body = builtinSkillByName("skill-creator")?.body ?? "";
  const lines = body.split("\n");

  const result = (await read.execute(
    "call-1",
    { path: builtinSkillPath(ROOT, "skill-creator"), offset: 2, limit: 2 },
    undefined,
    undefined,
    {} as never,
  )) as { content: Array<{ text?: string }> };
  assert.equal(
    result.content[0]?.text,
    `${lines.slice(1, 3).join("\n")}\n\n[${lines.length - 3} more lines in file. Use offset=4 to continue.]`,
  );
});

test("write / edit のリモート定義は BFF へ書かず、cwd 付きでサンドボックスへ渡す", async () => {
  const bffCwd = mkdtempSync(join(tmpdir(), "pi-remote-tools-"));
  const { calls, client } = stubClient();
  const definitions = createRemoteToolDefinitions({
    cwd: bffCwd,
    rootCwd: ROOT,
    sandboxCwd: "proj",
    client,
    masker: createSecretMasker([]),
    tools: ["write", "edit"],
  });
  const write = definitions.find((definition) => definition.name === "write");
  const edit = definitions.find((definition) => definition.name === "edit");
  assert.ok(write && edit);

  await write.execute("call-1", { path: "cafe.html", content: "x" }, undefined, undefined, { cwd: bffCwd } as never);
  await edit.execute("call-2", { path: "cafe.html", edits: [{ oldText: "x", newText: "y" }] }, undefined, undefined, {
    cwd: bffCwd,
  } as never);

  assert.deepEqual(calls, [
    { tool: "write", params: { path: "cafe.html", content: "x" }, cwd: "proj" },
    { tool: "edit", params: { path: "cafe.html", edits: [{ oldText: "x", newText: "y" }] }, cwd: "proj" },
  ]);
  // パスの判定はサンドボックスが権威で、BFF はファイルシステムに触らない
  assert.equal(existsSync(join(bffCwd, "cafe.html")), false);
});

test("read は外した組み込みスキルの仮想パスを横取りしない", async () => {
  const { calls, client } = stubClient();
  // `[]` は全部 OFF。仮想パスは実体の無い普通のパスとしてサンドボックスへ委譲され、sandbox 側で 404 になる
  const read = readDefinition(client, ROOT, []);
  const result = (await read.execute(
    "call-1",
    { path: builtinSkillPath(ROOT, "skill-creator") },
    undefined,
    undefined,
    {} as never,
  )) as { content: Array<{ text?: string }> };
  assert.equal(result.content[0]?.text, "ok");
  assert.equal(calls.length, 1, "外した組み込みはサンドボックスへ送る");

  // 明示リストに残した方だけを横取りする
  const keptClient = stubClient();
  const kept = readDefinition(keptClient.client, ROOT, ["serve"]);
  const body = builtinSkillByName("serve")?.body ?? "";
  const served = (await kept.execute(
    "call-1",
    { path: builtinSkillPath(ROOT, "serve") },
    undefined,
    undefined,
    {} as never,
  )) as { content: Array<{ text?: string }> };
  assert.equal(served.content[0]?.text, body);
  assert.equal(keptClient.calls.length, 0, "残した組み込みはサンドボックスへ送らない");
});

test("read は仮想パスでない要求をサンドボックスへ委譲する", async () => {
  const { calls, client } = stubClient();
  const read = readDefinition(client, join(ROOT, "proj"));

  // 既知の dir でも SKILL.md 以外、未知の名前、root の外は横取りしない
  for (const requested of [
    ".u7agent/builtin-skills/skill-creator/scripts/run.sh",
    ".u7agent/builtin-skills/unknown/SKILL.md",
    ".agents/skills/skill-creator/SKILL.md",
    "/other/.u7agent/builtin-skills/skill-creator/SKILL.md",
  ]) {
    calls.length = 0;
    const result = (await read.execute("call-1", { path: requested }, undefined, undefined, {} as never)) as {
      content: Array<{ text?: string }>;
    };
    assert.equal(result.content[0]?.text, "ok", requested);
    assert.equal(calls.length, 1, requested);
  }
});

test("read は旧カタログの仮想パスを横取りせず、ファイルとしてサンドボックスへ委譲する", async () => {
  // 撤去済みの置き場のパスも、現行の read としては特別扱いしない (存在しない実体の 404 になる)
  const requested = `${ROOT}/.u7agent/agent-skills/%E9%87%8D%E8%A6%81/SKILL.md`;
  const { calls, client } = stubClient();
  const read = readDefinition(client, join(ROOT, "proj"));

  const result = (await read.execute("call-1", { path: requested }, undefined, undefined, {} as never)) as {
    content: Array<{ text?: string }>;
  };

  assert.equal(result.content[0]?.text, "ok");
  assert.equal(calls.length, 1, "旧仮想パスは BFF で解決しない");
  assert.equal(calls[0]?.tool, "read");
});

test("Git identity は bash へだけ渡し、exec のたびに解決する", async () => {
  const calls: { tool: string; gitConfig?: unknown }[] = [];
  const client = {
    execute: async (tool: string, input: { gitConfig?: unknown }) => {
      calls.push({ tool, ...(input.gitConfig === undefined ? {} : { gitConfig: input.gitConfig }) });
      return { content: [{ type: "text", text: "ok" }] };
    },
  } as unknown as SandboxToolClient;
  let current: { userName: string; userEmail: string } | null = { userName: "u7chan", userEmail: "u7chan@example.com" };
  const definitions = createRemoteToolDefinitions({
    cwd: ROOT,
    rootCwd: ROOT,
    sandboxCwd: "",
    client,
    masker: createSecretMasker([]),
    tools: ["bash", "ls"],
    gitConfigForExec: () => current,
  });
  for (const name of ["bash", "ls"]) {
    const definition = definitions.find((entry) => entry.name === name);
    assert.ok(definition, `${name} のリモート定義が作られる`);
    await definition.execute("call-1", { command: "true", path: "." }, undefined, undefined, { cwd: ROOT } as never);
  }
  // 未設定も null として送る (省略すると旧 BFF 扱いになり useConfigOnly が効かない)
  current = null;
  const bash = definitions.find((entry) => entry.name === "bash");
  assert.ok(bash);
  await bash.execute("call-2", { command: "true" }, undefined, undefined, { cwd: ROOT } as never);

  assert.deepEqual(calls, [
    { tool: "bash", gitConfig: { userName: "u7chan", userEmail: "u7chan@example.com" } },
    { tool: "ls" },
    { tool: "bash", gitConfig: null },
  ]);
});

test("egress ポリシーは bash へだけ渡し、exec のたびに解決する", async () => {
  const calls: { tool: string; networkAccess?: unknown }[] = [];
  const client = {
    execute: async (tool: string, input: { networkAccess?: unknown }) => {
      calls.push({ tool, ...(input.networkAccess === undefined ? {} : { networkAccess: input.networkAccess }) });
      return { content: [{ type: "text", text: "ok" }] };
    },
  } as unknown as SandboxToolClient;
  let current = false;
  const definitions = createRemoteToolDefinitions({
    cwd: ROOT,
    rootCwd: ROOT,
    sandboxCwd: "",
    client,
    masker: createSecretMasker([]),
    tools: ["bash", "ls"],
    networkAccessForExec: () => current,
  });
  for (const name of ["bash", "ls"]) {
    const definition = definitions.find((entry) => entry.name === name);
    assert.ok(definition, `${name} のリモート定義が作られる`);
    await definition.execute("call-1", { command: "true", path: "." }, undefined, undefined, { cwd: ROOT } as never);
  }
  // 承認は会話の途中で変わる。定義の生成時に固定せず、次の exec から新しい値を使う
  current = true;
  const bash = definitions.find((entry) => entry.name === "bash");
  assert.ok(bash);
  await bash.execute("call-2", { command: "true" }, undefined, undefined, { cwd: ROOT } as never);

  assert.deepEqual(calls, [
    { tool: "bash", networkAccess: false },
    { tool: "ls" },
    { tool: "bash", networkAccess: true },
  ]);
});

test("解決源が未注入なら gitConfig を送らない (従来挙動)", async () => {
  const calls: { tool: string; gitConfig?: unknown }[] = [];
  const client = {
    execute: async (tool: string, input: { gitConfig?: unknown }) => {
      calls.push({ tool, ...(input.gitConfig === undefined ? {} : { gitConfig: input.gitConfig }) });
      return { content: [{ type: "text", text: "ok" }] };
    },
  } as unknown as SandboxToolClient;
  const definitions = createRemoteToolDefinitions({
    cwd: ROOT,
    rootCwd: ROOT,
    sandboxCwd: "",
    client,
    masker: createSecretMasker([]),
    tools: ["bash"],
  });
  const bash = definitions.find((entry) => entry.name === "bash");
  assert.ok(bash);
  await bash.execute("call-1", { command: "true" }, undefined, undefined, { cwd: ROOT } as never);
  assert.deepEqual(calls, [{ tool: "bash" }]);
});

test("443 を閉じた bash が接続に失敗したときだけ、成功・失敗どちらの結果にも案内を足す", async () => {
  const failure = "curl: (7) Failed to connect to example.com port 443 after 7 ms: Could not connect to server";
  let open = false;
  const run = async (output: string, fails: boolean): Promise<string> => {
    const client = {
      execute: async () => {
        if (fails) throw new Error(output);
        return { content: [{ type: "text", text: output }] };
      },
    } as unknown as SandboxToolClient;
    const [bash] = createRemoteToolDefinitions({
      cwd: ROOT,
      rootCwd: ROOT,
      sandboxCwd: "",
      client,
      masker: createSecretMasker([]),
      tools: ["bash"],
      networkAccessForExec: () => open,
      networkBlockedHint: () => "HINT",
    });
    assert.ok(bash);
    try {
      const result = await bash.execute("c", { command: "x" }, undefined, undefined, { cwd: ROOT } as never);
      return result.content.map((item) => (item.type === "text" ? item.text : "")).join("\n");
    } catch (error) {
      return (error as Error).message;
    }
  };
  for (const fails of [false, true]) {
    assert.match(await run(failure, fails), /Failed to connect[^]*HINT/);
    assert.doesNotMatch(await run("exit 1", fails), /HINT/);
  }
  open = true;
  assert.doesNotMatch(await run(failure, true), /HINT/, "開いているときの失敗は本物の接続エラー");
});

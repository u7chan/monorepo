// `POST /api/sessions/:id/fork` の検証 (実 FS スタブ)。
// 親の末尾までの履歴 (entry)・作業フォルダ・添付を複製した独立した子を作り、以後の変更・削除が相互に影響しないことを固定する。

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBffApp } from "../src/app";
import { sessionUploadsRel, sessionWorkdirRel } from "../src/app-paths";
import { SessionMoveResponseSchema, type TitleAttempt } from "../src/schema";
import type {
  SandboxCapabilityClient,
  SandboxCopyClient,
  SandboxHandoffClient,
  SandboxMoveClient,
  SandboxWorkspaceClient,
} from "../src/sandbox/client";
import { SandboxRequestError } from "../src/sandbox/client";
import { HANDOFF_FILE_NAME } from "../src/handoff-memo";
import { parseSessionFile, sessionJsonlPath, sessionMetaPath } from "../src/session-store";
import { jsonBody, jsonPatch, jsonPost } from "./http-helpers";
import { createServeSandboxStub } from "./serve-stub";
import { STUB_PLAIN_MODEL, asPiBff, createStubPi, waitFor, type StubPiOptions } from "./stub-pi";

async function pathExists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/**
 * 実ファイルシステムを workspace root にするスタブ。作業フォルダの mkdir / 一覧と、引き継ぎの
 * move / HANDOFF.md の読み書き、分岐のコピーだけを実装する。
 */
function createFsSandbox(root: string) {
  const abs = (path: string) => (path ? join(root, path) : root);
  const created: string[] = [];
  const workspace: SandboxWorkspaceClient = {
    previewFile: async () => ({ text: "" }),
    statFile: async (path: string) => ({ path }),
    listFiles: async (path: string) => {
      const entries = await readdir(abs(path), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") throw new SandboxRequestError(`Path not found: ${path}`, 404);
        throw error;
      });
      return {
        path: path || ".",
        entries: entries.map((entry) => ({
          name: entry.name,
          type: entry.isDirectory() ? ("dir" as const) : ("file" as const),
        })),
        truncated: false,
      };
    },
    getGitInfo: async () => ({ branch: null }),
    listSkills: async () => ({ skills: [] }),
    createDir: async (path: string) => {
      created.push(path);
      await mkdir(abs(path), { recursive: true });
      return { path };
    },
    renameEntry: async (path: string, name: string) => ({ path, name }),
    deleteFile: async (path: string) => {
      await rm(abs(path), { force: true });
    },
    deleteDirectory: async (path: string) => {
      await rm(abs(path), { recursive: true, force: true });
    },
    uploadFile: async ({ name }) => ({ path: `uploads/${name}`, name, renamed: false, size: 0 }),
    rawFile: async () => ({ status: 200, contentType: "image/png", body: null }),
    downloadEntry: async () => ({
      contentType: "application/octet-stream",
      contentDisposition: "attachment",
      body: null,
    }),
    checkDownload: async () => ({ kind: "file", name: "a.txt", bytes: 0, entries: 0, skipped: [] }),
    findFiles: async () => ({ path: ".", matches: [], truncated: false }),
  };
  const move: SandboxMoveClient = {
    moveEntry: async (from: string, to: string) => {
      const source = abs(from);
      if (!(await pathExists(source))) throw new SandboxRequestError(`Path not found: ${from}`, 404);
      if (await pathExists(abs(to))) throw new SandboxRequestError(`Already exists: ${to}`, 409);
      await rename(source, abs(to));
      return { path: to };
    },
  };
  const copy: SandboxCopyClient = {
    copyDirectory: async (from: string, to: string) => {
      const source = abs(from);
      const isDirectory = await lstat(source).then(
        (stats) => stats.isDirectory(),
        () => false,
      );
      if (!isDirectory) throw new SandboxRequestError(`Path not found: ${from}`, 404);
      if (await pathExists(abs(to))) throw new SandboxRequestError(`Already exists: ${to}`, 409);
      await cp(source, abs(to), { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
      return { path: to };
    },
  };
  const handoff: SandboxHandoffClient = {
    readHandoff: async (path: string) => ({
      text: await readFile(abs(path), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") throw new SandboxRequestError(`Path not found: ${path}`, 404);
        throw error;
      }),
    }),
    writeHandoff: async ({ path, section, dedupeKey }) => {
      const target = abs(path);
      const existing = await readFile(target, "utf8").catch(() => undefined);
      const firstLine = existing === undefined ? "" : (existing.split("\n", 1)[0] ?? "");
      if (dedupeKey !== "" && firstLine.includes(dedupeKey)) return { path, written: false, created: false };
      await writeFile(target, `${section}${existing ?? ""}`, "utf8");
      return { path, written: true, created: existing === undefined };
    },
    rollbackHandoff: async () => ({ deleted: false }),
  };
  return { workspace, move, copy, handoff, created };
}

async function withPaths<T>(run: (paths: { root: string; store: string }) => Promise<T>): Promise<T> {
  const base = await mkdtemp(join(tmpdir(), "u7agent-sessions-fork-"));
  try {
    return await run({ root: join(base, "workspace"), store: join(base, "store") });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

async function openBff(
  paths: { root: string; store: string },
  options: {
    pi?: ReturnType<typeof createStubPi>;
    workspace?: SandboxWorkspaceClient | null;
    copySandbox?: SandboxCopyClient | null;
    capabilitySandbox?: SandboxCapabilityClient | null;
    sessionStoreDir?: string | null;
  } = {},
) {
  const sandbox = createFsSandbox(paths.root);
  const pi = options.pi ?? createStubPi();
  const bff = await createBffApp({
    cwd: paths.root,
    sessionStoreDir: options.sessionStoreDir === undefined ? paths.store : options.sessionStoreDir,
    pi: asPiBff(pi),
    workspace: options.workspace === undefined ? sandbox.workspace : options.workspace,
    capabilitySandbox:
      options.capabilitySandbox === undefined
        ? { getCapabilities: async () => ["no-follow-parents-v1", "copy-dir-v1"] }
        : options.capabilitySandbox,
    moveSandbox: sandbox.move,
    copySandbox: options.copySandbox === undefined ? sandbox.copy : options.copySandbox,
    handoffSandbox: sandbox.handoff,
    serveSandbox: createServeSandboxStub().sandbox,
    // 停止中の状態を既定にする (このファイルはサービスの稼働を扱わない)
    serveProbe: async () => false,
  });
  return { bff, sandbox, pi };
}

type Harness = Awaited<ReturnType<typeof openBff>>["bff"];

async function createSession(bff: Harness, body: Record<string, unknown> = {}): Promise<any> {
  const response = await bff.app.request("/api/sessions", jsonPost(body));
  assert.equal(response.status, 201);
  return response.json();
}

async function sendText(bff: Harness, id: string, text: string, spaceId?: string): Promise<void> {
  const query = spaceId ? `?spaceId=${spaceId}` : "";
  const response = await bff.app.request(`/api/sessions/${id}/messages${query}`, jsonPost({ text }));
  assert.equal(response.status, 202);
  await waitFor(() => bff.store.statusOf(bff.store.get(id)!) === "completed", 5000, `run: ${text}`);
}

async function fork(bff: Harness, id: string, body: Record<string, unknown> = {}) {
  return bff.app.request(`/api/sessions/${id}/fork`, jsonPost(body));
}

async function readMeta(id: string, store: string): Promise<any> {
  return JSON.parse(await readFile(sessionMetaPath(id, store), "utf8")) as any;
}

/** JSONL の entry 列 (header を除く)。分岐の複製をそのまま比べるために使う */
async function entriesOfFile(id: string, store: string): Promise<unknown[]> {
  const parsed = parseSessionFile(await readFile(sessionJsonlPath(id, store), "utf8"), id);
  assert.equal(parsed.kind, "ok");
  return parsed.kind === "ok" ? parsed.entries : [];
}

/** 比較に使う payload.messages。metrics は揮発値なので落とす */
function comparableMessages(payload: { messages: Array<Record<string, unknown>> }): unknown[] {
  return payload.messages.map((message) => {
    const copy: Record<string, unknown> = { ...message };
    delete copy.metrics;
    return copy;
  });
}

/** 比較に使う compactions。reason / estimatedTokensAfter / durationMs は BFF のメモリ由来で揃わない */
function comparableCompactions(payload: { compactions: Array<Record<string, unknown>> }): unknown[] {
  return payload.compactions.map((compaction) => {
    const copy: Record<string, unknown> = { ...compaction };
    delete copy.reason;
    delete copy.estimatedTokensAfter;
    delete copy.durationMs;
    return copy;
  });
}

test("分岐は親の末尾までの履歴と圧縮を複製し、再起動後も両方開ける", async () => {
  await withPaths(async (paths) => {
    const pi = createStubPi({ manualCompactions: [{ summarizeCount: 2 }] });
    const { bff } = await openBff(paths, { pi });
    let id = "";
    let childId = "";
    try {
      const created = await createSession(bff);
      id = created.sessionId as string;
      await sendText(bff, id, "最初の質問");
      await sendText(bff, id, "二つ目の質問");
      // 圧縮を挟んでから、さらに 1 往復する (compaction entry と、その後の entry の両方を持つ会話)
      const compacted = await bff.app.request(`/api/sessions/${id}/compact`, { method: "POST" });
      assert.equal(compacted.status, 200);
      await sendText(bff, id, "圧縮のあとの質問");
      await bff.store.flush(bff.store.get(id)!);

      const parentBefore = await jsonBody(bff.app.request(`/api/sessions/${id}`));
      assert.ok(parentBefore.compactions.length > 0, "前提: 圧縮履歴を持つ会話");

      const response = await fork(bff, id);
      assert.equal(response.status, 201);
      const child = (await response.json()) as any;
      childId = child.sessionId as string;
      assert.equal(child.parentSessionId, id);
      assert.equal(child.spaceId, parentBefore.spaceId);
      assert.equal(child.cwd, sessionWorkdirRel(childId), "子は専用の作業フォルダを持つ");
      assert.notEqual(child.cwd, parentBefore.cwd, "親の作業フォルダを指さない");

      // entry 列は親の接頭辞そのもの (BFF が復元時に追記する model_change は除いて比べる)
      const childEntries = await entriesOfFile(child.sessionId, paths.store);
      const parentEntries = await entriesOfFile(id, paths.store);
      const parentIds = new Set(parentEntries.map((entry) => (entry as { id: string }).id));
      assert.deepEqual(
        childEntries.filter((entry) => parentIds.has((entry as { id: string }).id)),
        parentEntries,
        "複製した entry は親と同一",
      );
      assert.deepEqual(await entriesOfFile(id, paths.store), parentEntries, "分岐で親の記録は変わらない");
      assert.deepEqual(comparableMessages(child), comparableMessages(parentBefore));
      assert.deepEqual(comparableCompactions(child), comparableCompactions(parentBefore));
      const meta = await readMeta(child.sessionId, paths.store);
      assert.equal(meta.parentSessionId, id);
      assert.equal(typeof meta.forkedAt, "number");
      assert.equal(meta.workdirOwner, undefined, "作業フォルダは子自身のもの");
      assert.equal(meta.uploadsOwner, undefined, "添付は子自身のもの");
      assert.equal(meta.handoff, undefined, "引き継ぎの記録は引き継がない");
      assert.equal(meta.pinned, undefined);
      assert.equal(meta.notify, undefined);
      assert.equal(existsSync(join(paths.store, child.sessionId, "sends.json")), false, "未送信は引き継がない");

      // 親の meta は変わらない
      const parentMeta = await readMeta(id, paths.store);
      assert.equal(parentMeta.parentSessionId, undefined);
      // 応答メトリクスは派生データとして子の session_id へ複製する (失敗しても分岐は成功する)
      assert.deepEqual(
        bff.appDb.loadAssistantMetrics(child.sessionId).map((row: { assistantId: string }) => row.assistantId),
        bff.appDb.loadAssistantMetrics(id).map((row: { assistantId: string }) => row.assistantId),
      );
      const parentRuns = bff.appDb.loadRunMetrics(id);
      assert.ok(parentRuns.length > 0);
      assert.deepEqual(
        bff.appDb.loadRunMetrics(child.sessionId),
        parentRuns.map((row) => ({ ...row, sessionId: child.sessionId, copied: true })),
        "実行の記録は写しと分かる形で複製する",
      );
    } finally {
      await bff.close();
    }

    // 再起動しても両方開け、分岐関係も残る
    const reopened = await openBff(paths, { pi: createStubPi() });
    try {
      const parent = await jsonBody(reopened.bff.app.request(`/api/sessions/${id}`));
      assert.equal(parent.parentSessionId, undefined);
      const list = await jsonBody(reopened.bff.app.request("/api/sessions"));
      const listed = list.sessions.find((item: any) => item.sessionId === childId);
      assert.equal(listed.parentSessionId, id, "一覧に分岐元が載る");
      const listedParent = list.sessions.find((item: any) => item.sessionId === id);
      assert.equal(listed.messageCount, listedParent.messageCount, "一覧の表示件数も親と一致する");
      const child = await jsonBody(reopened.bff.app.request(`/api/sessions/${childId}`));
      assert.equal(child.parentSessionId, id);
      assert.deepEqual(comparableMessages(child), comparableMessages(parent));
      assert.deepEqual(comparableCompactions(child), comparableCompactions(parent));
    } finally {
      await reopened.bff.close();
    }
  });
});

test("分岐した会話は、複製した計画を過去の記録として出し、次の run で終える", async () => {
  await withPaths(async (paths) => {
    let store: Harness["store"] | undefined;
    const plan = (sessionId: () => string) => ({
      name: "update_plan",
      args: { items: [{ text: "調べる", status: "in_progress" }] },
      execute: async () => {
        const runId = store?.planHost().activeRunId(sessionId());
        return { details: { plan: { runId, updatedAt: 1, items: [{ text: "調べる", status: "in_progress" }] } } };
      },
    });
    let id = "";
    const pi = createStubPi({ bodylessToolRounds: { prompt: "計画して", calls: [plan(() => id)], reply: "途中です" } });
    const { bff } = await openBff(paths, { pi });
    store = bff.store;
    try {
      id = (await createSession(bff)).sessionId as string;
      await sendText(bff, id, "計画して");
      const parent = await jsonBody(bff.app.request(`/api/sessions/${id}`));
      assert.equal(parent.plan.items[0].text, "調べる");

      const child = (await (await fork(bff, id)).json()) as any;
      assert.deepEqual(child.plan, parent.plan);
      await sendText(bff, child.sessionId, "別の依頼");
      assert.equal((await jsonBody(bff.app.request(`/api/sessions/${child.sessionId}`))).plan, undefined);
      assert.deepEqual((await jsonBody(bff.app.request(`/api/sessions/${id}`))).plan, parent.plan);
    } finally {
      await bff.close();
    }
  });
});

test("破損した親の JSONL では分岐せず、親の記録を書き換えない", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "壊す前の会話");
      await bff.store.flush(bff.store.get(id)!);
      const file = sessionJsonlPath(id, paths.store);
      // 途中の行を壊す (改行で終わる末尾は回復対象外なので、保存で上書きされ得る形にする)
      const lines = (await readFile(file, "utf8")).split("\n");
      lines.splice(1, 1, "{壊れた行}");
      const damaged = lines.join("\n");
      await writeFile(file, damaged, "utf8");
      const before = await readFile(file, "utf8");

      const response = await fork(bff, id);
      assert.equal(response.status, 409);
      assert.match(((await jsonBody(response)) as { error: string }).error, /JSON を解析できません/);
      assert.equal(await readFile(file, "utf8"), before, "破損した原本を persist で上書きしない");
      // 半端な子を残さない (一覧にも出ない)
      const list = await jsonBody(bff.app.request("/api/sessions"));
      assert.equal(list.sessions.length, 1);
    } finally {
      await bff.close();
    }
  });
});

test("スキル展開待ちの送信は境界の後に親へ残り、子には入らない", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "境界より前の質問");
      const record = bff.store.get(id)!;
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // 送信ルートはスキル展開を await してから postMessage する。その待ちの間に分岐を重ねる
      const sending = (async () => {
        await gate;
        bff.store.postMessage(record, "境界より後の質問");
      })();
      const child = await bff.store.fork(record);
      release();
      await sending;
      await waitFor(() => bff.store.statusOf(record) === "completed", 5000, "run after fork");
      await bff.store.flush(record);

      const childEntries = await entriesOfFile(child.id, paths.store);
      const parentEntries = await entriesOfFile(id, paths.store);
      assert.deepEqual(
        childEntries.map((entry) => (entry as { id: string }).id),
        parentEntries.slice(0, childEntries.length).map((entry) => (entry as { id: string }).id),
        "境界までは親の接頭辞",
      );
      assert.equal(
        childEntries.some((entry) => JSON.stringify(entry).includes("境界より後の質問")),
        false,
        "境界より後の送信は子に入らない",
      );
      assert.equal(
        parentEntries.some((entry) => JSON.stringify(entry).includes("境界より後の質問")),
        true,
        "境界より後の送信は親に残る",
      );
    } finally {
      await bff.close();
    }
  });
});

test("フォルダの複製中に親で終わった実行は、子の実行の記録に入らない", async () => {
  await withPaths(async (paths) => {
    const { copy } = createFsSandbox(paths.root);
    let duringCopy: () => Promise<void> = async () => {};
    const copySandbox: SandboxCopyClient = {
      ...copy,
      copyDirectory: async (...args) => {
        await duringCopy();
        return copy.copyDirectory(...args);
      },
    };
    const { bff } = await openBff(paths, { copySandbox });
    try {
      const id = (await createSession(bff)).sessionId as string;
      await sendText(bff, id, "境界より前の質問");
      const record = bff.store.get(id)!;
      const before = bff.appDb.loadRunMetrics(id).map((row) => row.runId);
      duringCopy = async () => {
        duringCopy = async () => {};
        bff.store.postMessage(record, "複製中の質問");
        await waitFor(() => bff.store.statusOf(record) === "completed", 5000, "run during copy");
      };
      const child = await bff.store.fork(record);

      assert.equal(bff.appDb.loadRunMetrics(id).length, 2, "複製中の実行が親で終わっている");
      assert.deepEqual(
        bff.appDb.loadRunMetrics(child.id).map((row) => row.runId),
        before,
      );
    } finally {
      await bff.close();
    }
  });
});

test("分岐の status: busy / 片付け中 / 未知 agent / スペース不一致 / 保存失敗", async () => {
  await withPaths(async (paths) => {
    const pi = createStubPi({ chunkDelayMs: 400 });
    const { bff } = await openBff(paths, { pi });
    try {
      // 別スペースの会話を、既定スペースの要求元で分岐しようとすると 404
      const spaceId = (await jsonBody(bff.app.request("/api/spaces", jsonPost({ name: "デモ" })))).space.id as string;
      const other = await createSession(bff, { spaceId });
      assert.equal(
        (await bff.app.request(`/api/sessions/${other.sessionId}/fork`, jsonPost({}))).status,
        404,
        "スペース不一致",
      );

      const created = await createSession(bff);
      const id = created.sessionId as string;
      // 未知の agent は 400
      assert.equal((await fork(bff, id, { agentId: "no-such-agent" })).status, 400);

      // 実行中 / キュー待ちは 409
      const record = bff.store.get(id)!;
      bff.store.postMessage(record, "実行中の質問");
      bff.store.postMessage(record, "待機する質問");
      assert.equal((await fork(bff, id)).status, 409, "busy");
      await bff.store.stop(record);
      await waitFor(() => bff.store.statusOf(record) === "stopped", 5000, "stopped");

      // 片付け (handoffCleanup) が残っている会話も 409。開く経路 (resolve) は片付けを先に済ませるため、
      // 保存済みの印を持つ記録を直接渡して同じ条件を確かめる
      await bff.store.flush(record);
      const withCleanup = { ...record.meta, handoffCleanup: true as const };
      record.meta = withCleanup;
      await assert.rejects(bff.store.fork(record), /片付け/);
      assert.equal(record.meta.handoffCleanup, true, "拒否しても親の meta を変えない");
    } finally {
      await bff.close().catch(() => {});
    }
  });
});

test("分岐はサンドボックスのコピー機能が無いと 503 にして子を残さない", async () => {
  const cases: {
    label: string;
    copySandbox?: SandboxCopyClient | null;
    capabilitySandbox?: SandboxCapabilityClient | null;
  }[] = [
    { label: "コピー手段なし", copySandbox: null },
    { label: "機能確認なし", capabilitySandbox: null },
    { label: "古い sandbox", capabilitySandbox: { getCapabilities: async () => ["no-follow-parents-v1"] } },
  ];
  for (const entry of cases) {
    await withPaths(async (paths) => {
      const { bff } = await openBff(paths, {
        ...(entry.copySandbox === undefined ? {} : { copySandbox: entry.copySandbox }),
        ...(entry.capabilitySandbox === undefined ? {} : { capabilitySandbox: entry.capabilitySandbox }),
      });
      try {
        const created = await createSession(bff);
        const id = created.sessionId as string;
        await sendText(bff, id, "分岐できない会話");
        const response = await fork(bff, id);
        assert.equal(response.status, 503, entry.label);
        assert.match(((await jsonBody(response)) as { error: string }).error, /サンドボックス/, entry.label);
        assert.equal((await bff.app.request(`/api/sessions/${id}`)).status, 200, entry.label);
        const ids = (await readdir(paths.store)).filter((name) => /^[0-9a-f]{10}$/.test(name));
        assert.deepEqual(ids, [id], entry.label);
        assert.deepEqual(await readdir(join(paths.root, ".u7agent", "sessions")), [id], entry.label);
      } finally {
        await bff.close();
      }
    });
  }
});

test("分岐のファイル複製に失敗したら子と複製途中のフォルダを残さず、親はそのまま使える", async () => {
  await withPaths(async (paths) => {
    const custom = createFsSandbox(paths.root);
    const copySandbox: SandboxCopyClient = {
      copyDirectory: async (from, to) => {
        if (from.includes("/uploads/")) {
          throw new SandboxRequestError("添付をコピーできませんでした", 500);
        }
        return custom.copy.copyDirectory(from, to);
      },
    };
    const { bff } = await openBff(paths, { copySandbox });
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "複製に失敗させる会話");
      const parentUploads = join(paths.root, sessionUploadsRel(id));
      await mkdir(parentUploads, { recursive: true });
      await writeFile(join(parentUploads, "photo.png"), "image");

      const response = await fork(bff, id);
      assert.equal(response.status, 500);
      assert.match(((await jsonBody(response)) as { error: string }).error, /添付をコピーできませんでした/);
      const ids = (await readdir(paths.store)).filter((name) => /^[0-9a-f]{10}$/.test(name));
      assert.deepEqual(ids, [id], "store の子を残さない");
      assert.deepEqual(await readdir(join(paths.root, ".u7agent", "sessions")), [id], "複製した作業フォルダを消す");
      assert.deepEqual(await readdir(join(paths.root, ".u7agent", "uploads")), [id], "複製した添付を残さない");
      assert.equal(await readFile(join(parentUploads, "photo.png"), "utf8"), "image");
      const parent = await jsonBody(bff.app.request(`/api/sessions/${id}`));
      assert.ok(parent.messages.length >= 2, "親はそのまま使える");
    } finally {
      await bff.close();
    }
  });
});

test("保存に失敗したら 500 を返し、子を残さない", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "保存に失敗させる会話");
      await bff.store.flush(bff.store.get(id)!);
      // meta.json をディレクトリへ差し替えて保存を失敗させる (非同期の保存が作り直すため収束まで試す)
      const metaPath = sessionMetaPath(id, paths.store);
      for (let attempt = 0; attempt < 50; attempt += 1) {
        await rm(metaPath, { recursive: true, force: true });
        try {
          await mkdir(metaPath);
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          await new Promise((resolveTick) => setTimeout(resolveTick, 5));
        }
      }
      const response = await fork(bff, id);
      assert.equal(response.status, 500);
      const ids = (await readdir(paths.store)).filter((name) => /^[0-9a-f]{10}$/.test(name));
      assert.deepEqual(ids, [id], "半端な子を残さない");
      assert.deepEqual(await readdir(join(paths.root, ".u7agent", "sessions")), [id], "複製したフォルダを回収する");
    } finally {
      await bff.close();
    }
  });
});

test("子への送信は親に現れず、作業フォルダと添付は複製されて独立する", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "親の質問");
      await bff.store.flush(bff.store.get(id)!);
      const parentFile = sessionJsonlPath(id, paths.store);

      const parentWorkdir = join(paths.root, sessionWorkdirRel(id));
      const parentUploads = join(paths.root, sessionUploadsRel(id));
      await mkdir(join(parentWorkdir, "nested"), { recursive: true });
      await writeFile(join(parentWorkdir, "original.txt"), "分岐前");
      await writeFile(join(parentWorkdir, "nested", "inner.txt"), "内側");
      await mkdir(parentUploads, { recursive: true });
      await writeFile(join(parentUploads, "photo.png"), "image");
      const parentAttachment = join(paths.root, sessionUploadsRel(id), "photo.png");
      const attached = await bff.app.request(
        `/api/sessions/${id}/messages`,
        jsonPost({ text: "親の添付", attachments: [`${sessionUploadsRel(id)}/photo.png`] }),
      );
      assert.equal(attached.status, 202);
      await waitFor(() => bff.store.statusOf(bff.store.get(id)!) === "completed", 5000, "parent attachment run");
      await bff.store.flush(bff.store.get(id)!);
      const parentBytes = await readFile(parentFile, "utf8");

      const child = await jsonBody(fork(bff, id));
      const childId = child.sessionId as string;
      assert.equal(child.cwd, sessionWorkdirRel(childId), "子は専用の作業フォルダを持つ");
      const childWorkdir = join(paths.root, sessionWorkdirRel(childId));
      const childUploads = join(paths.root, sessionUploadsRel(childId));
      assert.equal(await readFile(join(childWorkdir, "original.txt"), "utf8"), "分岐前");
      assert.equal(await readFile(join(childWorkdir, "nested", "inner.txt"), "utf8"), "内側");
      assert.equal(await readFile(join(childUploads, "photo.png"), "utf8"), "image");
      const childJsonl = await readFile(sessionJsonlPath(childId, paths.store), "utf8");
      const childAttachment = join(paths.root, sessionUploadsRel(childId), "photo.png");
      assert.equal(childJsonl.includes(childAttachment), true, "添付の絶対パスを子の置き場へ書き換える");
      assert.equal(childJsonl.includes(parentAttachment), false, "親の添付パスを残さない");

      // 子の送信は親の JSONL に現れない
      await sendText(bff, childId, "子の質問");
      await bff.store.flush(bff.store.get(childId)!);
      assert.equal(await readFile(parentFile, "utf8"), parentBytes, "子の追記が親へ混ざらない");
      const childEntries = await entriesOfFile(childId, paths.store);
      assert.equal(
        childEntries.some((entry) => JSON.stringify(entry).includes("子の質問")),
        true,
      );
      // 親の送信は子に現れない
      await sendText(bff, id, "親の続き");
      const childBytes = await readFile(sessionJsonlPath(childId, paths.store), "utf8");
      assert.equal(childBytes.includes("親の続き"), false);

      // 分岐後の変更は相手の作業フォルダと添付に見えない
      await writeFile(join(parentWorkdir, "original.txt"), "親で変更");
      await writeFile(join(parentWorkdir, "parent-only.txt"), "親だけ");
      await writeFile(join(childWorkdir, "child-only.txt"), "子だけ");
      assert.equal(await readFile(join(childWorkdir, "original.txt"), "utf8"), "分岐前");
      assert.equal(existsSync(join(childWorkdir, "parent-only.txt")), false);
      assert.equal(existsSync(join(parentWorkdir, "child-only.txt")), false);
      assert.equal(await readFile(join(parentWorkdir, "original.txt"), "utf8"), "親で変更");

      // 添付も各自の置き場から送れる
      for (const [sessionId, uploadsRel] of [
        [id, sessionUploadsRel(id)],
        [childId, sessionUploadsRel(childId)],
      ] as const) {
        const attachment = `${uploadsRel}/photo.png`;
        const posted = await bff.app.request(
          `/api/sessions/${sessionId}/messages`,
          jsonPost({ text: "添付を見て", attachments: [attachment] }),
        );
        assert.equal(posted.status, 202, `${sessionId} の作業フォルダの添付を送れる`);
        await waitFor(() => bff.store.statusOf(bff.store.get(sessionId)!) === "completed", 5000, "attachment run");
      }
    } finally {
      await bff.close();
    }
  });
});

test("agentId 省略は保存済みスナップショット、指定は現在の定義から作り直す", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const agent = (await jsonBody(bff.app.request("/api/agents", jsonPost({ name: "調査役", systemPrompt: "調査" }))))
        .agent;
      const created = await createSession(bff, { agentId: agent.id });
      const id = created.sessionId as string;
      await sendText(bff, id, "調査を頼む");
      // 定義を消しても、省略時は保存済みのスナップショットで分岐できる
      assert.equal((await bff.app.request(`/api/agents/${agent.id}`, { method: "DELETE" })).status, 200);
      const kept = await jsonBody(fork(bff, id));
      const keptMeta = await readMeta(kept.sessionId, paths.store);
      assert.equal(keptMeta.agentId, agent.id);
      assert.equal(keptMeta.agent.name, "調査役");
      assert.match(keptMeta.promptSnapshot.agent, /調査/);

      // 未知 (削除済み) の id 指定は 400、既存の id 指定は新しいスナップショットになる
      assert.equal((await fork(bff, id, { agentId: agent.id })).status, 400);
      const general = (await jsonBody(bff.app.request("/api/agents"))).builtinAgent;
      const switched = await jsonBody(fork(bff, id, { agentId: general.id }));
      const switchedMeta = await readMeta(switched.sessionId, paths.store);
      assert.equal(switchedMeta.agentId, general.id);
      assert.equal(switchedMeta.agent.name, general.name);
    } finally {
      await bff.close();
    }
  });
});

test("モデル / Effort は親の実効値で始まり、子の変更は親へ波及しない", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "モデルを決める会話");
      const settings = await bff.app.request(
        `/api/sessions/${id}/settings`,
        jsonPatch({ model: { provider: "stub", id: "stub-model" }, thinkingLevel: "high" }),
      );
      assert.equal(settings.status, 200);
      const parent = await jsonBody(settings);
      assert.equal(parent.model, "stub/stub-model");

      const child = await jsonBody(fork(bff, id));
      assert.equal(child.model, parent.model, "子の初期モデルは親の実効値");
      assert.equal(child.thinkingLevel, parent.thinkingLevel, "子の初期 Effort は親の実効値");

      // 子の変更は親へ波及しない
      const changed = await bff.app.request(
        `/api/sessions/${child.sessionId}/settings`,
        jsonPatch({ thinkingLevel: "low" }),
      );
      assert.equal(changed.status, 200);
      const parentAfter = await jsonBody(bff.app.request(`/api/sessions/${id}`));
      assert.equal(parentAfter.thinkingLevel, parent.thinkingLevel);
      assert.equal((await readMeta(id, paths.store)).thinkingLevel, parent.thinkingLevel);
    } finally {
      await bff.close();
    }
  });
});

test("親のモデルが利用できない子は既定へ落ち、model_change を追記して再読み込みで戻らない", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "使えなくなるモデル");
      assert.equal(
        (
          await bff.app.request(
            `/api/sessions/${id}/settings`,
            jsonPatch({ model: { provider: "stub", id: "stub-model" } }),
          )
        ).status,
        200,
      );
    } finally {
      await bff.close();
    }

    // 親の保存モデルを使えないランタイムで開き直す (復元と同じ規則で既定へ落ちる)
    const reopened = await openBff(paths, {
      pi: createStubPi({ availableModels: [STUB_PLAIN_MODEL], selectedModel: STUB_PLAIN_MODEL }),
    });
    try {
      const list = await jsonBody(reopened.bff.app.request("/api/sessions"));
      const parentId = list.sessions[0].sessionId as string;
      const child = await jsonBody(fork(reopened.bff, parentId));
      const entries = await entriesOfFile(child.sessionId, paths.store);
      const lastModel = [...entries].reverse().find((entry) => (entry as { type: string }).type === "model_change") as
        | { provider: string; modelId: string }
        | undefined;
      assert.ok(lastModel, "フォールバック後の実効モデルを記録する");
      assert.equal(lastModel.provider, "stub");
      assert.equal(lastModel.modelId, "stub-plain");
    } finally {
      await reopened.bff.close();
    }
  });
});

test("タイトルの試行は引き継ぎ、pending は子だけ interrupted に終端化する", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      // 試行なし: まだ 1 往復も完了していない会話は試行を持たない (子の最初の完了で 1 回だけ要約され得る)
      const fresh = await createSession(bff);
      const freshId = fresh.sessionId as string;
      await bff.app.request(`/api/sessions/${freshId}/title`, jsonPatch({ title: "継がれるタイトル" }));
      const withoutAttempt = await jsonBody(fork(bff, freshId));
      assert.equal(withoutAttempt.title, "継がれるタイトル");
      assert.equal((await readMeta(withoutAttempt.sessionId, paths.store)).titleAttempt, undefined);

      // 確定済み: そのまま複製する
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "タイトルを継ぐ会話");
      await bff.app.request(`/api/sessions/${id}/title`, jsonPatch({ title: "継がれるタイトル" }));
      await bff.store.flush(bff.store.get(id)!);
      const done: TitleAttempt = { runId: "run-done", at: 1, state: "done", trigger: "auto" };
      const record = bff.store.get(id)!;
      record.titleAttempt = done;
      record.meta = { ...record.meta, titleAttempt: done };
      const settled = await jsonBody(fork(bff, id));
      assert.equal(settled.title, "継がれるタイトル", "タイトルを引き継ぐ");
      assert.deepEqual((await readMeta(settled.sessionId, paths.store)).titleAttempt, done);

      // pending: 子だけ interrupted に終端化し、親の試行は変えない (子の最初の完了で要約し直さない)
      const pending: TitleAttempt = { runId: "run-pending", at: 2, state: "pending", trigger: "auto" };
      // 予約 (pending) のまま分岐する。fork は解決済みの record から境界と meta を読む
      record.titleAttempt = pending;
      record.meta = { ...record.meta, titleAttempt: pending };
      const pendingChild = await jsonBody(fork(bff, id));
      const childOfPending = (await readMeta(pendingChild.sessionId, paths.store)).titleAttempt;
      assert.equal(childOfPending.state, "skipped");
      assert.equal(childOfPending.skipReason, "interrupted");
      assert.equal(childOfPending.runId, "run-pending");
      assert.deepEqual(bff.store.get(id)!.meta.titleAttempt, pending, "親の試行は変えない");
    } finally {
      await bff.close();
    }
  });
});

test("workdirOwner が不正な meta は一覧に出ず、共有フォルダが無い復元は 409", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "作業フォルダを持つ会話");
      await bff.store.flush(bff.store.get(id)!);
      const meta = await readMeta(id, paths.store);
      await bff.close();

      // 10 hex 以外の owner は壊れた meta として一覧から除外する (自分の id へフォールバックしない)
      await writeFile(sessionMetaPath(id, paths.store), `${JSON.stringify({ ...meta, workdirOwner: "zzz" })}\n`);
      const broken = await openBff(paths);
      try {
        assert.deepEqual((await jsonBody(broken.bff.app.request("/api/sessions"))).sessions, []);
      } finally {
        await broken.bff.close();
      }

      // 構文上有効な owner でも、共有フォルダが無ければ空を作らず 409
      const ownerId = "ffffffffff";
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(ownerId))), false);
      await writeFile(
        sessionMetaPath(id, paths.store),
        `${JSON.stringify({ ...meta, workdirOwner: ownerId, uploadsOwner: ownerId })}\n`,
      );
      const missing = await openBff(paths);
      try {
        const response = await missing.bff.app.request(`/api/sessions/${id}`);
        assert.equal(response.status, 409);
        assert.equal(existsSync(join(paths.root, sessionWorkdirRel(ownerId))), false, "共有フォルダを勝手に作らない");
      } finally {
        await missing.bff.close();
      }
    } finally {
      await bff.close().catch(() => {});
    }
  });
});

test("分岐した会話は親と独立して別スペースへ引き継げる", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const spaceId = (await jsonBody(bff.app.request("/api/spaces", jsonPost({ name: "デモ" })))).space.id as string;
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "引き継ぎを試す会話");
      const child = await jsonBody(fork(bff, id));
      const childId = child.sessionId as string;
      const parentWorkdir = join(paths.root, sessionWorkdirRel(id));
      const childWorkdir = join(paths.root, sessionWorkdirRel(childId));
      await writeFile(join(parentWorkdir, "parent.txt"), "親");
      await writeFile(join(childWorkdir, "child.txt"), "子");

      // 子だけを別スペースへ運べ、親の作業フォルダは動かない
      const moved = await bff.app.request(`/api/sessions/${childId}/move`, jsonPost({ spaceId, memo: true }));
      assert.equal(moved.status, 200);
      const result = SessionMoveResponseSchema.parse(await moved.json());
      assert.equal(result.memo, true);
      const movedWorkdir = join(paths.root, sessionWorkdirRel(childId, spaceId));
      assert.equal(await readFile(join(movedWorkdir, "child.txt"), "utf8"), "子");
      assert.equal(existsSync(join(movedWorkdir, HANDOFF_FILE_NAME)), true, "子のフォルダへメモを書く");
      assert.equal(await readFile(join(parentWorkdir, "parent.txt"), "utf8"), "親");
      assert.equal(existsSync(join(parentWorkdir, HANDOFF_FILE_NAME)), false, "親のフォルダへ書かない");
      assert.equal(existsSync(childWorkdir), false, "移動元の子フォルダを残さない");

      // メモ OFF の交代は HANDOFF.md を作成・変更しない
      const general = (await jsonBody(bff.app.request("/api/agents"))).builtinAgent;
      const before = await readFile(join(movedWorkdir, HANDOFF_FILE_NAME), "utf8");
      const again = await bff.app.request(
        `/api/sessions/${childId}/move?spaceId=${spaceId}`,
        jsonPost({ spaceId, agentId: general.id }),
      );
      assert.equal(again.status, 200);
      assert.equal(await readFile(join(movedWorkdir, HANDOFF_FILE_NAME), "utf8"), before);
    } finally {
      await bff.close();
    }
  });
});

test("旧形式で作業フォルダ / 添付を共有する会話は共有の保護を続ける", async () => {
  await withPaths(async (paths) => {
    let parentId = "";
    let childId = "";
    const first = await openBff(paths);
    try {
      const created = await createSession(first.bff);
      parentId = created.sessionId as string;
      await sendText(first.bff, parentId, "旧共有の会話");
      const workdir = join(paths.root, sessionWorkdirRel(parentId));
      await writeFile(join(workdir, "keep.txt"), "残す");
      childId = (await jsonBody(fork(first.bff, parentId))).sessionId as string;
    } finally {
      await first.bff.close();
    }
    // 共有前に作られた子の meta (owner が親) を再現する
    const metaPath = sessionMetaPath(childId, paths.store);
    const childMeta = JSON.parse(await readFile(metaPath, "utf8")) as Record<string, unknown>;
    childMeta.workdirOwner = parentId;
    childMeta.uploadsOwner = parentId;
    await writeFile(metaPath, `${JSON.stringify(childMeta)}\n`);

    const reopened = await openBff(paths);
    try {
      const listed = await jsonBody(reopened.bff.app.request("/api/sessions"));
      for (const id of [parentId, childId]) {
        const summary = listed.sessions.find((item: { sessionId: string }) => item.sessionId === id);
        assert.equal(summary.canDeleteFiles, undefined, "共有中は選択肢を出さない");
      }
      const workdir = join(paths.root, sessionWorkdirRel(parentId));
      assert.equal(
        (await reopened.bff.app.request(`/api/sessions/${parentId}?deleteFiles=true`, { method: "DELETE" })).status,
        409,
      );
      assert.equal(existsSync(join(workdir, "keep.txt")), true);
      const spaceId = (await jsonBody(reopened.bff.app.request("/api/spaces", jsonPost({ name: "別スペース" })))).space
        .id as string;
      const moved = await reopened.bff.app.request(`/api/sessions/${childId}/move`, jsonPost({ spaceId }));
      assert.equal(moved.status, 409, "共有中は別スペースへ動かせない");
      assert.match(((await jsonBody(moved)) as { error: string }).error, /共有/);
    } finally {
      await reopened.bff.close();
    }
  });
});

test("親を削除しても子は開け、スペース削除は両方を消す", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "親を消す会話");
      const child = await jsonBody(fork(bff, id));
      const childId = child.sessionId as string;

      assert.equal((await bff.app.request(`/api/sessions/${id}`, { method: "DELETE" })).status, 200);
      const reopened = await jsonBody(bff.app.request(`/api/sessions/${childId}`));
      assert.equal(reopened.parentSessionId, id, "分岐元が消えても関係は残る");
      assert.ok(reopened.messages.length >= 2, "子はそのまま使える");
      // 親が消えても作業フォルダは残る
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(id))), true);

      // スペース削除は会話ストア・作業フォルダごと消す
      const spaceId = (await jsonBody(bff.app.request("/api/spaces", jsonPost({ name: "消すスペース" })))).space
        .id as string;
      const inSpace = await createSession(bff, { spaceId });
      const parentInSpace = inSpace.sessionId as string;
      await sendText(bff, parentInSpace, "スペースごと消す会話", spaceId);
      const childInSpace = await jsonBody(
        bff.app.request(`/api/sessions/${parentInSpace}/fork?spaceId=${spaceId}`, jsonPost({})),
      );
      assert.equal((await bff.app.request(`/api/spaces/${spaceId}`, { method: "DELETE" })).status, 200);
      for (const removed of [parentInSpace, childInSpace.sessionId]) {
        assert.equal(existsSync(join(paths.store, removed)), false, "存在中の会話ストアも消える");
      }
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(parentInSpace, spaceId))), false);
    } finally {
      await bff.close();
    }
  });
});

test("DELETE は既定で作業フォルダと添付を残し、deleteFiles=true で専用の作業フォルダと添付も消す", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const kept = (await createSession(bff)).sessionId as string;
      const removed = (await createSession(bff)).sessionId as string;
      for (const id of [kept, removed]) {
        await mkdir(join(paths.root, sessionWorkdirRel(id)), { recursive: true });
        await writeFile(join(paths.root, sessionWorkdirRel(id), "work.txt"), "作業ファイル");
        await mkdir(join(paths.root, sessionUploadsRel(id)), { recursive: true });
        await writeFile(join(paths.root, sessionUploadsRel(id), "photo.png"), "添付");
      }
      const listed = await jsonBody(bff.app.request("/api/sessions"));
      assert.equal(
        listed.sessions.find((item: { sessionId: string }) => item.sessionId === removed).canDeleteFiles,
        true,
      );

      assert.equal((await bff.app.request(`/api/sessions/${kept}`, { method: "DELETE" })).status, 200);
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(kept))), true, "既定では作業フォルダを残す");
      assert.equal(existsSync(join(paths.root, sessionUploadsRel(kept))), true, "既定では添付を残す");
      assert.equal(existsSync(join(paths.store, kept)), false);

      assert.equal(
        (await bff.app.request(`/api/sessions/${removed}?deleteFiles=true`, { method: "DELETE" })).status,
        200,
      );
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(removed))), false, "作業フォルダも消す");
      assert.equal(existsSync(join(paths.root, sessionUploadsRel(removed))), false, "添付も消す");
      assert.equal(existsSync(join(paths.store, removed)), false);
    } finally {
      await bff.close();
    }
  });
});

test("deleteFiles=true で、分岐した会話は独立して削除できる", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const parent = (await createSession(bff)).sessionId as string;
      await sendText(bff, parent, "分岐して削除する会話");
      const parentWorkdir = join(paths.root, sessionWorkdirRel(parent));
      const parentUploads = join(paths.root, sessionUploadsRel(parent));
      await mkdir(parentUploads, { recursive: true });
      await writeFile(join(parentWorkdir, "parent.txt"), "親");
      await writeFile(join(parentUploads, "photo.png"), "image");
      const firstChild = (await jsonBody(fork(bff, parent))).sessionId as string;
      const secondChild = (await jsonBody(fork(bff, parent))).sessionId as string;
      const childWorkdirs = [firstChild, secondChild].map((id) => join(paths.root, sessionWorkdirRel(id)));
      const childUploads = [firstChild, secondChild].map((id) => join(paths.root, sessionUploadsRel(id)));
      for (const [index, id] of [firstChild, secondChild].entries()) {
        await writeFile(join(childWorkdirs[index]!, "child.txt"), id);
        await mkdir(childUploads[index]!, { recursive: true });
        await writeFile(join(childUploads[index]!, "photo.png"), id);
      }
      const listed = await jsonBody(bff.app.request("/api/sessions"));
      for (const id of [parent, firstChild, secondChild]) {
        const summary = listed.sessions.find((item: { sessionId: string }) => item.sessionId === id);
        assert.equal(summary.canDeleteFiles, true, `${id} は自分のフォルダを消せる`);
      }
      assert.equal(
        (await bff.app.request(`/api/sessions/${parent}?deleteFiles=yes`, { method: "DELETE" })).status,
        400,
      );

      // 分岐先を消しても親と他の分岐先のフォルダ・添付は残る
      assert.equal(
        (await bff.app.request(`/api/sessions/${firstChild}?deleteFiles=true`, { method: "DELETE" })).status,
        200,
      );
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(firstChild))), false);
      assert.equal(existsSync(join(paths.root, sessionUploadsRel(firstChild))), false);
      assert.equal(await readFile(join(parentWorkdir, "parent.txt"), "utf8"), "親");
      assert.equal(await readFile(join(parentUploads, "photo.png"), "utf8"), "image");
      assert.equal(await readFile(join(childWorkdirs[1]!, "child.txt"), "utf8"), secondChild);
      assert.equal(await readFile(join(childUploads[1]!, "photo.png"), "utf8"), secondChild);

      // 親を消しても残った分岐先は開けて、自分のフォルダを消せる
      assert.equal(
        (await bff.app.request(`/api/sessions/${parent}?deleteFiles=true`, { method: "DELETE" })).status,
        200,
      );
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(parent))), false);
      assert.equal(existsSync(join(paths.root, sessionUploadsRel(parent))), false);
      const remaining = await jsonBody(bff.app.request(`/api/sessions/${secondChild}`));
      assert.equal(remaining.cwd, sessionWorkdirRel(secondChild));
      assert.equal(
        (await bff.app.request(`/api/sessions/${secondChild}?deleteFiles=true`, { method: "DELETE" })).status,
        200,
      );
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(secondChild))), false);
      assert.equal(existsSync(join(paths.root, sessionUploadsRel(secondChild))), false);
    } finally {
      await bff.close();
    }
  });
});

test("deleteFiles=true は公開サービスが起動中・稼働中の会話の削除を 409 にする", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    const originalRuntimeStatus = bff.serve.runtimeStatus.bind(bff.serve);
    const originalStarting = bff.serve.startingSessionIds.bind(bff.serve);
    try {
      const id = (await createSession(bff)).sessionId as string;
      const workdir = join(paths.root, sessionWorkdirRel(id));
      await mkdir(workdir, { recursive: true });
      bff.serve.startingSessionIds = () => [id];
      const starting = await bff.app.request(`/api/sessions/${id}?deleteFiles=true`, { method: "DELETE" });
      assert.equal(starting.status, 409);
      assert.match(((await jsonBody(starting)) as { error: string }).error, /起動しています/);
      assert.equal((await bff.app.request(`/api/sessions/${id}`)).status, 200);
      assert.equal(existsSync(workdir), true);
      bff.serve.startingSessionIds = originalStarting;

      bff.serve.runtimeStatus = async () => ({
        reachable: true,
        owner: { sessionId: id, title: "公開中の会話", spaceId: "default" },
        generation: null,
        command: null,
      });

      assert.equal((await bff.app.request(`/api/sessions/${id}?deleteFiles=true`, { method: "DELETE" })).status, 409);
      assert.equal((await bff.app.request(`/api/sessions/${id}`)).status, 200);
      assert.equal(existsSync(workdir), true);

      bff.serve.runtimeStatus = originalRuntimeStatus;
      assert.equal((await bff.app.request(`/api/sessions/${id}?deleteFiles=true`, { method: "DELETE" })).status, 200);
      assert.equal(existsSync(workdir), false);
    } finally {
      bff.serve.startingSessionIds = originalStarting;
      bff.serve.runtimeStatus = originalRuntimeStatus;
      await bff.close();
    }
  });
});

test("deleteFiles=true はサンドボックス未設定・古い機能では 503 にして会話とフォルダを残す", async () => {
  const cases: { label: string; capabilitySandbox: SandboxCapabilityClient | null }[] = [
    { label: "未設定", capabilitySandbox: null },
    { label: "古い", capabilitySandbox: { getCapabilities: async () => [] } },
  ];
  for (const entry of cases) {
    await withPaths(async (paths) => {
      const { bff } = await openBff(paths, { capabilitySandbox: entry.capabilitySandbox });
      try {
        const id = (await createSession(bff)).sessionId as string;
        const workdir = join(paths.root, sessionWorkdirRel(id));
        await mkdir(workdir, { recursive: true });
        await writeFile(join(workdir, "work.txt"), "作業ファイル");
        const response = await bff.app.request(`/api/sessions/${id}?deleteFiles=true`, { method: "DELETE" });
        assert.equal(response.status, 503, entry.label);
        assert.match(((await jsonBody(response)) as { error: string }).error, /サンドボックス/, entry.label);
        assert.equal((await bff.app.request(`/api/sessions/${id}`)).status, 200, entry.label);
        assert.equal(existsSync(join(workdir, "work.txt")), true, entry.label);
      } finally {
        await bff.close();
      }
    });
  }
});

test("deleteFiles=true は削除できる作業フォルダがない会話を 409 にする", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths, { sessionStoreDir: null });
    try {
      const id = (await createSession(bff)).sessionId as string;
      const response = await bff.app.request(`/api/sessions/${id}?deleteFiles=true`, { method: "DELETE" });
      assert.equal(response.status, 409);
      assert.match(((await jsonBody(response)) as { error: string }).error, /削除できる作業フォルダ/);
      assert.equal((await bff.app.request(`/api/sessions/${id}`)).status, 200);
    } finally {
      await bff.close();
    }
  });
});

test("作業フォルダの削除途中で失敗したら会話とフォルダを残し、再起動後の再試行で消せる", async () => {
  await withPaths(async (paths) => {
    const custom = createFsSandbox(paths.root);
    const originalDelete = custom.workspace.deleteDirectory;
    let failed = false;
    custom.workspace.deleteDirectory = async (path) => {
      if (!failed) {
        failed = true;
        throw new SandboxRequestError("削除に失敗しました", 500);
      }
      await originalDelete(path);
    };
    let id = "";
    const first = await openBff(paths, { workspace: custom.workspace });
    try {
      id = (await createSession(first.bff)).sessionId as string;
      await sendText(first.bff, id, "失敗してから消す会話");
      await mkdir(join(paths.root, sessionWorkdirRel(id)), { recursive: true });
      await writeFile(join(paths.root, sessionWorkdirRel(id), "work.txt"), "残す");
      await mkdir(join(paths.root, sessionUploadsRel(id)), { recursive: true });
      await writeFile(join(paths.root, sessionUploadsRel(id), "photo.png"), "添付");
      await first.bff.store.flush(first.bff.store.get(id)!);

      const failedResponse = await first.bff.app.request(`/api/sessions/${id}?deleteFiles=true`, {
        method: "DELETE",
      });
      assert.equal(failedResponse.status, 500);
      assert.match(((await jsonBody(failedResponse)) as { error: string }).error, /削除に失敗しました/);
      assert.equal((await first.bff.app.request(`/api/sessions/${id}`)).status, 200);
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(id), "work.txt")), true);
      assert.equal(existsSync(join(paths.root, sessionUploadsRel(id), "photo.png")), true);
    } finally {
      await first.bff.close();
    }

    const second = await openBff(paths);
    try {
      const listed = await jsonBody(second.bff.app.request("/api/sessions"));
      const summary = listed.sessions.find((item: { sessionId: string }) => item.sessionId === id);
      assert.equal(summary?.canDeleteFiles, true, "再起動後も未ロードの会話として残る");
      const retried = await second.bff.app.request(`/api/sessions/${id}?deleteFiles=true`, { method: "DELETE" });
      assert.equal(retried.status, 200);
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(id))), false);
      assert.equal(existsSync(join(paths.root, sessionUploadsRel(id))), false);
      assert.equal(existsSync(join(paths.store, id)), false);
    } finally {
      await second.bff.close();
    }
  });
});

test("実行中の会話の削除に失敗しても、中断した実行の終了を記録する", async () => {
  await withPaths(async (paths) => {
    const { workspace } = createFsSandbox(paths.root);
    workspace.deleteDirectory = async () => {
      throw new SandboxRequestError("削除に失敗しました", 500);
    };
    const { bff } = await openBff(paths, { workspace, pi: createStubPi({ chunkDelayMs: 400 }) });
    try {
      const id = (await createSession(bff)).sessionId as string;
      const record = bff.store.get(id)!;
      bff.store.postMessage(record, "削除で中断される実行");
      await assert.rejects(bff.store.deleteSession(id, { deleteFiles: true }), /削除に失敗しました/);
      await waitFor(() => record.run?.endedAt !== undefined, 5000, "run ended");

      const [row] = bff.appDb.loadRunMetrics(id);
      assert.equal(row.endedAt, record.run?.endedAt);
      assert.equal(row.outcome, record.run?.status);
    } finally {
      await bff.close();
    }
  });
});

test("未ロードの会話も deleteFiles=true で作業フォルダと添付を消せる", async () => {
  await withPaths(async (paths) => {
    let id = "";
    const first = await openBff(paths);
    try {
      id = (await createSession(first.bff)).sessionId as string;
      await mkdir(join(paths.root, sessionWorkdirRel(id)), { recursive: true });
      await writeFile(join(paths.root, sessionWorkdirRel(id), "work.txt"), "作業ファイル");
      await mkdir(join(paths.root, sessionUploadsRel(id)), { recursive: true });
      await writeFile(join(paths.root, sessionUploadsRel(id), "photo.png"), "添付");
      await first.bff.store.flush(first.bff.store.get(id)!);
    } finally {
      await first.bff.close();
    }

    const second = await openBff(paths);
    try {
      assert.equal(second.bff.store.get(id), undefined, "未ロードの descriptor だけの状態");
      const response = await second.bff.app.request(`/api/sessions/${id}?deleteFiles=true`, { method: "DELETE" });
      assert.equal(response.status, 200);
      assert.equal(existsSync(join(paths.root, sessionWorkdirRel(id))), false);
      assert.equal(existsSync(join(paths.root, sessionUploadsRel(id))), false);
      assert.equal(existsSync(join(paths.store, id)), false);
    } finally {
      await second.bff.close();
    }
  });
});

test("分岐の途中で親を削除しても半端な子を残さない", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "競合させる会話");
      const record = bff.store.get(id)!;
      // 分岐と親の削除を重ねる (分岐は途中で 404 になり得る)
      const forking = bff.store.fork(record).catch((error: unknown) => error);
      const deleting = bff.store.deleteSession(id);
      const [forked] = await Promise.all([forking, deleting]);
      if (forked instanceof Error) {
        assert.match(forked.message, /Session not found|分岐先の会話/);
      }
      // どちらに転んでも、残った会話は store と descriptor が揃っている
      const ids = (await readdir(paths.store)).filter((name) => /^[0-9a-f]{10}$/.test(name));
      assert.deepEqual(
        ids.sort(),
        bff.store
          .list()
          .map((item) => item.sessionId)
          .sort(),
      );
      for (const sessionId of ids) {
        assert.equal(existsSync(join(paths.store, sessionId, "meta.json")), true);
        assert.equal(existsSync(join(paths.store, sessionId, "session.jsonl")), true);
      }
      assert.deepEqual(
        (await readdir(paths.store)).filter((name) => name.startsWith(".fork-")),
        [],
        "temp を残さない",
      );
      const allowedWorkdirs = new Set([id, ...ids]);
      for (const name of await readdir(join(paths.root, ".u7agent", "sessions"))) {
        assert.ok(allowedWorkdirs.has(name), `半端な作業フォルダを残さない: ${name}`);
      }
    } finally {
      await bff.close();
    }
  });
});

test("子の load に失敗したら子を回収し、親はそのまま開ける", async () => {
  await withPaths(async (paths) => {
    const stubOptions: StubPiOptions = {};
    const pi = createStubPi(stubOptions);
    const { bff } = await openBff(paths, { pi });
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "子の復元に失敗させる会話");
      await bff.store.flush(bff.store.get(id)!);
      // 子の SDK セッション作成だけを失敗させる
      stubOptions.createSessionRejects = 1;
      const response = await fork(bff, id);
      assert.notEqual(response.status, 201);
      const ids = (await readdir(paths.store)).filter((name) => /^[0-9a-f]{10}$/.test(name));
      assert.deepEqual(ids, [id], "store だけの子を残さない");
      assert.deepEqual(
        bff.store.list().map((item) => item.sessionId),
        [id],
      );
      assert.deepEqual(await readdir(join(paths.root, ".u7agent", "sessions")), [id], "複製したフォルダを回収する");
      // 親は変わらず開けて、分岐し直せる
      const parent = await jsonBody(bff.app.request(`/api/sessions/${id}`));
      assert.equal(parent.messages.length >= 2, true);
      const retried = await fork(bff, id);
      assert.equal(retried.status, 201);
    } finally {
      await bff.close();
    }
  });
});

test("予約中 (pending) のタイトル試行は最新の保存状態から複製し、子だけ interrupted にする", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    try {
      const created = await createSession(bff);
      const id = created.sessionId as string;
      await sendText(bff, id, "タイトル競合の元になる会話");
      await bff.store.flush(bff.store.get(id)!);

      // 要約の生成を gate で止め、予約 (pending) のまま分岐する。persist は parent.meta を別オブジェクトへ
      // 差し替えるため、保存列を待たずに複製すると子が「未試行」になり、子で二重に要約し直す
      let release: () => void = () => {};
      const gate = new Promise<void>((resolveTick) => {
        release = resolveTick;
      });
      let generateCalls = 0;
      bff.store.titleSummary = {
        settings: () => ({
          enabled: true,
          model: { provider: "stub", id: "stub-model" },
          definition: "要約の定義",
          generation: 1,
        }),
        generate: async () => {
          generateCalls += 1;
          await gate;
          return { ok: true as const, title: "要約タイトル" };
        },
      } as never;
      const summarizing = bff.store.manualSummarizeTitle(bff.store.get(id)!);
      const record = bff.store.get(id)!;
      assert.equal(record.titleAttempt?.state, "pending", "前提: 予約が立っている");
      await bff.store.flush(record);

      const child = await bff.store.fork(record);
      const childMeta = await readMeta(child.id, paths.store);
      assert.equal(childMeta.titleAttempt.state, "skipped", "子だけ終端化する");
      assert.equal(childMeta.titleAttempt.skipReason, "interrupted");
      assert.equal(record.titleAttempt?.state, "pending", "親の予約は変えない");

      // 子の最初の完了では要約し直さない (generate は親の 1 回だけ)
      bff.store.postMessage(bff.store.get(child.id)!, "子の最初の続き");
      await waitFor(() => bff.store.statusOf(bff.store.get(child.id)!) === "completed", 5000, "child run");
      await bff.store.flush(bff.store.get(child.id)!);
      release();
      await summarizing;
      assert.equal(generateCalls, 1, "子で要約を二重に実行しない");
    } finally {
      await bff.close();
    }
  });
});

test("未ロードの親の作業フォルダが無ければ、復元の mkdir より前に 409 で断る", async () => {
  await withPaths(async (paths) => {
    const { bff } = await openBff(paths);
    let id = "";
    let workdir = "";
    try {
      const created = await createSession(bff);
      id = created.sessionId as string;
      await sendText(bff, id, "フォルダを消す会話");
      workdir = bff.store.get(id)!.workdir;
      await bff.store.flush(bff.store.get(id)!);
    } finally {
      await bff.close();
    }
    const absolute = join(paths.root, workdir);
    await rm(absolute, { recursive: true, force: true });

    // 開かずに分岐すると、復元 (load) の ensureWorkdir が空の scratch を作って 201 にしてしまう
    const reopened = await openBff(paths);
    try {
      const response = await fork(reopened.bff, id);
      assert.equal(response.status, 409, "未ロードの親でもフォルダ欠落は 409");
      assert.match(((await jsonBody(response)) as { error: string }).error, /^分岐元の作業フォルダが見つかりません/);
      assert.equal(existsSync(absolute), false, "空のスクラッチを作らない");
      const list = await jsonBody(reopened.bff.app.request("/api/sessions"));
      assert.deepEqual(
        list.sessions.map((item: { sessionId: string }) => item.sessionId),
        [id],
        "半端な子を残さない",
      );
    } finally {
      await reopened.bff.close();
    }
  });
});

test("分岐した子は親の通信モードを引き継ぎ、以後の変更は互いに影響しない", async () => {
  const previous = process.env.PI_SANDBOX_NETWORK_POLICY;
  process.env.PI_SANDBOX_NETWORK_POLICY = "ask";
  try {
    await withPaths(async (paths) => {
      const { bff } = await openBff(paths);
      const change = (id: string, networkApproval: string) =>
        bff.app.request(`/api/sessions/${id}/network-approval`, jsonPatch({ networkApproval }));
      const approvalOf = async (id: string) =>
        (await jsonBody(bff.app.request(`/api/sessions/${id}`))).networkAccess.approval;
      try {
        const { sessionId: id } = await createSession(bff, { networkApproval: "auto" });
        await sendText(bff, id, "質問");
        const child = (await (await fork(bff, id)).json()) as { sessionId: string };
        assert.equal(await approvalOf(child.sessionId), "auto");

        assert.equal((await change(id, "always")).status, 400);
        assert.equal((await change(id, "ask")).status, 200);
        assert.equal(await approvalOf(id), "ask");
        assert.equal(await approvalOf(child.sessionId), "auto");
      } finally {
        await bff.close();
      }
    });
  } finally {
    if (previous === undefined) delete process.env.PI_SANDBOX_NETWORK_POLICY;
    else process.env.PI_SANDBOX_NETWORK_POLICY = previous;
  }
});

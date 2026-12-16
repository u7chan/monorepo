// 会話データの全削除 (BFF)。会話ストアは実ファイル、サンドボックスは記録するスタブで、消す範囲・消さない範囲・
// 排他・前提の 503 / 409・途中失敗からの再試行を API の入口から検証する。

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBffApp } from "../src/app";
import { SESSION_DIR_REL, SPACES_DIR_REL, UPLOADS_DIR_REL, spaceDirRel } from "../src/app-paths";
import { SandboxRequestError } from "../src/sandbox/client";
import type { SandboxWorkspaceClient } from "../src/sandbox/client";
import type { SessionPayload, Space } from "../src/schema";
import { jsonBody } from "./http-helpers";
import { asPiBff, createStubPi, waitFor } from "./stub-pi";
import { createServeSandboxStub, publicListener, setPublicListener } from "./serve-stub";

const SAME_ORIGIN = { Origin: "http://localhost" };

const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});

const reset = (body: unknown): RequestInit => json(body, SAME_ORIGIN);

interface DeleteCall {
  path: string;
  noFollowParents: boolean | undefined;
}

function recordingWorkspace() {
  const deleted: DeleteCall[] = [];
  const failures: Error[] = [];
  const listings = new Map<string, string[]>();
  let gate: Promise<void> | undefined;
  const workspace: SandboxWorkspaceClient = {
    previewFile: async () => ({ text: "" }),
    statFile: async (path: string) => ({ path }),
    listFiles: async (path) => {
      // `.u7agent` 配下は登録した一覧だけを返し、無ければ存在しない。通常のディレクトリ (プロジェクト) は空で存在する
      const names = listings.get(path) ?? (path.startsWith(".u7agent") ? undefined : []);
      if (!names) throw new SandboxRequestError("not found", 404);
      return { path, entries: names.map((name) => ({ name, type: "dir" as const })), truncated: false };
    },
    getGitInfo: async () => ({ branch: null }),
    listSkills: async () => ({ skills: [] }),
    createDir: async (path) => ({ path }),
    renameEntry: async (path, name) => ({ path, name }),
    deleteFile: async () => {},
    deleteDirectory: async (path, options) => {
      deleted.push({ path, noFollowParents: options?.noFollowParents });
      if (gate) await gate;
      const failure = failures.shift();
      if (failure) throw failure;
    },
    uploadFile: async ({ dir, name }) => ({ path: `${dir}/${name}`, name, renamed: false, size: 1 }),
    rawFile: async () => ({ status: 200, contentType: "image/png", body: null }),
    downloadEntry: async () => ({
      contentType: "application/octet-stream",
      contentDisposition: "attachment",
      body: null,
    }),
    checkDownload: async () => ({ kind: "file", name: "a.txt", bytes: 0, entries: 0, skipped: [] }),
    findFiles: async () => ({ path: ".", matches: [], truncated: false }),
  };
  return {
    workspace,
    deleted,
    failures,
    listings,
    hold(): () => void {
      let release: () => void = () => {};
      gate = new Promise<void>((resolve) => {
        release = () => {
          gate = undefined;
          resolve();
        };
      });
      return release;
    },
  };
}

async function setup(t: test.TestContext, options: { capabilities?: string[]; chunkDelayMs?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "u7agent-reset-"));
  const sandbox = recordingWorkspace();
  const serveSandbox = createServeSandboxStub();
  const pi = createStubPi({ chunkDelayMs: options.chunkDelayMs ?? 10 });
  const bff = await createBffApp({
    cwd: "/tmp/reset-workspace",
    sessionStoreDir: dir,
    workspace: sandbox.workspace,
    capabilitySandbox: { getCapabilities: async () => options.capabilities ?? ["no-follow-parents-v1"] },
    pi: asPiBff(pi),
    serveSandbox: serveSandbox.sandbox,
    serveProbe: async () => publicListener(serveSandbox.state) !== null,
  });
  t.after(async () => {
    await bff.close();
    await rm(dir, { recursive: true, force: true });
  });
  const request = (path: string, init?: RequestInit) => bff.app.request(path, init);
  return {
    dir,
    bff,
    request,
    serveSandbox,
    ...sandbox,
    space: async (name: string): Promise<Space> => {
      const res = await request("/api/spaces", json({ name }));
      assert.equal(res.status, 201);
      return (await jsonBody(res)).space;
    },
    session: async (spaceId = "default"): Promise<SessionPayload> => {
      const res = await request("/api/sessions", json({ spaceId }));
      assert.equal(res.status, 201);
      return jsonBody(res);
    },
    project: async (cwd: string) => {
      const res = await request("/api/projects", json({ cwd }));
      assert.equal(res.status, 201);
      return jsonBody(res);
    },
    variable: async (sessionId: string, name: string, spaceId = "default") => {
      const res = await request(
        `/api/secrets?spaceId=${spaceId}`,
        json({ sessionId, kind: "variable", name, value: `value-${name}` }),
      );
      assert.equal(res.status, 200);
    },
    listed: async (spaceId: string): Promise<string[]> => {
      const res = await request(`/api/sessions?spaceId=${spaceId}`);
      return ((await jsonBody(res)).sessions as SessionPayload[]).map((item) => item.sessionId);
    },
  };
}

test("check は範囲ごとの件数を返し、会話が 0 件でも残存物があれば削除できるとする", async (t) => {
  const f = await setup(t);
  const a = await f.space("デモ A");
  const s1 = await f.session();
  await f.session(a.id);
  await f.project("proj-a");
  await f.variable(s1.sessionId, "TOKEN_NAME");

  const all = await jsonBody(f.request("/api/conversations/reset/check?scope=all"));
  assert.equal(all.sessions, 2);
  assert.equal(all.projects, 1);
  assert.equal(all.spaces, 1);
  assert.ok(all.variables >= 1);
  assert.equal(all.deletable, true);

  const onlyA = await jsonBody(f.request(`/api/conversations/reset/check?scope=space&spaceId=${a.id}`));
  assert.equal(onlyA.sessions, 1);
  assert.equal(onlyA.projects, 0, "プロジェクトは既定スペースだけに属する");

  // 紐づく会話の無い作業フォルダだけが残っている状態
  await f.request("/api/conversations/reset", reset({ scope: "all" }));
  f.listings.set(SESSION_DIR_REL, ["dddddddddd"]);
  const leftover = await jsonBody(f.request("/api/conversations/reset/check?scope=all"));
  assert.equal(leftover.sessions, 0);
  assert.equal(leftover.orphans, true);
  assert.equal(leftover.deletable, true);
});

test("すべて削除は会話・プロジェクト登録・変数を消し、スペースは枠だけ残して .u7agent の配下だけをサンドボックスへ消させる", async (t) => {
  const f = await setup(t);
  const a = await f.space("デモ A");
  const s1 = await f.session();
  await f.session(a.id);
  await f.project("proj-a");
  await f.variable(s1.sessionId, "TOKEN_NAME");

  const res = await f.request("/api/conversations/reset", reset({ scope: "all" }));
  assert.equal(res.status, 200);
  const body = await jsonBody(res);
  assert.equal(body.complete, true);
  assert.deepEqual(body.failed, []);
  assert.equal(body.deleted.sessions, 2);
  assert.equal(body.deleted.projects, 1);
  assert.ok(body.deleted.variables >= 1);
  assert.equal(body.deleted.spaces, 0, "既定の動作ではスペースの枠を残す");

  assert.deepEqual(await f.listed("default"), []);
  assert.deepEqual(await f.listed(a.id), []);
  assert.deepEqual((await jsonBody(f.request("/api/projects"))).projects, []);
  assert.deepEqual(
    (await jsonBody(f.request("/api/spaces"))).spaces.map((space: Space) => space.id),
    ["default", a.id],
  );

  const paths = f.deleted.map((call) => call.path).sort();
  assert.deepEqual(
    paths,
    [SESSION_DIR_REL, UPLOADS_DIR_REL, `${spaceDirRel(a.id)}/sessions`, `${spaceDirRel(a.id)}/uploads`].sort(),
  );
  assert.ok(
    f.deleted.every((call) => call.noFollowParents === true),
    "親の symlink を辿らない指定を必ず付ける",
  );
  assert.equal(
    f.deleted.some((call) => call.path.includes("proj-a")),
    false,
    "プロジェクトの実ディレクトリは消さない",
  );
});

test("スペースも削除すると、スペースの置き場ごと消して行も消す", async (t) => {
  const f = await setup(t);
  const a = await f.space("デモ A");
  await f.session(a.id);

  const res = await f.request("/api/conversations/reset", reset({ scope: "all", deleteSpaces: true }));
  const body = await jsonBody(res);
  assert.equal(body.complete, true);
  assert.equal(body.deleted.spaces, 1);
  assert.deepEqual(
    f.deleted.map((call) => call.path).sort(),
    [SESSION_DIR_REL, SPACES_DIR_REL, UPLOADS_DIR_REL].sort(),
    "行の無い孤児スペースも回収するため、置き場ごと 1 回で消す",
  );
  assert.deepEqual(
    (await jsonBody(f.request("/api/spaces"))).spaces.map((space: Space) => space.id),
    ["default"],
  );
});

test("行の無い孤児スペースは、スペースの行を残す削除でも sessions / uploads を消し、見積りでも残骸にする", async (t) => {
  const f = await setup(t);
  const a = await f.space("デモ A");
  const orphan = "space-0123456789abcdef";
  f.listings.set(SPACES_DIR_REL, [a.id, orphan, "not-a-space", "default"]);

  const keep = await jsonBody(f.request("/api/conversations/reset/check?scope=all"));
  assert.equal(keep.orphans, false, "中身の無い孤児スペースは、行を残す削除では回収するものが無い");
  const drop = await jsonBody(f.request("/api/conversations/reset/check?scope=all&deleteSpaces=true"));
  assert.equal(drop.orphans, true, "スペースごと消すなら、行の無いディレクトリも残骸");

  const res = await f.request("/api/conversations/reset", reset({ scope: "all" }));
  assert.equal((await jsonBody(res)).complete, true);
  assert.deepEqual(
    f.deleted.map((call) => call.path).sort(),
    [
      SESSION_DIR_REL,
      UPLOADS_DIR_REL,
      `${spaceDirRel(a.id)}/sessions`,
      `${spaceDirRel(a.id)}/uploads`,
      `${spaceDirRel(orphan)}/sessions`,
      `${spaceDirRel(orphan)}/uploads`,
    ].sort(),
    "ID の形をしていない名前と既定は範囲に入れない",
  );
});

test("スペースの置き場を一覧できないときは complete:false にして、孤児スペースの取りこぼしを知らせる", async (t) => {
  const f = await setup(t);
  await f.space("デモ A");
  const listFiles = f.workspace.listFiles;
  f.workspace.listFiles = async (path) => {
    if (path === SPACES_DIR_REL) throw new SandboxRequestError("boom", 500);
    return listFiles(path);
  };
  const body = await jsonBody(await f.request("/api/conversations/reset", reset({ scope: "all" })));
  assert.equal(body.complete, false);
  assert.deepEqual(
    body.failed.map((item: { target: string }) => item.target),
    ["作業フォルダ・添付"],
  );
});

test("解除済みのプロジェクトの環境変数も、全削除と既定スペースの削除で消し、追加スペースの分は範囲で分ける", async (t) => {
  const f = await setup(t);
  const a = await f.space("デモ A");
  const stale = await f.project("stale-proj");
  const secret = await f.request(
    "/api/secrets",
    json({ projectId: stale.project.id, kind: "variable", name: "STALE", value: "x" }),
  );
  assert.equal(secret.status, 200);
  assert.equal((await f.request(`/api/projects/${stale.project.id}`, { method: "DELETE" })).status, 200);
  const inA = await f.session(a.id);
  await f.variable(inA.sessionId, "IN_A", a.id);
  const count = (selector: Parameters<typeof f.bff.appDb.countConversationCwdRows>[0]) =>
    f.bff.appDb.countConversationCwdRows(selector).variables;
  assert.equal(count({ kind: "outsideSpaces" }), 1, "登録を外しても環境変数は残る");

  const check = await jsonBody(f.request("/api/conversations/reset/check?scope=space&spaceId=default"));
  assert.equal(check.variables, 1, "見積りも、登録の有無に依らず数える");
  assert.equal(
    (await jsonBody(await f.request("/api/conversations/reset", reset({ scope: "space", spaceId: "default" })))).deleted
      .variables,
    1,
  );
  assert.equal(count({ kind: "outsideSpaces" }), 0);
  assert.equal(
    count({ kind: "withinSpace", spaceId: a.id }),
    1,
    "既定スペースの削除は追加スペースの環境変数に触れない",
  );

  const all = await jsonBody(await f.request("/api/conversations/reset", reset({ scope: "all" })));
  assert.equal(all.deleted.variables, 1);
  assert.equal(count({ kind: "all" }), 0);
});

test("結果不明で publishing のまま残った共有コンテンツの行は、全削除を止めない", async (t) => {
  const f = await setup(t);
  const s1 = await f.session();
  f.bff.appDb.sharedContents.insertSharedContent({
    id: "stuck-1",
    sessionId: s1.sessionId,
    name: "stuck",
    sourcePath: "",
    provider: "cloudflare",
    providerAccount: "acct",
    remoteId: "script",
    publicUrl: null,
    status: "publishing",
    createdAt: 1,
    updatedAt: 1,
    publishedAt: null,
    stoppedAt: null,
    lastError: "公開状態を確認できませんでした",
  });
  const res = await f.request("/api/conversations/reset", reset({ scope: "all" }));
  assert.equal(res.status, 200);
  assert.equal((await jsonBody(res)).complete, true);
  assert.equal(
    f.bff.appDb.sharedContents.listSharedContents().length,
    1,
    "共有コンテンツの行は消さない (公開物の停止・削除は対象外)",
  );
});

test("スペース単位の削除は他スペースの会話と、既定側のプロジェクトを残す", async (t) => {
  const f = await setup(t);
  const a = await f.space("デモ A");
  const b = await f.space("デモ B");
  const keepDefault = await f.session();
  await f.session(a.id);
  const keepB = await f.session(b.id);
  await f.project("proj-a");

  const res = await f.request("/api/conversations/reset", reset({ scope: "space", spaceId: a.id }));
  const body = await jsonBody(res);
  assert.equal(body.complete, true);
  assert.equal(body.deleted.sessions, 1);
  assert.equal(body.deleted.projects, 0);

  assert.deepEqual(await f.listed(a.id), []);
  assert.deepEqual(await f.listed("default"), [keepDefault.sessionId]);
  assert.deepEqual(await f.listed(b.id), [keepB.sessionId]);
  assert.equal((await jsonBody(f.request("/api/projects"))).projects.length, 1);
  assert.deepEqual(
    f.deleted.map((call) => call.path).sort(),
    [`${spaceDirRel(a.id)}/sessions`, `${spaceDirRel(a.id)}/uploads`].sort(),
  );
});

test("既定スペースの削除はプロジェクトの登録も外すが、追加スペースには触れない", async (t) => {
  const f = await setup(t);
  const a = await f.space("デモ A");
  await f.session();
  const keep = await f.session(a.id);
  await f.project("proj-a");

  const res = await f.request("/api/conversations/reset", reset({ scope: "space", spaceId: "default" }));
  const body = await jsonBody(res);
  assert.equal(body.deleted.sessions, 1);
  assert.equal(body.deleted.projects, 1);
  assert.deepEqual(await f.listed(a.id), [keep.sessionId]);
  assert.deepEqual(f.deleted.map((call) => call.path).sort(), [SESSION_DIR_REL, UPLOADS_DIR_REL].sort());
});

test("不正な組み合わせは 400、未知のスペースは 404 で、何も消さない", async (t) => {
  const f = await setup(t);
  const session = await f.session();
  for (const body of [
    { scope: "all", spaceId: "default" },
    { scope: "space" },
    { scope: "space", spaceId: "default", deleteSpaces: true },
  ]) {
    const res = await f.request("/api/conversations/reset", reset(body));
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  const unknown = await f.request(
    "/api/conversations/reset",
    reset({ scope: "space", spaceId: "space-0123456789abcdef" }),
  );
  assert.equal(unknown.status, 404);
  assert.deepEqual(await f.listed("default"), [session.sessionId]);
  assert.deepEqual(f.deleted, []);
});

test("同一オリジンでない全削除は 403 にする", async (t) => {
  const f = await setup(t);
  const session = await f.session();
  const res = await f.request(
    "/api/conversations/reset",
    json({ scope: "all" }, { Origin: "https://evil.example.test" }),
  );
  assert.equal(res.status, 403);
  assert.deepEqual(await f.listed("default"), [session.sessionId]);
});

test("実行中は他の会話データ操作と、会話・スペースの変更を 409 busy にし、終われば戻る", async (t) => {
  const f = await setup(t);
  const session = await f.session();
  const release = f.hold();
  const running = f.request("/api/conversations/reset", reset({ scope: "all" }));
  await waitFor(() => f.deleted.length > 0);

  for (const [path, init] of [
    ["/api/sessions", json({ spaceId: "default" })],
    ["/api/spaces", json({ name: "新規" })],
    ["/api/conversations/reset", reset({ scope: "all" })],
  ] as const) {
    const res = await f.request(path, init);
    assert.equal(res.status, 409, path);
    assert.equal((await jsonBody(res)).code, "busy", path);
  }
  const check = await f.request("/api/conversations/export/check?scope=all");
  assert.equal(check.status, 409, "全削除の実行中はエクスポートの見積りも断る");
  const exporting = await f.request("/api/conversations/export?scope=all");
  assert.equal(exporting.status, 409);
  // 読み取りは止めない
  assert.equal((await f.request("/api/sessions")).status, 200);

  release();
  const done = await running;
  assert.equal(done.status, 200);
  assert.deepEqual(await f.listed("default"), []);
  const created = await f.request("/api/sessions", json({ spaceId: "default" }));
  assert.equal(created.status, 201, "終われば作成できる");
  void session;
});

test("サンドボックスが no-follow-parents を持たないときは 503 not_stored で、会話を 1 件も消さない", async (t) => {
  const f = await setup(t, { capabilities: [] });
  const session = await f.session();
  const res = await f.request("/api/conversations/reset", reset({ scope: "all" }));
  assert.equal(res.status, 503);
  assert.equal((await jsonBody(res)).state, "not_stored");
  assert.deepEqual(await f.listed("default"), [session.sessionId]);
  assert.deepEqual(f.deleted, []);
  // 失敗した要求は排他を残さない
  assert.equal((await f.request("/api/sessions", json({ spaceId: "default" }))).status, 201);
});

test("公開中のサービスがあれば 409 serve_running で止め、何も消さない", async (t) => {
  const f = await setup(t);
  const session = await f.session();
  // 記録を介さない起動 (生の bash での起動) でも、公開中として扱う
  setPublicListener(f.serveSandbox.state, { pid: 9999, startedAt: 1, inodes: [777], ancestors: [9999] });
  const res = await f.request("/api/conversations/reset", reset({ scope: "all" }));
  assert.equal(res.status, 409);
  assert.equal((await jsonBody(res)).code, "serve_running");
  assert.deepEqual(await f.listed("default"), [session.sessionId]);
  assert.deepEqual(f.deleted, []);
});

test("フォルダの削除に失敗したら complete:false で残りを知らせ、スペースの行は残し、再実行で回収できる", async (t) => {
  const f = await setup(t);
  const a = await f.space("デモ A");
  await f.session(a.id);
  f.failures.push(new SandboxRequestError("boom", 500));

  const first = await f.request("/api/conversations/reset", reset({ scope: "all", deleteSpaces: true }));
  assert.equal(first.status, 200);
  const failed = await jsonBody(first);
  assert.equal(failed.complete, false);
  assert.ok(failed.failed.length > 0);
  assert.equal(JSON.stringify(failed).includes("boom"), false, "内部のエラー文言は載せない");
  assert.equal(failed.deleted.spaces, 0, "サンドボックスの削除が済むまでスペースの行は消さない");
  assert.ok((await jsonBody(f.request("/api/spaces"))).spaces.some((space: Space) => space.id === a.id));
  assert.deepEqual(await f.listed(a.id), [], "会話は消えている");

  // 会話が 0 件でも、残ったフォルダの回収のために再実行できる
  const retry = await f.request("/api/conversations/reset", reset({ scope: "all", deleteSpaces: true }));
  const retried = await jsonBody(retry);
  assert.equal(retried.complete, true);
  assert.equal(retried.deleted.spaces, 1);
});

test("対象が無い 404 は成功として扱う", async (t) => {
  const f = await setup(t);
  await f.session();
  f.failures.push(new SandboxRequestError("not found", 404));
  const res = await f.request("/api/conversations/reset", reset({ scope: "all" }));
  assert.equal((await jsonBody(res)).complete, true);
});

test("実行中の会話も中断して消す", async (t) => {
  const f = await setup(t, { chunkDelayMs: 200 });
  const session = await f.session();
  const post = await f.request(`/api/sessions/${session.sessionId}/messages`, json({ text: "長い応答をください" }));
  assert.ok(post.status === 200 || post.status === 202, `status ${post.status}`);
  await waitFor(() => f.bff.store.list("default").some((item) => item.status === "running"), 3000, "run started");
  const check = await jsonBody(f.request("/api/conversations/reset/check?scope=all"));
  assert.equal(check.running, 1);

  const res = await f.request("/api/conversations/reset", reset({ scope: "all" }));
  assert.equal((await jsonBody(res)).complete, true);
  assert.deepEqual(await f.listed("default"), []);
});

test("ストア直下の履歴の残骸と分岐の一時フォルダだけを消し、DB・試行・端末 ID は残す", async (t) => {
  const f = await setup(t);
  await f.session();
  await mkdir(join(f.dir, "bbbbbbbbbb"), { recursive: true });
  await writeFile(join(f.dir, "bbbbbbbbbb", "meta.json"), "{ broken");
  await mkdir(join(f.dir, ".fork-0123abcd"), { recursive: true });
  await mkdir(join(f.dir, "trials"), { recursive: true });
  await mkdir(join(f.dir, "shared-thumbnails"), { recursive: true });
  await writeFile(join(f.dir, "device-id"), "device");

  const check = await jsonBody(f.request("/api/conversations/reset/check?scope=all"));
  assert.equal(check.orphans, true);
  const res = await f.request("/api/conversations/reset", reset({ scope: "all" }));
  assert.equal((await jsonBody(res)).complete, true);

  assert.equal(existsSync(join(f.dir, "bbbbbbbbbb")), false);
  assert.equal(existsSync(join(f.dir, ".fork-0123abcd")), false);
  assert.equal(existsSync(join(f.dir, "trials")), true);
  assert.equal(existsSync(join(f.dir, "shared-thumbnails")), true);
  assert.equal(existsSync(join(f.dir, "device-id")), true);
  assert.equal(existsSync(join(f.dir, "u7agent.db")), true);
});

test("全削除のブロック状態は、HTTP の入口を通らない呼び出し (ツールなど) も 409 busy にする", async (t) => {
  const f = await setup(t);
  await f.session();
  const release = f.bff.store.beginReset();
  try {
    await assert.rejects(
      f.bff.store.create(),
      (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === "busy",
    );
    assert.throws(
      () => f.bff.store.beginReset(),
      (error: { statusCode?: number }) => error.statusCode === 409,
      "二重に開始できない",
    );
  } finally {
    release();
  }
  assert.equal((await f.bff.store.create()).id.length, 10, "解除すれば作成できる");
});

test("受け付け済みの操作 (作成・移動・アップロードなど) が終わるまで、消し始めない", async (t) => {
  const f = await setup(t);
  await f.session();
  let finish: () => void = () => {};
  const inflight = f.bff.store.track(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const running = f.request("/api/conversations/reset", reset({ scope: "all" }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(f.deleted, [], "進行中の操作があるあいだはサンドボックスへ削除を送らない");
  assert.equal((await jsonBody(f.request("/api/sessions"))).sessions.length, 1, "会話もまだ消えていない");

  finish();
  await inflight;
  const done = await running;
  assert.equal(done.status, 200);
  assert.deepEqual(await f.listed("default"), []);
});

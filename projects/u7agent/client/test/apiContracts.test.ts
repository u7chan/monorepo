import assert from "node:assert/strict";
import test from "node:test";
import type { HistoryPage } from "../src/types";

globalThis.location ??= { origin: "http://localhost" } as Location;
const { ApiError, isNotStoredError } = await import("../src/api/http");
const { createSpaceApi } = await import("../src/api/sessions");
const { deleteSpace, renameSpace } = await import("../src/api/spaces");
const { getGitInfo, statFile, uploadWorkspaceFile } = await import("../src/api/files");
const {
  applyBackupRestore,
  backupExportUrl,
  cancelOAuthLogin,
  getBackupExportCheck,
  planBackupRestore,
  resetDefinitions,
  checkCloudflareConnection,
  contentTrialStartFailure,
  deleteVoiceInputKey,
  deleteWebSearchApiKey,
  getTitleSummarySettings,
  getVoiceInputSettings,
  getWebSearchSettings,
  postVoiceInputSession,
  postVoiceInputTest,
  putVoiceInputKey,
  probeCustomProvider,
  putWebSearchApiKey,
  putWebSearchProvider,
  putWebSearchSettings,
  putTitleSummarySettings,
  postTitleSummaryTest,
  postWebSearchTest,
  updateArchiveSettings,
  resetArchiveSettings,
  logoutOAuthProvider,
  selectOAuthLoginMethod,
  startContentTrial,
  startOAuthLogin,
  submitOAuthLoginCode,
} = await import("../src/api/settings");
const {
  getSharedContentExclusions,
  updateSharedContentExclusions,
  resetSharedContentExclusions,
  getSharedContentPreview,
  renameSharedContent,
} = await import("../src/api/shared");
const {
  getRuntimeDebugServeStatus,
  getRuntimeServeStatus,
  getServeTunnel,
  startRuntimeServe,
  startServeTunnel,
  stopRuntimeDebugServe,
  stopRuntimeServe,
  stopServeTunnel,
} = await import("../src/api/runtime");
const { browserVoiceInputPlatform } = await import("../src/lib/voiceInput/browser");
const { getSessionHistory, updateSessionTitle, postMessage, summarizeSessionTitle } = createSpaceApi("default");

const page: HistoryPage = {
  sessionId: "session-a",
  items: [],
  prevCursor: null,
  hasMore: false,
  nextCursor: null,
  activeContextStartId: null,
  messageCount: 0,
  summarizedMessageCount: 0,
};

test("ランタイムのサービスAPIは会話IDなしで取得し、停止と起動には確認した世代を送る", async (t) => {
  const requests: Request[] = [];
  const result = { reachable: false, owner: null, generation: null, command: null };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json(result);
  });
  assert.deepEqual(await getRuntimeServeStatus(), result);
  assert.deepEqual(await stopRuntimeServe({ generation: "gen-a" }), result);
  assert.deepEqual(await startRuntimeServe({ sessionId: "session-a", generation: "gen-a" }), result);
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname, new URL(request.url).search]),
    [
      ["GET", "/api/serve/runtime/status", ""],
      ["POST", "/api/serve/runtime/stop", ""],
      ["POST", "/api/serve/runtime/start", ""],
    ],
  );
  assert.deepEqual(await requests[1].json(), { generation: "gen-a" });
  assert.deepEqual(await requests[2].json(), { sessionId: "session-a", generation: "gen-a" });
});

test("一時共有のAPIは状態の取得・開始・停止の 3 本で、開始には確認した世代と期限を送る", async (t) => {
  const requests: Request[] = [];
  const idle = { available: true, unavailableReason: null, state: "idle", provider: "cloudflare-quick" };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json({ ...idle, active: null, lastEnded: null });
  });
  assert.equal((await getServeTunnel()).state, "idle");
  await startServeTunnel({ generation: "gen-a", ttlMinutes: 60 });
  await stopServeTunnel();
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname, new URL(request.url).search]),
    [
      ["GET", "/api/serve/tunnel", ""],
      ["POST", "/api/serve/tunnel/start", ""],
      ["POST", "/api/serve/tunnel/stop", ""],
    ],
  );
  assert.deepEqual(await requests[1].json(), { generation: "gen-a", ttlMinutes: 60 });
});

test("一時共有の開始が 409 / 502 で断られたら、サーバーの固定文言と HTTP status を保つ", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "サービスの状態が変わりました。最新の状態で確認し直してください" }, { status: 409 }),
  );
  await assert.rejects(startServeTunnel({ generation: "old", ttlMinutes: 15 }), {
    message: "サービスの状態が変わりました。最新の状態で確認し直してください",
    status: 409,
  });
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { error: "共有の作成が時間内に完了しませんでした。時間を置いてから再試行してください" },
      { status: 502 },
    ),
  );
  await assert.rejects(startServeTunnel({ generation: "gen-a", ttlMinutes: 180 }), {
    message: "共有の作成が時間内に完了しませんでした。時間を置いてから再試行してください",
    status: 502,
  });
});

test("デバッグ用サービスのAPIは公開枠とは別のパスを使い、停止にはポートを送る", async (t) => {
  const requests: Request[] = [];
  const list = { servers: [] };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json(list);
  });
  assert.deepEqual(await getRuntimeDebugServeStatus(), list);
  assert.deepEqual(await stopRuntimeDebugServe({ port: 18000 }), list);
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["GET", "/api/serve/debug/status"],
      ["POST", "/api/serve/debug/stop"],
    ],
  );
  assert.deepEqual(await requests[1].json(), { port: 18000 });
});

test("全体停止の409は理由とHTTP statusを保つ", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "サービスの状態が変わりました" }, { status: 409 }),
  );
  await assert.rejects(stopRuntimeServe({ generation: "old" }), {
    message: "サービスの状態が変わりました",
    status: 409,
  });
});

test("変更系の503は not_stored だけを、保存されていない失敗として区別する", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "DB に接続できません", state: "not_stored" }, { status: 503 }),
  );
  const failure = await putWebSearchSettings(true).then(
    () => null,
    (reason: unknown) => reason,
  );
  assert.ok(failure instanceof ApiError);
  assert.equal(failure.state, "not_stored");
  assert.equal(isNotStoredError(failure), true);
  // state を持たない 503 と、ApiError でない失敗は区別しない
  assert.equal(isNotStoredError(new ApiError("DB に接続できません", 503)), false);
  assert.equal(isNotStoredError(Object.assign(new Error("DB に接続できません"), { status: 503 })), false);
});

test("試行の開始拒否は応答の code だけで空き不足を見分ける", () => {
  // 空き不足は行も課金も作らない拒否で、`storage`（課金済みの保存失敗）とは別の分類
  assert.equal(
    contentTrialStartFailure(new ApiError("空きが足りません", 503, { code: "disk_shortage" })),
    "disk_shortage",
  );
  // 409（種別ごとの同時実行）と 400 系、code を持たない 503 は汎用の失敗のまま
  assert.equal(contentTrialStartFailure(new ApiError("実行中です", 409)), "other");
  assert.equal(contentTrialStartFailure(new ApiError("不正です", 400)), "other");
  assert.equal(contentTrialStartFailure(new ApiError("DB に接続できません", 503)), "other");
  assert.equal(contentTrialStartFailure(new TypeError("fetch failed")), "other");
});

test("開始拒否の応答の code は ApiError に載り、空き不足として分類できる", async (t) => {
  // server は空き不足のときだけ 503 に機械可読な code を添える（文言は変わりうるので読まない）
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { error: "保存先のディスクの空きが足りないため、試行を開始できませんでした", code: "disk_shortage" },
      {
        status: 503,
      },
    ),
  );
  const failure = await startContentTrial({
    kind: "image",
    model: "openrouter/openai/gpt-image-2",
    prompt: "a cat",
  }).then(
    () => null,
    (reason: unknown) => reason,
  );
  assert.ok(failure instanceof ApiError);
  assert.equal(failure.status, 503);
  assert.equal(failure.code, "disk_shortage");
  assert.equal(contentTrialStartFailure(failure), "disk_shortage");
  assert.equal(isNotStoredError(failure), false, "開始拒否は設定の保存失敗ではない");
});

test("生ログは文字列化せず、原本のバイトをそのまま返す", async (t) => {
  // BOM と不正 UTF-8 を含む壊れた JSONL (調査資料の再現)。text() 経由だと BOM が消え FF が置換される
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x22, 0xff, 0x22, 0x7d, 0x0a]);
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const request = new Request(input);
    assert.equal(request.method, "GET");
    assert.equal(new URL(request.url).pathname, "/api/sessions/session-a/raw");
    assert.equal(new URL(request.url).search, "?spaceId=default");
    return new Response(bytes);
  });
  const blob = await createSpaceApi("default").getSessionRawLog("session-a");
  assert.equal(blob.size, bytes.length);
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
});

test("生ログの失敗はサーバーの理由と HTTP status を保つ", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "この会話の記録は保存されていないため、生ログは取れません。" }, { status: 404 }),
  );
  await assert.rejects(createSpaceApi("default").getSessionRawLog("missing"), {
    message: "この会話の記録は保存されていないため、生ログは取れません。",
    status: 404,
  });
});

test("履歴 API は初回にカーソルを送らず、取得したページを返す", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const request = new Request(input);
    assert.equal(request.method, "GET");
    assert.equal(new URL(request.url).pathname, "/api/sessions/session-a/history");
    assert.equal(new URL(request.url).search, "?spaceId=default");
    return Response.json(page);
  });
  assert.deepEqual(await getSessionHistory("session-a"), page);
  assert.equal(fetch.mock.callCount(), 1);
});

test("履歴 API は before / limit を符号化し、null のカーソルは省略する", async (t) => {
  const queries: URLSearchParams[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    queries.push(new URL(new Request(input).url).searchParams);
    return Response.json(page);
  });
  await getSessionHistory("session-a", { before: "entry/?& 日本語", limit: 50 });
  assert.equal(queries[0].get("before"), "entry/?& 日本語");
  assert.equal(queries[0].get("limit"), "50");
  await getSessionHistory("session-a", { before: null, limit: 0 });
  assert.equal(queries[1].has("before"), false);
  assert.equal(queries[1].get("limit"), "0");
});

test("履歴 API の失敗はサーバーの理由と HTTP status を保つ", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "履歴がありません" }, { status: 404 }));
  await assert.rejects(getSessionHistory("missing"), { message: "履歴がありません", status: 404 });
});

test("スペース削除は id をパスに置く unscoped の DELETE を送り、失敗の理由と status を保つ", async (t) => {
  const requests: Request[] = [];
  let answer = () => Response.json({ ok: true });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return answer();
  });
  assert.deepEqual(await deleteSpace("space-1111111111111111"), { ok: true });
  const url = new URL(requests[0].url);
  assert.equal(requests[0].method, "DELETE");
  assert.equal(url.pathname, "/api/spaces/space-1111111111111111");
  // 削除対象はパスの id そのものなので、文脈の spaceId を付けない (listSpaces / createSpace と同じ経路)
  assert.equal(url.search, "");

  // 公開中の 409 はサーバーの文言をそのまま保ち、画面が案内として出せるようにする
  const message = "公開中のサービスがあります。設定 → ランタイムから停止してから削除してください";
  answer = () => Response.json({ error: message }, { status: 409 });
  await assert.rejects(deleteSpace("space-1111111111111111"), { message, status: 409 });
});

test("スペースの改名は id をパスに置いた unscoped の PATCH で名前を送り、失敗の理由と status を保つ", async (t) => {
  const requests: Request[] = [];
  let answer = () => Response.json({ space: { id: "space-1111111111111111", name: "改名後", createdAt: 1 } });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return answer();
  });
  assert.deepEqual(await renameSpace("space-1111111111111111", "改名後"), {
    space: { id: "space-1111111111111111", name: "改名後", createdAt: 1 },
  });
  const url = new URL(requests[0].url);
  assert.equal(requests[0].method, "PATCH");
  assert.equal(url.pathname, "/api/spaces/space-1111111111111111");
  // 改名の対象はパスの id なので、文脈の spaceId を付けない (削除と同じ経路)
  assert.equal(url.search, "");
  assert.deepEqual(await requests[0].json(), { name: "改名後" });

  // サーバーの検証の文言をそのまま保ち、画面が理由として出せるようにする
  answer = () => Response.json({ error: "Invalid request body" }, { status: 400 });
  await assert.rejects(renameSpace("space-1111111111111111", "あ".repeat(81)), {
    message: "Invalid request body",
    status: 400,
  });
});

test("アーカイブ設定は PUT で保存し、DELETE で既定へ戻して応答を返す", async (t) => {
  const requests: Request[] = [];
  const settings = { excludeNames: ["dist"], overridden: true };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json(settings);
  });
  assert.deepEqual(await updateArchiveSettings(["dist"]), settings);
  assert.deepEqual(await resetArchiveSettings(), settings);
  assert.deepEqual(
    requests.map((request) => request.method),
    ["PUT", "DELETE"],
  );
  for (const request of requests) assert.equal(new URL(request.url).pathname, "/api/settings/archive");
  assert.deepEqual(await requests[0].json(), { excludeNames: ["dist"] });
});

// ダウンロードの除外とは別のパス・別の行であることを、パス名と本文で固定する
test("共有の除外名は専用のパスで GET / PUT / DELETE する", async (t) => {
  const requests: Request[] = [];
  const settings = {
    excludeNames: ["AGENTS.md"],
    defaultExcludeNames: ["AGENTS.md"],
    overridden: true,
    maxNames: 100,
    maxNameLength: 200,
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json(settings);
  });
  assert.deepEqual(await getSharedContentExclusions(), settings);
  assert.deepEqual(await updateSharedContentExclusions(["AGENTS.md"]), settings);
  assert.deepEqual(await resetSharedContentExclusions(), settings);
  assert.deepEqual(
    requests.map((request) => request.method),
    ["GET", "PUT", "DELETE"],
  );
  for (const request of requests) {
    assert.equal(new URL(request.url).pathname, "/api/settings/shared-content-exclusions");
  }
  assert.deepEqual(await requests[1].json(), { excludeNames: ["AGENTS.md"] });
  // アーカイブの設定とは別のパス (同じ画面の「ダウンロードの除外」を書き換えない)
  assert.notEqual(new URL(requests[0].url).pathname, "/api/settings/archive");
});

test("セッション名は PATCH で送り、サーバーが確定した名前を返す", async (t) => {
  const result = { sessionId: "session-a", title: "サーバーの名前" };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.method, "PATCH");
    assert.equal(new URL(request.url).pathname, "/api/sessions/session-a/title");
    assert.deepEqual(await request.json(), { title: "送信した名前" });
    return Response.json(result);
  });
  assert.deepEqual(await updateSessionTitle("session-a", "送信した名前"), result);
});

test("ピン留め API は選択スペースを付けて pinned を PATCH する", async (t) => {
  const api = createSpaceApi("space-a");
  const result = { sessionId: "session-a", pinned: true };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(request.method, "PATCH");
    assert.equal(url.pathname, "/api/sessions/session-a/pin");
    assert.equal(url.searchParams.get("spaceId"), "space-a");
    assert.deepEqual(await request.json(), { pinned: true });
    return Response.json(result);
  });
  assert.deepEqual(await api.updateSessionPinned("session-a", true), result);
});

test("引き継ぎ API は要求元のスペースを query に、移動先とエージェントとメモを body に送る", async (t) => {
  // 移動先のスペースで作った API から呼ぶと query が移動先になり、sessionSpaceGuard が 404 にする。
  // 要求元 (space-a) の API で呼び、移動先 (space-b) は body だけで渡す。
  const api = createSpaceApi("space-a");
  const result = { sessionId: "session-a", title: "サーバーの名前", spaceId: "space-b", memo: true };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(request.method, "POST");
    assert.equal(url.pathname, "/api/sessions/session-a/move");
    assert.equal(url.searchParams.get("spaceId"), "space-a");
    assert.deepEqual(await request.json(), { spaceId: "space-b", agentId: "research", memo: true });
    return Response.json(result);
  });
  assert.deepEqual(
    await api.handoffSession("session-a", { spaceId: "space-b", agentId: "research", memo: true }),
    result,
  );
});

test("履歴のクリアは要求元のスペースを query に、確認時点の履歴世代を body に送る", async (t) => {
  const api = createSpaceApi("space-a");
  const result = {
    sessionId: "session-a",
    title: "無題のセッション",
    historyGeneration: "9f8e7d6c",
    changed: true,
    cleanupPending: false,
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(request.method, "POST");
    assert.equal(url.pathname, "/api/sessions/session-a/history/clear");
    assert.equal(url.searchParams.get("spaceId"), "space-a");
    assert.deepEqual(await request.json(), { historyGeneration: "a1b2c3d4" });
    return Response.json(result);
  });
  assert.deepEqual(await api.clearSessionHistory("session-a", { historyGeneration: "a1b2c3d4" }), result);
});

test("履歴のクリアの失敗 (古い履歴世代) はサーバーの理由と HTTP status を保つ", async (t) => {
  const api = createSpaceApi("space-a");
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { error: "会話履歴が別の操作で変わりました。開き直してから、もう一度お試しください" },
      { status: 409 },
    ),
  );
  await assert.rejects(api.clearSessionHistory("session-a", { historyGeneration: "a1b2c3d4" }), {
    message: "会話履歴が別の操作で変わりました。開き直してから、もう一度お試しください",
    status: 409,
  });
});

test("引き継ぎ API の失敗はサーバーの理由と HTTP status を保つ", async (t) => {
  const api = createSpaceApi("space-a");
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "実行中・キュー中・設定変更中のセッションは引き継げません" }, { status: 409 }),
  );
  await assert.rejects(api.handoffSession("session-a", { spaceId: "space-b", memo: false }), {
    message: "実行中・キュー中・設定変更中のセッションは引き継げません",
    status: 409,
  });
});

test("git 情報は root 相対の path を符号化し、repo の外の null もそのまま返す", async (t) => {
  const queries: URLSearchParams[] = [];
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(new Request(input).url);
    paths.push(url.pathname);
    queries.push(url.searchParams);
    return Response.json({ branch: url.searchParams.get("path") === "work/app" ? "feature/x" : null });
  });
  assert.deepEqual(await getGitInfo("work/app"), { branch: "feature/x" });
  assert.deepEqual(await getGitInfo(), { branch: null });
  assert.deepEqual(paths, ["/api/files/git", "/api/files/git"]);
  assert.equal(queries[0].get("path"), "work/app");
  assert.equal(queries[1].get("path"), ".", "path 省略時は root");
});

test("ファイル画面のアップロードは保存先と名前を query、本文を raw で送る", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json({ path: "docs/notes.txt", name: "notes.txt", renamed: false, size: 5 }, { status: 201 });
  });
  const uploaded = await uploadWorkspaceFile("docs", new File(["hello"], "notes.txt"));
  assert.deepEqual(uploaded, { path: "docs/notes.txt", name: "notes.txt", renamed: false, size: 5 });
  const url = new URL(requests[0].url);
  assert.equal(requests[0].method, "POST");
  assert.equal(url.pathname, "/api/files/upload");
  assert.equal(url.searchParams.get("path"), "docs");
  assert.equal(url.searchParams.get("name"), "notes.txt");
  assert.equal(await requests[0].text(), "hello");
});

test("存在確認は root 相対の path を送り、不存在と拒否の status・文言を保つ", async (t) => {
  const requests: Request[] = [];
  let answer: () => Response = () => Response.json({ path: "work/app/a.txt" });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return answer();
  });
  assert.deepEqual(await statFile("work/app/a.txt"), { path: "work/app/a.txt" });
  const url = new URL(requests[0].url);
  assert.equal(url.pathname, "/api/files/stat");
  assert.equal(url.searchParams.get("path"), "work/app/a.txt");
  // 不存在 (404) と拒否 (400) は、実在の判定を呼び出し側が分けられるように status ごと保つ
  const failures: [number, string][] = [
    [404, "Path not found: /workspace/work/app/gone.txt"],
    [400, "Not a regular file: /workspace/work/app/src"],
    [503, "サンドボックスが設定されていません (PI_SANDBOX_URL / PI_SANDBOX_TOKEN)"],
  ];
  for (const [status, message] of failures) {
    answer = () => Response.json({ error: message }, { status });
    await assert.rejects(statFile("work/app/a.txt"), { message, status });
  }
});

test("共有のプレビューは sessionId と directory を query で送り、補助なので失敗は理由と status を保つ", async (t) => {
  const requests: Request[] = [];
  const preview = {
    sourcePath: "projects/app/dist",
    entries: 2,
    bytes: 10,
    files: [{ name: "index.html", size: 10 }],
    truncated: false,
    links: [],
    linksTruncated: false,
    oversizeFiles: [],
    oversizeTruncated: false,
    hasIndexHtml: true,
    skipped: [],
    excludeNames: [],
    commonExcludeNames: [],
    extraExcludeNames: [],
    limited: false,
    problems: [],
  };
  let answer: () => Response = () => Response.json(preview);
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return answer();
  });
  const input = { sessionId: "session-a", directory: "dist", extraExcludeNames: ["notes.md"] };
  assert.deepEqual(await getSharedContentPreview(input), preview);
  const url = new URL(requests[0].url);
  // 追加除外は query の長さを超え得るので、本文で送る
  assert.equal(requests[0].method, "POST");
  assert.equal(url.pathname, "/api/shared-contents/preview");
  assert.equal(url.search, "");
  assert.deepEqual(await requests[0].json(), input);

  answer = () => Response.json({ error: "公開するディレクトリではありません" }, { status: 409 });
  await assert.rejects(getSharedContentPreview({ sessionId: "session-a", directory: "dist" }), {
    message: "公開するディレクトリではありません",
    status: 409,
  });
});

test("共有物の名前の変更は PATCH で id と名前だけを送り、失敗は理由と status を保つ", async (t) => {
  const requests: Request[] = [];
  let answer: () => Response = () =>
    Response.json({
      id: "abc123",
      sessionId: "session-a",
      name: "新しい名前",
      sourcePath: "projects/app/dist",
      sourceKind: "directory",
      provider: "cloudflare",
      status: "published",
      publicUrl: "https://u7s-abc123.demo.workers.dev/",
      createdAt: 1,
      updatedAt: 1,
      publishedAt: 1,
      stoppedAt: null,
      lastError: null,
      thumbnail: null,
      extraExcludeNames: [],
    });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return answer();
  });
  const renamed = await renameSharedContent("abc123", "新しい名前");
  assert.equal(renamed.name, "新しい名前");
  const request = requests[0];
  assert.equal(request.method, "PATCH");
  assert.equal(new URL(request.url).pathname, "/api/shared-contents/abc123");
  assert.deepEqual(await request.json(), { name: "新しい名前" });

  answer = () => Response.json({ error: "表示名を入力してください", state: "not_stored" }, { status: 400 });
  await assert.rejects(renameSharedContent("abc123", ""), {
    message: "表示名を入力してください",
    status: 400,
  });
});

test("Web 検索の設定は GET / PUT / DELETE の往復で、キーは provider のパスへ送る", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return Response.json({
      enabled: true,
      provider: "tavily",
      providers: [],
      disabledMessage: "無効です",
      state: "applied",
    });
  });
  assert.equal((await getWebSearchSettings()).enabled, true);
  assert.equal((await putWebSearchSettings(false)).state, "applied");
  assert.equal((await putWebSearchProvider("tavily")).state, "applied");
  assert.equal((await putWebSearchApiKey("tavily", "tvly-secret")).state, "applied");
  assert.equal((await deleteWebSearchApiKey("tavily")).state, "applied");
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["GET", "/api/settings/web-search"],
      ["PUT", "/api/settings/web-search"],
      ["PUT", "/api/settings/web-search/provider"],
      ["PUT", "/api/settings/web-search/providers/tavily/key"],
      ["DELETE", "/api/settings/web-search/providers/tavily/key"],
    ],
  );
  assert.deepEqual(await requests[1].json(), { enabled: false });
  assert.deepEqual(await requests[2].json(), { provider: "tavily" });
  assert.deepEqual(await requests[3].json(), { apiKey: "tvly-secret" });
});

test("音声入力の設定は GET / PUT / DELETE と疎通確認を同じ画面のパスへ送る", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    if (new URL(request.url).pathname.endsWith("/test")) {
      return Response.json({ ok: false, code: "insufficient_credit", message: "残高が不足しています" });
    }
    return Response.json({
      configured: true,
      keyStored: true,
      keyAvailable: true,
      keyEvaluated: true,
      keyErrorMessage: null,
      model: "gpt-live-transcribe",
      runtimeAvailable: true,
      state: "applied",
    });
  });
  assert.equal((await getVoiceInputSettings()).model, "gpt-live-transcribe");
  assert.equal((await putVoiceInputKey("sk-voice-dummy-key")).state, "applied");
  assert.equal((await deleteVoiceInputKey()).state, "applied");
  const tested = await postVoiceInputTest();
  assert.equal(tested.ok, false);
  if (!tested.ok) assert.equal(tested.code, "insufficient_credit");
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["GET", "/api/settings/voice-input"],
      ["PUT", "/api/settings/voice-input/key"],
      ["DELETE", "/api/settings/voice-input/key"],
      ["POST", "/api/settings/voice-input/test"],
    ],
  );
  assert.deepEqual(await requests[1].json(), { apiKey: "sk-voice-dummy-key" });
});

test("音声入力のセッションは SDP を raw で送り、失敗の code を残高不足の分類まで通す", async (t) => {
  const requests: Request[] = [];
  const offer = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
  const answerSdp = "v=0\r\no=- 3 4 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\n";
  let reply: () => Response = () => new Response(answerSdp, { headers: { "Content-Type": "application/sdp" } });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return reply();
  });

  assert.deepEqual(await browserVoiceInputPlatform.request(offer, new AbortController().signal), {
    ok: true,
    sdp: answerSdp,
  });
  const request = requests[0];
  assert.ok(request);
  assert.equal(request.method, "POST");
  assert.equal(new URL(request.url).pathname, "/api/voice-input/session");
  // hc は JSON 本文を前提にするので、raw の SDP と Content-Type を落とさないことを固定する (BFF は 415 で拒否する)
  assert.equal(request.headers.get("content-type"), "application/sdp");
  assert.equal(await request.text(), offer);

  reply = () =>
    Response.json(
      { error: "OpenAI の残高が不足しています。Platform の利用状況を確認してください", code: "insufficient_credit" },
      { status: 502 },
    );
  await assert.rejects(postVoiceInputSession(offer, new AbortController().signal), {
    name: "ApiError",
    message: "OpenAI の残高が不足しています。Platform の利用状況を確認してください",
    status: 502,
    code: "insufficient_credit",
  });
  // 応答の code は browser の request を素通りし、session.ts が insufficient-credit へ分類する
  // (その分岐は client/test/voiceInputSession.test.ts が見る)
  assert.deepEqual(await browserVoiceInputPlatform.request(offer, new AbortController().signal), {
    ok: false,
    code: "insufficient_credit",
    message: "OpenAI の残高が不足しています。Platform の利用状況を確認してください",
  });
});

test("会話タイトルの設定は GET / PUT の往復で、Effort を含めてまとめて送る", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return Response.json({
      enabled: true,
      model: "stub/stub-model",
      thinkingLevel: "high",
      effectiveThinkingLevel: "high",
      definition: "定義",
      defaultDefinition: "既定",
      models: [],
      modelAvailable: true,
    });
  });
  assert.equal((await getTitleSummarySettings()).enabled, true);
  assert.equal(
    (
      await putTitleSummarySettings({
        enabled: true,
        model: "stub/stub-model",
        thinkingLevel: "high",
        definition: "定義",
      })
    ).model,
    "stub/stub-model",
  );
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["GET", "/api/settings/session-title"],
      ["PUT", "/api/settings/session-title"],
    ],
  );
  assert.deepEqual(await requests[1].json(), {
    enabled: true,
    model: "stub/stub-model",
    thinkingLevel: "high",
    definition: "定義",
  });
});

test("送信は定型プロンプトを結合する前の本文を titleSource として送る", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return Response.json({ sessionId: "session-a", status: "running", queued: false, queueDepth: 0, sendId: "s1" });
  });
  await postMessage("session-a", "固定文\n\n依頼本文", [], "依頼本文");
  await postMessage("session-a", "固定文だけ", []);
  await postMessage("session-a", "完成版", [], undefined, "send-9");
  assert.deepEqual(await requests[0]!.json(), {
    text: "固定文\n\n依頼本文",
    attachments: [],
    titleSource: "依頼本文",
  });
  // titleSource を渡さない従来形式は、送信本文だけを送る (旧クライアントと同じ本文)
  assert.deepEqual(await requests[1]!.json(), { text: "固定文だけ", attachments: [] });
  assert.deepEqual(await requests[2]!.json(), { text: "完成版", attachments: [], replaceSendId: "send-9" });
});

test("OAuth サインインは provider のパスへ開始 / 送信 / 中断 / サインアウトを送る", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return Response.json({
      runtimeAvailable: true,
      allowedModels: null,
      defaultModel: null,
      ignoredEnvironmentVariables: [],
      providers: [],
    });
  });
  await startOAuthLogin("openai");
  await submitOAuthLoginCode("openai", "http://127.0.0.1:1455/auth/callback?code=x");
  await selectOAuthLoginMethod("openai-codex", "browser");
  await cancelOAuthLogin("openai");
  await logoutOAuthProvider("openai");
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["POST", "/api/settings/models/openai/login"],
      ["POST", "/api/settings/models/openai/login/code"],
      ["POST", "/api/settings/models/openai-codex/login/select"],
      ["DELETE", "/api/settings/models/openai/login"],
      ["POST", "/api/settings/models/openai/logout"],
    ],
  );
  assert.deepEqual(await requests[1].json(), { code: "http://127.0.0.1:1455/auth/callback?code=x" });
  assert.deepEqual(await requests[2].json(), { id: "browser" });
});

test("OAuth サインインの 409 は理由と HTTP status を保つ", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "このプロバイダーはサインインが進行中です" }, { status: 409 }),
  );
  await assert.rejects(startOAuthLogin("openai"), {
    message: "このプロバイダーはサインインが進行中です",
    status: 409,
  });
});

test("Cloudflare の接続確認は POST で専用のパスを叩き、200 の結果をそのまま返す", async (t) => {
  const requests: Request[] = [];
  const result = {
    checkedAt: 1_730_000_000_000,
    accountId: "0123456789abcdef0123456789abcdef",
    subdomain: "demo",
    failure: null,
    httpStatus: null,
    message: null,
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json(result);
  });
  assert.deepEqual(await checkCloudflareConnection(), result);
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [["POST", "/api/settings/cloudflare/check"]],
  );
});

test("カスタムプロバイダーの probe は POST で body を送り、200 の分類をそのまま返す", async (t) => {
  const requests: Request[] = [];
  const result = {
    checkedAt: 1,
    baseUrl: "http://192.0.2.10:11434/v1",
    failure: null,
    httpStatus: null,
    models: [{ id: "llama3:8b" }],
    truncated: false,
    message: null,
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json(result);
  });
  assert.deepEqual(
    await probeCustomProvider({ provider: "local-llm", baseUrl: "http://192.0.2.10:11434/v1", apiKey: "" }),
    result,
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.method, "POST");
  assert.equal(new URL(requests[0]!.url).pathname, "/api/settings/custom-providers/probe");
  assert.deepEqual(await requests[0]!.json(), {
    provider: "local-llm",
    baseUrl: "http://192.0.2.10:11434/v1",
    apiKey: "",
  });
});

test("会話の再要約と設定の動作確認は専用の POST エンドポイントへ送る", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json(
      requests.length === 1
        ? { sessionId: "s-1", title: "タイトル", titleSummary: { origin: "ai" } }
        : { ok: true, title: "タイトル", durationMs: 1 },
    );
  });
  const result = await summarizeSessionTitle("s-1");
  assert.equal(result.title, "タイトル");
  assert.equal((await postTitleSummaryTest()).ok, true);
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname, new URL(request.url).search]),
    [
      ["POST", "/api/sessions/s-1/title/summarize", "?spaceId=default"],
      ["POST", "/api/settings/session-title/test", ""],
    ],
  );
});

test("Web 検索のテスト検索はクエリを本文で送り、失敗も応答のまま返す", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return Response.json({
      ok: false,
      output: "現在日時: 2026-02-11 (Asia/Tokyo)\n検索プロバイダー: Exa\n検索が混雑しています（レート制限）",
      provider: { id: "exa", name: "Exa", host: "mcp.exa.ai" },
      resultCount: 0,
      durationMs: 812,
    });
  });
  const result = await postWebSearchTest("今日は何の日？");
  assert.equal(result.ok, false);
  assert.equal(result.durationMs, 812);
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [["POST", "/api/settings/web-search/test"]],
    "クエリは URL ではなく本文へ載せる (ログに自由文を残さない)",
  );
  assert.deepEqual(await requests[0]!.json(), { query: "今日は何の日？" });
});

test("バックアップの復元は raw の ZIP を target の繰り返しで送り、書き出しの URL は export を指す", async (t) => {
  // 検査するのは、check の query、plan と apply が同じ File を raw で送ること、全削除の path、
  // そして本文を fetch せずに組み立てる保存の URL (<a download> の href)
  const requests: Request[] = [];
  const bodies: number[][] = [];
  const check = {
    targets: ["prompts", "agents"],
    entries: [{ target: "prompts", count: 1, bytes: 10 }],
    bytes: 1024,
    fileName: "u7agent-backup-2024-05-06.zip",
  };
  const plan = {
    manifest: { app: "u7agent", schema: 1, exportedAt: "2024-05-06T07:08:09.000Z", targets: ["prompts", "agents"] },
    selected: ["prompts", "agents"],
    plans: [],
    changed: true,
    blocked: false,
    kept: ["skills"],
  };
  const result = { complete: true, plan, applied: [], failed: [] };
  const reset = { complete: true, agents: 1, prompts: 1, skills: 0, failed: [] };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    bodies.push([...new Uint8Array(await request.arrayBuffer())]);
    const url = new URL(request.url);
    if (url.pathname === "/api/backup/export/check") return Response.json(check);
    if (url.pathname === "/api/backup/reset") return Response.json(reset);
    return Response.json(url.searchParams.get("dryRun") === "true" ? plan : result);
  });

  const zip = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "u7agent-backup.zip");
  assert.deepEqual(await getBackupExportCheck(["prompts", "agents"]), check);
  assert.deepEqual(await planBackupRestore(zip, ["prompts", "agents"]), plan);
  assert.deepEqual(await applyBackupRestore(zip, ["prompts", "agents"]), result);
  assert.deepEqual(await resetDefinitions(), reset);

  assert.deepEqual(
    requests.map((request) => `${request.method} ${new URL(request.url).pathname}${new URL(request.url).search}`),
    [
      "GET /api/backup/export/check?targets=prompts&targets=agents",
      "POST /api/backup/restore?dryRun=true&targets=prompts&targets=agents",
      "POST /api/backup/restore?targets=prompts&targets=agents",
      "POST /api/backup/reset",
    ],
  );
  // plan と apply は同じ File をそのまま送る (サーバーは受信した ZIP とその時点の状態で再判定する)
  assert.deepEqual(bodies.slice(1, 3), [
    [0x50, 0x4b, 0x03, 0x04],
    [0x50, 0x4b, 0x03, 0x04],
  ]);
  const exportUrl = new URL(backupExportUrl(["agents"]));
  assert.equal(exportUrl.pathname, "/api/backup/export");
  assert.equal(exportUrl.search, "?targets=agents");
});

test("エージェントの交代は PATCH /api/sessions/:id/agent に agentId を載せ、要求元スペースを query で送る", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json({ sessionId: "session-a" });
  });

  await createSpaceApi("space-a").updateSessionAgent("session-a", "agent-2");

  const request = requests[0]!;
  const url = new URL(request.url);
  assert.equal(request.method, "PATCH");
  assert.equal(url.pathname, "/api/sessions/session-a/agent");
  assert.equal(url.searchParams.get("spaceId"), "space-a");
  assert.deepEqual(await request.json(), { agentId: "agent-2" });
});

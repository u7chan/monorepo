// 送信経路の回帰テスト。
//
// 送信先は ensureSession の戻り値で受ける。ensureSession は一覧取得を await するため、
// その間にユーザーが別のチャットへ切り替えられる。切替後も入力とセッションを捨てず、
// 表示 (バブル / 実行状態) は触らないことを検証する。
import assert from "node:assert/strict";
import test from "node:test";
import type { Dispatch } from "react";
import { initialChatState } from "../src/lib/chatState";
import type { ChatAction, ChatState } from "../src/lib/chatState";
import { chatReducer } from "../src/hooks/chatReducer";
import {
  answerChatQuestion,
  cancelQueuedMessage,
  compactChat,
  resendUnsentMessage,
  sendChatMessage,
  stopRun,
  type CancelQueuedDeps,
  type CompactChatDeps,
  type ResendUnsentDeps,
  type SendChatMessageDeps,
} from "../src/hooks/sessionActions";
import type { RuntimeStatus } from "../src/hooks/runtimeStatus";
import type { Health, PostMessageResult, SessionCompactionResult, SessionPayload, StopResult } from "../src/types";

const health = (overrides: Partial<Health> = {}): Health => ({ ready: true, ...overrides });

function actionsOfType<T extends ChatAction["type"]>(
  actions: ChatAction[],
  type: T,
): Extract<ChatAction, { type: T }>[] {
  return actions.filter((action): action is Extract<ChatAction, { type: T }> => action.type === type);
}

/**
 * 操作の開始の合図 (保持している notice の解除)。表示を触らないことの検証では、この 1 件だけを
 * 差として許す (表示を戻す action を 1 件も出さない、という契約はそのまま固定する)。
 */
function withoutOperationStart(actions: ChatAction[]): ChatAction[] {
  return actions.filter((action) => action.type !== "clearNotice");
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function actionRecorder(): { actions: ChatAction[]; dispatch: Dispatch<ChatAction> } {
  const actions: ChatAction[] = [];
  const dispatch: Dispatch<ChatAction> = (value) => {
    actions.push(value as ChatAction);
  };
  return { actions, dispatch };
}

function createHarness(overrides: Partial<SendChatMessageDeps> = {}) {
  const record = {
    actions: [] as ChatAction[],
    statuses: [] as RuntimeStatus[],
    posted: [] as Array<{ sessionId: string; text: string; attachments: string[] }>,
    refreshed: 0,
    sending: [] as boolean[],
  };
  const dispatch: Dispatch<ChatAction> = (value) => {
    record.actions.push(value as ChatAction);
  };
  const deps: SendChatMessageDeps = {
    health: health(),
    busy: false,
    sessionIdRef: { current: "s-1" },
    opsRef: { current: 0 },
    runStatusRef: { current: "idle" },
    runEndSeqRef: { current: 0 },
    stateSeqRef: { current: 0 },
    ensureSession: async () => "s-1",
    refreshSessions: async () => {
      record.refreshed += 1;
      return [];
    },
    post: async (sessionId, text, attachments) => {
      record.posted.push({ sessionId, text, attachments });
      return { queued: false, queueDepth: 0, sendId: "send-1", runId: "run-1" } satisfies PostMessageResult;
    },
    dispatch,
    setSending: (value) => {
      record.sending.push(value);
    },
    setRuntimeStatus: (status) => {
      record.statuses.push(status);
    },
    ...overrides,
  };
  return { record, deps };
}

test("sends to the session returned by ensureSession and starts the run locally", async () => {
  const { record, deps } = createHarness();

  await sendChatMessage("hello", deps);

  assert.deepEqual(record.posted, [{ sessionId: "s-1", text: "hello", attachments: [] }]);
  assert.deepEqual(record.sending, [true, false], "送信中フラグは必ず戻す");
  const [user] = actionsOfType(record.actions, "localUser");
  assert.equal(user.text, "hello");
  assert.deepEqual(actionsOfType(record.actions, "setRun"), [
    { type: "setRun", runStatus: "running", queueDepth: 0, activity: "実行を開始しました" },
  ]);
  assert.equal(record.refreshed, 1);
});

test("keeps the send target but not the display when the chat switches while creating the session", async () => {
  const created = deferred<string>();
  const { record, deps } = createHarness({
    sessionIdRef: { current: "" },
    ensureSession: () => created.promise,
  });

  const running = sendChatMessage("hello", deps);
  // セッション作成の待機中に、サイドバーで別のチャットへ切り替える
  deps.sessionIdRef.current = "s-2";
  created.resolve("s-1");
  await running;

  assert.deepEqual(record.posted, [{ sessionId: "s-1", text: "hello", attachments: [] }], "切替後も入力は捨てない");
  assert.deepEqual(withoutOperationStart(record.actions), [], "切替後の表示 (バブル / 実行状態) は触らない");
  assert.deepEqual(record.sending, [true, false]);
});

test("新規チャットの最初の送信もローカルエコーを出して送信IDを結び付ける", async () => {
  const sessionIdRef = { current: "" };
  const { record, deps } = createHarness({
    sessionIdRef,
    ensureSession: async () => {
      sessionIdRef.current = "s-1";
      return "s-1";
    },
  });

  await sendChatMessage("hello", deps);

  assert.deepEqual(
    actionsOfType(record.actions, "localUser").map((action) => action.text),
    ["hello"],
  );
  assert.deepEqual(actionsOfType(record.actions, "echoSendId"), [
    { type: "echoSendId", sendId: "send-1", runId: "run-1", stateSeq: 0 },
  ]);
});

test("marks the message as queued when the session is already running", async () => {
  const { record, deps } = createHarness({
    post: async () => ({ queued: true, queueDepth: 3, sendId: "send-3" }),
  });

  await sendChatMessage("hello", deps);

  const [run] = actionsOfType(record.actions, "setRun");
  assert.equal(run.queueDepth, 3);
  assert.equal(run.activity, "実行中…", "件数はコンポーザー直上のブロックが正");
  // 待機の順位は応答の queueDepth (= 押し込んだ直後の自分の順位)。ブロックの行の導出に預ける
  assert.deepEqual(actionsOfType(record.actions, "echoSendId"), [
    { type: "echoSendId", sendId: "send-3", stateSeq: 0, queuePosition: 3 },
  ]);
});

test("実行を始めた送信の応答は待機の順位を預けない", async () => {
  const { record, deps } = createHarness({
    post: async () => ({ queued: false, queueDepth: 0, sendId: "send-1", runId: "run-1" }),
  });

  await sendChatMessage("hello", deps);

  assert.deepEqual(actionsOfType(record.actions, "echoSendId"), [
    { type: "echoSendId", sendId: "send-1", runId: "run-1", stateSeq: 0 },
  ]);
});

test("圧縮中の送信は compacting のままキューへ積む", async () => {
  const { record, deps } = createHarness({
    runStatusRef: { current: "compacting" },
    post: async () => ({ queued: true, queueDepth: 2, sendId: "send-2" }),
  });

  await sendChatMessage("hello", deps);

  assert.deepEqual(actionsOfType(record.actions, "setRun"), [
    {
      type: "setRun",
      runStatus: "compacting",
      queueDepth: 2,
      activity: "圧縮中…",
    },
  ]);
});

test("queued の応答は、後の権威ある状態 (終端 resync) より遅れて届いても表示に反映しない", async () => {
  const postCalled = deferred<void>();
  const posted = deferred<PostMessageResult>();
  // 要求の後に終端 resync が届くと世代が進む。この間の応答は古い queueDepth / runStatus を持つ
  const opsRef = { current: 5 };
  const { record, deps } = createHarness({
    opsRef,
    runStatusRef: { current: "compacting" },
    post: () => {
      postCalled.resolve();
      return posted.promise;
    },
  });

  const sending = sendChatMessage("あとで", deps);
  await postCalled.promise;
  // 終端 resync → pump → run_end が先に届き、表示は実行中ではなくなっている
  opsRef.current += 1;
  posted.resolve({ queued: true, queueDepth: 1, sendId: "send-1" });
  await sending;

  assert.deepEqual(actionsOfType(record.actions, "setRun"), [], "遅れた応答で実行中 (や圧縮中) に戻さない");
  assert.equal(record.refreshed, 1, "一覧の取り直しは応答の適用とは別に続ける");
});

test("送信中に別の会話へ切り替えたら、queued の応答で表示を触らない", async () => {
  const postCalled = deferred<void>();
  const posted = deferred<PostMessageResult>();
  const sessionIdRef = { current: "s-1" };
  const { record, deps } = createHarness({
    sessionIdRef,
    post: () => {
      postCalled.resolve();
      return posted.promise;
    },
  });

  const sending = sendChatMessage("hello", deps);
  await postCalled.promise;
  sessionIdRef.current = "s-2";
  posted.resolve({ queued: true, queueDepth: 1, sendId: "send-1" });
  await sending;

  assert.deepEqual(actionsOfType(record.actions, "setRun"), [], "切替後の表示を実行中にしない");
});

/** dispatch を chatReducer に通し、ref は useU7Agent と同じく描画のたびに state へ合わせる */
function reducerDispatch(initial: ChatAction[]) {
  let state = initial.reduce(chatReducer, initialChatState);
  const runEndSeqRef = { current: state.runEndSeq };
  const dispatch: Dispatch<ChatAction> = (action) => {
    state = chatReducer(state, action as ChatAction);
    runEndSeqRef.current = state.runEndSeq;
  };
  return { dispatch, runEndSeqRef, state: () => state };
}

test("queued の応答が run_end より後に届いても、表示は完了のままにする", async () => {
  const postCalled = deferred<void>();
  const posted = deferred<PostMessageResult>();
  // 1 通目が走っているところから始める (SSE の run_start 相当)
  const { dispatch, runEndSeqRef, state } = reducerDispatch([
    { type: "runStart", prompt: "1つ目", at: 1, startedAt: 1 },
  ]);
  const { deps } = createHarness({
    dispatch,
    runEndSeqRef,
    runStatusRef: { current: "running" },
    post: () => {
      postCalled.resolve();
      return posted.promise;
    },
  });

  const sending = sendChatMessage("2つ目", deps);
  await postCalled.promise;
  // 実 API で観測した順序: queued → run #1 の run_end → pump の run_start → run #2 の run_end
  dispatch({ type: "queued", sendId: "send-1", position: 1, queueDepth: 1 });
  dispatch({ type: "runEnd", durationMs: 1_000, status: "completed", queueDepth: 1 });
  assert.equal(state().runStatus, "queued", "run #1 の終了で待機中の表示になる");
  dispatch({ type: "runStart", prompt: "2つ目", at: 2, startedAt: 2 });
  dispatch({ type: "runEnd", durationMs: 1_000, status: "completed", queueDepth: 0 });
  assert.equal(state().runStatus, "idle");

  // run #1 を指す queued 応答 (queueDepth 1) がここで届く
  posted.resolve({ queued: true, queueDepth: 1, sendId: "send-1", runId: "run-1" });
  await sending;

  assert.equal(state().runStatus, "idle", "終わった run の queueDepth で実行中に戻さない");
  assert.equal(state().queueDepth, 0);
  assert.equal(state().activity, "完了");
});

test("即時 run の応答が run_end より後に届いても、表示は完了のままにする", async () => {
  const postCalled = deferred<void>();
  const posted = deferred<PostMessageResult>();
  const { dispatch, runEndSeqRef, state } = reducerDispatch([]);
  const { deps } = createHarness({
    dispatch,
    runEndSeqRef,
    post: () => {
      postCalled.resolve();
      return posted.promise;
    },
  });

  const sending = sendChatMessage("1つ目", deps);
  await postCalled.promise;
  dispatch({ type: "runStart", prompt: "1つ目", at: 1, startedAt: 1 });
  dispatch({ type: "runEnd", durationMs: 1_000, status: "completed", queueDepth: 0 });
  assert.equal(state().runStatus, "idle");

  posted.resolve({ queued: false, queueDepth: 0, sendId: "send-1", runId: "run-1" });
  await sending;

  assert.equal(state().runStatus, "idle", "終わった run の応答で実行中に戻さない");
  assert.equal(state().activity, "完了");
});

test("does not send while the runtime is not ready", async () => {
  const { record, deps } = createHarness({
    health: health({ ready: false, error: "APIキーが未設定です" }),
  });

  await sendChatMessage("hello", deps);

  assert.deepEqual(record.posted, []);
  assert.equal(record.statuses.length, 1);
  assert.equal(record.statuses[0].error, true);
  const [activity] = actionsOfType(record.actions, "setActivity");
  assert.equal(activity.text, "APIキーが未設定です");
  assert.equal(record.sending.at(-1), false);
});

test("reports a failed post as a runtime error", async () => {
  const { record, deps } = createHarness({
    post: async () => {
      throw new Error("セッションが見つかりません");
    },
  });

  await sendChatMessage("hello", deps);

  assert.equal(record.statuses.length, 1);
  assert.equal(record.statuses[0].detail, "セッションが見つかりません");
  assert.equal(record.refreshed, 0, "失敗時は一覧を取り直さない");
});

test("ignores empty text and a busy state", async () => {
  const empty = createHarness();
  await sendChatMessage("", empty.deps);
  assert.deepEqual(empty.record.sending, []);
  assert.deepEqual(empty.record.posted, []);

  const busy = createHarness({ busy: true });
  await sendChatMessage("hello", busy.deps);
  assert.deepEqual(busy.record.sending, []);
  assert.deepEqual(busy.record.posted, []);
});

test("passes attachments to the post and clears the chips only after it succeeds", async () => {
  const cleared: number[] = [];
  const { record, deps } = createHarness({
    attachments: ["uploads/a.png", "uploads/b.pdf"],
    onSent: () => {
      cleared.push(1);
    },
  });

  await sendChatMessage("これを見て", deps);

  assert.deepEqual(record.posted, [
    { sessionId: "s-1", text: "これを見て", attachments: ["uploads/a.png", "uploads/b.pdf"] },
  ]);
  assert.equal(cleared.length, 1);
  // ローカルエコーは素の本文のまま (注記込みへ差し替えるのは run_start の責務)
  const [user] = actionsOfType(record.actions, "localUser");
  assert.equal(user.text, "これを見て");
});

test("passes replaceSendId and calls onSent only after the post succeeds", async () => {
  const received: Array<string | undefined> = [];
  let sent = 0;
  const { deps } = createHarness({
    replaceSendId: "send-9",
    onSent: () => {
      sent += 1;
    },
    post: async (_sessionId, _text, _attachments, _titleSource, replaceSendId) => {
      received.push(replaceSendId);
      return { queued: false, queueDepth: 0, sendId: "send-10", runId: "run-10" } satisfies PostMessageResult;
    },
  });

  await sendChatMessage("完成版", deps);

  assert.deepEqual(received, ["send-9"]);
  assert.equal(sent, 1);
});

test("calls onFailed when the post fails so the editor can restore the text", async () => {
  let failed = 0;
  const { deps } = createHarness({
    replaceSendId: "send-9",
    onFailed: () => {
      failed += 1;
    },
    post: async () => {
      throw new Error("送り直せません");
    },
  });

  await sendChatMessage("完成版", deps);

  assert.equal(failed, 1);
});

test("does not clear the chips when the post fails", async () => {
  const cleared: number[] = [];
  const { record, deps } = createHarness({
    attachments: ["uploads/a.png"],
    onSent: () => {
      cleared.push(1);
    },
    post: async () => {
      throw new Error("セッションが見つかりません");
    },
  });

  await sendChatMessage("これを見て", deps);

  assert.deepEqual(cleared, []);
  assert.equal(record.statuses.length, 1);
  // 失敗したエコーは戻す (次に同じ本文を送っても run_start が取り違えない)
  assert.deepEqual(
    actionsOfType(record.actions, "dropLocalUser"),
    [{ type: "dropLocalUser" }],
    "localUser の後にだけ戻す",
  );
  assert.deepEqual(
    record.actions.map((action) => action.type),
    ["clearNotice", "localUser", "dropLocalUser", "setActivity"],
  );
});

test("keeps the local echo when only the runtime check fails before sending", async () => {
  const { record, deps } = createHarness({ health: health({ ready: false, error: "APIキーが未設定です" }) });

  await sendChatMessage("hello", deps);

  assert.deepEqual(actionsOfType(record.actions, "localUser"), []);
  assert.deepEqual(actionsOfType(record.actions, "dropLocalUser"), []);
});

test("does not drop the local echo when the chat switched while creating the session", async () => {
  const created = deferred<string>();
  const { record, deps } = createHarness({
    sessionIdRef: { current: "" },
    ensureSession: () => created.promise,
    post: async () => {
      throw new Error("送信に失敗しました");
    },
  });

  const running = sendChatMessage("hello", deps);
  deps.sessionIdRef.current = "s-2";
  created.resolve("s-1");
  await running;

  // 切替後の表示は触らない (エコーもその戻しも出さない)
  assert.deepEqual(actionsOfType(record.actions, "localUser"), []);
  assert.deepEqual(actionsOfType(record.actions, "dropLocalUser"), []);
  assert.deepEqual(
    record.actions.map((action) => action.type),
    ["clearNotice", "setActivity"],
  );
});

test("sends an attachment-only message but ignores an entirely empty one", async () => {
  const withFiles = createHarness({ attachments: ["uploads/a.png"] });
  await sendChatMessage("", withFiles.deps);
  assert.equal(withFiles.record.posted.length, 1);
  const [user] = actionsOfType(withFiles.record.actions, "localUser");
  assert.equal(user.text, "");

  const empty = createHarness();
  await sendChatMessage("", empty.deps);
  assert.deepEqual(empty.record.posted, []);
});

test("stops the displayed session", async () => {
  const record = { actions: [] as ChatAction[] };
  const dispatch: Dispatch<ChatAction> = (value) => {
    record.actions.push(value as ChatAction);
  };
  const stops: string[] = [];

  await stopRun({
    sessionIdRef: { current: "s-1" },
    opsRef: { current: 3 },
    runStatusRef: { current: "running" },
    stateSeqRef: { current: 0 },
    stop: async (sessionId): Promise<StopResult> => {
      stops.push(sessionId);
      return { ok: true, status: "stopped" };
    },
    dispatch,
  });

  assert.deepEqual(stops, ["s-1"]);
  assert.deepEqual(record.actions, [
    { type: "clearNotice" },
    { type: "setRun", runStatus: "stopped", queueDepth: 0, activity: "停止要求を送信しました", stateSeq: 0 },
  ]);
});

test("圧縮中の stop の応答では表示を戻さない", async () => {
  const { actions, dispatch } = actionRecorder();

  await stopRun({
    sessionIdRef: { current: "s-1" },
    opsRef: { current: 0 },
    runStatusRef: { current: "compacting" },
    stateSeqRef: { current: 0 },
    stop: async () => ({ ok: true, status: "completed" }),
    dispatch,
  });

  // 応答は圧縮前の run の値。状態の正は終端 resync / status
  assert.deepEqual(withoutOperationStart(actions), []);
});

test("stop の応答は、後から入った操作や別セッションには適用しない", async () => {
  const opsRef = { current: 0 };
  const sessionIdRef = { current: "s-1" };
  const { actions, dispatch } = actionRecorder();
  const stopping = stopRun({
    sessionIdRef,
    opsRef,
    runStatusRef: { current: "running" },
    stateSeqRef: { current: 0 },
    stop: async () => ({ ok: true, status: "stopped" }),
    dispatch,
  });
  // 終端 resync (操作世代が進む) や別会話への切替が先に起きた
  opsRef.current += 1;
  await stopping;
  assert.deepEqual(withoutOperationStart(actions), []);

  const switched = stopRun({
    sessionIdRef,
    opsRef,
    runStatusRef: { current: "running" },
    stateSeqRef: { current: 0 },
    stop: async () => ({ ok: true, status: "stopped" }),
    dispatch,
  });
  sessionIdRef.current = "s-3";
  await switched;
  assert.deepEqual(withoutOperationStart(actions), []);
});

/** 停止要求の前後を reducer で並べる。ref は要求時の値のままで、描画を挟まない経路も再現する */
function stoppingRun(started: ChatState) {
  return {
    sessionIdRef: { current: "s-1" },
    opsRef: { current: 0 },
    runStatusRef: { current: started.runStatus },
    stateSeqRef: { current: started.stateSeq },
  };
}

function startedRun(runId = "run-1"): ChatState {
  return chatReducer(initialChatState, { type: "runStart", runId, prompt: "停止対象", at: 1, startedAt: 1 });
}

/** 停止した BFF の snapshot (GET /api/sessions/:id 相当) */
function stoppedPayload(): SessionPayload {
  return {
    sessionId: "s-1",
    piSessionId: "pi-s-1",
    cwd: "",
    eventGeneration: "gen-1",
    historyGeneration: "",
    titleSummary: { origin: "auto" },
    pendingSends: [],
    notify: false,
    networkAccess: { mode: "allow", approved: false },
    model: "stub/stub-model",
    thinkingLevel: "high",
    supportsThinking: true,
    availableThinkingLevels: ["low"],
    status: "stopped",
    title: "停止対象",
    createdAt: 1,
    lastUsedAt: 2,
    serverNow: 2,
    queueDepth: 0,
    pinned: false,
    lastSeq: 7,
    run: null,
    messages: [{ role: "user", text: "停止対象" }],
    compactions: [],
  };
}

test("run_end が先に届いた停止応答では、同じ描画バッチでも停止表示を戻さない", async () => {
  // What: 終端イベントと応答後の action が同じ描画バッチに入っても、後着の応答で状態行・
  // 実行状態・待機件数を巻き戻さない
  const started = startedRun();
  const reply = deferred<StopResult>();
  const dispatched: ChatAction[] = [];
  const stopping = stopRun({
    ...stoppingRun(started),
    stop: () => reply.promise,
    dispatch: (value) => {
      dispatched.push(value as ChatAction);
    },
  });

  dispatched.push({ type: "runEnd", durationMs: 1_000, runId: "run-1", status: "stopped", queueDepth: 0 });
  reply.resolve({ ok: true, status: "stopped" });
  await stopping;

  let state = started;
  for (const action of dispatched) state = chatReducer(state, action);
  assert.equal(state.runStatus, "stopped");
  assert.equal(state.queueDepth, 0);
  assert.equal(state.activity, "停止しました");
});

test("停止応答の後に run_end が届いたら、状態行は停止しましたになる", async () => {
  // What: 応答→終端の順でも、最後に確認できた終端の表示になる
  const started = startedRun();
  let state = started;
  const reply = deferred<StopResult>();
  const stopping = stopRun({
    ...stoppingRun(started),
    stop: () => reply.promise,
    dispatch: (value) => {
      state = chatReducer(state, value as ChatAction);
    },
  });

  reply.resolve({ ok: true, status: "stopped" });
  await stopping;
  assert.equal(state.activity, "停止要求を送信しました", "終端を確認する前は要求中と示す");

  state = chatReducer(state, { type: "runEnd", durationMs: 1_000, runId: "run-1", status: "stopped", queueDepth: 0 });
  assert.equal(state.runStatus, "stopped");
  assert.equal(state.activity, "停止しました");
});

test("停止要求より先に自然完了したら、後着の停止応答で完了を停止扱いにしない", async () => {
  // What: 停止と自然完了が競合したときは、確認できた終端 (完了) を優先する
  const started = startedRun();
  let state = started;
  const reply = deferred<StopResult>();
  const stopping = stopRun({
    ...stoppingRun(started),
    stop: () => reply.promise,
    dispatch: (value) => {
      state = chatReducer(state, value as ChatAction);
    },
  });

  const completed = chatReducer(state, {
    type: "runEnd",
    durationMs: 1_000,
    runId: "run-1",
    status: "completed",
    queueDepth: 0,
  });
  state = completed;
  reply.resolve({ ok: true, status: "idle" });
  await stopping;

  assert.equal(state, completed, "古い停止応答では状態を作り直さない");
  assert.equal(state.runStatus, "idle");
  assert.equal(state.activity, "完了");
});

test("停止応答の待機中に次の run が始まったら、古い応答で新しい状態を上書きしない", async () => {
  // What: 応答を待つ間に次の run とその待機が始まっても、実行状態・活動文言・待機件数は新しい状態のまま
  const started = startedRun();
  let state = started;
  const reply = deferred<StopResult>();
  const stopping = stopRun({
    ...stoppingRun(started),
    stop: () => reply.promise,
    dispatch: (value) => {
      state = chatReducer(state, value as ChatAction);
    },
  });

  state = chatReducer(state, { type: "runStart", runId: "run-2", prompt: "次の実行", at: 2, startedAt: 2 });
  state = chatReducer(state, { type: "queued", sendId: "send-2", position: 1, queueDepth: 2 });
  const before = state;
  reply.resolve({ ok: true, status: "stopped" });
  await stopping;

  assert.equal(state, before, "古い応答では状態を作り直さない");
  assert.equal(state.runStatus, "running");
  assert.equal(state.queueDepth, 2);
  assert.equal(state.activity, "実行中…");
});

test("応答前に終端 snapshot を適用したら、古い停止応答を捨てる", async () => {
  // What: snapshot の適用で操作世代と状態の世代が進んだ後も、既存どおり応答で表示を戻さない
  const started = startedRun();
  let state = started;
  const reply = deferred<StopResult>();
  const refs = stoppingRun(started);
  const stopping = stopRun({
    ...refs,
    stop: () => reply.promise,
    dispatch: (value) => {
      state = chatReducer(state, value as ChatAction);
    },
  });

  // applySnapshot は snapshot を適用するときに操作世代を進める
  refs.opsRef.current += 1;
  state = chatReducer(state, { type: "resync", payload: stoppedPayload() });
  const snapshot = state;
  reply.resolve({ ok: true, status: "stopped" });
  await stopping;
  assert.equal(state, snapshot);
});

test("does nothing when no session is displayed", async () => {
  const { actions, dispatch } = actionRecorder();
  let called = false;

  await stopRun({
    sessionIdRef: { current: "" },
    opsRef: { current: 0 },
    runStatusRef: { current: "idle" },
    stateSeqRef: { current: 0 },
    stop: async (): Promise<StopResult> => {
      called = true;
      return { ok: true, status: "idle" };
    },
    dispatch,
  });

  assert.equal(called, false);
  assert.deepEqual(actions, []);
});

/** api/http.ts の ApiError と同じ形 (location を参照するため class は読み込まない) */
function apiFailure(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

function compactDeps(overrides: Partial<CompactChatDeps> = {}) {
  const { actions, dispatch } = actionRecorder();
  const statuses: RuntimeStatus[] = [];
  const compacted: string[] = [];
  const deps: CompactChatDeps = {
    sessionIdRef: { current: "s-1" },
    opsRef: { current: 0 },
    compact: async (sessionId): Promise<SessionCompactionResult> => {
      compacted.push(sessionId);
      return { sessionId, status: "idle" };
    },
    dispatch,
    setRuntimeStatus: (status) => {
      statuses.push(status);
    },
    ...overrides,
  };
  return { actions, statuses, compacted, deps };
}

test("compactChat は要求とともに操作世代を進め、成功では表示を触らない", async () => {
  const { actions, compacted, deps } = compactDeps();

  await compactChat(deps);

  assert.deepEqual(compacted, ["s-1"]);
  assert.equal(deps.opsRef.current, 1, "同じ表示のまま押し直しても前の応答を捨てられる");
  assert.deepEqual(withoutOperationStart(actions), [], "状態の正は SSE (開始 / 終端 resync と status)");
});

test("compactChat の失敗は状態行に理由を出し、接続状態は通信の失敗だけ変える", async () => {
  const api = compactDeps({
    compact: async () => {
      throw apiFailure("まだ要約できる古い会話がありません", 400);
    },
  });
  await compactChat(api.deps);
  assert.deepEqual(withoutOperationStart(api.actions), [
    { type: "setActivity", text: "まだ要約できる古い会話がありません" },
  ]);
  assert.deepEqual(api.statuses, [], "400 は操作の結果で、接続の異常ではない");

  const network = compactDeps({
    compact: async () => {
      throw new Error("Failed to fetch");
    },
  });
  await compactChat(network.deps);
  assert.equal(network.statuses.length, 1);
  assert.equal(withoutOperationStart(network.actions).length, 1);
});

test("compactChat の応答は、後から入った操作や終端 resync の後では適用しない", async () => {
  const { actions, statuses, deps } = compactDeps({
    compact: async () => {
      throw apiFailure("セッションの保存に失敗しました", 500);
    },
  });

  const running = compactChat(deps);
  // 要求の後に終端 resync が届く / 別の操作が始まると世代が進む
  deps.opsRef.current += 1;
  await running;

  assert.deepEqual(withoutOperationStart(actions), [], "SSE が配った新しい状態を古い失敗で上書きしない");
  assert.deepEqual(statuses, []);
});

test("compactChat は表示中のセッションが無ければ何もしない", async () => {
  const { compacted, deps } = compactDeps({ sessionIdRef: { current: "" } });

  await compactChat(deps);

  assert.deepEqual(compacted, []);
  assert.equal(deps.opsRef.current, 0);
});

// --- 未送信メッセージの再送 ---

function createResendHarness(overrides: Partial<ResendUnsentDeps> = {}) {
  const { actions, dispatch } = actionRecorder();
  const statuses: RuntimeStatus[] = [];
  const deps: ResendUnsentDeps = {
    sessionIdRef: { current: "s-1" },
    opsRef: { current: 0 },
    runStatusRef: { current: "idle" },
    runEndSeqRef: { current: 0 },
    resend: async () => ({ queued: false, queueDepth: 0, sendId: "run-x", runId: "run-y" }),
    recover: async () => false,
    refreshSessions: async () => [],
    dispatch,
    setRuntimeStatus: (status) => {
      statuses.push(status);
    },
    ...overrides,
  };
  return { actions, statuses, deps };
}

test("再送が受理されたら pending へ戻し、応答の状態を反映する", async () => {
  const { actions, deps } = createResendHarness();
  await resendUnsentMessage("run-x", deps);
  assert.deepEqual(
    actionsOfType(actions, "resendUnsent").map((action) => action.sendId),
    ["run-x"],
  );
  const setRun = actionsOfType(actions, "setRun");
  assert.equal(setRun.length, 1);
  assert.equal(setRun[0].runStatus, "running");
  assert.deepEqual(actionsOfType(actions, "resendFailed"), []);
});

test("再送がキューに積まれたら、状態行は活動の語だけにする", async () => {
  const { actions, deps } = createResendHarness({
    resend: async () => ({ queued: true, queueDepth: 2, sendId: "run-x" }),
  });
  await resendUnsentMessage("run-x", deps);

  assert.deepEqual(actionsOfType(actions, "setRun"), [
    { type: "setRun", runStatus: "running", queueDepth: 2, activity: "実行中…" },
  ]);
});

test("再送が受理されないまま失敗したら未送信へ戻し、理由を状態行へ出す", async () => {
  const { actions, statuses, deps } = createResendHarness({
    resend: async () => {
      throw new Error("network reset");
    },
    // 権威ある状態を取り直せなかった (通信断)
    recover: async () => false,
  });
  await resendUnsentMessage("run-x", deps);
  assert.deepEqual(
    actionsOfType(actions, "resendFailed").map((action) => action.sendId),
    ["run-x"],
  );
  assert.equal(actionsOfType(actions, "setActivity").length, 1);
  assert.equal(statuses.length, 1, "通信自体の失敗は接続状態にも出す");
});

test("応答が遅れて失敗したら未送信へ戻し、権威ある payload の取り直しも行う", async () => {
  const pending = deferred<PostMessageResult>();
  let recovered = 0;
  const { actions, deps } = createResendHarness({
    resend: () => pending.promise,
    recover: async () => {
      recovered += 1;
      return true;
    },
  });
  const running = resendUnsentMessage("run-x", deps);
  // サーバーは受理して run が実行・完了している
  deps.runEndSeqRef.current = 1;
  pending.reject(new Error("network reset"));
  await running;
  // 未確認の送信を送信済みに見せない。サーバーが受理を確認済みの run は reducer が保つ
  assert.deepEqual(
    actionsOfType(actions, "resendFailed").map((action) => action.sendId),
    ["run-x"],
  );
  assert.equal(recovered, 1, "失敗時は権威ある payload を取り直す");
});

test("取り直しも失敗し、操作世代が進んでいれば表示を戻さない", async () => {
  const pending = deferred<PostMessageResult>();
  const { actions, deps } = createResendHarness({
    resend: () => pending.promise,
    recover: async () => false,
  });
  const running = resendUnsentMessage("run-x", deps);
  deps.opsRef.current = 1;
  pending.reject(new Error("network reset"));
  await running;
  assert.deepEqual(actionsOfType(actions, "resendFailed"), []);
});

// --- 待機キュー中のメッセージの取り消し ---

function createCancelHarness(overrides: Partial<CancelQueuedDeps> = {}) {
  const { actions, dispatch } = actionRecorder();
  const deps: CancelQueuedDeps = {
    sessionIdRef: { current: "s-1" },
    snapshotSeqRef: { current: 0 },
    cancel: async () => ({ ok: true }),
    recover: async () => false,
    dispatch,
    ...overrides,
  };
  return { actions, deps };
}

test("取り消しが成功したら未送信へ切り替え、状態行の文言は足さない", async () => {
  const { actions, deps } = createCancelHarness();
  await cancelQueuedMessage("run-b", deps);
  assert.deepEqual(
    actionsOfType(actions, "queueCanceled").map((action) => action.sendId),
    ["run-b"],
  );
  assert.deepEqual(actionsOfType(actions, "setActivity"), [], "件数と順位の正は resync の payload");
});

test("要求後に権威ある payload を適用済みなら、遅れて届いた取り消しの成功応答を捨てる", async () => {
  const canceled = deferred<{ ok: true }>();
  const snapshotSeqRef = { current: 0 };
  let recovered = 0;
  const { actions, deps } = createCancelHarness({
    snapshotSeqRef,
    cancel: () => canceled.promise,
    recover: async () => {
      recovered += 1;
      return true;
    },
  });

  const request = cancelQueuedMessage("run-b", deps);
  // 取消の resync → 別タブが同じ run id を再送した resync が、成功応答より先に届く
  snapshotSeqRef.current += 1;
  snapshotSeqRef.current += 1;
  canceled.resolve({ ok: true });
  await request;

  assert.deepEqual(actionsOfType(actions, "queueCanceled"), [], "古い応答で待機を未送信へ巻き戻さない");
  assert.deepEqual(actionsOfType(actions, "setActivity"), []);
  assert.equal(recovered, 0, "成功した要求では取り直しを起こさない");
});

test("取り消しの 409 / 404 は取り直しの後に理由を操作の結果として残し、通信の失敗では取り直さない", async () => {
  // What: 失敗の理由を活動文言 (setActivity) ではなく操作の結果 (notice) に出す。活動行は
  // resync / status が戻すため、同じ行に出すと押した結果が直後に読めなくなる。順序も固定する
  const order: string[] = [];
  const conflictActions: ChatAction[] = [];
  await cancelQueuedMessage("run-b", {
    sessionIdRef: { current: "s-1" },
    snapshotSeqRef: { current: 0 },
    cancel: async () => {
      throw apiFailure("実行が始まったため取り消せません", 409);
    },
    recover: async () => {
      order.push("recover");
      return true;
    },
    dispatch: (value) => {
      const action = value as ChatAction;
      order.push(`dispatch:${action.type}`);
      conflictActions.push(action);
    },
  });
  assert.deepEqual(order, ["dispatch:clearNotice", "recover", "dispatch:notice"]);
  assert.deepEqual(
    actionsOfType(conflictActions, "notice").map((action) => action.text),
    ["実行が始まったため取り消せません"],
  );
  assert.deepEqual(actionsOfType(conflictActions, "setActivity"), [], "活動行は resync / status に任せる");
  assert.deepEqual(actionsOfType(conflictActions, "queueCanceled"), [], "409 では未送信へ切り替えない");

  // 404 も同じ収束へ寄せる (別タブが先に取り消した / 既に実行・保存された)
  let recovered = 0;
  const missing = createCancelHarness({
    cancel: async () => {
      throw apiFailure("待機中のメッセージが見つかりません", 404);
    },
    recover: async () => {
      recovered += 1;
      return true;
    },
  });
  await cancelQueuedMessage("run-b", missing.deps);
  assert.equal(recovered, 1, "404 は権威ある payload を取り直す");
  assert.deepEqual(
    actionsOfType(missing.actions, "notice").map((action) => action.text),
    ["待機中のメッセージが見つかりません"],
  );
  assert.deepEqual(actionsOfType(missing.actions, "queueCanceled"), []);

  // 通信自体の失敗は理由だけを出し、取り直しも未送信への切替も起こさない
  let offlineRecovered = 0;
  const offline = createCancelHarness({
    cancel: async () => {
      throw new Error("network reset");
    },
    recover: async () => {
      offlineRecovered += 1;
      return false;
    },
  });
  await cancelQueuedMessage("run-b", offline.deps);
  assert.equal(offlineRecovered, 0);
  assert.deepEqual(
    actionsOfType(offline.actions, "notice").map((action) => action.text),
    ["network reset"],
  );
  assert.deepEqual(actionsOfType(offline.actions, "queueCanceled"), []);
});

/** 取り消しの失敗後に届く権威ある状態 (実行が始まった後の resync) */
function runningPayload(status: SessionPayload["status"]): SessionPayload {
  return {
    sessionId: "s-1",
    piSessionId: "pi-s-1",
    cwd: "",
    eventGeneration: "gen-1",
    historyGeneration: "",
    titleSummary: { origin: "auto" },
    pendingSends: [],
    notify: false,
    networkAccess: { mode: "allow", approved: false },
    status,
    title: "待機中のメッセージ",
    createdAt: 1,
    lastUsedAt: 2,
    serverNow: 2,
    queueDepth: 0,
    pinned: false,
    lastSeq: 3,
    run: null,
    messages: [{ role: "user", text: "待機中のメッセージ" }],
    compactions: [],
  };
}

test("取り消しの失敗理由は、直後に届く status / resync の活動文言に上書きされない", async () => {
  // What: 404 / 409 の理由を activity に出すと、recover の resync とその後の status が
  // 「実行中…」に戻して押した結果が消える (実際に再現した不具合)。理由は操作の結果 (notice) として
  // 別に持ち、同じ会話の取り直しでは消えないことを固定する
  for (const status of [404, 409] as const) {
    let state: ChatState = chatReducer(initialChatState, {
      type: "resync",
      payload: runningPayload("running"),
    });
    const canceling = cancelQueuedMessage("run-b", {
      sessionIdRef: { current: "s-1" },
      snapshotSeqRef: { current: 0 },
      cancel: async () => {
        throw apiFailure("実行が始まったため取り消せません", status);
      },
      // 取り直しでは活動文言が戻る (理由を出す前に reducer が通る)
      recover: async () => {
        state = chatReducer(state, { type: "resync", payload: runningPayload("running") });
        return true;
      },
      dispatch: (value) => {
        state = chatReducer(state, value as ChatAction);
      },
    });
    await canceling;
    assert.equal(state.notice, "実行が始まったため取り消せません", `${status} の理由を残す`);

    // 後続の活動文言 (status / 実行終了) でも理由は消えない
    state = chatReducer(state, { type: "status", state: "thinking", text: "考え中…" });
    assert.equal(state.activity, "考え中…");
    assert.equal(state.notice, "実行が始まったため取り消せません");
    state = chatReducer(state, { type: "runEnd", durationMs: 1_000, status: "completed", queueDepth: 0 });
    assert.equal(state.activity, "完了");
    assert.equal(state.notice, "実行が始まったため取り消せません");
  }
});

/** 取消の結果を reducer へ流す harness。ref は reducer が返した値で進め、描画を挟まない経路も再現する */
function cancelWithReducer(state: ChatState) {
  const sessionIdRef = { current: "s-1" };
  const opsRef = { current: 0 };
  const runStatusRef = { current: state.runStatus };
  const runEndSeqRef = { current: state.runEndSeq };
  const stateSeqRef = { current: state.stateSeq };
  const dispatched: string[] = [];
  const dispatch: Dispatch<ChatAction> = (value) => {
    const action = value as ChatAction;
    dispatched.push(action.type);
    state = chatReducer(state, action);
    runStatusRef.current = state.runStatus;
    runEndSeqRef.current = state.runEndSeq;
    stateSeqRef.current = state.stateSeq;
  };
  return {
    get state() {
      return state;
    },
    dispatched,
    sessionIdRef,
    opsRef,
    runStatusRef,
    runEndSeqRef,
    stateSeqRef,
    dispatch,
  };
}

test("取消より前に始めた送信の後着応答は、後から出た取消失敗の理由を消さない", async () => {
  // What: 待機 A の取消を失敗させたまま、先に始めた送信 B の応答 (echoSendId / setRun) が後着しても
  // 理由が残る。解除を応答ではなく操作の開始に紐付けているため、先行要求の応答では消えない
  for (const status of [404, 409, undefined] as const) {
    const session = cancelWithReducer(
      chatReducer(initialChatState, { type: "resync", payload: runningPayload("running") }),
    );
    const postStarted = deferred<void>();
    const posted = deferred<PostMessageResult>();
    const sending = sendChatMessage("追加の送信 B", {
      health: health(),
      busy: false,
      sessionIdRef: session.sessionIdRef,
      opsRef: session.opsRef,
      runStatusRef: session.runStatusRef,
      runEndSeqRef: session.runEndSeqRef,
      stateSeqRef: session.stateSeqRef,
      ensureSession: async () => "s-1",
      refreshSessions: async () => [],
      post: () => {
        postStarted.resolve();
        return posted.promise;
      },
      dispatch: session.dispatch,
      setSending: () => {},
      setRuntimeStatus: () => {},
    });
    await postStarted.promise;

    const reason =
      status === 404
        ? "待機中のメッセージが見つかりません"
        : status === 409
          ? "SDK が取り出したため取り消せません"
          : "network reset";
    await cancelQueuedMessage("queued-a", {
      sessionIdRef: session.sessionIdRef,
      snapshotSeqRef: { current: 0 },
      cancel: async () => {
        throw status === undefined ? new Error(reason) : apiFailure(reason, status);
      },
      recover: async () => false,
      dispatch: session.dispatch,
    });
    assert.equal(session.state.notice, reason, "失敗した時点で理由を持つ");

    posted.resolve({ queued: true, queueDepth: 2, sendId: "queued-b" });
    await sending;
    assert.equal(
      session.state.notice,
      reason,
      `先行送信の後着応答で消さない (${status ?? "network"}: ${session.dispatched.join(" -> ")})`,
    );
  }
});

test("取消の失敗理由は操作の開始で解除し、先行する取消の成功応答では解除しない", async () => {
  // What: 解除は「利用者が次の操作を始めた時点」で起き、要求の応答を待たない。一方で、先に始めた
  // 取消の成功応答 (queueCanceled) が、後から出た失敗理由を消さないことも固定する
  const base = chatReducer(initialChatState, { type: "resync", payload: runningPayload("running") });
  const noticed = chatReducer(base, { type: "notice", text: "前の取消の失敗" });

  // 取消 A (応答待ち) を先に始める
  const pendingCancel = deferred<{ ok: true }>();
  const session = cancelWithReducer(chatReducer(noticed, { type: "clearNotice" }));
  const cancelingA = cancelQueuedMessage("queued-a", {
    sessionIdRef: session.sessionIdRef,
    snapshotSeqRef: { current: 0 },
    cancel: () => pendingCancel.promise,
    recover: async () => false,
    dispatch: session.dispatch,
  });

  // その間に取消 B が通信断で失敗する (操作の開始 → 理由)
  await cancelQueuedMessage("queued-b", {
    sessionIdRef: session.sessionIdRef,
    snapshotSeqRef: { current: 0 },
    cancel: async () => {
      throw new Error("network reset");
    },
    recover: async () => false,
    dispatch: session.dispatch,
  });
  assert.equal(session.state.notice, "network reset");

  // 先行の取消 A の成功応答が後着しても、B の理由は残る
  pendingCancel.resolve({ ok: true });
  await cancelingA;
  assert.equal(session.state.notice, "network reset", "先行する取消の成功応答で消さない");
  assert.deepEqual(
    session.dispatched,
    ["clearNotice", "clearNotice", "notice", "queueCanceled"],
    "解除は操作の開始で 1 回ずつ",
  );
});

test("送信の開始は、応答を待たずに保持している理由を解除する", async () => {
  // What: 次の操作を始めた時点で理由を消す (応答が遅れても残らない)。解除は送信の要求より前
  const session = cancelWithReducer(
    chatReducer(chatReducer(initialChatState, { type: "resync", payload: runningPayload("running") }), {
      type: "notice",
      text: "前の取消の失敗",
    }),
  );
  const posted = deferred<PostMessageResult>();
  const sending = sendChatMessage("次の依頼", {
    health: health(),
    busy: false,
    sessionIdRef: session.sessionIdRef,
    opsRef: session.opsRef,
    runStatusRef: session.runStatusRef,
    runEndSeqRef: session.runEndSeqRef,
    stateSeqRef: session.stateSeqRef,
    ensureSession: async () => "s-1",
    refreshSessions: async () => [],
    post: () => posted.promise,
    dispatch: session.dispatch,
    setSending: () => {},
    setRuntimeStatus: () => {},
  });
  await Promise.resolve();
  assert.equal(session.dispatched[0], "clearNotice", "要求を出す前に解除する");
  assert.equal(session.state.notice, undefined, "応答を待たずに消える");
  posted.resolve({ queued: false, queueDepth: 0, sendId: "queued-c", runId: "run-c" });
  await sending;
});

test("ask_user の回答は成功で ok、409 / 404 では権威ある状態を取り直す", async () => {
  const sessionIdRef = { current: "s-1" };
  const answers = [{ index: 0, selected: ["A"] }];
  let recovered = 0;
  const base = {
    sessionIdRef,
    recover: async () => {
      recovered += 1;
    },
    answer: async () => ({ ok: true as const }),
  };
  assert.deepEqual(await answerChatQuestion("call-1", answers, base), { ok: true });
  assert.equal(recovered, 0, "成功では取り直さない");

  // 別タブが先に回答した 409 / 停止・再起動で消えた 404 は、理由を返して取り直しへ収束させる
  const conflict = { ...base, answer: async () => Promise.reject(apiFailure("この質問には回答済みです", 409)) };
  assert.deepEqual(await answerChatQuestion("call-1", answers, conflict), {
    ok: false,
    error: "この質問には回答済みです",
  });
  assert.equal(recovered, 1);
  const missing = { ...base, answer: async () => Promise.reject(apiFailure("回答待ちの質問が見つかりません", 404)) };
  await answerChatQuestion("call-1", answers, missing);
  assert.equal(recovered, 2);

  // 内容の不一致 (400) や通信失敗はカード内の理由だけにし、取り直しは起こさない
  const invalid = { ...base, answer: async () => Promise.reject(apiFailure("answers must cover every question", 400)) };
  assert.deepEqual(await answerChatQuestion("call-1", answers, invalid), {
    ok: false,
    error: "answers must cover every question",
  });
  const offline = { ...base, answer: async () => Promise.reject(new Error("Failed to fetch")) };
  assert.deepEqual(await answerChatQuestion("call-1", answers, offline), { ok: false, error: "Failed to fetch" });
  assert.equal(recovered, 2);

  assert.deepEqual(await answerChatQuestion("call-1", answers, { ...base, sessionIdRef: { current: "" } }), {
    ok: false,
    error: "会話がありません",
  });
});

test("待機応答の echo は要求時の状態世代を持つ", async () => {
  // What: 要求後に resync などで状態が進んだ場合、待機スナップショットの適用可否を reducer が判定できる
  const postCalled = deferred<void>();
  const posted = deferred<PostMessageResult>();
  const stateSeqRef = { current: 0 };
  const { record, deps } = createHarness({
    stateSeqRef,
    post: () => {
      postCalled.resolve();
      return posted.promise;
    },
  });

  const sending = sendChatMessage("hello", deps);
  await postCalled.promise;
  stateSeqRef.current = 3;
  posted.resolve({ queued: true, queueDepth: 1, sendId: "send-1" });
  await sending;

  assert.deepEqual(actionsOfType(record.actions, "echoSendId"), [
    { type: "echoSendId", sendId: "send-1", stateSeq: 0, queuePosition: 1 },
  ]);
});

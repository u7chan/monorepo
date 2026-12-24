// 診断情報のクライアント側ロジック。イベントのリングバッファ (上限・セッション切替) と、
// スナップショット / 1 つの JSON への組み立てを、本文を載せない契約ごと固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { initialChatState } from "../src/lib/chatState";
import type { ChatState } from "../src/lib/chatState";
import {
  buildDiagnosticsReport,
  CLIENT_EVENT_LIMIT,
  clientSnapshotOf,
  createDiagnosticsRecorder,
  DIAGNOSTICS_KIND,
  DIAGNOSTICS_NOTE,
  diagnosticsCompareRows,
  diagnosticsDropsLine,
  diagnosticsFileName,
  diagnosticsSpaceFilters,
  diagnosticsTargetOptions,
  diagnosticsTargetSpaceId,
  rawLogConfirmRequest,
  rawLogFileName,
  summarizeEvent,
} from "../src/lib/diagnostics";
import { filterSelectMenuOptions } from "../src/lib/selectMenu";
import type { EventEntry, SessionDiagnostics, SessionSummary, ToolCall } from "../src/types";

function event(seq: number, type: EventEntry["type"] = "status"): EventEntry {
  return { seq, type, data: { state: "thinking", text: `${type}-${seq}` }, at: 1000 + seq } as EventEntry;
}

test("リングバッファは上限で古い方から落とし、落とした件数を残す", () => {
  const recorder = createDiagnosticsRecorder();
  recorder.beginSession("s-1");
  recorder.setGeneration("gen-1");
  for (let seq = 1; seq <= CLIENT_EVENT_LIMIT + 5; seq += 1) recorder.record(event(seq), "s-1", 2000 + seq);

  const state = recorder.capture();
  assert.equal(state.sessionId, "s-1");
  assert.equal(state.events.length, CLIENT_EVENT_LIMIT);
  assert.equal(state.dropped, 5);
  assert.equal(state.events[0]?.seq, 6, "古いイベントが残っている");
  assert.equal(state.events.at(-1)?.seq, CLIENT_EVENT_LIMIT + 5);
  // 受信時刻はブラウザー側、at はサーバーの発行時刻 (両方残す)
  assert.equal(state.events.at(-1)?.receivedAt, 2000 + CLIENT_EVENT_LIMIT + 5);
  assert.equal(state.events.at(-1)?.at, 1000 + CLIENT_EVENT_LIMIT + 5);
  assert.deepEqual(state.lastCursor, { generation: "gen-1", seq: CLIENT_EVENT_LIMIT + 5 });
  assert.equal(state.lastReceivedAt, 2000 + CLIENT_EVENT_LIMIT + 5);
});

test("セッションを切り替えると保持分を捨て、同じセッションでは保つ", () => {
  const recorder = createDiagnosticsRecorder();
  recorder.beginSession("s-1");
  recorder.setGeneration("gen-1");
  recorder.record(event(1), "s-1");
  recorder.recordReconnect();
  recorder.recordReconnect();

  recorder.beginSession("s-1");
  assert.equal(recorder.capture().events.length, 1, "同じセッションで捨てている");
  assert.equal(recorder.capture().reconnectCount, 2);

  recorder.beginSession("s-2");
  const state = recorder.capture();
  assert.equal(state.sessionId, "s-2");
  assert.deepEqual(state.events, []);
  assert.equal(state.dropped, 0);
  assert.equal(state.reconnectCount, 0);
  assert.equal(state.lastCursor, null);
  assert.equal(state.lastReceivedAt, null);
});

test("イベントの要約は本文を入れず、長さと件数だけを持つ", () => {
  const text = { seq: 1, type: "text", data: { delta: "とても長い本文" }, at: 1 } as EventEntry;
  assert.deepEqual(summarizeEvent(text), { chars: "とても長い本文".length });

  const toolEnd = {
    seq: 2,
    type: "tool_end",
    data: {
      id: "t-1",
      name: "ask_user",
      isError: false,
      output: "本文",
      answers: [
        { index: 0, skipped: true },
        { index: 1, selected: ["a"] },
      ],
    },
    at: 2,
  } as EventEntry;
  assert.deepEqual(summarizeEvent(toolEnd), {
    id: "t-1",
    name: "ask_user",
    isError: false,
    outputChars: 2,
    answers: 2,
    skipped: 1,
  });

  const runStart = {
    seq: 3,
    type: "run_start",
    data: { runId: "r-1", prompt: "秘密の本文", startedAt: 5 },
    at: 3,
  } as EventEntry;
  assert.deepEqual(summarizeEvent(runStart), { runId: "r-1", promptChars: 5, startedAt: 5 });

  const resync = {
    seq: 4,
    type: "resync",
    data: { sessionId: "s-1", status: "running", lastSeq: 4, run: { id: "r-1" }, queueDepth: 1, messages: [] },
    at: 4,
  } as unknown as EventEntry;
  assert.deepEqual(summarizeEvent(resync), {
    sessionId: "s-1",
    status: "running",
    lastSeq: 4,
    runId: "r-1",
    queueDepth: 1,
  });

  // live の thinking 末尾も本文なので、文字数だけを残す
  const thinking = {
    seq: 5,
    type: "status",
    data: { state: "thinking", text: "考え中…", thinking: "末尾の思考" },
    at: 5,
  } as EventEntry;
  assert.deepEqual(summarizeEvent(thinking), { state: "thinking", text: "考え中…", thinkingChars: 5 });
  const writing = {
    seq: 6,
    type: "status",
    data: { state: "writing", text: "応答を書いています…" },
    at: 6,
  } as EventEntry;
  assert.deepEqual(summarizeEvent(writing), { state: "writing", text: "応答を書いています…" });
});

test("クライアント状態のスナップショットは本文を載せず、カードの要約を持つ", () => {
  const runTool: ToolCall = {
    id: "t-1",
    name: "ask_user",
    args: '{"questions":[]}',
    isError: false,
    done: false,
    output: "回答待ち",
    questions: [{ index: 0, question: "本文" } as never, { index: 1, question: "本文" } as never],
  };
  const chat: ChatState = {
    ...initialChatState,
    sessionId: "s-1",
    runStatus: "running",
    queueDepth: 2,
    runStartedAt: 100,
    activity: "回答を待っています…",
    activityState: "tool",
    currentAssistantId: 3,
    liveToolIds: ["t-1"],
    pendingEchoIds: [1],
    clearedSendIds: ["r-old"],
    retry: { phase: "waiting", attempt: 1, maxAttempts: 2, retryAt: 500, reason: "rate_limit" },
    runError: { code: "rate_limit", text: "混雑しています" },
    runEndSeq: 4,
    runTools: { "t-1": runTool },
    bubbles: [
      {
        id: 3,
        role: "assistant",
        text: "本文",
        tools: [
          {
            id: "t-1",
            name: "ask_user",
            args: "{}",
            phase: "done",
            output: "出力",
            questions: [{ index: 0, question: "本文" } as never],
            answers: [{ index: 0, skipped: true }],
          },
        ],
        skillLoads: [],
      },
    ],
  };
  const recorder = createDiagnosticsRecorder();
  recorder.beginSession("s-1");
  recorder.setGeneration("gen-1");
  recorder.record(event(1), "s-1", 10);

  const snapshot = clientSnapshotOf(chat, recorder.capture());
  assert.equal(snapshot.sessionId, "s-1");
  assert.equal(snapshot.runStatus, "running");
  assert.equal(snapshot.queueDepth, 2);
  assert.equal(snapshot.runStartedAt, 100);
  assert.equal(snapshot.activity, "回答を待っています…");
  assert.equal(snapshot.currentAssistantId, 3);
  assert.deepEqual(snapshot.liveToolIds, ["t-1"]);
  assert.deepEqual(snapshot.pendingEchoIds, [1]);
  assert.deepEqual(snapshot.clearedSendIds, ["r-old"]);
  assert.deepEqual(snapshot.retry, {
    phase: "waiting",
    attempt: 1,
    maxAttempts: 2,
    retryAt: 500,
    reason: "rate_limit",
  });
  assert.deepEqual(snapshot.runError, { code: "rate_limit", text: "混雑しています" });
  assert.equal(snapshot.bubbles.count, 1);
  assert.equal(snapshot.bubbles.lastRole, "assistant");
  assert.equal(snapshot.history.supported, false);
  assert.equal(snapshot.events.limit, CLIENT_EVENT_LIMIT);
  assert.equal(snapshot.events.available, 1);
  assert.deepEqual(snapshot.events.lastCursor, { generation: "gen-1", seq: 1 });

  // runTools とバブル側の 2 系統を、質問数 / answers の有無 / skipped の数だけで見えるようにする
  assert.deepEqual(snapshot.runTools, [
    {
      id: "t-1",
      name: "ask_user",
      phase: "running",
      questionCount: 2,
      answerCount: 0,
      hasAnswers: false,
      skippedCount: 0,
    },
  ]);
  assert.deepEqual(snapshot.bubbleTools, [
    {
      bubbleId: 3,
      tools: [
        {
          id: "t-1",
          name: "ask_user",
          phase: "done",
          questionCount: 1,
          answerCount: 1,
          hasAnswers: true,
          skippedCount: 1,
        },
      ],
    },
  ]);
  // 本文 (質問 / 回答 / メッセージ) が 1 つも残っていない
  const json = JSON.stringify(snapshot);
  assert.ok(!json.includes("本文"), "質問 / メッセージの本文が載っている");
  assert.ok(!json.includes("回答待ち"), "ツール出力の本文が載っている");
});

function serverDiagnostics(): SessionDiagnostics {
  return {
    kind: "u7agent-session-diagnostics",
    version: 1,
    sessionId: "s-1",
    capturedAt: 1000,
    eventGeneration: "gen-1",
    lastSeq: 7,
    status: "running",
    meta: {
      spaceId: "default",
      agentId: "agent-general",
      workdir: "",
      createdAt: 1,
      lastUsedAt: 1,
      messageCount: 2,
      notify: false,
      pinned: false,
      sendsDirty: false,
    },
    queue: { depth: 0, sendIds: [] },
    run: null,
    questions: [],
    events: { limit: 500, maxBytes: 1, available: 3, items: [], dropped: 1, truncated: 2 },
    raw: { available: true, bytes: 10 },
  };
}

test("1 つの JSON は自己記述を持ち、取れない側は理由を残す", () => {
  const recorder = createDiagnosticsRecorder();
  recorder.beginSession("s-1");
  recorder.setGeneration("gen-1");
  recorder.record(event(7), "s-1", 20);
  recorder.recordReconnect();

  const report = buildDiagnosticsReport({
    sessionId: "s-1",
    openSessionId: "s-1",
    chat: { ...initialChatState, sessionId: "s-1", runStatus: "running" },
    recorder: recorder.capture(),
    server: serverDiagnostics(),
    clientBuild: "test@1",
    capturedAt: 5000,
  });
  assert.equal(report.kind, DIAGNOSTICS_KIND);
  assert.equal(report.version, 1);
  assert.equal(report.note, DIAGNOSTICS_NOTE);
  assert.equal(report.capturedAt, 5000);
  assert.equal(report.clientBuild, "test@1");
  assert.equal(report.eventGeneration, "gen-1");
  assert.equal(report.lastSeq, 7);
  assert.equal(report.reconnectCount, 1);
  assert.equal(report.drops.server, 1);
  assert.equal(report.drops.serverTruncated, 2);
  assert.equal(report.drops.client, 0);
  assert.equal(report.client?.runStatus, "running");
  assert.equal(report.clientUnavailable, null);
  assert.equal(diagnosticsDropsLine(report), "省略: サーバー 1 件 / クライアント 0 件 / 切り詰め: 2 件");

  // 開いていない会話ではクライアント状態を付けず、理由を残す
  const other = buildDiagnosticsReport({
    sessionId: "s-1",
    openSessionId: "s-2",
    chat: { ...initialChatState, sessionId: "s-2" },
    recorder: recorder.capture(),
    server: null,
    serverError: "HTTP 500",
    clientBuild: "test@1",
  });
  assert.equal(other.client, null);
  assert.equal(other.clientUnavailable, "not-open");
  assert.equal(other.server, null);
  assert.equal(other.serverError, "HTTP 500");
});

test("別の会話の診断には、対象 server の相関キーを使い他会話の観測値を持ち込まない", () => {
  const recorder = createDiagnosticsRecorder();
  recorder.beginSession("s-a");
  recorder.setGeneration("a-gen");
  recorder.record(event(120), "s-a", 10);
  recorder.recordReconnect();
  recorder.record(event(1), "s-a", 11);
  for (let seq = 0; seq < CLIENT_EVENT_LIMIT; seq += 1) recorder.record(event(200 + seq), "s-a", 20 + seq);
  assert.equal(recorder.capture().dropped > 0, true, "上限で落ちていない");

  const report = buildDiagnosticsReport({
    sessionId: "s-b",
    openSessionId: "s-a",
    chat: { ...initialChatState, sessionId: "s-a", runStatus: "running" },
    recorder: recorder.capture(),
    server: {
      ...serverDiagnostics(),
      sessionId: "s-b",
      eventGeneration: "b-gen",
      lastSeq: 7,
      events: { ...serverDiagnostics().events, dropped: 0, truncated: 0 },
    },
    clientBuild: "test@1",
  });
  assert.equal(report.client, null);
  assert.equal(report.clientUnavailable, "not-open");
  assert.equal(report.eventGeneration, "b-gen", "他会話の世代が相関キーへ入っている");
  assert.equal(report.lastSeq, 7, "他会話の seq が相関キーへ入っている");
  assert.equal(report.reconnectCount, 0, "他会話の再接続回数が入っている");
  assert.equal(report.drops.client, 0, "他会話の省略件数が入っている");
  assert.equal(diagnosticsDropsLine(report), "");
});

test("カーソルは payload の seed で埋まり、世代が変わったら新しい世代の seq へ戻る", () => {
  const recorder = createDiagnosticsRecorder();
  // 会話を開いた直後 (SSE イベント前) は payload の位置を相関キーにする
  recorder.seedCursor("s-1", "gen-1", 42);
  assert.deepEqual(recorder.capture().lastCursor, { generation: "gen-1", seq: 42 });

  // 再起動 / sweep で世代が変わったら、旧世代の seq を残さない (実在しないカーソルを報告しない)
  recorder.setGeneration("gen-2");
  assert.deepEqual(recorder.capture().lastCursor, { generation: "gen-2", seq: 0 });
  recorder.record({ seq: 3, type: "status", data: { state: "thinking", text: "g" }, at: 3 } as EventEntry, "s-1", 30);
  assert.deepEqual(recorder.capture().lastCursor, { generation: "gen-2", seq: 3 });

  // 別セッションのイベントは記録しない (切替直後の旧接続を混ぜない)
  recorder.record(event(9), "s-1", 40);
  recorder.record(event(99), "s-other", 41);
  const state = recorder.capture();
  assert.equal(state.events.at(-1)?.seq, 9);
  assert.deepEqual(state.lastCursor, { generation: "gen-2", seq: 9 });
});

test("生ログの確認は開示のリスクを伝え、danger にはしない", () => {
  const request = rawLogConfirmRequest("決済画面の検証");
  assert.equal(request.kind, "confirm");
  assert.equal(request.confirmLabel, "ダウンロードする");
  assert.deepEqual(request.subject, { label: "対象の会話", value: "決済画面の検証" });
  assert.ok(
    request.body?.some((line) => line.includes("生のまま")),
    "生の値を含む注意が本文に無い",
  );
  assert.notEqual(request.danger, true, "開示の確認を danger トーンにしている");
  assert.equal(rawLogConfirmRequest("").subject, undefined);
});

test("省略の 1 行は、落ちた件数と切り詰めた件数を報告する", () => {
  const truncated = { ...serverDiagnostics(), events: { ...serverDiagnostics().events, dropped: 0, truncated: 2 } };
  const report = buildDiagnosticsReport({
    sessionId: "s-1",
    openSessionId: "s-1",
    chat: { ...initialChatState, sessionId: "s-1" },
    recorder: createDiagnosticsRecorder().capture(),
    server: truncated,
    clientBuild: "test@1",
  });
  assert.equal(diagnosticsDropsLine(report), "省略: サーバー 0 件 / クライアント 0 件 / 切り詰め: 2 件");

  // 省略が無いときは空文字 (呼び出し側の結果行に行を足さない)
  const clean = { ...serverDiagnostics(), events: { ...serverDiagnostics().events, dropped: 0, truncated: 0 } };
  const cleanReport = buildDiagnosticsReport({
    sessionId: "s-1",
    openSessionId: "s-1",
    chat: { ...initialChatState, sessionId: "s-1" },
    recorder: createDiagnosticsRecorder().capture(),
    server: clean,
    clientBuild: "test@1",
  });
  assert.equal(diagnosticsDropsLine(cleanReport), "");
});

test("保存名は <id8>-<yyyymmdd-hhmm> を持つ", () => {
  const at = new Date(2026, 9, 12, 8, 5).getTime();
  assert.equal(diagnosticsFileName("3f2b9a1c7d", at), "u7agent-diagnostics-3f2b9a1c-20261012-0805.json");
  assert.equal(rawLogFileName("3f2b9a1c7d", at), "u7agent-raw-3f2b9a1c-20261012-0805.jsonl");
});

test("突き合わせは値を並べるだけで、取れない側は — にする", () => {
  const rows = diagnosticsCompareRows(serverDiagnostics(), null);
  assert.deepEqual(
    rows.map((row) => [row.label, row.server, row.client]),
    [
      ["状態", "running", "—"],
      ["キュー深度", "0", "—"],
      ["実行中の run id", "—", "—"],
      ["最終 seq", "7", "—"],
      ["世代", "gen-1", "—"],
      ["イベント保持", "3", "—"],
      ["省略（イベント）", "1", "—"],
      ["切り詰め（data）", "2", "—"],
      ["再接続", "—", "—"],
    ],
  );
});

function summary(overrides: Partial<SessionSummary> & { sessionId: string }): SessionSummary {
  return {
    spaceId: "default",
    title: overrides.sessionId,
    titleSummary: { origin: "auto" },
    agentId: "agent-1",
    agentName: "実装役",
    status: "completed",
    queueDepth: 0,
    notify: false,
    pinned: false,
    canHandoff: true,
    hasRawLog: true,
    messageCount: 1,
    createdAt: 1,
    lastUsedAt: 1,
    serveCommand: null,
    ...overrides,
  };
}

const SPACES = [
  { id: "default", name: "既定", createdAt: 0 },
  { id: "dev", name: "開発補助", createdAt: 1 },
];

test("診断の対象は開いている会話→現在のスペース→他のスペースの順に並ぶ", () => {
  const sessions = [
    summary({ sessionId: "open" }),
    summary({ sessionId: "same", title: "同じスペースの会話" }),
    summary({ sessionId: "dev", spaceId: "dev", title: "別スペースの会話", agentName: "調査役" }),
  ];
  const options = diagnosticsTargetOptions({
    sessions,
    openSessionId: "open",
    spaces: SPACES,
    currentSpaceId: "default",
  });
  assert.deepEqual(
    options.map((option) => [option.value, option.group, option.description]),
    [
      ["open", "このタブで開いている会話", "既定（このタブで開いています）"],
      ["same", "既定（現在のスペース）\u20031 件", "実装役"],
      ["dev", "開発補助\u20031 件", "調査役"],
    ],
    "開いている会話を別のグループへ重複させない",
  );
  assert.deepEqual(
    options.map((option) => option.groupKey),
    ["open", "space:default", "space:dev"],
    "グループの識別子は表示名と分ける",
  );
});

test("追加スペースが現在地なら、そのスペースを既定より先に出す", () => {
  const options = diagnosticsTargetOptions({
    sessions: [
      summary({ sessionId: "dev-open", spaceId: "dev" }),
      summary({ sessionId: "dev-other", spaceId: "dev" }),
      summary({ sessionId: "default-1" }),
    ],
    openSessionId: "dev-open",
    spaces: SPACES,
    currentSpaceId: "dev",
  });
  assert.deepEqual(
    options.map((option) => [option.value, option.group]),
    [
      ["dev-open", "このタブで開いている会話"],
      ["dev-other", "開発補助（現在のスペース）\u20031 件"],
      ["default-1", "既定\u20031 件"],
    ],
  );
});

test("スペースで絞るとそのスペースだけを出し、別スペースのときは開いている会話を固定しない", () => {
  const sessions = [
    summary({ sessionId: "open" }),
    summary({ sessionId: "dev-1", spaceId: "dev" }),
    summary({ sessionId: "dev-2", spaceId: "dev" }),
  ];
  const options = diagnosticsTargetOptions({
    sessions,
    openSessionId: "open",
    spaces: SPACES,
    currentSpaceId: "default",
    filterSpaceId: "dev",
  });
  assert.deepEqual(
    options.map((option) => option.value),
    ["dev-1", "dev-2"],
  );
  assert.equal(options[0]?.group, "開発補助\u20032 件");
});

test("開いている会話は所属スペース名でも検索できる", () => {
  const options = diagnosticsTargetOptions({
    sessions: [summary({ sessionId: "open", spaceId: "dev" }), summary({ sessionId: "dev-1", spaceId: "dev" })],
    openSessionId: "open",
    spaces: SPACES,
    currentSpaceId: "dev",
  });
  assert.match(options[0]?.description ?? "", /開発補助/);
  assert.equal(
    filterSelectMenuOptions(options, "開発補助").some((option) => option.value === "open"),
    true,
    "固定見出しの開いている会話も所属名で引ける",
  );
});

test("同名のスペースは ID で別グループにする", () => {
  const sameNameSpaces = [
    { id: "a", name: "同名", createdAt: 0 },
    { id: "b", name: "同名", createdAt: 1 },
  ];
  const options = diagnosticsTargetOptions({
    sessions: [summary({ sessionId: "a-1", spaceId: "a" }), summary({ sessionId: "b-1", spaceId: "b" })],
    openSessionId: "",
    spaces: sameNameSpaces,
    currentSpaceId: "a",
  });
  assert.deepEqual(
    options.map((option) => [option.value, option.group, option.groupKey]),
    [
      ["a-1", "同名（現在のスペース）\u20031 件", "space:a"],
      ["b-1", "同名\u20031 件", "space:b"],
    ],
  );
});

test("所属が無い旧データは既定へ寄せ、spaces に無い所属は不明なスペースとして残す", () => {
  const sessions = [
    summary({ sessionId: "legacy", spaceId: undefined }),
    summary({ sessionId: "unknown", spaceId: "gone" }),
  ];
  const options = diagnosticsTargetOptions({
    sessions,
    openSessionId: "",
    spaces: SPACES,
    currentSpaceId: "default",
  });
  assert.deepEqual(
    options.map((option) => [option.value, option.group]),
    [
      ["legacy", "既定（現在のスペース）\u20031 件"],
      ["unknown", "不明なスペース\u20031 件"],
    ],
  );
});

test("スペースの絞り込みは会話のあるスペースだけを件数つきで返す", () => {
  const sessions = [
    summary({ sessionId: "open" }),
    summary({ sessionId: "same" }),
    summary({ sessionId: "dev", spaceId: "dev" }),
    summary({ sessionId: "ghost", spaceId: "gone" }),
  ];
  assert.deepEqual(
    diagnosticsSpaceFilters({ sessions, spaces: SPACES, currentSpaceId: "default" }),
    [
      { id: "default", name: "既定", count: 2, current: true },
      { id: "dev", name: "開発補助", count: 1, current: false },
    ],
    "不明なスペースは一覧のチップにしない",
  );
  assert.deepEqual(
    diagnosticsSpaceFilters({ sessions, spaces: SPACES, currentSpaceId: "dev" }),
    [
      { id: "dev", name: "開発補助", count: 1, current: true },
      { id: "default", name: "既定", count: 2, current: false },
    ],
    "現在のスペースをチップの先頭に出す",
  );
});

test("開いている会話が無いときは固定のグループを作らない", () => {
  const options = diagnosticsTargetOptions({
    sessions: [summary({ sessionId: "s-1" })],
    openSessionId: "",
    spaces: SPACES,
    currentSpaceId: "default",
  });
  assert.deepEqual(
    options.map((option) => option.value),
    ["s-1"],
  );
});

test("対象の所属は一覧から引き、一覧に無いときだけ現在のスペースへ倒す", () => {
  const sessions = [
    summary({ sessionId: "dev", spaceId: "dev" }),
    summary({ sessionId: "legacy", spaceId: undefined }),
  ];
  assert.equal(
    diagnosticsTargetSpaceId({ sessions, sessionId: "dev", currentSpaceId: "default" }),
    "dev",
    "別スペースの会話はその所属を使う",
  );
  assert.equal(
    diagnosticsTargetSpaceId({ sessions, sessionId: "legacy", currentSpaceId: "dev" }),
    "default",
    "spaceId の無い旧データは既定スペースへ寄せる",
  );
  assert.equal(
    diagnosticsTargetSpaceId({ sessions, sessionId: "missing", currentSpaceId: "dev" }),
    "dev",
    "一覧に無いときだけ現在のスペースへ倒す",
  );
});

// egress ポリシーの契約: モード解決 / 承認のメモリ / 許可ポートの切り替え / 承認ツール / 投影 / 回答の往復。
// 実ネットワークへは出ない (サンドボックスの Landlock は landlock-exec.py 側の検査で担保する)。
import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAgentCatalog } from "../src/agents";
import { validateAskUserAnswers } from "../src/ask-user-tool";
import {
  NetworkAccessApprovals,
  effectiveNetworkMode,
  looksBlockedByPolicy,
  networkAccessMode,
} from "../src/network-access";
import {
  REQUEST_NETWORK_ACCESS_TOOL_NAME,
  createRequestNetworkAccessToolDefinitions,
  deriveNetworkAccessQuestions,
  networkAccessQuestions,
  withRequestNetworkAccessTool,
  type NetworkAccessHost,
} from "../src/request-network-access-tool";
import { LANDLOCK_ALLOWED_PORTS, LANDLOCK_PORTS_WITHOUT_HTTPS, landlockAllowedPorts } from "../src/sandbox/landlock";
import type { AskUserAnswer, AskUserQuestion, MessageMetrics, SSEEventType } from "../src/schema";
import { askUserAnswersOf, askUserQuestionsOf, projectMessages } from "../src/session-projection";
import { createSecretMasker } from "../src/redact";
import { createRunEventBridge } from "../src/run-events";
import type { SandboxWorkspaceClient } from "../src/sandbox/client";
import { SessionStore, type PiRuntimeLike, type PiSessionLike, type SessionRecord } from "../src/sessions";
import { asPiBff, createStubPi, waitFor } from "./stub-pi";

const CWD = "/tmp/project";
const masker = createSecretMasker([]);

/** 実 SDK と同じく、渡された id をそのままセッション id にする */
function sessionStub(sessionId = "pi-network-access"): PiSessionLike {
  return {
    sessionId,
    model: { provider: "stub", id: "stub-model" },
    thinkingLevel: "low",
    messages: [],
    isStreaming: false,
    disposed: false,
    get isIdle() {
      return true;
    },
    supportsThinking: () => true,
    getAvailableThinkingLevels: () => ["low"],
    setThinkingLevel() {},
    async setModel() {},
    subscribe() {
      return () => {};
    },
    async abort() {},
    dispose() {},
    async prompt() {},
  } as unknown as PiSessionLike;
}

function createStore(options: { storeDir?: string } = {}): SessionStore {
  return new SessionStore({
    pi: {
      createSession: async (input?: { sessionId?: string }) => ({ session: sessionStub(input?.sessionId) }),
    } as unknown as PiRuntimeLike,
    catalog: createAgentCatalog(),
    masker,
    rootCwd: CWD,
    ...(options.storeDir === undefined
      ? {}
      : {
          storeDir: options.storeDir,
          // 永続化すると作業フォルダの作成が要る。実ファイルは使わないので、呼び出しだけ受ける
          workspace: { createDir: async (path: string) => ({ path }) } as unknown as SandboxWorkspaceClient,
        }),
  });
}

/** 承認の質問を返すだけのホスト。`ask` の呼び出し回数を記録する */
function createHost(options: {
  mode?: "allow" | "ask" | "deny";
  answers?: AskUserAnswer[];
  reject?: boolean;
  denied?: boolean;
  approved?: boolean;
}): NetworkAccessHost & { calls: number } {
  const host = {
    calls: 0,
    allows: () => false,
    mode: () => options.mode ?? "ask",
    isApproved: () => options.approved === true,
    isDenied: () => options.denied === true,
    async ask(): Promise<AskUserAnswer[]> {
      host.calls += 1;
      if (options.reject) throw new Error("aborted");
      return options.answers ?? [{ index: 0, approval: true }];
    },
  };
  return host;
}

/** カードを開いて拒否の回答を返す (拒否の記録は回答の受理時に入る) */
async function denyHost(
  store: SessionStore,
  host: NetworkAccessHost,
  record: SessionRecord,
  toolCallId: string,
  target: string,
): Promise<void> {
  const pending = host.ask(record.id, toolCallId, networkAccessQuestions("r", target), undefined);
  store.answerQuestion(record, toolCallId, [{ index: 0, approval: false }]);
  await pending;
}

test("モードは env から解決し、未知の値は allow に倒す", () => {
  assert.equal(networkAccessMode(undefined), "allow");
  assert.equal(networkAccessMode(""), "allow");
  assert.equal(networkAccessMode("  ALLOW  "), "allow");
  assert.equal(networkAccessMode("ask"), "ask");
  assert.equal(networkAccessMode(" ASK "), "ask");
  assert.equal(networkAccessMode("deny"), "deny");
  // 設定ミスで bash の通信を止めない (既定は後方互換の allow)
  assert.equal(networkAccessMode("block"), "allow");
  assert.equal(networkAccessMode("1"), "allow");
});

test("承認はセッション単位で、モードごとに allow / ask / deny の意味が変わる", () => {
  const approvals = new NetworkAccessApprovals();
  assert.equal(approvals.allows("a", "allow"), true);
  assert.equal(approvals.allows("a", "ask"), false);
  assert.equal(approvals.allows("a", "deny"), false);

  approvals.approve("a");
  assert.equal(approvals.allows("a", "ask"), true);
  // deny は承認しても開かない
  assert.equal(approvals.allows("a", "deny"), false);
  // 別セッションへ漏れない
  assert.equal(approvals.allows("b", "ask"), false);

  approvals.revoke("a");
  assert.equal(approvals.allows("a", "ask"), false);
  assert.equal(approvals.isApproved("a"), false);
});

test("許可ポートは networkAccess が偽のときだけ 443 を落とす", () => {
  assert.equal(landlockAllowedPorts(true), LANDLOCK_ALLOWED_PORTS);
  assert.equal(landlockAllowedPorts(false), LANDLOCK_PORTS_WITHOUT_HTTPS);
  assert.match(LANDLOCK_ALLOWED_PORTS, /(^|,)443(,|$)/);
  assert.doesNotMatch(LANDLOCK_PORTS_WITHOUT_HTTPS, /(^|,)443(,|$)/);
  // ローカルサーバーと同梱ブラウザは承認と無関係に使える
  for (const port of ["8080", "18000-18099", "18100-18199"]) {
    assert.match(LANDLOCK_PORTS_WITHOUT_HTTPS, new RegExp(port.replace("-", "\\-")));
  }
});

test("承認の質問は reason から固定 1 問を組み立て、選択肢は BFF が決める", () => {
  const [question] = networkAccessQuestions("registry.npmjs.org から依存を取る");
  assert.equal(question?.type, "choice");
  assert.equal(question?.multiSelect, undefined);
  assert.deepEqual(
    question?.options?.map((option) => option.label),
    ["許可", "拒否"],
  );
  assert.match(question?.question ?? "", /この通信を許可しますか？/);
  assert.match(question?.question ?? "", /registry\.npmjs\.org から依存を取る/);
  // reason の省略は空文字と同じ (説明の無い承認要求を許す)
  assert.deepEqual(deriveNetworkAccessQuestions({}), networkAccessQuestions(""));
  assert.equal(deriveNetworkAccessQuestions({ reason: 1 }), undefined);
  assert.equal(deriveNetworkAccessQuestions(null), undefined);
  // 長すぎる reason は質問文の上限で切る
  const [long] = networkAccessQuestions("x".repeat(1000));
  assert.equal(long?.question.length, "この通信を許可しますか？\n\n".length + 500);
});

test("接続先は host 引数を正規化して持ち、未指定なら reason から拾う", () => {
  const [direct] = networkAccessQuestions("記事を取得する", "https://ja.wikipedia.org/wiki/x?q=1");
  assert.equal(direct?.host, "ja.wikipedia.org");
  assert.equal(direct?.header, "外部通信の許可");
  // ポートはチップに出さない (承認で開くのは 443 だけ)
  assert.equal(networkAccessQuestions("記事を取得する", "example.com:8443")[0]?.host, "example.com");
  // 資格情報は接続先として出さない
  assert.equal(
    networkAccessQuestions("記事を取得する", "https://user:pass@example.com:8443/private")[0]?.host,
    "example.com",
  );
  assert.equal(networkAccessQuestions("記事を取得する", "not a host")[0]?.host, undefined);
  // 理由文にだけホストがある旧い要求でも、接続先のチップを出せる
  assert.equal(networkAccessQuestions("ja.wikipedia.org の記事を取得する")[0]?.host, "ja.wikipedia.org");
  assert.equal(networkAccessQuestions("記事を取得する")[0]?.host, undefined);
  assert.deepEqual(
    deriveNetworkAccessQuestions({ reason: "記事を取得する", host: "ja.wikipedia.org" }),
    networkAccessQuestions("記事を取得する", "ja.wikipedia.org"),
  );
  assert.equal(deriveNetworkAccessQuestions({ reason: "r", host: 1 }), undefined);
});

test("拒否済みカードからの許可は承認を立て、押したホストの拒否だけを消す", async () => {
  const previous = process.env.PI_SANDBOX_NETWORK_POLICY;
  process.env.PI_SANDBOX_NETWORK_POLICY = "ask";
  try {
    const store = createStore();
    const record = await store.create();
    const host = store.networkAccessHost();
    const generation = store.inputGeneration(record.id);
    await denyHost(store, host, record, "call-1", "example.com");
    await denyHost(store, host, record, "call-2", "other.example");
    assert.equal(host.isDenied(record.id, "example.com"), true);

    // カードの接続先は表記ゆれを含み得る。正規化して記録と突き合わせる
    const result = store.approveDeniedNetworkAccess(record, "https://Example.com:443/path");
    assert.deepEqual(result, { status: "ok", host: "Example.com", mode: "ask" });
    assert.equal(host.allows(record.id), true, "押した後は exec が 443 を開ける");
    assert.equal(
      store.networkAccess.isDenied(record.id, "example.com", generation),
      false,
      "押したホストの拒否は消える",
    );
    assert.equal(
      store.networkAccess.isDenied(record.id, "other.example", generation),
      true,
      "別ホストの拒否記録は消さない",
    );
    // 承認済みが拒否の抑止より先に効く (同じ会話で別ホストを聞き直さない)
    assert.equal(store.showsNetworkAccessCard(record.id, { reason: "r", host: "other.example" }), false);
    assert.deepEqual(store.payload(record).networkAccess, { mode: "ask", approved: true, approval: "ask" });
  } finally {
    if (previous === undefined) delete process.env.PI_SANDBOX_NETWORK_POLICY;
    else process.env.PI_SANDBOX_NETWORK_POLICY = previous;
  }
});

test("拒否の記録が無くても許可へ変えられるが、不正なホストと deny モードは断る", async () => {
  const previous = process.env.PI_SANDBOX_NETWORK_POLICY;
  process.env.PI_SANDBOX_NETWORK_POLICY = "ask";
  try {
    const store = createStore();
    const record = await store.create();
    assert.equal(store.approveDeniedNetworkAccess(record, "not a host").status, "invalid-host");
    assert.equal(store.approveDeniedNetworkAccess(record, "").status, "invalid-host");
    assert.equal(store.networkAccessHost().allows(record.id), false, "断った要求では開かない");

    // 再起動で拒否の記録は消えるが、履歴の拒否カードからは許可へ変えられる
    assert.equal(store.approveDeniedNetworkAccess(record, "example.com").status, "ok");
    assert.equal(store.networkAccessHost().allows(record.id), true);

    process.env.PI_SANDBOX_NETWORK_POLICY = "deny";
    const denied = createStore();
    const deniedRecord = await denied.create();
    assert.equal(denied.approveDeniedNetworkAccess(deniedRecord, "example.com").status, "disabled");
    assert.equal(denied.networkAccessHost().allows(deniedRecord.id), false, "deny は承認しても開かない");
  } finally {
    if (previous === undefined) delete process.env.PI_SANDBOX_NETWORK_POLICY;
    else process.env.PI_SANDBOX_NETWORK_POLICY = previous;
  }
});

test("承認の変更 (回答・停止) は resync で配り、押したカードを許可済みのままにしない", async () => {
  const previous = process.env.PI_SANDBOX_NETWORK_POLICY;
  process.env.PI_SANDBOX_NETWORK_POLICY = "ask";
  try {
    const store = createStore();
    const record = await store.create();
    const events: { type: SSEEventType; data: Record<string, unknown> }[] = [];
    store.subscribe(record, `${record.generation}:0`, (entry) => events.push(entry));
    const host = store.networkAccessHost();

    // 通常のカードで許可した場合も、拒否済みカードの導線を持つクライアントへ状態を配る
    const pending = host.ask(record.id, "call-1", networkAccessQuestions("r", "example.com"), undefined);
    assert.equal(store.answerQuestion(record, "call-1", [{ index: 0, approval: true }]).status, "ok");
    await pending;
    const approved = events.filter((entry) => entry.type === "resync")[0];
    assert.ok(approved, "承認の受理で resync を配る");
    assert.deepEqual((approved.data as { networkAccess?: unknown }).networkAccess, {
      mode: "ask",
      approved: true,
      approval: "ask",
    });

    // 停止で承認を失効したら、押したカードを「許可済み」のままにしない
    events.length = 0;
    await store.stop(record);
    const revoked = events.filter((entry) => entry.type === "resync")[0];
    assert.ok(revoked, "承認が変わった停止で resync を配る");
    assert.deepEqual((revoked.data as { networkAccess?: unknown }).networkAccess, {
      mode: "ask",
      approved: false,
      approval: "ask",
    });
  } finally {
    if (previous === undefined) delete process.env.PI_SANDBOX_NETWORK_POLICY;
    else process.env.PI_SANDBOX_NETWORK_POLICY = previous;
  }
});

test("承認済みの会話ではカードを出さず、同じ操作の再実行を促す", async () => {
  const host = createHost({ mode: "ask", approved: true });
  const [tool] = createRequestNetworkAccessToolDefinitions({ enabled: true, sessionId: () => "s1", host });
  const result = (await tool?.execute(
    "call-1",
    { reason: "r", host: "example.com" },
    undefined,
    undefined,
    {} as never,
  )) as {
    content: { text?: string }[];
    details: { answers: AskUserAnswer[]; notAsked?: boolean };
    isError?: boolean;
  };
  assert.equal(host.calls, 0, "承認済みなら聞き直さない");
  assert.match(result.content[0]?.text ?? "", /許可済み/);
  assert.equal(result.isError, undefined, "承認済みは失敗ではない");
  assert.deepEqual(result.details.answers, []);
  assert.equal(result.details.notAsked, true, "履歴の投影にカードを残さない");
});

test("allow と deny では質問せず、ask だけがホストへ委譲する", async () => {
  const allowHost = createHost({ mode: "allow" });
  const [allowTool] = createRequestNetworkAccessToolDefinitions({
    enabled: true,
    sessionId: () => "s1",
    host: allowHost,
  });
  const allowResult = (await allowTool?.execute("call-1", { reason: "r" }, undefined, undefined, {} as never)) as {
    content: { text?: string }[];
    details: { answers: AskUserAnswer[] };
    isError?: boolean;
  };
  assert.equal(allowHost.calls, 0);
  assert.match(allowResult.content[0]?.text ?? "", /承認なしで許可/);
  assert.equal(allowResult.isError, undefined);

  const denyHost = createHost({ mode: "deny" });
  const [denyTool] = createRequestNetworkAccessToolDefinitions({
    enabled: true,
    sessionId: () => "s1",
    host: denyHost,
  });
  const denyResult = (await denyTool?.execute("call-1", { reason: "r" }, undefined, undefined, {} as never)) as {
    isError?: boolean;
  };
  assert.equal(denyHost.calls, 0);
  assert.equal(denyResult.isError, true);

  const askHost = createHost({ mode: "ask", answers: [{ index: 0, approval: false }] });
  const [askTool] = createRequestNetworkAccessToolDefinitions({ enabled: true, sessionId: () => "s1", host: askHost });
  const askResult = (await askTool?.execute(
    "call-1",
    { reason: "r", host: "example.com" },
    undefined,
    undefined,
    {} as never,
  )) as {
    content: { text?: string }[];
    details: { questions: AskUserQuestion[]; answers: AskUserAnswer[] };
  };
  assert.equal(askHost.calls, 1);
  assert.match(askResult.content[0]?.text ?? "", /拒否/);
  assert.deepEqual(askResult.details.answers, [{ index: 0, approval: false }]);
  assert.equal(askResult.details.questions.length, 1);
});

test("承認待ちの停止では details を残し、承認は確定しない", async () => {
  const host = createHost({ mode: "ask", reject: true });
  const [tool] = createRequestNetworkAccessToolDefinitions({ enabled: true, sessionId: () => "s1", host });
  const result = (await tool?.execute(
    "call-1",
    { reason: "r", host: "example.com" },
    undefined,
    undefined,
    {} as never,
  )) as {
    content: { text?: string }[];
    details: { answers: AskUserAnswer[] };
    isError?: boolean;
  };
  assert.equal(result.isError, true);
  assert.match(result.content[0]?.text ?? "", /停止/);
  assert.deepEqual(result.details.answers, []);
});

test("登録名は enabled のときだけ足す", () => {
  assert.deepEqual(withRequestNetworkAccessTool(["read"], true), ["read", REQUEST_NETWORK_ACCESS_TOOL_NAME]);
  assert.deepEqual(withRequestNetworkAccessTool(["read"], false), ["read"]);
});

test("投影は reason から同じ質問を出し、承認の真偽を落とさない", () => {
  const questions = askUserQuestionsOf(REQUEST_NETWORK_ACCESS_TOOL_NAME, { reason: "r" }, masker);
  assert.equal(questions?.length, 1);
  assert.match(questions?.[0]?.question ?? "", /この通信を許可しますか？/);

  assert.deepEqual(
    askUserAnswersOf(REQUEST_NETWORK_ACCESS_TOOL_NAME, { answers: [{ index: 0, approval: true }] }, masker),
    [{ index: 0, approval: true }],
  );
  // false を undefined (未回答) と混同しない
  assert.deepEqual(
    askUserAnswersOf(REQUEST_NETWORK_ACCESS_TOOL_NAME, { answers: [{ index: 0, approval: false }] }, masker),
    [{ index: 0, approval: false }],
  );
  // ask_user の投影は従来どおり
  assert.equal(askUserQuestionsOf("ask_user", { questions: [{ question: "q" }] }, masker)?.length, 1);
  assert.equal(askUserAnswersOf("ask_user", { answers: [{ index: 0, text: "a" }] }, masker)?.[0]?.text, "a");
});

test("承認の投影は host / reason を正規化の前にマスクし、資格情報を DTO に残さない", () => {
  const secret = "https://sample-user:dummy-secret-value@registry.example.com/private";
  const secretMasker = createSecretMasker([secret]);

  const fromHost = askUserQuestionsOf(
    REQUEST_NETWORK_ACCESS_TOOL_NAME,
    { host: secret, reason: "依存取得" },
    secretMasker,
  );
  assert.equal(fromHost?.length, 1);
  assert.doesNotMatch(JSON.stringify(fromHost), /dummy-secret-value|sample-user/);

  // 理由文の秘密 URL も、正規化より前にマスクしてからホスト名を拾う
  const fromReason = askUserQuestionsOf(
    REQUEST_NETWORK_ACCESS_TOOL_NAME,
    { reason: `${secret} を registry.example.com から取る` },
    secretMasker,
  );
  assert.doesNotMatch(JSON.stringify(fromReason), /dummy-secret-value|sample-user/);
  assert.equal(fromReason?.[0]?.host, "registry.example.com");
});

test("承認は承認ツールの回答だけで受け付け、他の項目とは排他", () => {
  const questions: AskUserQuestion[] = [{ question: "この通信を許可しますか？", type: "choice" }];
  assert.equal(validateAskUserAnswers(questions, [{ index: 0, approval: true }], "network_access"), undefined);
  assert.equal(validateAskUserAnswers(questions, [{ index: 0, approval: false }], "network_access"), undefined);
  // 回答しないも「未承認」として通す
  assert.equal(validateAskUserAnswers(questions, [{ index: 0, skipped: true }], "network_access"), undefined);
  assert.match(validateAskUserAnswers(questions, [{ index: 0 }], "network_access") ?? "", /needs approval/);
  assert.match(
    validateAskUserAnswers(questions, [{ index: 0, approval: true, text: "x" }], "network_access") ?? "",
    /cannot be combined/,
  );
  // ask_user 側に approval が来たら 400
  assert.match(validateAskUserAnswers(questions, [{ index: 0, approval: true }], "ask_user") ?? "", /only accepted/);
  // 既存の ask_user は selected + text の同時指定を引き続き通す
  assert.equal(validateAskUserAnswers(questions, [{ index: 0, selected: ["A"], text: "補足" }]), undefined);
});

test("承認は回答の受理時に記録し、拒否・停止・削除で未承認へ戻る", async () => {
  const store = createStore();
  const record = await store.create();
  const host = store.networkAccessHost();
  assert.equal(host.mode(record.id), "allow");

  // 承認ツールの待機を開き、approval: true で承認される
  const questions = networkAccessQuestions("r");
  const pending = host.ask(record.id, "call-1", questions, undefined);
  assert.equal(store.answerQuestion(record, "call-1", [{ index: 0, approval: true }]).status, "ok");
  assert.deepEqual(await pending, [{ index: 0, approval: true }]);
  assert.equal(store.networkAccess.isApproved(record.id), true);

  // ask_user の待機に approval を送ると 400 (種別は pending 側で決まる)
  const asked = store.askUserHost().ask(record.id, "call-2", [{ question: "q" }], undefined);
  const rejected = store.answerQuestion(record, "call-2", [{ index: 0, approval: true }]);
  assert.equal(rejected.status, "invalid");
  store.answerQuestion(record, "call-2", [{ index: 0, text: "ok" }]);
  await asked;

  // 拒否で未承認へ戻る
  const denied = host.ask(record.id, "call-3", questions, undefined);
  store.answerQuestion(record, "call-3", [{ index: 0, approval: false }]);
  await denied;
  assert.equal(store.networkAccess.isApproved(record.id), false);

  // 承認 → 停止で未承認
  store.networkAccess.approve(record.id);
  await store.stop(record);
  assert.equal(store.networkAccess.isApproved(record.id), false);

  // 承認 → 削除で未承認 (record は消えるが、同じ id の再利用へ持ち越さない)
  store.networkAccess.approve(record.id);
  await store.deleteSession(record.id);
  assert.equal(store.networkAccess.isApproved(record.id), false);
});

test("別セッションの承認は混ざらず、承認の無いセッションは開かない", async () => {
  // モードは env 由来なので、ask の間だけ差し替えて戻す (他のテストへ漏らさない)
  const previous = process.env.PI_SANDBOX_NETWORK_POLICY;
  process.env.PI_SANDBOX_NETWORK_POLICY = "ask";
  try {
    const store = createStore();
    const first = await store.create();
    const second = await store.create();
    const host = store.networkAccessHost();
    assert.equal(host.mode(first.id), "ask");

    store.networkAccess.approve(first.id);
    assert.equal(host.allows(first.id), true);
    assert.equal(host.allows(second.id), false);
    assert.equal(host.allows("unknown"), false);
  } finally {
    if (previous === undefined) delete process.env.PI_SANDBOX_NETWORK_POLICY;
    else process.env.PI_SANDBOX_NETWORK_POLICY = previous;
  }
});

// 承認の key になるセッション id は、永続化なしの会話では作成後にしか決まらない (SDK が発行する)。
// 定義の生成時に固定すると undefined のままになり、ask / deny を迂回してしまう。
test("承認の sessionId は実行時に解決し、解決できなければ質問せずに断る", async () => {
  let id: string | undefined;
  const host = createHost({ mode: "ask" });
  const [tool] = createRequestNetworkAccessToolDefinitions({ enabled: true, sessionId: () => id, host });
  const unresolved = (await tool?.execute("call-1", { reason: "r" }, undefined, undefined, {} as never)) as {
    isError?: boolean;
    content: { text?: string }[];
  };
  assert.equal(unresolved.isError, true);
  assert.equal(host.calls, 0, "id が無いまま質問を出さない");

  id = "s1";
  await tool?.execute("call-1", { reason: "r", host: "example.com" }, undefined, undefined, {} as never);
  assert.equal(host.calls, 1, "作成後の id で質問する");
});

// sweep は会話の削除ではないが、メモリから外した承認を残すと次のロードで効き続ける。
test("sweep と、sweep 済みの会話の削除でも承認を失効する", async () => {
  const store = createStore();
  const swept = await store.create();
  store.networkAccess.approve(swept.id);
  swept.lastUsedAt = Date.now() - 24 * 60 * 60 * 1000;
  await store.sweep();
  assert.equal(store.get(swept.id), undefined, "sweep でメモリから外れる");
  assert.equal(store.networkAccess.isApproved(swept.id), false, "sweep でも承認を残さない");

  // live な record が無い状態の削除でも失効する (descriptor だけが残っている経路)。
  // descriptor は永続化した会話にしか残らないため、storeDir を渡して同じ経路を通す
  const storeDir = await mkdtemp(join(tmpdir(), "pi-net-access-"));
  const persistent = createStore({ storeDir });
  const deleted = await persistent.create();
  deleted.lastUsedAt = Date.now() - 24 * 60 * 60 * 1000;
  await persistent.sweep();
  assert.equal(persistent.get(deleted.id), undefined, "sweep でメモリから外れる");
  persistent.networkAccess.approve(deleted.id);
  assert.equal(await persistent.deleteSession(deleted.id), true, "descriptor だけでも削除できる");
  assert.equal(persistent.networkAccess.isApproved(deleted.id), false);
});

// 拒否の key は (会話, ホスト)。大文字小文字の違いは同じ拒否として扱い、別ホスト・別会話・新しい入力では通す。
test("拒否の記録はホスト単位で、同じ世代のあいだだけ同じホストの再要求を抑止する", () => {
  const approvals = new NetworkAccessApprovals();
  approvals.recordDenial("s1", "Example.com", 3);

  assert.equal(approvals.isDenied("s1", "example.com", 3), true, "表記の大小は同じ拒否");
  assert.equal(approvals.isDenied("s1", "example.com", 4), false, "新しい入力では解錠する");
  assert.equal(approvals.isDenied("s1", "other.example", 3), false, "別ホストは別の確認");
  assert.equal(approvals.isDenied("s2", "example.com", 3), false, "別会話へ持ち越さない");

  approvals.recordDenial("s1", "a.example", 5);
  approvals.clearDenials("s1");
  assert.equal(approvals.isDenied("s1", "example.com", 3), false);
  assert.equal(approvals.isDenied("s1", "a.example", 5), false, "承認・削除ではホストを問わず捨てる");
});

test("拒否の記録はホスト単位でも捨てられる", () => {
  const approvals = new NetworkAccessApprovals();
  approvals.recordDenial("s1", "Example.com", 3);
  approvals.recordDenial("s1", "other.example", 3);
  approvals.clearDenial("s1", "example.com");
  assert.equal(approvals.isDenied("s1", "example.com", 3), false, "押したホストだけを解く");
  assert.equal(approvals.isDenied("s1", "other.example", 3), true, "別ホストの拒否は残す");
  approvals.clearDenial("s1", "missing.example");
  assert.equal(approvals.isDenied("s1", "other.example", 3), true, "記録のないホストを消しても他へ影響しない");
});

// 拒否の抑止をプロンプトの指示ではなく BFF の判定にする。カードを出さないので ask は呼ばれない。
test("拒否済みのホストと接続先不明の要求ではカードを出さず、別ホストなら聞く", async () => {
  const deniedHost = createHost({ denied: true });
  const [deniedTool] = createRequestNetworkAccessToolDefinitions({
    enabled: true,
    sessionId: () => "s1",
    host: deniedHost,
  });
  const deniedResult = (await deniedTool?.execute(
    "call-1",
    { reason: "r", host: "example.com" },
    undefined,
    undefined,
    {} as never,
  )) as { content: { text?: string }[]; details: { answers: AskUserAnswer[] }; isError?: boolean };
  assert.equal(deniedHost.calls, 0, "拒否済みなら聞き直さない");
  assert.equal(deniedResult.isError, true);
  assert.match(deniedResult.content[0]?.text ?? "", /拒否しました/);
  assert.deepEqual(deniedResult.details.answers, []);

  const unknownHost = createHost({});
  const [unknownTool] = createRequestNetworkAccessToolDefinitions({
    enabled: true,
    sessionId: () => "s1",
    host: unknownHost,
  });
  const unknownResult = (await unknownTool?.execute(
    "call-2",
    { reason: "レジストリから取得する" },
    undefined,
    undefined,
    {} as never,
  )) as { content: { text?: string }[]; isError?: boolean };
  assert.equal(unknownHost.calls, 0, "接続先を特定できないままユーザーへ聞かない");
  assert.equal(unknownResult.isError, true);
  assert.match(unknownResult.content[0]?.text ?? "", /host/);
});

// 世代は user の注入回数。拒否したあとの新しい送信でだけ解錠し、別ホストは最初から通す。
test("拒否は新しいユーザー入力で解錠し、停止では解錠しない", async () => {
  const store = createStore();
  const record = await store.create();
  const host = store.networkAccessHost();

  const deny = async (toolCallId: string, target: string) => {
    const pending = host.ask(record.id, toolCallId, networkAccessQuestions("r", target), undefined);
    store.answerQuestion(record, toolCallId, [{ index: 0, approval: false }]);
    await pending;
  };
  await deny("call-1", "example.com");
  assert.equal(host.isDenied(record.id, "example.com"), true);
  assert.equal(host.isDenied(record.id, "other.example"), false, "別ホストは次の確認として通す");

  await store.stop(record);
  assert.equal(host.isDenied(record.id, "example.com"), true, "停止では消さない");
});

// 承認は 443 全体を開くので、ホストごとの拒否の記録を残す理由がない。
test("承認・会話削除・sweep で拒否の記録を捨てる", async () => {
  const store = createStore();
  const record = await store.create();
  const host = store.networkAccessHost();
  const generation = store.inputGeneration(record.id);

  const deny = async (toolCallId: string, target: string) => {
    const pending = host.ask(record.id, toolCallId, networkAccessQuestions("r", target), undefined);
    store.answerQuestion(record, toolCallId, [{ index: 0, approval: false }]);
    await pending;
  };
  const approve = async (toolCallId: string, target: string) => {
    const pending = host.ask(record.id, toolCallId, networkAccessQuestions("r", target), undefined);
    store.answerQuestion(record, toolCallId, [{ index: 0, approval: true }]);
    await pending;
  };

  await deny("call-1", "example.com");
  await approve("call-2", "other.example");
  assert.equal(store.networkAccess.isDenied(record.id, "example.com", generation), false, "承認で消える");

  await deny("call-3", "example.com");
  assert.equal(await store.deleteSession(record.id), true);
  assert.equal(store.networkAccess.isDenied(record.id, "example.com", generation), false, "削除で消える");

  const swept = await store.create();
  const sweptGeneration = store.inputGeneration(swept.id);
  const sweptPending = host.ask(swept.id, "call-4", networkAccessQuestions("r", "example.com"), undefined);
  store.answerQuestion(swept, "call-4", [{ index: 0, approval: false }]);
  await sweptPending;
  assert.equal(store.networkAccess.isDenied(swept.id, "example.com", sweptGeneration), true);
  swept.lastUsedAt = Date.now() - 24 * 60 * 60 * 1000;
  await store.sweep();
  assert.equal(store.networkAccess.isDenied(swept.id, "example.com", sweptGeneration), false, "sweep で消える");
});

// カードを出さない判定はツール本体とライブ配信で共有する。ここが true のときだけ質問を投影する。
test("カードを出すかは、モード・接続先・拒否の記録で決まる", async () => {
  const store = createStore();
  const record = await store.create();
  const host = store.networkAccessHost();
  const args = { reason: "記事を読む", host: "example.com" };

  assert.equal(store.showsNetworkAccessCard(record.id, args), false, "既定の allow はカードを出さない");
  assert.equal(store.showsNetworkAccessCard(record.id, { reason: "記事を読む" }), false, "接続先を特定できない");

  const previous = process.env.PI_SANDBOX_NETWORK_POLICY;
  process.env.PI_SANDBOX_NETWORK_POLICY = "ask";
  try {
    assert.equal(store.showsNetworkAccessCard(record.id, args), true);
    await denyHost(store, host, record, "call-1", "example.com");
    assert.equal(store.showsNetworkAccessCard(record.id, args), false, "拒否済みのホストはカードを出さない");
    assert.equal(
      store.showsNetworkAccessCard(record.id, { reason: "別の記事", host: "other.example" }),
      true,
      "別ホストはカードを出す",
    );
  } finally {
    if (previous === undefined) delete process.env.PI_SANDBOX_NETWORK_POLICY;
    else process.env.PI_SANDBOX_NETWORK_POLICY = previous;
  }
});

// 引数からは「聞かなかった」ことを区別できない。結果の印がある呼び出しは履歴でもカードにしない。
test("カードを出さずに断った要求は、履歴の投影でもカードにしない", () => {
  const call = { reason: "記事を読む", host: "example.com" };
  const projected = projectMessages(
    {
      messages: [
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "call-1", name: REQUEST_NETWORK_ACCESS_TOOL_NAME, arguments: call }],
        },
        {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: REQUEST_NETWORK_ACCESS_TOOL_NAME,
          isError: true,
          content: [{ type: "text", text: "拒否済み" }],
          details: { questions: networkAccessQuestions("記事を読む", "example.com"), answers: [], notAsked: true },
        },
      ],
    } as unknown as PiSessionLike,
    new WeakMap<object, MessageMetrics>(),
    masker,
    CWD,
  );
  assert.equal(projected[0]?.tools?.length, 1, "ツール自体は履歴に残す");
  assert.equal(projected[0]?.tools?.[0]?.questions, undefined, "カードは復元しない");
});

// ライブ配信も同じ判定を通す。待機を登録しない呼び出しに tool_start の質問を載せない。
test("カードを出さない呼び出しは、ライブの tool_start でも質問を配らない", () => {
  const events: { type: SSEEventType; data: Record<string, unknown> }[] = [];
  const bridge = createRunEventBridge({
    runId: "run-1",
    session: { messages: [] } as unknown as PiSessionLike,
    masker,
    cwd: CWD,
    tools: new Map(),
    toolTimings: new Map(),
    messageMetrics: new WeakMap<object, MessageMetrics>(),
    compactionMeta: new Map(),
    emit: (type, data) => {
      events.push({ type, data: data as Record<string, unknown> });
    },
    emitResync: () => {},
    hidesQuestions: (toolName) => toolName === REQUEST_NETWORK_ACCESS_TOOL_NAME,
    onRetryScheduled: () => {},
    onRetryAttemptStart: () => {},
    onRetryEnd: () => {},
    onSettled: () => {},
  });
  bridge.listener({
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: REQUEST_NETWORK_ACCESS_TOOL_NAME,
    args: { reason: "記事を読む", host: "example.com" },
  } as never);
  const started = events.find((entry) => entry.type === "tool_start");
  assert.ok(started, "tool_start を配る");
  assert.equal(started.data["questions"], undefined, "質問は載せない");
});

// 世代は「モデルへ入った user の数」。同じ run への追加入力でも解錠される必要がある。
test("user メッセージの注入で世代が進み、拒否が解錠される", async () => {
  const store = new SessionStore({
    pi: asPiBff(createStubPi()),
    catalog: createAgentCatalog(),
    masker,
    rootCwd: CWD,
  });
  try {
    const record = await store.create();
    const host = store.networkAccessHost();
    const pending = host.ask(record.id, "call-1", networkAccessQuestions("r", "example.com"), undefined);
    store.answerQuestion(record, "call-1", [{ index: 0, approval: false }]);
    await pending;
    assert.equal(host.isDenied(record.id, "example.com"), true);
    assert.equal(store.inputGeneration(record.id), 0, "拒否の時点ではまだ入力が無い");

    store.postMessage(record, "もう一度取得してみて");
    await waitFor(() => store.inputGeneration(record.id) > 0, 3000, "user の注入");
    assert.equal(host.isDenied(record.id, "example.com"), false, "新しい入力で解錠する");
  } finally {
    await store.close();
  }
});

// 承認の key は SDK のセッション id。永続化なしの通常会話で SDK が別 id を発行すると、承認要求が
// SessionStore の record に届かず、exec 側も別の key を読んで永久に未承認になる。
test("永続化なしでも SDK のセッション id は record.id と一致し、承認が exec に効く", async () => {
  const previous = process.env.PI_SANDBOX_NETWORK_POLICY;
  process.env.PI_SANDBOX_NETWORK_POLICY = "ask";
  try {
    const store = createStore();
    const record = await store.create();
    assert.equal(record.session.sessionId, record.id, "SDK の id を record と揃える");

    const host = store.networkAccessHost();
    assert.equal(host.allows(record.session.sessionId), false);
    // 承認要求は SDK の id で登録され、同じ id で回答できる
    const pending = host.ask(record.session.sessionId, "call-1", networkAccessQuestions("r"), undefined);
    assert.equal(store.answerQuestion(record, "call-1", [{ index: 0, approval: true }]).status, "ok");
    await pending;
    // 次の exec が読む key でも承認済みになる
    assert.equal(host.allows(record.session.sessionId), true);
  } finally {
    if (previous === undefined) delete process.env.PI_SANDBOX_NETWORK_POLICY;
    else process.env.PI_SANDBOX_NETWORK_POLICY = previous;
  }
});

async function withPolicy(value: string, run: () => Promise<void>): Promise<void> {
  const previous = process.env.PI_SANDBOX_NETWORK_POLICY;
  process.env.PI_SANDBOX_NETWORK_POLICY = value;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.PI_SANDBOX_NETWORK_POLICY;
    else process.env.PI_SANDBOX_NETWORK_POLICY = previous;
  }
}

test("会話の自動は環境が ask のときだけ効き、運用者の allow / deny を上書きしない", () => {
  assert.equal(effectiveNetworkMode("auto", "ask"), "allow");
  assert.equal(effectiveNetworkMode("ask", "ask"), "ask");
  assert.equal(effectiveNetworkMode(undefined, "ask"), "ask");
  assert.equal(effectiveNetworkMode("auto", "deny"), "deny");
  assert.equal(effectiveNetworkMode("ask", "allow"), "allow");
});

test("自動の会話は承認なしで開き、調査の子にも効くが、別の会話には効かない", async () => {
  await withPolicy("ask", async () => {
    const store = createStore();
    const auto = await store.create({ networkApproval: "auto" });
    const other = await store.create();
    const host = store.networkAccessHost();
    assert.equal(host.allows(auto.id), true);
    assert.equal(host.allows("child", auto.id), true);
    assert.equal(host.allows("child", other.id), false);
    assert.equal(host.allows(other.id), false);
    assert.equal(store.showsNetworkAccessCard(auto.id, { reason: "r", host: "example.com" }), false);
    assert.deepEqual(store.payload(auto).networkAccess, { mode: "ask", approved: false, approval: "auto" });
  });
});

test("自動へ変えると待機中の承認が進み、確認へ戻すと以前の承認も失効する", async () => {
  await withPolicy("ask", async () => {
    const store = createStore();
    const record = await store.create();
    const host = store.networkAccessHost();
    const pending = host.ask(record.id, "call-1", networkAccessQuestions("r", "example.com"), undefined);
    await store.setNetworkApproval(record, "auto");
    assert.deepEqual(await pending, [{ index: 0, approval: true }]);
    assert.equal(host.allows(record.id), true);

    await store.setNetworkApproval(record, "ask");
    assert.equal(host.allows(record.id), false);
    assert.equal(store.showsNetworkAccessCard(record.id, { reason: "r", host: "example.com" }), true);
  });
});

test("自動へ変えても公開の承認は待ち続ける", async () => {
  await withPolicy("ask", async () => {
    const store = createStore();
    const record = await store.create();
    const questions = networkAccessQuestions("r");
    void store
      .askQuestion(record, "publish", questions, undefined, "publish_content", { publishSource: "dist" })
      .catch(() => {});
    await store.setNetworkApproval(record, "auto");
    assert.equal(record.questions.get("publish")?.settled, false);
  });
});

test("環境で固定されているときは通信モードを変えられず、payload にも載せない", async () => {
  await withPolicy("deny", async () => {
    const store = createStore();
    const record = await store.create({ networkApproval: "auto" });
    assert.equal(store.networkAccessHost().allows(record.id), false);
    assert.equal(store.payload(record).networkAccess.approval, undefined);
    await assert.rejects(
      store.setNetworkApproval(record, "ask"),
      (error: { statusCode?: number; status?: number }) => (error.statusCode ?? error.status) === 409,
    );
  });
});

test("通信モードは保存され、開き直した会話でも残る", async () => {
  await withPolicy("ask", async () => {
    const storeDir = await mkdtemp(join(tmpdir(), "u7agent-network-mode-"));
    const first = createStore({ storeDir });
    await first.init();
    const record = await first.create();
    await first.setNetworkApproval(record, "auto");

    const second = createStore({ storeDir });
    await second.init();
    const restored = await second.resolve(record.id);
    assert.ok(restored);
    assert.equal(second.networkAccessHost().allows(record.id), true);
    await second.setNetworkApproval(restored, "ask");

    const third = createStore({ storeDir });
    await third.init();
    assert.ok(await third.resolve(record.id));
    assert.equal(third.networkAccessHost().allows(record.id), false);
  });
});

test("接続の失敗だけをポリシーの遮断とみなし、ファイルの EACCES は拾わない", () => {
  for (const output of [
    "curl: (7) Failed to connect to github.com port 443 after 7 ms: Could not connect to server",
    "Error: connect EACCES 192.0.2.1:443",
    "npm error code EACCES\nnpm error syscall connect",
    "<urlopen error [Errno 13] Permission denied>",
  ]) {
    assert.equal(looksBlockedByPolicy(output), true, output);
  }
  for (const output of [
    "bash: /etc/x: Permission denied",
    "EACCES: permission denied, open '/etc/x'",
    "curl: (6) Could not resolve host: example.com",
    "curl: (7) Failed to connect to 127.0.0.1 port 8080 after 0 ms: Could not connect to server",
  ]) {
    assert.equal(looksBlockedByPolicy(output), false, output);
  }
});

test("保存に失敗した通信モードは、同じ値の再送で保存し直して再起動後も残る", async () => {
  await withPolicy("ask", async () => {
    const storeDir = await mkdtemp(join(tmpdir(), "u7agent-network-retry-"));
    const store = createStore({ storeDir });
    await store.init();
    const record = await store.create({ networkApproval: "auto" });
    const dir = join(storeDir, record.id);
    const breakStore = async () => {
      await rename(dir, `${dir}.bak`);
      await writeFile(dir, "");
    };
    const repairStore = async () => {
      await rm(dir);
      await rename(`${dir}.bak`, dir);
    };
    const reload = async () => {
      const next = createStore({ storeDir });
      await next.init();
      assert.ok(await next.resolve(record.id));
      return next.networkAccessHost().allows(record.id);
    };

    await breakStore();
    await assert.rejects(store.setNetworkApproval(record, "ask"));
    assert.equal(store.networkAccessHost().allows(record.id), false, "保存できなくても閉じる");
    await repairStore();
    await store.setNetworkApproval(record, "ask");
    assert.equal(await reload(), false);

    await breakStore();
    await assert.rejects(store.setNetworkApproval(record, "auto"));
    assert.equal(store.networkAccessHost().allows(record.id), false, "保存できない自動は開かない");
    assert.equal(record.meta.networkApproval, undefined);
    await repairStore();
    assert.equal(await reload(), false);
  });
});

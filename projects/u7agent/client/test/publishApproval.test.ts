// 公開の承認カード。待機・公開中・結末の出し分け、再接続での復帰、「やめる」の後の導線を固定する。
// DOM 基盤が無いため react-dom/server の静的描画で確認する。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PublishApprovalCardProps } from "../src/components/chat/PublishApprovalCard";
import { chatReducer } from "../src/hooks/chatReducer";
import { pendingAskUserQuestionCount } from "../src/lib/askUser";
import { chatRenderItems } from "../src/lib/chatItems";
import { initialChatState, type ChatState } from "../src/lib/chatState";
import type { ToolCard } from "../src/lib/chatTypes";
import { runElapsedMs } from "../src/lib/elapsed";
import {
  canOpenShareDialog,
  PUBLISH_CHANGED_NOTE,
  PUBLISH_DIALOG_RUNNING_NOTE,
  PUBLISH_RELEASE_NOTE,
  publishRecordOf,
  publishTargetNote,
} from "../src/lib/publishApproval";
import { visibleName } from "../src/lib/visibleName";
import type { AskUserQuestion, PublishApproval, SessionPayload, ToolCall } from "../src/types";

globalThis.location ??= { origin: "http://localhost" } as Location;
const { PublishApprovalCard } = await import("../src/components/chat/PublishApprovalCard");

const QUESTIONS: AskUserQuestion[] = [
  { question: "この内容を公開しますか？", type: "choice", options: [{ label: "公開する" }, { label: "やめる" }] },
];
const URL_PUBLISHED = "https://u7s-abc.demo.workers.dev/";

const approval = (overrides: Partial<PublishApproval> = {}): PublishApproval => ({
  directory: "dist",
  sourcePath: "projects/app/dist",
  target: { kind: "create" },
  files: 12,
  bytes: 2048,
  commonExcludeNames: ["README.md"],
  savedExcludeNames: ["notes.md"],
  addedExcludeNames: ["draft.txt"],
  autoExcluded: { files: [{ path: ".env.staging", reason: "env" }], truncated: false },
  released: [{ path: "certs/demo.pem", reason: "private-key" }],
  agent: { name: "デモ", excludes: [{ name: "draft.txt", reason: "下書きのため" }] },
  ...overrides,
});

const cardOf = (overrides: Partial<ToolCard> = {}): ToolCard => ({
  id: "call-1",
  name: "publish_static_content",
  args: "{}",
  phase: "running",
  output: "",
  questions: QUESTIONS,
  publish: approval(),
  ...overrides,
});

function render(card: ToolCard, overrides: Partial<PublishApprovalCardProps> = {}): string {
  return renderToStaticMarkup(
    createElement(PublishApprovalCard, {
      card,
      answerable: true,
      singleColumn: false,
      onAnswer: async () => ({ ok: true as const }),
      onOpenExclusions: () => {},
      onOpenShareDialog: () => {},
      ...overrides,
    }),
  );
}

const yes = [{ index: 0, approval: true }];
const no = [{ index: 0, approval: false }];

test("待機中は公開する内容を層ごとに出し、選べるのは公開する / やめるだけにする", () => {
  const html = render(cardOf());
  for (const text of [
    "projects/app/dist",
    "12 ファイル",
    "README.md",
    "notes.md",
    "draft.txt",
    ".env.staging",
    "certs/demo.pem",
    "エージェントの説明",
    "下書きのため",
    PUBLISH_RELEASE_NOTE,
    PUBLISH_CHANGED_NOTE,
    "「公開の除外」を開く",
  ]) {
    assert.ok(html.includes(text), text);
  }
  const buttons = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]);
  assert.deepEqual(buttons, ["設定 → 共有「公開の除外」を開く", "やめる", "公開する"]);
});

test("エージェントの説明は、書かれたときだけ BFF の事実と分けて出す", () => {
  const html = render(cardOf({ publish: approval({ agent: { name: null, excludes: [] } }) }));
  assert.equal(html.includes("エージェントの説明"), false);
});

test("停止中の共有物を更新するときは、再び公開されることを警告する", () => {
  const target = { kind: "update", id: "abc", name: "サイト", publicUrl: URL_PUBLISHED } as const;
  const html = render(cardOf({ publish: approval({ target: { ...target, status: "stopped" } }) }));
  assert.match(html, /再び誰でも見られる/);
  assert.ok(html.includes(URL_PUBLISHED));
  assert.equal(publishTargetNote({ ...target, status: "stopped" }).warn, true);
  assert.equal(publishTargetNote({ ...target, status: "published" }).warn, false);
});

test("回答の後は、結末ごとに公開されたかどうかを言い切る", () => {
  const record = (overrides: Partial<ToolCard>) => publishRecordOf(cardOf({ phase: "done", ...overrides })).label;
  const withResult = (result: PublishApproval["result"]) =>
    record({ answers: yes, publish: approval(result === undefined ? {} : { result }) });
  assert.equal(record({ answers: yes, phase: "running" }), "公開しています…");
  assert.equal(withResult({ status: "published", id: "abc", url: URL_PUBLISHED }), "公開しました");
  assert.equal(withResult({ status: "failed", message: "x" }), "公開できませんでした");
  assert.equal(
    withResult({ status: "unconfirmed", id: "abc", url: URL_PUBLISHED, message: "x" }),
    "公開の結果を確認できませんでした",
  );
  assert.equal(withResult({ status: "changed", message: "x" }), "公開していません");
  assert.equal(withResult({ status: "detached", id: "abc" }), "完了を待たずに停止しました");
  assert.equal(withResult(undefined), "停止しました（公開していません）");
  assert.equal(record({ answers: no }), "公開をやめました");
  assert.equal(record({ answers: [] }), "回答なしで終了（公開していません）");

  const published = cardOf({
    phase: "done",
    answers: yes,
    publish: approval({ result: { status: "published", id: "abc", url: URL_PUBLISHED } }),
  });
  assert.ok(render(published).includes(`href="${URL_PUBLISHED}"`));

  const unconfirmed = render(
    cardOf({
      phase: "done",
      answers: yes,
      publish: approval({ result: { status: "unconfirmed", id: "abc", url: URL_PUBLISHED, message: "x" } }),
    }),
  );
  assert.match(unconfirmed, /公開されている可能性/);
  assert.match(unconfirmed, /設定 → 共有/);
  assert.ok(unconfirmed.includes(`href="${URL_PUBLISHED}"`), "見えているかを確かめられる");
});

test("除外名は 1 件ずつ区切り、つなげた名前や見えない文字を別の名前と見分けられる", () => {
  const html = (addedExcludeNames: string[]) => render(cardOf({ publish: approval({ addedExcludeNames }) }));
  const joined = html(["notes.txt, private.csv"]);
  const split = html(["notes.txt", "private.csv"]);
  assert.ok(joined.includes("<bdi>notes.txt, private.csv</bdi>"));
  assert.ok(split.includes("<bdi>notes.txt</bdi>") && split.includes("<bdi>private.csv</bdi>"));

  // 畳んだ見出しにも、名前をつなげて並べない
  const many = Array.from({ length: 30 }, (_, index) => `name-${index}, x`);
  for (const name of many) assert.ok(html(many).includes(`<bdi>${name}</bdi>`), name);

  assert.equal(visibleName("a b.txt"), "a b.txt");
  assert.equal(visibleName("日本語.txt"), "日本語.txt");
  assert.equal(visibleName(" a  b "), "␣a␣␣b␣");
  assert.equal(visibleName("a\u202etxt.exe"), "a⟨U+202E⟩txt.exe");
  assert.equal(visibleName("a\u00a0b\u200b\n"), "a⟨U+00A0⟩b⟨U+200B⟩⟨U+000A⟩");
  assert.equal(visibleName("a\u3164"), "a⟨U+3164⟩");
});

test("共有ダイアログの導線は「やめる」の後だけに出し、実行が終わるまで押せない", () => {
  assert.equal(canOpenShareDialog(cardOf({ answers: no })), true);
  assert.equal(canOpenShareDialog(cardOf({ answers: yes })), false);
  assert.equal(canOpenShareDialog(cardOf({ answers: [] })), false);
  const declined = cardOf({ phase: "done", answers: no });
  const blocked = render(declined, { shareBlocked: true });
  assert.match(blocked, /<button[^>]*disabled=""[^>]*>共有ダイアログを開く/);
  assert.ok(blocked.includes(PUBLISH_DIALOG_RUNNING_NOTE));
  assert.doesNotMatch(render(declined), /<button[^>]*disabled/);
});

function runningPayload(toolCalls: ToolCall[]): SessionPayload {
  return {
    sessionId: "s-1",
    piSessionId: "pi-1",
    cwd: "projects/app",
    eventGeneration: "g",
    historyGeneration: "",
    titleSummary: { origin: "auto" },
    pendingSends: [],
    notify: false,
    networkAccess: { mode: "allow", approved: false },
    supportsThinking: true,
    availableThinkingLevels: ["low"],
    status: "running",
    title: "t",
    createdAt: 1,
    lastUsedAt: 1,
    serverNow: 1,
    queueDepth: 0,
    pinned: false,
    lastSeq: 1,
    run: { id: "run-1", status: "running", startedAt: 1, prompt: "公開して", toolCalls, totalRetryCount: 0 },
    messages: [{ role: "user", text: "公開して" }],
    compactions: [],
  };
}

const bashCall: ToolCall = {
  id: "bash-1",
  assistantId: "run-1:1",
  name: "bash",
  args: "pnpm build",
  isError: false,
  done: true,
  output: "ok",
  startedAt: 1,
  endedAt: 2,
};

/** 描画対象のバブルに載っている承認カード */
function visibleCards(state: ChatState): ToolCard[] {
  return chatRenderItems({
    bubbles: state.bubbles,
    markers: state.dividers,
    compactions: state.compactions,
    activeContextStartId: null,
    liveTurn: state.runStatus === "running",
  }).flatMap((item) => (item.kind === "message" ? item.bubble.tools.filter((card) => card.publish) : []));
}

for (const others of [[], [bashCall]]) {
  test(`本文の無い応答の途中で待機に入っても、カードが見える（先行ツール ${others.length} 件）`, () => {
    let state = chatReducer(initialChatState, { type: "resync", payload: runningPayload(others) });
    state = chatReducer(state, {
      type: "toolStart",
      id: "call-1",
      assistantId: "run-1:2",
      name: "publish_static_content",
      args: "{}",
      startedAt: 10,
      at: 10,
    });
    assert.deepEqual(visibleCards(state), []);
    assert.equal(pendingAskUserQuestionCount(state.runTools, state.runStatus), 0);

    state = chatReducer(state, {
      type: "toolQuestion",
      id: "call-1",
      questions: QUESTIONS,
      publish: approval(),
      waitStartedAt: 1_000,
    });
    assert.equal(visibleCards(state).length, 1);
    assert.equal(pendingAskUserQuestionCount(state.runTools, state.runStatus), 1, "入力欄は回答を待つ");

    // 回答した時点で待機は終わる。公開が終わるまでカードは残る
    state = chatReducer(state, { type: "toolQuestion", id: "call-1", answers: yes, waitEndedAt: 5_000 });
    assert.equal(pendingAskUserQuestionCount(state.runTools, state.runStatus), 0);
    assert.deepEqual(visibleCards(state)[0]?.answers, yes);
    // 経過時間から引くのは回答待ちの 4 秒だけで、前後の取得と公開は数える
    assert.equal(runElapsedMs({ startedAt: 0, at: 9_000, tools: Object.values(state.runTools) }), 5_000);

    const result = { status: "published", id: "abc", url: URL_PUBLISHED } as const;
    state = chatReducer(state, {
      type: "toolEnd",
      id: "call-1",
      isError: false,
      output: "ok",
      endedAt: 9_000,
      answers: yes,
      publish: approval({ result }),
    });
    assert.deepEqual(visibleCards(state)[0]?.publish?.result, result);
    assert.equal(visibleCards(state).length, 1, "カードを二重に出さない");

    // 続く本文は、カードと同じバブルに入る (カードが本文の後ろへ離れない)
    state = chatReducer(state, { type: "text", delta: "公開しました", at: 9_100, assistantId: "run-1:3" });
    const owner = state.bubbles.find((bubble) => bubble.text === "公開しました");
    assert.deepEqual(
      owner?.tools.map((card) => card.id),
      [...others.map((call) => call.id), "call-1"],
    );
  });
}

test("待機中でも公開中でも、再接続で同じカードに戻る", () => {
  const call: ToolCall = {
    id: "call-1",
    assistantId: "run-1:2",
    name: "publish_static_content",
    args: "{}",
    isError: false,
    done: false,
    output: "",
    startedAt: 10,
    questions: QUESTIONS,
    publish: approval(),
    waitStartedAt: 1_000,
  };
  for (const toolCall of [call, { ...call, answers: yes, waitEndedAt: 2_000 }]) {
    const state = chatReducer(initialChatState, { type: "resync", payload: runningPayload([bashCall, toolCall]) });
    const [card] = visibleCards(state);
    assert.deepEqual(card?.publish, call.publish);
    assert.deepEqual(card?.answers, toolCall.answers);
  }
});

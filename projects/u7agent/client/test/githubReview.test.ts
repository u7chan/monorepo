// レビュー投稿の承認カード。宛先・該当行・全文と、結末の言い切り方を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chatReducer } from "../src/hooks/chatReducer";
import { initialChatState, type ChatState } from "../src/lib/chatState";
import type { ToolCard } from "../src/lib/chatTypes";
import { isUnsettledReview, reviewRecordOf } from "../src/lib/githubReview";
import type { GithubReviewCard, GithubReviewPostState } from "../src/types";

globalThis.location ??= { origin: "http://localhost" } as Location;
const { GithubReviewApprovalCard } = await import("../src/components/chat/GithubReviewCard");

const PULL = "https://github.com/owner/repo/pull/7";
const review = (overrides: Partial<GithubReviewCard> = {}): GithubReviewCard => ({
  publicationId: "00000000-0000-4000-8000-000000000001",
  sessionId: "s1",
  repository: "owner/repo",
  pullRequest: { number: 7, url: PULL, title: "Fix the bug" },
  commitOid: "abcdef0".padEnd(40, "0"),
  body: "全体の**所見**",
  comments: [
    { path: "src/a.ts", side: "RIGHT", startLine: 2, line: 4, excerpt: "+const a = 1;\u202e\n b", body: "この範囲" },
    { path: "src/b.ts", side: "LEFT", startLine: null, line: 9, excerpt: "-removed", body: "消した理由は？" },
  ],
  expiresAt: Date.now() + 60_000,
  ...overrides,
});
const cardOf = (overrides: Partial<ToolCard> = {}): ToolCard => ({
  id: "call-1",
  name: "github_review",
  args: "{}",
  phase: "running",
  output: "",
  questions: [{ question: "このレビューを GitHub に投稿しますか？", type: "choice" }],
  githubReview: review(),
  ...overrides,
});
const unused = () => Promise.reject(new Error("unused"));
const github = { sessionId: "s1", reviewState: unused, checkReview: unused } as never;
const render = (card: ToolCard, answerable = true): string =>
  renderToStaticMarkup(createElement(GithubReviewApprovalCard, { card, answerable, singleColumn: false, github }));
const APPROVED = [{ index: 0, approval: true }];
const state = (status: GithubReviewPostState["status"]): GithubReviewPostState => ({
  status,
  url: status === "posted" ? `${PULL}#posted` : null,
  error: status === "not_posted" ? "利用制限です" : null,
});

test("shows the destination, each finding's lines and the full text before the PIN", () => {
  const html = render(cardOf());
  for (const text of [
    "owner/repo",
    "PR #7",
    "abcdef0",
    "全体の**所見**",
    "src/a.ts",
    "変更後の 2〜4 行",
    "+const a = 1;⟨U+202E⟩",
    "この範囲",
    "変更前の 9 行",
    "-removed",
    "消した理由は？",
  ]) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /type="password"/);
  assert.doesNotMatch(render(cardOf(), false), /type="password"/);
});

test("tells the outcome, and never claims that nothing was posted unless that is known", () => {
  const label = (result?: GithubReviewPostState) =>
    reviewRecordOf({ answers: APPROVED }, review(result ? { result } : {})).label;
  assert.match(label(state("posted")), /指摘 2 件/);
  assert.match(label(state("not_posted")), /投稿していません/);
  for (const result of [undefined, state("waiting"), state("posting"), state("needs_check")]) {
    assert.doesNotMatch(label(result), /投稿していません/);
  }
  assert.match(reviewRecordOf({ answers: [] }, review({ ended: "expired" })).label, /投稿していません/);
  const recordOf = (result: GithubReviewPostState) =>
    render(cardOf({ phase: "failed", answers: APPROVED, githubReview: review({ result }) }), false);
  assert.match(recordOf(state("posted")), /#posted/);
  assert.match(recordOf(state("not_posted")), /利用制限です/);
  assert.doesNotMatch(recordOf(state("not_posted")), /状態を確かめる/);
  assert.match(recordOf(state("needs_check")), /状態を確かめる/);
  assert.equal(isUnsettledReview(state("posting")), true);
});

test("keeps the card through the stream until posting is over", () => {
  let chat: ChatState = chatReducer(initialChatState, {
    type: "runStart",
    runId: "run-1",
    initialSendId: "send-1",
    prompt: "レビューして",
    startedAt: 1,
  } as never);
  const base = { id: "call-1", name: "github_review" };
  chat = chatReducer(chat, { type: "toolStart", ...base, args: "{}", startedAt: 2 } as never);
  chat = chatReducer(chat, { type: "toolQuestion", id: "call-1", githubReview: review(), waitStartedAt: 3 });
  const shown = () => chat.bubbles.flatMap(({ tools }) => tools).find(({ id }) => id === "call-1")!.githubReview;
  assert.equal(shown()?.comments.length, 2);
  const result = state("posted");
  const ended = { isError: false, output: "", answers: APPROVED, githubReview: review({ result }) };
  chat = chatReducer(chat, { type: "toolEnd", id: "call-1", ...ended } as never);
  assert.deepEqual(shown()?.result, result);
});

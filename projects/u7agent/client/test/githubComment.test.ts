// コメント投稿の承認カード。宛先・全文・1 件ごとの結果と、結末の言い切り方を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { GithubCardActions } from "../src/components/chat/GithubApprovalParts";
import { chatReducer } from "../src/hooks/chatReducer";
import { isOpenQuestionCard, pendingAskUserQuestionCount } from "../src/lib/askUser";
import { initialChatState, type ChatState } from "../src/lib/chatState";
import type { ToolCard } from "../src/lib/chatTypes";
import { commentRecordOf, isUnsettledComments } from "../src/lib/githubComment";
import type { GithubCommentCard, GithubCommentPostState } from "../src/types";

globalThis.location ??= { origin: "http://localhost" } as Location;
const { GithubCommentApprovalCard } = await import("../src/components/chat/GithubCommentCard");

const PULL = "https://github.com/owner/repo/pull/7";
const comment = (overrides: Partial<GithubCommentCard> = {}): GithubCommentCard => ({
  publicationId: "00000000-0000-4000-8000-000000000001",
  sessionId: "s1",
  repository: "owner/repo",
  pullRequest: { number: 7, url: PULL, title: "Fix the bug" },
  comments: [
    {
      body: "**直しました**\u202e",
      replyTo: {
        id: "11",
        url: `${PULL}#r11`,
        author: "reviewer",
        path: "src/a.ts",
        line: 3,
        excerpt: "ここが違います",
      },
    },
    { body: "まとめ", replyTo: null },
  ],
  expiresAt: Date.now() + 60_000,
  ...overrides,
});
const cardOf = (overrides: Partial<ToolCard> = {}): ToolCard => ({
  id: "call-1",
  name: "github_comment",
  args: "{}",
  phase: "running",
  output: "",
  questions: [{ question: "このコメントを GitHub に投稿しますか？", type: "choice" }],
  githubComment: comment(),
  ...overrides,
});
const unused = () => Promise.reject(new Error("unused"));
const github: GithubCardActions = {
  sessionId: "s1",
  loadDiff: unused,
  approve: unused,
  decline: unused,
  state: unused,
  check: unused,
  commentState: unused,
  checkComments: unused,
  reviewState: unused,
  checkReview: unused,
  issueState: unused,
  checkIssue: unused,
  retry: unused,
};
const render = (card: ToolCard, answerable = true): string =>
  renderToStaticMarkup(createElement(GithubCommentApprovalCard, { card, answerable, singleColumn: false, github }));
type Status = GithubCommentPostState["items"][number]["status"];
const state = (statuses: Status[], finished = true): GithubCommentPostState => ({
  finished,
  items: statuses.map((status) => ({
    status,
    url: status === "posted" ? `${PULL}#posted` : null,
    error: status === "not_posted" ? "利用制限です" : null,
  })),
});
const APPROVED = [{ index: 0, approval: true }];

test("shows the destination, the finding replied to, and the full text before the PIN", () => {
  const html = render(cardOf());
  for (const text of [
    "owner/repo",
    "PR #7",
    "Fix the bug",
    "@reviewer",
    "src/a.ts",
    ":3",
    "ここが違います",
    "まとめ",
  ]) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /\*\*直しました\*\*⟨U\+202E⟩/, "公開される文字のまま見せ、見えない文字は印にする");
  assert.match(html, /2 件を投稿する/);
  assert.match(html, /type="password"/);
  assert.match(html, /取り消せません/);
  assert.doesNotMatch(render(cardOf(), false), /type="password"/);
});

test("never claims that nothing was posted unless that is known", () => {
  const label = (result: GithubCommentPostState | undefined, phase: ToolCard["phase"] = "failed") =>
    commentRecordOf({ answers: APPROVED, phase }, comment(result ? { result } : {})).label;
  assert.match(label(state(["posted", "posted"])), /2 件を投稿しました/);
  assert.match(label(state(["not_posted", "not_posted"])), /投稿していません/);
  for (const statuses of [
    ["posted", "not_posted"],
    ["needs_check", "not_posted"],
  ] as Status[][]) {
    assert.doesNotMatch(label(state(statuses)), /投稿していません/, statuses.join());
  }
  assert.doesNotMatch(label(undefined, "running"), /投稿していません/);
  assert.doesNotMatch(label(state(["waiting", "waiting"], false)), /投稿していません/);
  assert.match(
    commentRecordOf({ answers: [], phase: "failed" }, comment({ ended: "expired" })).label,
    /投稿していません/,
  );
});

test("tells each comment's outcome, and offers a check only while something is unclear", () => {
  const recordOf = (result: GithubCommentPostState) =>
    render(cardOf({ phase: "failed", answers: APPROVED, githubComment: comment({ result }) }), false);
  const partial = recordOf(state(["posted", "not_posted"]));
  assert.match(partial, /投稿済み/);
  assert.match(partial, /#posted/);
  assert.match(partial, /利用制限です/);
  assert.doesNotMatch(partial, /状態を確かめる/);
  assert.match(recordOf(state(["needs_check", "not_posted"])), /状態を確かめる/);
  assert.equal(isUnsettledComments(state(["posted", "waiting"], false)), true);
});

test("keeps the card through the stream until posting is over", () => {
  let chat: ChatState = chatReducer(initialChatState, {
    type: "runStart",
    runId: "run-1",
    initialSendId: "send-1",
    prompt: "返信して",
    startedAt: 1,
  } as never);
  chat = chatReducer(chat, {
    type: "toolStart",
    id: "call-1",
    name: "github_comment",
    args: "{}",
    startedAt: 2,
  } as never);
  const { questions } = cardOf();
  chat = chatReducer(chat, {
    type: "toolQuestion",
    id: "call-1",
    questions,
    githubComment: comment(),
    waitStartedAt: 3,
  });
  assert.equal(pendingAskUserQuestionCount(chat.runTools, chat.runStatus), 1);
  chat = chatReducer(chat, { type: "toolQuestion", id: "call-1", answers: APPROVED, waitEndedAt: 4 });
  const posting = state(["posted", "posting"], false);
  chat = chatReducer(chat, { type: "toolQuestion", id: "call-1", githubComment: comment({ result: posting }) });
  const shown = chat.bubbles.flatMap(({ tools }) => tools).find(({ id }) => id === "call-1")!;
  assert.deepEqual(shown.githubComment?.result, posting);
  assert.equal(isOpenQuestionCard(shown), true);
  const result = state(["posted", "posted"]);
  chat = chatReducer(chat, {
    type: "toolEnd",
    id: "call-1",
    isError: false,
    output: "",
    answers: APPROVED,
    githubComment: comment({ result }),
  } as never);
  const ended = chat.bubbles.flatMap(({ tools }) => tools).find(({ id }) => id === "call-1")!;
  assert.deepEqual(ended.githubComment?.result, result);
});

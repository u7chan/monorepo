// PR 作成の承認カード。待機・公開中・結末の出し分けと、差分・見えない文字の扱いを固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { GithubCardActions } from "../src/components/chat/GithubApprovalParts";
import { chatReducer } from "../src/hooks/chatReducer";
import { isOpenQuestionCard, pendingAskUserQuestionCount } from "../src/lib/askUser";
import { initialChatState, type ChatState } from "../src/lib/chatState";
import type { ToolCard } from "../src/lib/chatTypes";
import {
  createPublicationUpdates,
  diffLineKinds,
  fileChangeLabel,
  pullRequestRecordOf,
  splitDiff,
} from "../src/lib/githubPullRequest";
import { visibleText } from "../src/lib/visibleName";
import type { GithubPublicationState, GithubPullRequestCard } from "../src/types";

globalThis.location ??= { origin: "http://localhost" } as Location;
const { PullRequestApprovalCard } = await import("../src/components/chat/PullRequestCard");

const person = { name: "Author", email: "author@example.com" };
const file = {
  path: "a.txt",
  status: "modified",
  oldMode: "100644",
  newMode: "100644",
  additions: 1,
  deletions: 2,
} as const;
const pullRequest = (overrides: Partial<GithubPullRequestCard> = {}): GithubPullRequestCard => ({
  publicationId: "00000000-0000-4000-8000-000000000001",
  sessionId: "s1",
  repository: "owner/repo",
  base: "main",
  defaultBranch: "main",
  branch: "u7agent/0123456789abcdef",
  commit: { oid: "c".repeat(40), message: "fix: the bug\n", author: person, committer: person },
  files: [file],
  title: "Fix the bug",
  body: "**details**",
  uncommittedChanges: false,
  expiresAt: Date.now() + 60_000,
  ...overrides,
});
const cardOf = (overrides: Partial<ToolCard> = {}): ToolCard => ({
  id: "call-1",
  name: "github_pull_request",
  args: "{}",
  phase: "running",
  output: "",
  questions: [{ question: "この内容で GitHub に PR を作りますか？", type: "choice" }],
  pullRequest: pullRequest(),
  ...overrides,
});
const github: GithubCardActions = {
  sessionId: "s1",
  loadDiff: async () => "",
  approve: async () => undefined,
  decline: async () => undefined,
  state: () => Promise.reject(new Error("unused")),
  check: () => Promise.reject(new Error("unused")),
  retry: () => Promise.reject(new Error("unused")),
  commentState: () => Promise.reject(new Error("unused")),
  checkComments: () => Promise.reject(new Error("unused")),
  reviewState: () => Promise.reject(new Error("unused")),
  checkReview: () => Promise.reject(new Error("unused")),
  issueState: () => Promise.reject(new Error("unused")),
  checkIssue: () => Promise.reject(new Error("unused")),
};
const render = (card: ToolCard, answerable = true): string =>
  renderToStaticMarkup(
    createElement(PullRequestApprovalCard, {
      card,
      answerable,
      singleColumn: false,
      github,
    }),
  );
const state = (overrides: Partial<GithubPublicationState>): GithubPublicationState => ({
  stage: "completed",
  pullRequest: null,
  error: null,
  published: true,
  retryable: false,
  ...overrides,
});
const APPROVED = [{ index: 0, approval: true }];

test("asks for the PIN and shows everything that will become public", () => {
  const html = render(cardOf());
  for (const text of ["owner/repo", "main", "u7agent/0123456789abcdef", "Fix the bug", "**details**", "fix: the bug"]) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /author@example\.com/);
  assert.match(html, /取り消せません/);
  assert.match(html, /type="password"/);
  assert.doesNotMatch(html, /既定のブランチ/);
  assert.doesNotMatch(html, /含まれない変更/);
});

test("warns about an unusual base and about changes left out", () => {
  const html = render(cardOf({ pullRequest: pullRequest({ base: "develop", uncommittedChanges: true }) }));
  assert.match(html, /既定のブランチ（main）ではありません/);
  assert.match(html, /含まれない変更が残っています/);
});

test("shows both identities when the committer differs from the author", () => {
  const committer = { name: "Other", email: "other@example.com" };
  const html = render(cardOf({ pullRequest: pullRequest({ commit: { ...pullRequest().commit, committer } }) }));
  assert.match(html, /author@example\.com/);
  assert.match(html, /other@example\.com/);
});

test("offers no approval once the run is over", () => {
  const ended = cardOf({ phase: "failed", answers: [], pullRequest: pullRequest({ ended: "expired" }) });
  const html = render(ended, false);
  assert.doesNotMatch(html, /type="password"/);
  assert.match(html, /期限が切れて終了（公開していません）/);
  assert.doesNotMatch(render(cardOf(), false), /type="password"/);
});

test("never claims that nothing was published unless that is known", () => {
  const label = (result: GithubPublicationState | undefined, phase: ToolCard["phase"] = "failed") =>
    pullRequestRecordOf({ answers: APPROVED, phase }, pullRequest(result ? { result } : {})).label;
  assert.match(label(state({ stage: "failed", published: false })), /公開していません/);
  for (const stage of ["pushing", "pushed", "creating_pull_request", "needs_check"] as const) {
    assert.doesNotMatch(label(state({ stage })), /公開していません/, stage);
  }
  assert.doesNotMatch(label(undefined, "running"), /公開していません/);
  assert.match(label(state({ stage: "completed" }), "done"), /作成しました/);
});

test("names the pull request a commit is added to, and never offers to create one", () => {
  const target = { number: 7, url: "https://github.com/owner/repo/pull/7" };
  const html = render(cardOf({ pullRequest: pullRequest({ target, body: "", base: "develop" }) }));
  assert.match(html, /PR #7/);
  assert.match(html, /PR に追加/);
  assert.match(html, /今回追加する 1 コミットの差分だけ/);
  assert.doesNotMatch(render(cardOf({ pullRequest: pullRequest() })), /1 コミットの差分だけ/);
  assert.doesNotMatch(html, /PR を作る|PR の本文|既定のブランチ/);

  const label = (result: GithubPublicationState) =>
    pullRequestRecordOf({ answers: APPROVED, phase: "failed" }, pullRequest({ target, result })).label;
  assert.match(label(state({ stage: "completed" })), /追加しました/);
  assert.match(label(state({ stage: "failed", published: false })), /公開していません/);
  assert.doesNotMatch(label(state({ stage: "needs_check" })), /公開していません/);
});

test("lets the user continue only a publication that has no pull request yet", () => {
  const pushed = state({ stage: "pushed", error: "PR を作成できていません", retryable: true });
  const html = render(cardOf({ phase: "failed", answers: APPROVED, pullRequest: pullRequest({ result: pushed }) }));
  assert.match(html, /PR の作成を続ける/);
  const copied = pullRequest({ sessionId: "parent", result: pushed });
  assert.doesNotMatch(
    render(cardOf({ phase: "failed", answers: APPROVED, pullRequest: copied })),
    /PR の作成を続ける/,
    "分岐で複製されたカードからは続けられない",
  );
  assert.match(html, /tree\/u7agent\/0123456789abcdef/);
  const unstarted = state({ stage: "needs_check", error: "確認できていません", published: false });
  const waiting = render(
    cardOf({ phase: "failed", answers: APPROVED, pullRequest: pullRequest({ result: unstarted }) }),
  );
  assert.match(waiting, /状態を確かめる/);
  assert.doesNotMatch(waiting, /PR の作成を続ける|type="password"/, "中継が断る操作は出さない");
  assert.doesNotMatch(
    render(cardOf({ answers: APPROVED, pullRequest: pullRequest({ result: state({ stage: "pushing" }) }) })),
    /状態を確かめる/,
    "進行中は操作を出さない",
  );
});

test("blocks sending while it waits, and follows the progress afterwards", () => {
  let chat: ChatState = { ...initialChatState, runStatus: "running" };
  chat = chatReducer(chat, {
    type: "toolStart",
    id: "call-1",
    name: "github_pull_request",
    args: "",
    startedAt: 1,
    at: 1,
  } as never);
  const { questions } = cardOf();
  chat = chatReducer(chat, {
    type: "toolQuestion",
    id: "call-1",
    questions,
    pullRequest: pullRequest(),
    waitStartedAt: 2,
  });
  assert.equal(pendingAskUserQuestionCount(chat.runTools, "running"), 1);
  chat = chatReducer(chat, { type: "toolQuestion", id: "call-1", answers: APPROVED, waitEndedAt: 3 });
  assert.equal(pendingAskUserQuestionCount(chat.runTools, "running"), 0);
  const result = state({ stage: "creating_pull_request" });
  chat = chatReducer(chat, { type: "toolQuestion", id: "call-1", pullRequest: pullRequest({ result }) });
  assert.equal(chat.runTools["call-1"]?.pullRequest?.result?.stage, "creating_pull_request");
  assert.equal(isOpenQuestionCard(cardOf({ answers: APPROVED })), true, "公開が終わるまで末尾に留める");
});

test("splits a diff by file without being fooled by its content", () => {
  const first = [
    "diff --git a/a b/a",
    "--- a/a",
    "+++ b/a",
    "@@ -1 +1 @@",
    "--- old",
    "+++ new",
    "+diff --git a/x b/x",
  ];
  const second = ["diff --git a/b b/b", "old mode 100644", "new mode 100755"];
  const sections = splitDiff(`${[...first, ...second].join("\n")}\n`);
  assert.deepEqual(
    sections.map(({ lines }) => lines),
    [first, second],
  );
  assert.deepEqual(diffLineKinds(first), ["meta", "meta", "meta", "hunk", "deleted", "added", "added"]);
});

test("makes invisible changes visible", () => {
  assert.equal(visibleText("a\u202eb\n\tc\u3000d\r"), "a⟨U+202E⟩b\n\tc\u3000d⟨U+000D⟩");
  assert.equal(fileChangeLabel({ ...file, newMode: "100755" }), "変更・実行権あり");
  assert.equal(
    fileChangeLabel({ ...file, status: "added", oldMode: "000000", newMode: "120000" }),
    "追加・シンボリックリンク",
  );
});

test("a late automatic refresh does not undo what the user just learned", async () => {
  const completed = state({ stage: "completed", pullRequest: { number: 1, url: "u" } });
  const shown: GithubPublicationState[] = [];
  const updates = createPublicationUpdates<GithubPublicationState>((next) => shown.push(next));
  let answer = (_next: GithubPublicationState): void => {};
  const refreshing = updates.refresh(() => new Promise((resolve) => (answer = resolve)));
  await updates.run(async () => completed);
  answer(state({ stage: "pushed", error: "PR を作成できていません", retryable: true }));
  await refreshing;
  assert.deepEqual(shown, [completed]);

  await updates.refresh(() => Promise.reject(new Error("offline")));
  await assert.rejects(updates.run(() => Promise.reject(new Error("offline"))));
  await updates.refresh(async () => completed);
  assert.deepEqual(shown, [completed, completed]);
});

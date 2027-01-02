// Issue の起票と更新の承認カード。宛先・全文か差分と、結末の言い切り方を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chatReducer } from "../src/hooks/chatReducer";
import { initialChatState, type ChatState } from "../src/lib/chatState";
import type { ToolCard } from "../src/lib/chatTypes";
import { issueRecordOf } from "../src/lib/githubIssue";
import { lineDiff } from "../src/lib/lineDiff";
import type { GithubIssueCard, GithubIssuePostState } from "../src/types";

globalThis.location ??= { origin: "http://localhost" } as Location;
const { GithubIssueApprovalCard } = await import("../src/components/chat/GithubIssueCard");

const URL = "https://github.com/owner/repo/issues/7";
const created = (overrides: Partial<GithubIssueCard> = {}): GithubIssueCard => ({
  publicationId: "00000000-0000-4000-8000-000000000001",
  sessionId: "s1",
  repository: "owner/repo",
  issue: null,
  title: "新しい件",
  body: "本文の**全文**\u202e",
  labels: ["bug"],
  state: null,
  before: null,
  expiresAt: Date.now() + 60_000,
  ...overrides,
});
const updated = (overrides: Partial<GithubIssueCard> = {}): GithubIssueCard =>
  created({
    issue: { number: 7, url: URL, title: "今の題名", issue: true },
    title: null,
    body: "a\nB\nc",
    labels: ["bug", "new"],
    state: "completed",
    before: { title: "今の題名", body: "a\r\nb\r\nc", labels: ["bug", "old"], state: "open", updatedAt: "x" },
    ...overrides,
  });
const cardOf = (githubIssue: GithubIssueCard, overrides: Partial<ToolCard> = {}): ToolCard => ({
  id: "call-1",
  name: "github_issue",
  args: "{}",
  phase: "running",
  output: "",
  questions: [{ question: "この Issue を GitHub に起票しますか？", type: "choice" }],
  githubIssue,
  ...overrides,
});
const unused = () => Promise.reject(new Error("unused"));
const github = { sessionId: "s1", issueState: unused, checkIssue: unused } as never;
const render = (card: ToolCard, answerable = true): string =>
  renderToStaticMarkup(createElement(GithubIssueApprovalCard, { card, answerable, singleColumn: false, github }));
const APPROVED = [{ index: 0, approval: true }];
const state = (status: GithubIssuePostState["status"], error: string | null = null): GithubIssuePostState => ({
  status,
  url: status === "posted" ? `${URL}?posted` : null,
  error,
});

test("shows the whole new issue, or only what changes in an existing one, before the PIN", () => {
  const create = render(cardOf(created()));
  for (const text of ["owner/repo", "新しい Issue", "新しい件", "本文の**全文**⟨U+202E⟩", "bug", "起票する"]) {
    assert.ok(create.includes(text), text);
  }
  assert.match(create, /type="password"/);
  const update = render(cardOf(updated()));
  for (const text of ["Issue #7", "今の題名", "− old", "＋ new", "開いている", "閉じた（完了）", "更新する"]) {
    assert.ok(update.includes(text), text);
  }
  assert.match(update, />-b</);
  assert.match(update, />\+B</);
  assert.doesNotMatch(update, />題名</, "変えない項目は出さない");
  assert.doesNotMatch(render(cardOf(updated()), false), /type="password"/);
});

test("tells the outcome, and never claims that nothing was written unless that is known", () => {
  const label = (result?: GithubIssuePostState, card = created()) =>
    issueRecordOf({ answers: APPROVED }, { ...card, ...(result ? { result } : {}) });
  assert.equal(label(state("posted")).tone, "ok");
  assert.equal(label(state("posted", "ラベルは、指定したとおりになっていません")).tone, "warn");
  assert.match(label(state("not_posted"), updated()).label, /更新していません/);
  for (const result of [undefined, state("waiting"), state("posting"), state("needs_check")]) {
    assert.doesNotMatch(label(result).label, /していません/);
  }
  assert.match(issueRecordOf({ answers: [] }, created({ ended: "expired" })).label, /起票していません/);
  const recordOf = (result: GithubIssuePostState) =>
    render(cardOf(created({ result }), { phase: "failed", answers: APPROVED }), false);
  assert.match(recordOf(state("posted")), /\?posted/);
  assert.match(recordOf(state("not_posted", "利用制限です")), /利用制限です/);
  assert.doesNotMatch(recordOf(state("not_posted")), /状態を確かめる/);
  assert.match(recordOf(state("needs_check")), /状態を確かめる/);
});

test("keeps the card through the stream until writing is over", () => {
  const start = { type: "runStart", runId: "run-1", initialSendId: "send-1", prompt: "起票して", startedAt: 1 };
  let chat: ChatState = chatReducer(initialChatState, start as never);
  const base = { id: "call-1", name: "github_issue" };
  chat = chatReducer(chat, { type: "toolStart", ...base, args: "{}", startedAt: 2 } as never);
  chat = chatReducer(chat, { type: "toolQuestion", id: "call-1", githubIssue: created(), waitStartedAt: 3 });
  const shown = () => chat.bubbles.flatMap(({ tools }) => tools).find(({ id }) => id === "call-1")!.githubIssue;
  assert.equal(shown()?.title, "新しい件");
  const result = state("posted");
  const ended = { isError: false, output: "", answers: APPROVED, githubIssue: created({ result }) };
  chat = chatReducer(chat, { type: "toolEnd", id: "call-1", ...ended } as never);
  assert.deepEqual(shown()?.result, result);
});

test("diffs by line, keeping three lines around each change and every changed line", () => {
  const text = (hunks: ReturnType<typeof lineDiff>) =>
    hunks.map(({ lines }) => lines.map(({ kind, text: line }) => ({ same: " ", add: "+", delete: "-" })[kind] + line));
  const lines = Array.from({ length: 30 }, (_, index) => `${index}`);
  const after = lines.map((line, index) => (index === 1 ? "one" : line)).filter((_, index) => index !== 20);
  assert.deepEqual(text(lineDiff(lines.join("\n"), after.join("\n"))), [
    [" 0", "-1", "+one", " 2", " 3", " 4"],
    [" 17", " 18", " 19", "-20", " 21", " 22", " 23"],
  ]);
  assert.deepEqual(text(lineDiff("", "a\nb")), [["+a", "+b"]]);
  assert.deepEqual(lineDiff("a\r\nb", "a\nb"), []);
  // 突き合わせを省く大きさでも、変わった行は漏らさない
  const big = (prefix: string) => Array.from({ length: 3_000 }, (_, index) => `${prefix}${index}`).join("\n");
  assert.equal(lineDiff(big("a"), big("b")).flatMap((hunk) => hunk.lines).length, 6_000);
});

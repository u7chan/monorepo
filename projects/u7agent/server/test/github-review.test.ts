// PR へのレビューの投稿。ツールから中継までを通し、GitHub は代役にする。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { GithubPullRequestHost } from "../src/github-pull-request-tool";
import { createGithubRelayClient } from "../src/github-relay/client";
import { createGithubApp } from "../src/github-relay/github-app";
import { patchLines } from "../src/github-relay/patch";
import { createGithubReviews } from "../src/github-relay/reviews";
import { createGithubRelayService, type GithubAppCredentialStore } from "../src/github-relay/service";
import { createGithubReviewToolDefinitions } from "../src/github-review-tool";
import { createSecretMasker } from "../src/redact";
import type { GithubReviewCard } from "../src/schema";
import { createFakeGithub } from "./github-relay-fixture";

const TOKEN = "relay-token-0123456789abcdef";
const SECRET = "registered-secret-value";
const PULL = "https://github.com/owner/repo/pull/7";
const BOT = { login: "test-app[bot]", type: "Bot" };
const HEAD = "a".repeat(40);
const MINUTE = 60_000;
const PATCH = [
  "@@ -1,4 +1,5 @@",
  " one",
  "-two",
  `+TWO ${SECRET}`,
  "+two and a half",
  " three",
  " four",
  "@@ -20,2 +21,2 @@ function tail()",
  "-old tail",
  "+new tail",
  " end",
  "\\ No newline at end of file",
].join("\n");

interface StoredReview {
  user: { login: string; type: string };
  body: string;
  html_url: string;
  commit_id: string;
}
type Finding = { path: string; line: number; startLine?: number; side?: "LEFT" | "RIGHT"; body: string };

async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "github-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = Date.now();
  const hub = createFakeGithub({ upstream: "", defaultBranch: "main", now: () => clock });
  const github = {
    head: HEAD,
    reviews: [] as StoredReview[],
    writes: [] as Record<string, unknown>[],
    afterFiles: () => {},
    /** 投稿の要求に割り込む。`save` を呼べば GitHub には残る */
    onPost: (save: () => Response): Response | Promise<Response> => save(),
  };
  const fetchImpl: typeof fetch = async (url, init) => {
    const { pathname } = new URL(String(url));
    if (!pathname.startsWith("/repos/")) return hub.fetch(url, init);
    const method = init?.method ?? "GET";
    const token = new Headers(init?.headers).get("authorization")!.replace("Bearer ", "");
    assert.deepEqual(hub.tokens.get(token), {
      permissions: { pull_requests: method === "GET" ? "read" : "write" },
      repository_ids: [42],
    });
    const path = pathname.replace("/repos/owner/repo", "");
    if (method === "POST") {
      assert.equal(path, "/pulls/7/reviews");
      const input = JSON.parse(String(init!.body)) as { body: string; commit_id: string };
      github.writes.push(input);
      return github.onPost(() => {
        const html_url = `${PULL}#pullrequestreview-${github.reviews.length + 1}`;
        github.reviews.push({ user: BOT, body: input.body, commit_id: input.commit_id, html_url });
        return Response.json({ html_url });
      });
    }
    if (path === "/pulls/7") {
      return Response.json({
        number: 7,
        html_url: PULL,
        title: "題名",
        body: null,
        state: "open",
        merged: false,
        user: { login: "author", type: "User" },
        author_association: "NONE",
        updated_at: "2026-01-01T00:00:00Z",
        changed_files: 2,
        head: { ref: "topic", sha: github.head, repo: null },
        base: { ref: "main", sha: "b".repeat(40), repo: { id: 42, private: false } },
      });
    }
    if (path === "/pulls/7/reviews") return Response.json(github.reviews);
    assert.equal(path, "/pulls/7/files");
    const response = Response.json([
      { filename: "src/a.ts", status: "modified", additions: 3, deletions: 2, patch: PATCH },
      { filename: "logo.png", status: "added", additions: 0, deletions: 0 },
    ]);
    github.afterFiles();
    return response;
  };
  const credentials: GithubAppCredentialStore = { current: undefined, fingerprint: null };
  const app = createGithubApp({ credentials: () => credentials.current, fetchImpl, now: () => clock });
  const openService = async () =>
    createGithubRelayService({
      token: TOKEN,
      store: {} as never,
      app,
      credentials,
      publications: { recover: async () => {} } as never,
      reader: {} as never,
      comments: { recover: async () => {} } as never,
      reviews: await createGithubReviews({ dir, app, now: () => clock, lookupDelayMs: 1 }),
      issues: { recover: async () => {} } as never,
    });
  let service = await openService();
  const privateKey = hub.credentials.privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const relay = createGithubRelayClient({
    baseUrl: "http://relay.test",
    token: TOKEN,
    app: () => ({ appId: hub.credentials.appId, privateKey }),
    fetchImpl: async (url, init) => service.request(String(url), init),
  });
  const state = { approval: true, cards: [] as GithubReviewCard[], beforeAnswer: () => {} };
  const grant = {};
  const host = {
    configured: () => true,
    blockedReason: () => undefined,
    relay,
    masker: createSecretMasker([SECRET]),
    pollMs: 5,
    sessions: {
      githubGrantOf: () => grant,
      publishBlockOf: () => undefined,
      askApproval: async (_session, _call, { card }) => {
        assert.ok("githubReview" in card);
        state.cards.push(card.githubReview);
        assert.deepEqual(github.writes, [], "承認の前は書き込まない");
        state.beforeAnswer();
        return [{ index: 0, approval: state.approval }];
      },
      updateCard: () => {},
    },
  } as Partial<GithubPullRequestHost> as GithubPullRequestHost;
  const [tool] = createGithubReviewToolDefinitions({ enabled: true, sessionId: "s", host });
  const submit = async (comments: Finding[], params: object = {}) => {
    const input = {
      action: "submit",
      repository: "owner/repo",
      pullRequest: 7,
      commit: HEAD,
      body: "全体の所見",
      comments,
      ...params,
    };
    const result = (await tool!.execute("c", input as never, undefined, undefined as never, undefined as never)) as {
      content: { text: string }[];
      isError?: boolean;
      details: { githubReview?: GithubReviewCard };
    };
    const card = result.details.githubReview;
    return { text: result.content[0]!.text, isError: result.isError === true, card, status: card?.result?.status };
  };
  return {
    github,
    hub,
    relay,
    state,
    submit,
    advance: (ms: number) => (clock += ms),
    restart: async () => {
      credentials.current = undefined;
      credentials.fingerprint = null;
      service = await openService();
    },
  };
}

const FINDING: Finding = { path: "src/a.ts", line: 3, body: "ここが違います" };
const unavailable = () => Response.json({}, { status: 502 });

test("numbers the lines of every hunk on both sides", () => {
  assert.deepEqual(
    patchLines(PATCH).map(({ hunk, old, new: next }) => [hunk, old, next]),
    [
      [1, null, null],
      [1, 1, 1],
      [1, 2, null],
      [1, null, 2],
      [1, null, 3],
      [1, 3, 4],
      [1, 4, 5],
      [2, null, null],
      [2, 20, null],
      [2, null, 21],
      [2, 21, 22],
      [2, null, null],
    ],
  );
});

test("posts every finding as one review that only comments, on the approved lines and commit", async (t) => {
  const h = await setup(t);
  const result = await h.submit([
    FINDING,
    { path: "src/a.ts", startLine: 2, line: 4, body: "この範囲" },
    { path: "src/a.ts", side: "LEFT", line: 20, body: "消した理由は？" },
  ]);
  assert.equal(result.isError, false, result.text);
  assert.match(result.text, /指摘 3 件.*pullrequestreview-1/);
  assert.equal(h.state.cards.length, 1);
  const [card] = h.state.cards;
  assert.equal(card!.commitOid, HEAD);
  assert.deepEqual(
    card!.comments.map(({ excerpt }) => excerpt),
    ["+two and a half", "+TWO [REDACTED]\n+two and a half\n three", "-old tail"],
    "該当行だけを、登録済みの値を伏せて見せる",
  );
  const path = "src/a.ts";
  assert.deepEqual(h.github.writes, [
    {
      commit_id: HEAD,
      event: "COMMENT",
      body: "全体の所見",
      comments: [
        { path, body: "ここが違います", side: "RIGHT", line: 3 },
        { path, body: "この範囲", side: "RIGHT", line: 4, start_line: 2, start_side: "RIGHT" },
        { path, body: "消した理由は？", side: "LEFT", line: 20 },
      ],
    },
  ]);
});

test("refuses, before asking, what cannot or must not be posted", async (t) => {
  const h = await setup(t);
  const refused = async (pattern: RegExp, comments: Finding[], params?: object) => {
    const result = await h.submit(comments, params);
    assert.equal(result.isError, true);
    assert.match(result.text, pattern);
    assert.ok(!result.text.includes(SECRET));
  };
  const at = (finding: Partial<Finding>): Finding[] => [FINDING, { ...FINDING, ...finding }];
  await refused(/2 件目.*変更後の 10 行は差分にありません/, at({ line: 10 }));
  await refused(/2 件目.*変更前の 22 行は差分にありません/, at({ side: "LEFT", line: 22 }));
  await refused(/変更後の 15 行は差分にありません/, at({ startLine: 15, line: 21 }));
  await refused(/またがる範囲/, at({ startLine: 5, line: 21 }));
  await refused(/startLine は line より前/, at({ startLine: 4, line: 3 }));
  await refused(/変更ファイルにありません/, at({ path: "src/b.ts" }));
  await refused(/差分の本文がない/, at({ path: "logo.png" }));
  await refused(/2 件目の指摘に.*登録した秘密情報/, at({ body: SECRET }));
  await refused(/レビューの本文に.*登録した秘密情報/, [FINDING], { body: SECRET });
  await refused(/GitHub のトークン/, at({ body: `ghp_${"a".repeat(36)}` }));
  await refused(/レビューの本文が空/, [FINDING], { body: " \n" });
  await refused(/40 桁/, [FINDING], { commit: "aaaaaaa" });
  await refused(/先頭が、レビューしたコミットから変わっています/, [FINDING], { commit: "c".repeat(40) });
  await refused(/選ばれた公開リポジトリではありません/, [FINDING], { repository: "owner/other" });
  h.github.afterFiles = () => (h.github.head = "d".repeat(40));
  await refused(/更新されました/, [FINDING]);
  assert.deepEqual(h.state.cards, []);
  assert.deepEqual(h.github.writes, []);
});

test("posts nothing when declined, or when the pull request moves on while waiting", async (t) => {
  const h = await setup(t);
  h.state.approval = false;
  assert.match((await h.submit([FINDING])).text, /何も投稿していません/);
  const id = h.state.cards[0]!.publicationId;
  await assert.rejects(h.relay.postReview(id), /期限が切れています/, "断った内容は後から投稿できない");

  h.state.approval = true;
  h.state.beforeAnswer = () => (h.github.head = "c".repeat(40));
  const moved = await h.submit([FINDING]);
  assert.equal(moved.status, "not_posted");
  assert.match(moved.text, /読み直し/);
  assert.deepEqual(h.github.writes, []);
});

test("reports GitHub's refusal as not posted", async (t) => {
  const h = await setup(t);
  h.github.onPost = () => Response.json({ message: "Validation Failed" }, { status: 422 });
  const result = await h.submit([FINDING]);
  assert.equal(result.status, "not_posted");
  assert.match(result.text, /Validation Failed/);
});

test("recognises a review that arrived although the answer was lost, and does not repeat it", async (t) => {
  const h = await setup(t);
  h.github.onPost = (save) => {
    save();
    return unavailable();
  };
  assert.equal((await h.submit([FINDING])).status, "posted");
  assert.equal(h.github.writes.length, 1);
  h.github.writes = [];
  assert.match((await h.submit([FINDING])).text, /すでに投稿しています/);
  assert.deepEqual(h.github.writes, []);
});

test("keeps an unconfirmed review unclear until GitHub settles it", async (t) => {
  const h = await setup(t);
  h.github.reviews.push({
    user: { login: "someone", type: "User" },
    body: "全体の所見",
    commit_id: HEAD,
    html_url: "x",
  });
  h.github.onPost = unavailable;
  const result = await h.submit([FINDING]);
  assert.equal(result.status, "needs_check", "他人の同じ文章を自分のものと見なさない");
  assert.match(result.text, /投稿し直さず/);
  const id = result.card!.publicationId;
  assert.equal((await h.relay.postReview(id)).status, "needs_check");
  assert.equal(h.github.writes.length, 1, "同じ承認を 2 回使わない");
  h.github.writes = [];
  assert.match((await h.submit([FINDING])).text, /確認できていません/);

  h.advance(9 * MINUTE);
  assert.equal((await h.relay.checkReview(id)).status, "needs_check");
  h.advance(2 * MINUTE);
  assert.equal((await h.relay.checkReview(id)).status, "not_posted");
  h.github.onPost = (save) => save();
  assert.equal((await h.submit([FINDING])).status, "posted");
});

test("a restart only checks a review that was being posted", async (t) => {
  const h = await setup(t);
  let answer = (): void => {};
  let written = (): void => {};
  const reached = new Promise<void>((resolve) => (written = resolve));
  h.github.onPost = (save) => {
    save();
    written();
    return new Promise<Response>((resolve) => (answer = () => resolve(unavailable())));
  };
  const interrupted = h.submit([FINDING]);
  await reached;
  await h.restart();
  await h.relay.syncApp();
  assert.equal((await h.relay.checkReview(h.state.cards[0]!.publicationId)).status, "posted");
  assert.equal(h.github.writes.length, 1);
  answer();
  await interrupted;
});

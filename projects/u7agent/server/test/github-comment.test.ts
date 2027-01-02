// PR へのコメントと返信の投稿。ツールから中継までを通し、GitHub は代役にする。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createGithubCommentToolDefinitions } from "../src/github-comment-tool";
import type { GithubPullRequestHost } from "../src/github-pull-request-tool";
import { createGithubRelayClient } from "../src/github-relay/client";
import { createGithubComments } from "../src/github-relay/comments";
import { createGithubApp } from "../src/github-relay/github-app";
import { createGithubRelayService, type GithubAppCredentialStore } from "../src/github-relay/service";
import { createSecretMasker } from "../src/redact";
import type { GithubCommentCard } from "../src/schema";
import { createFakeGithub } from "./github-relay-fixture";

const TOKEN = "relay-token-0123456789abcdef";
const SECRET = "registered-secret-value";
const PULL = "https://github.com/owner/repo/pull/7";
const BOT = { login: "test-app[bot]", type: "Bot" };
const MINUTE = 60_000;

interface StoredComment {
  id: number;
  user: { login: string; type: string } | null;
  body: string;
  html_url: string;
  pull_request_url: string;
  path: string;
  line: number | null;
  original_line: number | null;
  in_reply_to_id?: number;
}

async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "github-comment-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = Date.now();
  const hub = createFakeGithub({ upstream: "", defaultBranch: "main", now: () => clock });
  const inlineComment = (id: number, body: string, extra: Partial<StoredComment> = {}): StoredComment => ({
    id,
    user: { login: "reviewer", type: "User" },
    body,
    html_url: `${PULL}#discussion_r${id}`,
    pull_request_url: "https://api.github.com/repos/owner/repo/pulls/7",
    path: "a.txt",
    line: null,
    original_line: 3,
    ...extra,
  });
  const github = {
    inline: [
      inlineComment(11, "ここが違います"),
      inlineComment(12, "補足です", { in_reply_to_id: 11 }),
      inlineComment(13, "ここも違います"),
      inlineComment(21, "別の PR", { pull_request_url: "https://api.github.com/repos/owner/repo/pulls/8" }),
    ],
    general: [] as StoredComment[],
    writes: [] as string[],
    private: false,
    repositoryId: 42,
    /** 一覧の 1 ページを返した後に割り込む */
    afterPage: (_page: number): void => {},
    /** 投稿の要求に割り込む。`save` を呼べば GitHub には残る */
    onPost: (_index: number, save: () => Response): Response | Promise<Response> => save(),
  };
  let nextId = 5_000_000_000;
  const fetchImpl: typeof fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    if (!pathname.startsWith("/repos/")) return hub.fetch(url, init);
    const method = init?.method ?? "GET";
    const token = new Headers(init?.headers).get("authorization")!.replace("Bearer ", "");
    const grant = hub.tokens.get(token);
    assert.deepEqual(grant, {
      permissions: { pull_requests: method === "GET" ? "read" : "write" },
      repository_ids: [github.repositoryId],
    });
    const path = pathname.replace("/repos/owner/repo", "");
    if (method === "POST") {
      const reply = /^\/pulls\/7\/comments\/(\d+)\/replies$/.exec(path);
      assert.ok(reply || path === "/issues/7/comments", path);
      const { body } = JSON.parse(String(init!.body)) as { body: string };
      return github.onPost(github.writes.push(path), () => {
        const id = (nextId += 1);
        if (!reply) {
          const url = `${PULL}#issuecomment-${id}`;
          github.general.push(inlineComment(id, body, { user: BOT, html_url: url }));
          return Response.json({ id, html_url: url }, { status: 201 });
        }
        const root = github.inline.find((item) => item.id === Number(reply[1]));
        if (!root) return Response.json({ message: "Not Found" }, { status: 404 });
        assert.equal(root.in_reply_to_id, undefined, "GitHub は返信への返信を受け付けない");
        const created = inlineComment(id, body, { user: BOT, in_reply_to_id: root.id });
        github.inline.push(created);
        return Response.json(created, { status: 201 });
      });
    }
    const page = <T>(items: T[]) => {
      const [size, number] = [Number(searchParams.get("per_page")), Number(searchParams.get("page"))];
      const response = Response.json(items.slice((number - 1) * size, number * size));
      github.afterPage(number);
      return response;
    };
    if (path === "/pulls/7") {
      return Response.json({
        number: 7,
        html_url: PULL,
        title: `題名 ${SECRET}`,
        body: null,
        state: "open",
        merged: false,
        user: BOT,
        author_association: "NONE",
        updated_at: "2026-01-01T00:00:00Z",
        changed_files: 1,
        head: { ref: "topic", sha: "a".repeat(40), repo: null },
        base: { ref: "main", sha: "b".repeat(40), repo: { id: github.repositoryId, private: github.private } },
      });
    }
    if (path === "/issues/7/comments") return page(github.general);
    if (path === "/pulls/7/comments") return page(github.inline.filter((item) => item.pull_request_url.endsWith("/7")));
    const single = github.inline.find((item) => path === `/pulls/comments/${item.id}`);
    return single ? Response.json(single) : Response.json({ message: "Not Found" }, { status: 404 });
  };
  const credentials: GithubAppCredentialStore = { current: undefined, fingerprint: null };
  const app = createGithubApp({ credentials: () => credentials.current, fetchImpl, now: () => clock });
  /** 記録を引き継いで、中継を作り直す */
  const openComments = () => createGithubComments({ dir, app, now: () => clock, lookupDelayMs: 1, postIntervalMs: 0 });
  const openService = async () =>
    createGithubRelayService({
      token: TOKEN,
      store: {} as never,
      app,
      credentials,
      publications: { recover: async () => {} } as never,
      reader: {} as never,
      comments: await openComments(),
      reviews: { recover: async () => {} } as never,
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
  const state = { approval: true, cards: [] as GithubCommentCard[], beforeAnswer: async () => {} };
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
        assert.ok("githubComment" in card);
        state.cards.push(card.githubComment);
        assert.deepEqual(github.writes, [], "承認の前は書き込まない");
        await state.beforeAnswer();
        return [{ index: 0, approval: state.approval }];
      },
      updateCard: () => {},
    },
  } as Partial<GithubPullRequestHost> as GithubPullRequestHost;
  const [tool] = createGithubCommentToolDefinitions({ enabled: true, sessionId: "s", host });
  const post = async (comments: { replyTo?: string; body: string }[], params: object = {}) => {
    const input = { action: "post", repository: "owner/repo", pullRequest: 7, comments, ...params };
    const result = (await tool!.execute("c", input as never, undefined, undefined as never, undefined as never)) as {
      content: { text: string }[];
      isError?: boolean;
      details: { githubComment?: GithubCommentCard };
    };
    const card = result.details.githubComment;
    return {
      text: result.content[0]!.text,
      isError: result.isError === true,
      card,
      statuses: card?.result?.items.map(({ status }) => status),
    };
  };
  return {
    github,
    hub,
    relay,
    state,
    post,
    advance: (ms: number) => (clock += ms),
    restart: async () => {
      credentials.current = undefined;
      credentials.fingerprint = null;
      service = await openService();
    },
  };
}

const THREE = [{ replyTo: "11", body: "直しました" }, { replyTo: "13", body: "こちらも" }, { body: "まとめ" }];
const unavailable = () => Response.json({}, { status: 502 });

test("posts replies and a general comment with one approval", async (t) => {
  const h = await setup(t);
  const result = await h.post(THREE);
  assert.equal(result.isError, false, result.text);
  assert.equal(h.state.cards.length, 1);
  const [card] = h.state.cards;
  assert.equal(card!.pullRequest.url, PULL);
  assert.ok(!card!.pullRequest.title.includes(SECRET), "第三者の題名に登録済みの値があれば伏せる");
  assert.deepEqual(
    card!.comments.map(({ replyTo }) => replyTo && [replyTo.path, replyTo.line, replyTo.author, replyTo.excerpt]),
    [["a.txt", 3, "reviewer", "ここが違います"], ["a.txt", 3, "reviewer", "ここも違います"], null],
  );
  assert.deepEqual(h.github.writes, [
    "/pulls/7/comments/11/replies",
    "/pulls/7/comments/13/replies",
    "/issues/7/comments",
  ]);
  assert.match(result.text, /#issuecomment-/);
});

test("replies to the first comment of the thread when given a later one", async (t) => {
  const h = await setup(t);
  assert.equal((await h.post([{ replyTo: "12", body: "直しました" }])).isError, false);
  assert.equal(h.state.cards[0]!.comments[0]!.replyTo!.id, "11");
  assert.deepEqual(h.github.writes, ["/pulls/7/comments/11/replies"]);
});

test("refuses, before asking, what must not or cannot be posted", async (t) => {
  const h = await setup(t);
  const refused = async (pattern: RegExp, comments: { replyTo?: string; body: string }[], params?: object) => {
    const result = await h.post(comments, params);
    assert.equal(result.isError, true);
    assert.match(result.text, pattern);
    assert.ok(!result.text.includes(SECRET));
  };
  await refused(/replyTo を付けず/, [{ replyTo: "21", body: "別の PR への返信" }]);
  await refused(/replyTo を付けず/, [{ replyTo: "99", body: "無い指摘への返信" }]);
  await refused(/指定が不正/, [{ replyTo: "11/../12", body: "x" }]);
  await refused(/2 件目.*登録した秘密情報/, [{ body: "ok" }, { body: `値は ${SECRET}` }]);
  await refused(/GitHub のトークン/, [{ body: `ghp_${"a".repeat(36)}` }]);
  await refused(/本文が空/, [{ body: "  \n" }]);
  await refused(/2 件あります/, [
    { replyTo: "11", body: "直しました" },
    { replyTo: "12", body: "直しました\n" },
  ]);
  await refused(/選ばれた公開リポジトリではありません/, [{ body: "x" }], { repository: "owner/other" });
  h.github.private = true;
  await refused(/非公開/, [{ body: "x" }]);
  assert.deepEqual(h.state.cards, []);
  assert.deepEqual(h.github.writes, []);
});

test("posts nothing when the user declines or the repository is withdrawn while waiting", async (t) => {
  const h = await setup(t);
  h.state.approval = false;
  assert.match((await h.post(THREE)).text, /何も投稿していません/);
  const id = h.state.cards[0]!.publicationId;
  await assert.rejects(h.relay.postComments(id), /期限が切れています/, "断った内容は後から投稿できない");

  h.state.approval = true;
  h.state.beforeAnswer = async () => {
    h.hub.repositories = [];
  };
  const withdrawn = await h.post(THREE);
  assert.deepEqual(withdrawn.statuses, ["not_posted", "not_posted", "not_posted"]);
  assert.deepEqual(h.github.writes, []);
});

test("continues past a deleted thread, and can post the rest without repeating", async (t) => {
  const h = await setup(t);
  h.state.beforeAnswer = async () => {
    h.github.inline = h.github.inline.filter(({ id }) => id !== 11);
  };
  const result = await h.post(THREE);
  assert.deepEqual(result.statuses, ["not_posted", "posted", "posted"]);
  assert.equal(result.isError, true);
  assert.match(result.text, /3 件のうち 2 件/);
});

test("stops at a refusal that would fail for the rest too", async (t) => {
  const h = await setup(t);
  h.github.onPost = (index, save) =>
    index === 2 ? Response.json({ message: "You have exceeded a secondary rate limit" }, { status: 403 }) : save();
  const result = await h.post(THREE);
  assert.deepEqual(result.statuses, ["posted", "not_posted", "not_posted"]);
  assert.match(result.text, /利用制限/);
  assert.equal(h.github.writes.length, 2);

  h.github.writes = [];
  const repeated = await h.post(THREE);
  assert.match(repeated.text, /1 件目: .*すでに投稿しています/, "投稿済みのものを含めて呼び直しても重複しない");
  assert.deepEqual(h.github.writes, []);
  h.github.onPost = (_index, save) => save();
  assert.deepEqual((await h.post(THREE.slice(1))).statuses, ["posted", "posted"]);
});

test("recognises a comment that arrived although the answer was lost", async (t) => {
  const h = await setup(t);
  h.github.onPost = (index, save) => {
    const saved = save();
    return index === 1 ? unavailable() : saved;
  };
  const result = await h.post(THREE);
  assert.deepEqual(result.statuses, ["posted", "posted", "posted"]);
  assert.equal(h.github.writes.length, 3);
});

test("never posts again what it cannot confirm, until GitHub settles it", async (t) => {
  const h = await setup(t);
  let arrive = (): unknown => undefined;
  h.github.onPost = (_index, save) => {
    arrive = save;
    return unavailable();
  };
  const result = await h.post(THREE);
  assert.deepEqual(result.statuses, ["needs_check", "not_posted", "not_posted"]);
  assert.match(result.text, /投稿し直さず/);
  const id = result.card!.publicationId;
  assert.equal((await h.relay.postComments(id)).items[0]!.status, "needs_check");
  assert.equal(h.github.writes.length, 1, "同じ承認を 2 回使わない");

  h.github.writes = [];
  assert.match((await h.post(THREE.slice(0, 1))).text, /確認できていません/);
  assert.equal((await h.relay.checkComments(id)).items[0]!.status, "needs_check");
  arrive();
  const checked = await h.relay.checkComments(id);
  assert.equal(checked.items[0]!.status, "posted");
  assert.match(checked.items[0]!.url!, /discussion_r/);
  assert.deepEqual(h.github.writes, []);
});

test("says it was not posted only after a late arrival is ruled out", async (t) => {
  const h = await setup(t);
  h.github.onPost = unavailable;
  const { card } = await h.post([{ body: "まとめ" }]);
  h.advance(9 * MINUTE);
  assert.equal((await h.relay.checkComments(card!.publicationId)).items[0]!.status, "needs_check");
  h.advance(2 * MINUTE);
  assert.equal((await h.relay.checkComments(card!.publicationId)).items[0]!.status, "not_posted");
  h.github.onPost = (_index, save) => save();
  h.github.writes = [];
  assert.deepEqual((await h.post([{ body: "まとめ" }])).statuses, ["posted"]);
});

test("keeps a comment unconfirmed when another repository took over the name", async (t) => {
  const h = await setup(t);
  h.github.onPost = unavailable;
  const { card } = await h.post([{ body: "まとめ" }]);
  h.github.onPost = (_index, save) => save();
  h.github.repositoryId = 43;
  h.hub.repositories = [h.hub.repository(43, "repo")];
  h.github.general.push({ ...h.github.inline[0]!, id: 90, user: BOT, body: "まとめ" });
  h.advance(11 * MINUTE);
  const id = card!.publicationId;
  await assert.rejects(h.relay.checkComments(id), /別のリポジトリ/);
  assert.equal((await h.relay.commentPost(id)).items[0]!.status, "needs_check");
});

test("does not miss its comment when another one is deleted between pages", async (t) => {
  const h = await setup(t);
  for (let id = 101; id <= 200; id += 1) {
    h.github.general.push({ ...h.github.inline[0]!, id, html_url: `${PULL}#issuecomment-${id}` });
  }
  h.github.onPost = (_index, save) => {
    save();
    let deleted = false;
    h.github.afterPage = (page) => {
      if (page === 1 && !deleted) h.github.general.shift();
      deleted = true;
    };
    return unavailable();
  };
  assert.deepEqual((await h.post([{ body: "まとめ" }])).statuses, ["posted"]);

  h.github.afterPage = (page) => {
    if (page === 1) h.github.general.push({ ...h.github.general.shift()!, html_url: `${PULL}#${Math.random()}` });
  };
  const unstable = await h.post([{ body: "別の文章" }]);
  assert.match(unstable.text, /変わり続けた/);
});

test("does not take someone else's identical comment for its own", async (t) => {
  const h = await setup(t);
  const other = { ...h.github.inline[0]!, id: 31, body: "直しました", in_reply_to_id: 11 };
  h.github.inline.push(other);
  h.github.onPost = unavailable;
  assert.deepEqual((await h.post([{ replyTo: "11", body: "直しました" }])).statuses, ["needs_check"]);
});

test("a restart checks what was being posted and never resumes writing", async (t) => {
  const h = await setup(t);
  let answer = (): void => {};
  let written = (): void => {};
  const reached = new Promise<void>((resolve) => (written = resolve));
  h.github.onPost = (_index, save) => {
    save();
    written();
    return new Promise<Response>((resolve) => (answer = () => resolve(unavailable())));
  };
  const interrupted = h.post(THREE);
  await reached;
  const id = h.state.cards[0]!.publicationId;
  await h.restart();
  await h.relay.syncApp();
  const post = await h.relay.checkComments(id);
  assert.deepEqual(
    post.items.map(({ status }) => status),
    ["posted", "not_posted", "not_posted"],
  );
  assert.equal(h.github.writes.length, 1);
  h.github.onPost = (_index, save) => save();
  answer();
  await interrupted;
});

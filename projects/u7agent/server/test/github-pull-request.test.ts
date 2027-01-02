// 会話からの PR 作成。オン / オフ、PIN での承認、失効、公開の進み具合とやり直しを、BFF 全体を組んで検証する。
// 中継とサンドボックスは代役で、GitHub へは接続しない。最後の 1 件だけは実物の git と中継を通す。
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createBffApp } from "../src/app";
import { githubAppFingerprint } from "../src/github-app-key";
import { createGithubCommentToolDefinitions } from "../src/github-comment-tool";
import { createGithubIssueToolDefinitions } from "../src/github-issue-tool";
import { createGithubReviewToolDefinitions } from "../src/github-review-tool";
import { createGithubPullRequestToolDefinitions, type GithubPullRequestHost } from "../src/github-pull-request-tool";
import type {
  GithubCommentPost,
  GithubPublication,
  GithubIssuePost,
  GithubIssuePostBody,
  GithubReviewPost,
  GithubReviewPostBody,
} from "../src/github-relay/protocol";
import type { SessionPayload, ToolCall } from "../src/schema";
import { SECRET_MASTER_KEY_ENV } from "../src/secret-crypto";
import { createSecretMasker } from "../src/redact";
import type { PiSessionEvent, PiSessionEventListener, PiSessionLike } from "../src/sessions";
import { TEST_MASTER_KEY } from "./app-secret-fixture";
import { commit, fixture, git, options as gitOptions } from "./github-relay-fixture";
import { createSessionAt } from "./session-at";
import { asPiBff, createStubPi, waitFor } from "./stub-pi";

process.env[SECRET_MASTER_KEY_ENV] = TEST_MASTER_KEY;

const PIN = "246810";
const TOOL = "github_pull_request";
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();
const PULL_REQUEST = { number: 7, url: "https://github.com/owner/repo/pull/7" };
const COMMENT = {
  action: "post",
  repository: "owner/repo",
  pullRequest: 7,
  comments: [{ replyTo: "11", body: "直しました" }, { body: "まとめ" }],
};
const CREATE = { action: "create", directory: "repo", title: "Fix the bug", body: "details" };

type ToolParams = Record<string, unknown>;
type Tool = ReturnType<typeof createGithubPullRequestToolDefinitions>[number];

/** モデルの代わりに、渡された引数でツールを 1 回ずつ呼ぶ会話 */
class ToolSession {
  readonly messages: PiSessionLike["messages"] = [];
  readonly results: Array<{ text: string; isError: boolean; details: unknown }> = [];
  readonly model = { provider: "stub", id: "stub-model" };
  readonly thinkingLevel = "low";
  isStreaming = false;
  calls: ToolParams[] = [];
  #listeners = new Set<PiSessionEventListener>();
  #controller = new AbortController();
  #seq = 0;

  constructor(
    readonly sessionId: string,
    readonly toolOf: (name: string) => Tool,
  ) {}

  get isIdle(): boolean {
    return !this.isStreaming;
  }
  supportsThinking = () => true;
  getAvailableThinkingLevels = () => ["low"];
  setThinkingLevel = () => {};
  setModel = async () => {};
  dispose = () => {};
  subscribe = (listener: PiSessionEventListener) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  abort = async () => this.#controller.abort();
  /** プロバイダーが、次の実行で同じ ID を使う */
  reuseCallIds(): void {
    this.#seq = 0;
  }
  #emit(event: PiSessionEvent): void {
    for (const listener of this.#listeners) listener(event);
  }
  #push(message: Record<string, unknown>): void {
    this.messages.push(message as unknown as PiSessionLike["messages"][number]);
    this.#emit({ type: "message_end", message } as unknown as PiSessionEvent);
  }

  prompt = async (text: string) => {
    this.#controller = new AbortController();
    this.isStreaming = true;
    try {
      this.#push({ role: "user", content: text, timestamp: Date.now() });
      for (const args of this.calls.splice(0)) await this.#call(args);
      const stopReason = this.#controller.signal.aborted ? "aborted" : "stop";
      this.#push({ role: "assistant", content: [{ type: "text", text: "ok" }], stopReason, timestamp: Date.now() });
    } finally {
      this.isStreaming = false;
      this.#emit({ type: "agent_settled" });
    }
  };

  async #call(args: ToolParams): Promise<void> {
    const name =
      args.action === "post"
        ? "github_comment"
        : args.action === "submit"
          ? "github_review"
          : args.title === "Issue の題名"
            ? "github_issue"
            : TOOL;
    const toolCallId = `${this.sessionId}-call-${(this.#seq += 1)}`;
    this.#push({
      role: "assistant",
      content: [{ type: "toolCall", id: toolCallId, name, arguments: args }],
      stopReason: "toolUse",
      timestamp: Date.now(),
    });
    this.#emit({ type: "tool_execution_start", toolCallId, toolName: name, args } as PiSessionEvent);
    const result = await this.toolOf(name).execute(
      toolCallId,
      args as never,
      this.#controller.signal,
      undefined as never,
      undefined as never,
    );
    const isError = (result as { isError?: boolean }).isError === true;
    const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    this.results.push({ text, isError, details: result.details });
    this.#emit({ type: "tool_execution_end", toolCallId, toolName: name, isError, result } as PiSessionEvent);
    this.messages.push({
      role: "toolResult",
      content: result.content,
      toolCallId,
      isError,
      details: result.details,
      timestamp: Date.now(),
    } as unknown as PiSessionLike["messages"][number]);
  }
}

/** 中継の代役。書き込みの要求 (`execute` / `pull-request`) を `writes` に残す */
function fakeRelay() {
  const relay = {
    app: null as { appId: string; privateKey: string } | null,
    publications: new Map<string, GithubPublication>(),
    posts: new Map<string, GithubCommentPost>(),
    reviews: new Map<string, GithubReviewPost>(),
    issues: new Map<string, GithubIssuePost>(),
    /** 投稿の結果。途中の段階を書いてから返す */
    post: async (post: GithubCommentPost): Promise<GithubCommentPost> => ({
      ...post,
      stage: "finished",
      items: post.items.map((item) => ({ ...item, status: "posted", url: `${PULL_REQUEST.url}#c` })),
    }),
    writes: [] as string[],
    ttlMs: 60 * 60_000,
    base: "main",
    message: "fix: the bug\n",
    /** 候補を作る前に割り込む */
    onCandidate: async () => {},
    /** 公開の処理。途中の段階を書いてから結果を返す */
    execute: async (_publication: GithubPublication): Promise<Partial<GithubPublication>> => ({
      stage: "completed",
      published: true,
      pullRequest: PULL_REQUEST,
    }),
    retry: (): Partial<GithubPublication> => ({ stage: "completed", pullRequest: PULL_REQUEST, error: null }),
    /** 中継へ届かない */
    down: false,
    /** 公開の処理はするが、応答だけを失う */
    loseResponse: false,
    fetch: (async (url, init) => {
      if (relay.down) throw new Error("connection refused");
      const { pathname } = new URL(String(url));
      const method = init?.method ?? "GET";
      const body = () => JSON.parse(String(init!.body)) as Record<string, string>;
      if (pathname === "/v1/app") {
        if (method === "PUT") relay.app = body() as never;
        if (method === "DELETE") relay.app = null;
        const { app } = relay;
        return Response.json({ fingerprint: app && githubAppFingerprint(app.appId, app.privateKey) });
      }
      const repository = { id: 42, owner: "owner", repo: "repo" };
      if (pathname === "/v1/repositories") {
        return Response.json({ repositories: [{ ...repository, defaultBranch: "main" }] });
      }
      if (pathname === "/v1/candidates") {
        await relay.onCandidate();
        const person = { name: "Author", email: "author@example.com", date: "2026-01-01T00:00:00Z" };
        const candidate = {
          id: randomUUID(),
          repository,
          base: { name: relay.base, oid: "b".repeat(40) },
          commit: {
            oid: "c".repeat(40),
            parentOid: "b".repeat(40),
            message: relay.message,
            author: person,
            committer: person,
          },
          files: [
            { path: "a.txt", status: "modified", oldMode: "100644", newMode: "100644", additions: 1, deletions: 1 },
          ],
          diff: "diff --git a/a.txt b/a.txt\n-one\n+ONE\n",
          expiresAt: new Date(Date.now() + relay.ttlMs).toISOString(),
        };
        relay.publications.set(candidate.id, {
          id: candidate.id,
          stage: "prepared",
          repository,
          base: candidate.base,
          commitOid: candidate.commit.oid,
          branch: "u7agent/0123456789abcdef",
          title: "",
          body: "",
          pullRequest: null,
          error: null,
          published: false,
          pushStartedAt: null,
          updatedAt: new Date().toISOString(),
        });
        return Response.json({ candidate, contents: [] }, { status: 201 });
      }
      const [, , kind, postId = "", postAction = ""] = pathname.split("/");
      if (kind === "comment-posts") {
        if (postId === "") {
          const input = JSON.parse(String(init!.body)) as { comments: { body: string; replyTo?: string }[] };
          const post: GithubCommentPost = {
            id: randomUUID(),
            stage: "prepared",
            repository,
            pullRequest: { ...PULL_REQUEST, title: "題名" },
            items: input.comments.map(({ body: text, replyTo }) => ({
              body: text,
              replyTo:
                replyTo === undefined
                  ? null
                  : { id: replyTo, url: PULL_REQUEST.url, author: "r", path: "a.txt", line: 3, excerpt: "指摘" },
              status: "waiting",
              url: null,
              error: null,
              startedAt: null,
            })),
            expiresAt: new Date(Date.now() + relay.ttlMs).toISOString(),
            updatedAt: new Date().toISOString(),
          };
          relay.posts.set(post.id, post);
          return Response.json(post, { status: 201 });
        }
        const post = relay.posts.get(postId);
        if (method === "DELETE") {
          if (post?.stage === "prepared") relay.posts.delete(postId);
          return new Response(null, { status: 204 });
        }
        if (!post) return Response.json({ error: "投稿の内容がありません" }, { status: 404 });
        if (postAction !== "execute") return Response.json(post);
        relay.writes.push("comments");
        const posting: GithubCommentPost = { ...post, stage: "posting" };
        relay.posts.set(postId, posting);
        const done = relay.post(posting).then((next) => {
          relay.posts.set(postId, next);
          return next;
        });
        if (relay.loseResponse) throw new Error("socket hang up");
        return Response.json(await done);
      }
      if (kind === "review-posts") {
        if (postId === "") {
          const { commitOid, body: text, comments } = JSON.parse(String(init!.body)) as GithubReviewPostBody;
          const review: GithubReviewPost = {
            id: randomUUID(),
            repository,
            pullRequest: { ...PULL_REQUEST, title: "題名" },
            commitOid,
            body: text,
            comments: comments.map((item) => ({ ...item, startLine: item.startLine ?? null, excerpt: "+x" })),
            status: "waiting",
            url: null,
            error: null,
            startedAt: null,
            expiresAt: new Date(Date.now() + relay.ttlMs).toISOString(),
            updatedAt: new Date().toISOString(),
          };
          relay.reviews.set(review.id, review);
          return Response.json(review, { status: 201 });
        }
        if (method === "DELETE") {
          relay.reviews.delete(postId);
          return new Response(null, { status: 204 });
        }
        const review = relay.reviews.get(postId);
        if (!review) return Response.json({ error: "投稿の内容がありません" }, { status: 404 });
        if (postAction !== "execute") return Response.json(review);
        relay.writes.push("review");
        const posted: GithubReviewPost = { ...review, status: "posted", url: `${PULL_REQUEST.url}#r` };
        relay.reviews.set(postId, posted);
        return Response.json(posted);
      }
      if (kind === "issue-posts") {
        if (postId === "") {
          const input = JSON.parse(String(init!.body)) as GithubIssuePostBody & { action: "create" };
          const issue: GithubIssuePost = {
            id: randomUUID(),
            repository,
            issue: null,
            title: input.title,
            body: input.body,
            labels: input.labels,
            state: null,
            before: null,
            status: "waiting",
            url: null,
            error: null,
            startedAt: null,
            expiresAt: new Date(Date.now() + relay.ttlMs).toISOString(),
            updatedAt: new Date().toISOString(),
          };
          relay.issues.set(issue.id, issue);
          return Response.json(issue, { status: 201 });
        }
        if (method === "DELETE") {
          relay.issues.delete(postId);
          return new Response(null, { status: 204 });
        }
        const issue = relay.issues.get(postId)!;
        if (postAction !== "execute") return Response.json(issue);
        relay.writes.push("issue");
        const posted: GithubIssuePost = { ...issue, status: "posted", url: "https://github.com/owner/repo/issues/9" };
        relay.issues.set(postId, posted);
        return Response.json(posted);
      }
      const change = (id: string, next: Partial<GithubPublication>) => {
        const value = { ...relay.publications.get(id)!, ...next };
        relay.publications.set(id, value);
        return value;
      };
      if (pathname === "/v1/publications") {
        const { candidateId, title, body: text } = body();
        return Response.json(change(candidateId!, { title: title!, body: text! }), { status: 201 });
      }
      const [, , collection, id = "", action = ""] = pathname.split("/");
      const publication = relay.publications.get(id);
      if (method === "DELETE" && collection === "candidates") {
        if (publication?.stage === "prepared") relay.publications.delete(id);
        return new Response(null, { status: 204 });
      }
      if (!publication) return Response.json({ error: "公開の内容がないか、期限が切れています" }, { status: 404 });
      if (action === "execute" || action === "pull-request") relay.writes.push(action);
      if (action === "execute") {
        const done = relay.execute(change(id, { stage: "pushing" })).then((next) => change(id, next));
        if (relay.loseResponse) throw new Error("socket hang up");
        return Response.json(await done);
      }
      if (action === "pull-request") return Response.json(change(id, relay.retry()));
      return Response.json(publication);
    }) as typeof fetch,
  };
  return relay;
}

const idOf = (card: ToolCall) =>
  (card.pullRequest ?? card.githubComment ?? card.githubReview ?? card.githubIssue)!.publicationId;
const encode = (text: string) => Buffer.from(text).toString("base64");

async function setup(t: TestContext, options: { enabled?: boolean; on?: boolean; networkPolicy?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "u7agent-github-pr-"));
  const previousPolicy = process.env.PI_SANDBOX_NETWORK_POLICY;
  process.env.PI_SANDBOX_NETWORK_POLICY = options.networkPolicy ?? "ask";
  const relay = fakeRelay();
  const sandbox = { directories: [] as string[], dirty: true };
  const open = async () => {
    process.env.PI_GITHUB_RELAY_URL = "http://relay.test";
    process.env.PI_GITHUB_RELAY_TOKEN = "relay-token-0123456789";
    const pi = createStubPi();
    const agents = new Map<string, ToolSession>();
    pi.createSession = (async (input: { sessionId?: string } = {}) => {
      const sessionId = input.sessionId ?? "unknown";
      const session = new ToolSession(sessionId, (name) => {
        const host = pi.githubHosts.at(-1);
        assert.ok(host, "bootstrap がツールの実体を注入する");
        if (name === "github_comment")
          return createGithubCommentToolDefinitions({ enabled: true, sessionId, host })[0]!;
        if (name === "github_issue") return createGithubIssueToolDefinitions({ enabled: true, sessionId, host })[0]!;
        if (name === "github_review") return createGithubReviewToolDefinitions({ enabled: true, sessionId, host })[0]!;
        return createGithubPullRequestToolDefinitions({ enabled: true, sessionId, cwd: "projects/app", host })[0]!;
      });
      agents.set(sessionId, session);
      return { session };
    }) as unknown as typeof pi.createSession;
    const bff = await createBffApp({
      cwd: "/workspace",
      sessionStoreDir: join(dir, "store"),
      pi: asPiBff(pi),
      workspace: {
        createDir: async (path: string) => ({ path }),
        listFiles: async (path: string) => ({ path, entries: [], truncated: false }),
        getGitInfo: async () => ({ branch: null }),
        listSkills: async () => ({ skills: [] }),
      } as never,
      copySandbox: { copyDirectory: async (_from: string, to: string) => ({ path: to }) },
      capabilitySandbox: { getCapabilities: async () => ["no-follow-parents-v1", "copy-dir-v1"] },
      githubRelayFetch: relay.fetch,
      githubPollMs: 5,
      githubSandbox: {
        execute: async (_tool: string, request: { params: { command: string } }) => {
          sandbox.directories.push(/^cd -- '([^']*)'/m.exec(request.params.command)![1]!);
          const lines = [
            `origin=${encode("https://github.com/owner/repo.git")}`,
            ...(sandbox.dirty ? ["dirty=1"] : []),
            "ok=1",
          ];
          return { content: [{ type: "text", text: lines.map((line) => `u7agent-bundle:${line}`).join("\n") }] };
        },
        downloadEntry: async () => ({ body: new Response("bundle").body }),
        deleteDirectory: async () => {},
      } as never,
    });
    delete process.env.PI_GITHUB_RELAY_URL;
    delete process.env.PI_GITHUB_RELAY_TOKEN;
    return { bff, agents, pi };
  };
  let opened = await open();
  t.after(async () => {
    await opened.bff.close();
    if (previousPolicy === undefined) delete process.env.PI_SANDBOX_NETWORK_POLICY;
    else process.env.PI_SANDBOX_NETWORK_POLICY = previousPolicy;
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const call = async (method: string, path: string, body?: unknown, headers = { Origin: "http://localhost" }) => {
    const response = await opened.bff.app.request(path, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text) as Record<string, unknown> };
  };
  await call("PUT", "/api/settings/github/pin", { newPin: PIN });
  await call("PUT", "/api/settings/github/app", { appId: "12345", privateKey: PEM, pin: PIN });
  if (options.enabled !== false) await call("PUT", "/api/settings/github/publish", { enabled: true, pin: PIN });
  const { id: sessionId } = await createSessionAt(opened.bff.store, "projects/app");
  const session = `/api/sessions/${sessionId}`;
  const h = {
    dir,
    relay,
    sandbox,
    sessionId,
    call,
    get bff() {
      return opened.bff;
    },
    get pi() {
      return opened.pi;
    },
    get agent() {
      return opened.agents.get(sessionId)!;
    },
    toggle: (enabled: boolean, id = sessionId) => call("PATCH", `/api/sessions/${id}/github-publish`, { enabled }),
    payload: async (id = sessionId) => (await call("GET", `/api/sessions/${id}`)).body as unknown as SessionPayload,
    send: async (...calls: ToolParams[]) => {
      h.agent.calls = calls;
      const sent = await call("POST", `${session}/messages`, { text: "PR にして" });
      assert.equal(sent.status, 202);
    },
    /** 回答待ちのカード。再読み込みと同じ経路で読む */
    card: async (): Promise<ToolCall> => {
      const waiting = () => [...opened.bff.store.records.get(sessionId)!.questions.values()].some((q) => !q.settled);
      await waitFor(waiting, 3000, "approval card");
      const found = (await h.payload()).run?.toolCalls.find(
        (item) => (item.pullRequest ?? item.githubComment ?? item.githubReview ?? item.githubIssue) && !item.answers,
      );
      assert.ok(found, "回答待ちのカードが payload に載る");
      return found;
    },
    approve: (card: ToolCall, pin = PIN) =>
      call("POST", `${session}/github-approvals/${card.id}/approve`, {
        pin,
        publicationId: idOf(card),
      }),
    diff: (card: ToolCall) =>
      call("GET", `${session}/github-approvals/${card.id}/diff/${card.pullRequest!.publicationId}`),
    decline: (card: ToolCall) =>
      call("POST", `${session}/github-approvals/${card.id}/decline`, {
        publicationId: idOf(card),
      }),
    /** 質問への回答の API */
    answer: (card: ToolCall, approval: boolean) =>
      call("POST", `${session}/questions/${card.id}/answer`, { answers: [{ index: 0, approval }] }),
    settled: async () => {
      await waitFor(() => !h.agent.isStreaming, 5000, "run end");
      return h.agent.results.at(-1)!;
    },
    /** 終わった後のカード。履歴から復元したもの */
    record: async () => {
      const tools = (await h.payload()).messages.flatMap((message) => message.tools ?? []);
      return tools.findLast((item) => item.pullRequest ?? item.githubComment ?? item.githubReview ?? item.githubIssue)!;
    },
    restart: async () => {
      await opened.bff.close();
      opened = await open();
    },
  };
  if (options.on !== false) assert.equal((await h.toggle(true)).status, 200);
  return h;
}

test("shows exactly what will be published, and opens the PR after the PIN", async (t) => {
  const h = await setup(t);
  h.relay.base = "develop";
  await h.send(CREATE);
  const card = await h.card();
  const shown = card.pullRequest!;
  assert.equal(shown.repository, "owner/repo");
  assert.deepEqual([shown.base, shown.defaultBranch], ["develop", "main"]);
  assert.equal(shown.commit.author.email, "author@example.com");
  assert.equal(shown.uncommittedChanges, true);
  assert.deepEqual([shown.title, shown.body], ["Fix the bug", "details"]);
  assert.ok(!("diff" in shown), "差分は別に取得する");
  const diff = await h.diff(card);
  assert.match(String(diff.body.diff), /\+ONE/);
  assert.deepEqual(h.relay.writes, [], "承認の前は GitHub へ書き込まない");

  assert.equal((await h.approve(card)).status, 200);
  const result = await h.settled();
  assert.equal(result.isError, false);
  assert.match(result.text, /https:\/\/github\.com\/owner\/repo\/pull\/7/);
  assert.deepEqual(h.relay.writes, ["execute"]);
  const record = await h.record();
  assert.equal(record.answers?.[0]?.approval, true);
  assert.deepEqual(record.pullRequest?.result?.pullRequest, PULL_REQUEST);
  assert.deepEqual(h.sandbox.directories, ["repo"], "指定したフォルダだけを読む");
});

test("is off for new, forked and unconfigured conversations", async (t) => {
  const h = await setup(t, { on: false });
  assert.equal((await h.payload()).githubPublish, false);
  await h.send({ action: "status" }, CREATE);
  const result = await h.settled();
  assert.equal(result.isError, true);
  assert.match(result.text, /オフ/);
  assert.equal(h.relay.publications.size, 0);

  assert.equal((await h.toggle(true)).status, 200);
  const fork = await h.call("POST", `/api/sessions/${h.sessionId}/fork`, {});
  assert.equal(fork.status, 201, JSON.stringify(fork.body));
  assert.equal(fork.body.githubPublish, false);

  await h.call("PUT", "/api/settings/github/publish", { enabled: false });
  assert.equal((await h.toggle(true, String(fork.body.sessionId))).status, 409);
  const created = await h.call("POST", "/api/sessions", { githubPublish: true });
  assert.equal(created.body.githubPublish, false, "使えない間の選択は残さない");
});

test("keeps the switch across a restart, and tells the agent what it can use", async (t) => {
  const h = await setup(t);
  await h.restart();
  assert.equal((await h.payload()).githubPublish, true);
  await h.call("DELETE", "/api/settings/git");
  await h.send({ action: "status" });
  const { text } = await h.settled();
  assert.match(text, /owner\/repo（既定: main）/);
  assert.match(text, /設定 → Git/, "名義が未設定なら先に案内する");
  const listed = await h.call("GET", "/api/github/repositories");
  assert.deepEqual(listed.body.repositories, [{ name: "owner/repo", defaultBranch: "main" }]);
});

test("needs the PIN to enable the feature but not to stop it", async (t) => {
  const h = await setup(t, { enabled: false, on: false });
  const available = async () => (await h.call("GET", "/api/health")).body.githubPublishAvailable;
  assert.equal(await available(), false, "既定では無効");
  assert.equal((await h.call("PUT", "/api/settings/github/publish", { enabled: true })).status, 403);
  assert.equal((await h.call("PUT", "/api/settings/github/publish", { enabled: true, pin: "135791" })).status, 403);
  assert.equal(await available(), false);
  assert.equal((await h.call("PUT", "/api/settings/github/publish", { enabled: true, pin: PIN })).status, 200);
  assert.equal(await available(), true);
  assert.equal((await h.call("PUT", "/api/settings/github/publish", { enabled: false })).status, 200);
  assert.equal(await available(), false);
});

test("does not offer the tool when outbound traffic is denied", async (t) => {
  const h = await setup(t, { networkPolicy: "deny", on: false });
  assert.equal(h.pi.githubHosts.at(-1)!.configured(), false);
  assert.equal((await h.toggle(true)).status, 409);
});

test("refuses approval without the right PIN, and never writes the PIN down", async (t) => {
  const h = await setup(t);
  await h.send(CREATE);
  const card = await h.card();
  for (const approval of [true, false]) {
    assert.equal((await h.answer(card, approval)).status, 400, "候補を指定しない回答は受け付けない");
  }
  const wrong = await h.approve(card, "135791");
  assert.deepEqual([wrong.status, wrong.body.code], [403, "pin_invalid"]);
  const foreign = await h.call(
    "POST",
    `/api/sessions/${h.sessionId}/github-approvals/${card.id}/approve`,
    { pin: PIN, publicationId: card.pullRequest!.publicationId },
    { Origin: "http://evil.example" },
  );
  assert.equal(foreign.status, 403);
  assert.deepEqual(h.relay.writes, []);
  assert.equal((await h.approve(card)).status, 200);
  await h.settled();
  await h.bff.store.flush(h.bff.store.records.get(h.sessionId)!);
  const names = await readdir(join(h.dir, "store"), { recursive: true });
  const logs = names.filter((name) => name.includes(h.sessionId) && /\.jsonl?$/.test(name));
  const saved = (await Promise.all(logs.map((name) => readFile(join(h.dir, "store", name), "utf8")))).join("\n");
  assert.ok(logs.length > 0);
  assert.ok(!saved.includes(PIN));
});

test("an old card cannot approve another candidate that reuses its call id", async (t) => {
  const h = await setup(t);
  await h.send(CREATE);
  const old = await h.card();
  assert.equal((await h.decline(old)).status, 200);
  await h.settled();
  h.agent.reuseCallIds();
  h.relay.message = "feat: something else\n";
  await h.send(CREATE);
  const current = await h.card();
  assert.equal(current.id, old.id);
  assert.equal((await h.approve(old)).status, 404);
  assert.equal((await h.diff(old)).status, 404);
  assert.equal((await h.decline(old)).status, 404, "古いカードの「やめる」で、別の候補を断らない");
  assert.deepEqual(h.relay.writes, []);
  assert.equal((await h.approve(current)).status, 200);
  await h.settled();
});

test("uses an approval only once", async (t) => {
  const h = await setup(t);
  await h.send(CREATE);
  const card = await h.card();
  const statuses = (await Promise.all([h.approve(card), h.approve(card)])).map(({ status }) => status);
  assert.equal(statuses.filter((status) => status === 200).length, 1);
  await h.settled();
  assert.notEqual((await h.approve(card)).status, 200);
  assert.deepEqual(h.relay.writes, ["execute"]);
});

test("publishes nothing after the user declines, and waits for a new instruction", async (t) => {
  const h = await setup(t);
  await h.send(CREATE, CREATE);
  assert.equal((await h.decline(await h.card())).status, 200);
  assert.match((await h.settled()).text, /ユーザーが断りました/);
  assert.match(h.agent.results[0]!.text, /やめました/);
  assert.equal(h.relay.publications.size, 0, "候補も残さない");
  await h.send(CREATE);
  assert.ok(await h.card(), "新しい指示の後は、また確認できる");
  assert.deepEqual(h.relay.writes, []);
});

for (const [name, end, ended] of [
  ["turning the conversation off", (h: Harness) => h.toggle(false), "off"],
  ["disabling the feature", (h: Harness) => h.call("PUT", "/api/settings/github/publish", { enabled: false }), "off"],
  ["removing the App", (h: Harness) => h.call("POST", "/api/settings/github/app/delete", { pin: PIN }), "off"],
  ["stopping the run", (h: Harness) => h.call("POST", `/api/sessions/${h.sessionId}/stop`), "stopped"],
] as const) {
  test(`${name} ends a waiting approval for good`, async (t) => {
    const h = await setup(t);
    await h.send(CREATE);
    const card = await h.card();
    assert.equal((await end(h)).status, 200);
    assert.equal((await h.settled()).isError, true);
    assert.equal((await h.record()).pullRequest?.ended, ended);
    await h.toggle(true);
    assert.equal((await h.approve(card)).status, 404);
    assert.deepEqual(h.relay.writes, []);
    assert.equal(h.relay.publications.size, 0);
  });
}

type Harness = Awaited<ReturnType<typeof setup>>;

test("an approval expires with the content it was shown for", async (t) => {
  const h = await setup(t);
  h.relay.ttlMs = 150;
  await h.send(CREATE);
  const card = await h.card();
  assert.match((await h.settled()).text, /期限が切れました/);
  assert.equal((await h.record()).pullRequest?.ended, "expired");
  assert.equal((await h.approve(card)).status, 404);
  assert.deepEqual(h.relay.writes, []);
});

test("a restart does not revive a waiting approval", async (t) => {
  const h = await setup(t);
  await h.send(CREATE);
  const card = await h.card();
  await h.restart();
  assert.equal((await h.approve(card)).status, 404);
  assert.deepEqual(h.relay.writes, []);
});

test("turning it off while the content is prepared or the PIN is checked wins over the approval", async (t) => {
  const h = await setup(t);
  h.relay.onCandidate = async () => {
    await h.toggle(false);
    await h.toggle(true);
  };
  await h.send(CREATE);
  assert.match((await h.settled()).text, /オフになった/);
  h.relay.onCandidate = async () => {};

  await h.send(CREATE);
  const card = await h.card();
  const approving = h.approve(card);
  await h.toggle(false);
  const approved = (await approving).status === 200;
  await h.settled();
  assert.deepEqual(h.relay.writes, approved ? ["execute"] : [], "承認の結果と公開の有無が食い違わない");
  assert.equal(approved, false);
});

test("shows progress, and cannot be cancelled once publishing has started", async (t) => {
  const h = await setup(t);
  let finish = (): void => {};
  h.relay.execute = (publication) => {
    h.relay.publications.set(publication.id, { ...publication, stage: "creating_pull_request", published: true });
    return new Promise((resolve) => {
      finish = () => resolve({ stage: "completed", published: true, pullRequest: PULL_REQUEST });
    });
  };
  await h.send(CREATE);
  const card = await h.card();
  await h.approve(card);
  await waitFor(
    () =>
      h.bff.store.records.get(h.sessionId)!.tools.get(card.id)?.pullRequest?.result?.stage === "creating_pull_request",
    3000,
    "progress",
  );
  await h.toggle(false);
  assert.equal(h.agent.isStreaming, true, "オフにしても、始めた公開は続く");
  await h.call("POST", `/api/sessions/${h.sessionId}/stop`);
  assert.match((await h.settled()).text, /公開の処理は続いています/);
  finish();
  const id = card.pullRequest!.publicationId;
  await waitFor(() => h.relay.publications.get(id)?.stage === "completed");
  const state = await h.call("GET", `/api/github/publications/${id}`);
  assert.deepEqual(state.body.pullRequest, PULL_REQUEST, "停止の後も結果を確かめられる");
});

test("retries only the pull request from the card, with the PIN and the switch on", async (t) => {
  const h = await setup(t);
  h.relay.execute = async () => ({ stage: "pushed", published: true, error: "ブランチは公開済みです" });
  await h.send(CREATE);
  await h.approve(await h.card());
  const result = await h.settled();
  assert.equal(result.isError, true);
  assert.match(result.text, /カード/);
  const { publicationId: id, result: pushed } = (await h.record()).pullRequest!;
  assert.equal(pushed?.retryable, true);
  const unclear = h.relay.publications.get(id)!;
  h.relay.publications.set(id, { ...unclear, stage: "needs_check" });
  assert.equal((await h.call("GET", `/api/github/publications/${id}`)).body.retryable, true);
  h.relay.publications.set(id, { ...unclear, stage: "needs_check", pullRequest: PULL_REQUEST });
  assert.equal((await h.call("GET", `/api/github/publications/${id}`)).body.retryable, false);
  h.relay.publications.set(id, unclear);
  const retry = (pin: string) =>
    h.call("POST", `/api/sessions/${h.sessionId}/github-publications/${id}/pull-request`, { pin });
  assert.equal((await retry("135791")).status, 403);
  await h.toggle(false);
  assert.equal((await retry(PIN)).status, 409);
  await h.toggle(true);
  const other = await createSessionAt(h.bff.store, "projects/app");
  await h.toggle(true, other.id);
  const foreign = `/api/sessions/${other.id}/github-publications/${id}/pull-request`;
  assert.equal((await h.call("POST", foreign, { pin: PIN })).status, 409, "別の会話からは続けられない");
  const racing = retry(PIN);
  await h.toggle(false);
  await h.toggle(true);
  assert.equal((await racing).status, 409, "照合の間のオフを見落とさない");
  assert.deepEqual(h.relay.writes, ["execute"]);
  const retried = await retry(PIN);
  assert.deepEqual([retried.status, retried.body.stage], [200, "completed"]);
  assert.deepEqual(h.relay.writes, ["execute", "pull-request"]);
});

test("finds out what happened when the relay's answer is lost", async (t) => {
  const h = await setup(t);
  h.relay.loseResponse = true;
  await h.send(CREATE);
  await h.approve(await h.card());
  assert.match((await h.settled()).text, /pull\/7/);

  h.relay.loseResponse = false;
  h.relay.execute = async () => {
    h.relay.down = true;
    throw new Error("relay crashed");
  };
  await h.send(CREATE);
  await h.approve(await h.card());
  const { text } = await h.settled();
  assert.match(text, /確認できていません/);
  assert.doesNotMatch(text, /何も公開していません/);
});

test("cancels a publication the relay never started", async (t) => {
  const h = await setup(t);
  await h.send(CREATE);
  const card = await h.card();
  const forward = h.relay.fetch;
  const host = h.pi.githubHosts.at(-1)!;
  const execute = host.relay.executePublication;
  host.relay.executePublication = async () => {
    throw Object.assign(new Error("GitHub 中継に接続できませんでした"), { statusCode: 502 });
  };
  t.after(() => {
    host.relay.executePublication = execute;
    h.relay.fetch = forward;
  });
  await h.approve(card);
  assert.match((await h.settled()).text, /何も公開していません/);
  assert.equal(h.relay.publications.size, 0, "後から始まらないように取り消す");
});

test("gives up without claiming anything when the relay cannot cancel", async (t) => {
  const h = await setup(t);
  await h.send(CREATE);
  const card = await h.card();
  const { relay } = h.pi.githubHosts.at(-1)!;
  relay.executePublication = async () => {
    throw Object.assign(new Error("GitHub 中継に接続できませんでした"), { statusCode: 502 });
  };
  relay.deleteCandidate = async () => {
    throw Object.assign(new Error("Not found"), { statusCode: 404 });
  };
  await h.approve(card);
  const { text } = await h.settled();
  assert.match(text, /確認できていません/);
  assert.doesNotMatch(text, /何も公開していません/);
  // 終わったカードは、表示したときに状態を取り直す
  const path = `/api/github/publications/${card.pullRequest!.publicationId}`;
  for (const refreshed of [await h.call("GET", path), await h.call("POST", `${path}/check`)]) {
    assert.equal(refreshed.body.stage, "needs_check", "始まっていないものを公開中と見せない");
    assert.match(String(refreshed.body.error), /確認できていません/);
    assert.equal(refreshed.body.retryable, false, "中継が断るやり直しを勧めない");
  }
});

test("posts comments only after the PIN, and restores the card from the history", async (t) => {
  const h = await setup(t);
  await h.send(COMMENT);
  const card = await h.card();
  const shown = card.githubComment!;
  assert.deepEqual(
    shown.comments.map(({ body, replyTo }) => [body, replyTo?.id]),
    [
      ["直しました", "11"],
      ["まとめ", undefined],
    ],
  );
  assert.equal((await h.answer(card, true)).status, 400, "PIN を受けない API では承認できない");
  assert.equal((await h.approve(card, "135791")).status, 403);
  assert.equal(
    (await h.call("GET", `/api/sessions/${h.sessionId}/github-approvals/${card.id}/diff/${idOf(card)}`)).status,
    404,
  );
  assert.deepEqual(h.relay.writes, []);
  assert.equal((await h.approve(card)).status, 200);
  const result = await h.settled();
  assert.equal(result.isError, false);
  assert.match(result.text, /2 件のうち 2 件を投稿しました/);
  assert.deepEqual(h.relay.writes, ["comments"]);
  const record = await h.record();
  assert.equal(record.answers?.[0]?.approval, true);
  assert.deepEqual(
    record.githubComment?.result?.items.map(({ status }) => status),
    ["posted", "posted"],
  );
  assert.equal((await h.call("GET", `/api/github/comment-posts/${idOf(card)}`)).body.finished, true);
});

test("posts a review only after the PIN, and restores the card from the history", async (t) => {
  const h = await setup(t);
  const review: ToolParams = {
    action: "submit",
    repository: "owner/repo",
    pullRequest: 7,
    commit: "a".repeat(40),
    body: "全体の所見",
    comments: [{ path: "a.txt", line: 3, body: "ここが違います" }],
  };
  await h.send(review);
  const declined = await h.card();
  assert.equal((await h.decline(declined)).status, 200);
  await h.settled();
  assert.equal(h.relay.reviews.size, 0, "断った内容を残さない");

  await h.send(review);
  const card = await h.card();
  assert.equal(card.githubReview!.comments[0]!.side, "RIGHT");
  assert.equal((await h.answer(card, true)).status, 400, "PIN を受けない API では承認できない");
  assert.equal((await h.approve(card, "135791")).status, 403);
  assert.deepEqual(h.relay.writes, []);
  assert.equal((await h.approve(card)).status, 200);
  assert.equal((await h.settled()).isError, false);
  assert.deepEqual(h.relay.writes, ["review"]);
  const record = await h.record();
  assert.equal(record.answers?.[0]?.approval, true);
  assert.equal(record.githubReview?.result?.status, "posted");
  assert.equal((await h.call("GET", `/api/github/review-posts/${idOf(card)}`)).body.status, "posted");
});

test("opens an issue only after the PIN, and restores the card from the history", async (t) => {
  const h = await setup(t);
  const issue: ToolParams = {
    action: "create",
    repository: "owner/repo",
    title: "Issue の題名",
    body: "Issue の本文",
    labels: ["bug"],
  };
  await h.send(issue);
  assert.equal((await h.decline(await h.card())).status, 200);
  await h.settled();
  assert.equal(h.relay.issues.size, 0, "断った内容を残さない");

  await h.send(issue);
  const card = await h.card();
  assert.match(card.questions![0]!.question, /起票しますか/);
  assert.equal((await h.answer(card, true)).status, 400, "PIN を受けない API では承認できない");
  assert.equal((await h.approve(card, "135791")).status, 403);
  assert.deepEqual(h.relay.writes, []);
  assert.equal((await h.approve(card)).status, 200);
  assert.equal((await h.settled()).isError, false);
  assert.deepEqual(h.relay.writes, ["issue"]);
  const record = await h.record();
  assert.equal(record.githubIssue?.title, "Issue の題名");
  assert.equal(record.githubIssue?.result?.status, "posted");
  assert.equal((await h.call("GET", `/api/github/issue-posts/${idOf(card)}`)).body.status, "posted");
});

test("posts nothing once the approval of comments is declined, ended or expired", async (t) => {
  const h = await setup(t);
  await h.send(COMMENT, CREATE);
  const declined = await h.card();
  assert.equal((await h.decline(declined)).status, 200);
  assert.match((await h.settled()).text, /ユーザーが断りました/, "断られたリポジトリへは、別のツールでも求め直さない");
  assert.match(h.agent.results[0]!.text, /何も投稿していません/);
  for (const end of [() => h.toggle(false), () => h.call("POST", `/api/sessions/${h.sessionId}/stop`)]) {
    await h.toggle(true);
    await h.send(COMMENT);
    const card = await h.card();
    await end();
    assert.match((await h.settled()).text, /何も投稿していません/);
    await h.toggle(true);
    assert.equal((await h.approve(card)).status, 404);
  }
  h.relay.ttlMs = 150;
  await h.send(COMMENT);
  const expired = await h.card();
  assert.match((await h.settled()).text, /期限が切れました/);
  assert.equal((await h.record()).githubComment?.ended, "expired");
  assert.equal((await h.approve(expired)).status, 404);
  assert.deepEqual(h.relay.writes, []);
  assert.equal(h.relay.posts.size, 0, "承認を待った内容を残さない");
});

test("finds out what was posted when the answer is lost or the run is stopped", async (t) => {
  const h = await setup(t);
  h.relay.loseResponse = true;
  await h.send(COMMENT);
  await h.approve(await h.card());
  assert.match((await h.settled()).text, /2 件を投稿しました/);

  h.relay.loseResponse = false;
  const { post } = h.relay;
  let finish = (): void => {};
  h.relay.post = async (value) => {
    await new Promise<void>((resolve) => (finish = resolve));
    return post(value);
  };
  await h.send(COMMENT);
  const card = await h.card();
  await h.approve(card);
  await waitFor(() => h.relay.writes.length === 2);
  await h.call("POST", `/api/sessions/${h.sessionId}/stop`);
  assert.match((await h.settled()).text, /投稿の処理は続いています/);
  assert.equal((await h.record()).githubComment?.result?.finished, false);
  finish();
  await waitFor(() => h.relay.posts.get(idOf(card))?.stage === "finished");

  h.relay.post = async () => {
    h.relay.down = true;
    throw new Error("relay crashed");
  };
  await h.send(COMMENT);
  await h.approve(await h.card());
  const { text } = await h.settled();
  assert.match(text, /要確認/);
  assert.doesNotMatch(text, /何も投稿していません/);
});

test("opens a pull request from a real clone through the real relay", gitOptions, async (t) => {
  const f = await fixture(t);
  const repo = f.clone();
  f.clone("other");
  commit(repo, { "a.txt": "one\nTWO\n" }, "fix: two");
  const grant = {};
  const host: GithubPullRequestHost = {
    configured: () => true,
    blockedReason: () => undefined,
    gitIdentityConfigured: () => true,
    relay: f.relay,
    sandbox: f.sandbox,
    masker: createSecretMasker([]),
    pollMs: 5,
    sessions: {
      githubGrantOf: () => grant,
      publishBlockOf: () => undefined,
      askApproval: async (_session, _call, { card, diff = "", questions }) => {
        assert.ok("pullRequest" in card);
        const { pullRequest } = card;
        if (pullRequest.target) {
          assert.equal(pullRequest.target.number, 1);
          assert.match(questions[0]!.question, /作成済みの PR に追加/);
          assert.match(diff, /\+THREE/);
          assert.doesNotMatch(diff, /\+TWO/, "追加する差分だけを見せる");
          return [{ index: 0, approval: true }];
        }
        assert.equal(pullRequest.repository, "owner/repo");
        assert.match(diff, /\+TWO/);
        assert.deepEqual(f.hub.pulls, [], "承認の前は PR がない");
        return [{ index: 0, approval: true }];
      },
      updateCard: () => {},
    },
  };
  const [tool] = createGithubPullRequestToolDefinitions({ enabled: true, sessionId: "s", cwd: "chat", host });
  const run = (params: ToolParams) =>
    tool!.execute("c", params as never, undefined, undefined as never, undefined as never) as Promise<{
      content: { text: string }[];
      isError?: boolean;
    }>;
  const other = await run({ ...CREATE, directory: "other" });
  assert.equal(other.isError, true, "コミットのないフォルダは、別のフォルダのコミットを公開しない");
  const result = await run(CREATE);
  assert.match(result.content[0]!.text, /https:\/\/github\.com\/owner\/repo\/pull\/1/);
  const [pull] = f.hub.pulls;
  assert.equal(git(f.upstream, "show", `${pull!.head.ref}:a.txt`), "one\nTWO");

  const missing = await run({ action: "push", directory: "repo" });
  assert.equal(missing.isError, true);
  commit(repo, { "a.txt": "one\nTWO\nTHREE\n" }, "fix: three");
  const pushed = await run({ action: "push", directory: "repo", pullRequest: 1 });
  assert.notEqual(pushed.isError, true, pushed.content[0]!.text);
  assert.match(pushed.content[0]!.text, /PR にコミットを追加しました[^]*\/pull\/1/);
  assert.equal(f.hub.pulls.length, 1);
  assert.equal(git(f.upstream, "show", `${pull!.head.ref}:a.txt`), "one\nTWO\nTHREE");
});

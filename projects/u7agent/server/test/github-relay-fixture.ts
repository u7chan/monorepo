// 実物の git・サンドボックスサービス・中継・Landlock をつなぐ。GitHub は、ブランチをローカルのリポジトリに、
// API をプロセス内の代役に置き換え、listen も外部接続もしない。

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { httpError } from "../src/errors";
import { prepareGithubCandidate } from "../src/github-candidate";
import { createGithubCandidateStore } from "../src/github-relay/candidates";
import { createGithubRelayClient, type GithubAppSource } from "../src/github-relay/client";
import { createGithubComments } from "../src/github-relay/comments";
import { createGitRunner, type GitResult, type GitRun, type RunGit } from "../src/github-relay/git-runner";
import { createGithubApp } from "../src/github-relay/github-app";
import { GITHUB_RELAY_LIMITS, GithubRelayRejection, type GithubRelayLimits } from "../src/github-relay/protocol";
import { createGithubPublications } from "../src/github-relay/publications";
import { resolvePushTarget } from "../src/github-relay/push-target";
import { createGithubReader } from "../src/github-relay/reader";
import { createGithubRemote } from "../src/github-relay/remote";
import { createGithubIssues } from "../src/github-relay/issues";
import { createGithubReviews } from "../src/github-relay/reviews";
import { createGithubRelayService, type GithubAppCredentialStore } from "../src/github-relay/service";
import { createSecretMasker } from "../src/redact";
import { createSandboxToolClient } from "../src/sandbox/client";
import { createSandboxService } from "../src/sandbox/service";

const TOOLS = mkdtempSync(join(tmpdir(), "github-relay-tools-"));
after(() => rmSync(TOOLS, { recursive: true, force: true }));
// 配布イメージと同じく実行権を付けて使う (リポジトリのファイルには付いていない)
export const LANDLOCK = join(TOOLS, "u7agent-landlock");
copyFileSync(fileURLToPath(new URL("../../scripts/landlock-exec.py", import.meta.url)), LANDLOCK);
chmodSync(LANDLOCK, 0o755);
export const TOKEN = "test-token-0123456789abcdef";
export const RELAY_TOKEN = "relay-token-0123456789abcdef";
export const REGISTERED_SECRET = "registered-secret-value";
const available =
  spawnSync("git", ["--version"]).status === 0 &&
  Number(spawnSync(LANDLOCK, ["--abi"], { encoding: "utf8" }).stdout) >= 4;
export const options = { skip: available ? false : "git and Landlock are required" };

export const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Author",
  GIT_AUTHOR_EMAIL: "author@example.com",
  GIT_COMMITTER_NAME: "Committer",
  GIT_COMMITTER_EMAIL: "committer@example.com",
};

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "protocol.file.allow=always", ...args], {
    cwd,
    env: GIT_ENV,
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
}

export function write(root: string, files: Record<string, string | Buffer>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

export function commit(repo: string, files: Record<string, string | Buffer>, message = "change"): string {
  write(repo, files);
  git(repo, "add", "-A", "-f");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

const PERMISSIONS = { contents: "write", pull_requests: "write", issues: "write", metadata: "read" };

interface FakeRepository {
  id: number;
  name: string;
  owner: { login: string };
  default_branch: string;
  private: boolean;
}

interface FakePullRequest {
  number: number;
  title?: string;
  user?: { login: string; type: string };
  html_url: string;
  state: "open" | "closed";
  head: { ref: string; sha: string; repo: { id: number } };
  base: { ref: string };
}

/** GitHub の App と PR の API の代役。ブランチは `upstream` の実物を見る */
export function createFakeGithub(options: { upstream: string; defaultBranch: string; now: () => number }) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const repository = (id: number, name: string, isPrivate = false): FakeRepository => ({
    id,
    name,
    owner: { login: "owner" },
    default_branch: options.defaultBranch,
    private: isPrivate,
  });
  const tokens = new Map<string, { permissions: Record<string, string>; repository_ids?: number[] }>();
  const reply = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
  const hub = {
    credentials: { appId: "12345", privateKey },
    repository,
    repositories: [repository(42, "repo")],
    installations: [
      { id: 7, suspended_at: null as string | null, permissions: { ...PERMISSIONS } as Record<string, string> },
    ],
    pulls: [] as FakePullRequest[],
    tokens,
    requests: [] as string[],
    /** 応答を差し替える。undefined なら通常どおり */
    intercept: undefined as ((request: string, handle: () => Response) => Response | undefined) | undefined,
    fetch: (async (url, init) => {
      const { pathname, searchParams, origin } = new URL(String(url));
      assert.equal(origin, "https://api.github.com");
      const request = `${init?.method ?? "GET"} ${pathname}`;
      hub.requests.push(request);
      const token = new Headers(init?.headers).get("authorization")!.replace("Bearer ", "");
      const json = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const handle = () => respond(request, searchParams, token, json);
      return hub.intercept?.(request, handle) ?? handle();
    }) as typeof fetch,
  };

  const respond = (request: string, query: URLSearchParams, token: string, json: Record<string, unknown>): Response => {
    if (/ \/app(?:\/|$)/.test(request)) {
      const [head, claims, signature] = token.split(".");
      const { iat, exp, iss } = JSON.parse(Buffer.from(claims!, "base64url").toString()) as Record<
        string,
        number | string
      >;
      const seconds = options.now() / 1000;
      const valid =
        verify("sha256", Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(signature!, "base64url")) &&
        iss === "12345" &&
        Number(iat) < seconds &&
        Number(exp) - seconds <= 600;
      if (!valid) return reply(401, { message: "A JSON web token could not be decoded" });
      if (request === "GET /app") return reply(200, { slug: "test-app" });
      if (request === "GET /app/installations") return reply(200, hub.installations);
      const body = json as { permissions?: Record<string, string>; repository_ids?: number[] };
      if (body.repository_ids?.some((id) => !hub.repositories.some((item) => item.id === id))) {
        return reply(422, { message: "There is at least one repository that does not exist" });
      }
      const issued = `ghs_12345_eyJ${tokens.size}secret`;
      tokens.set(issued, { permissions: body.permissions ?? {}, repository_ids: body.repository_ids! });
      return reply(201, { token: issued });
    }
    const grant = tokens.get(token);
    if (!grant) return reply(401, { message: "Bad credentials" });
    if (request === "GET /installation/repositories") {
      const [size, page] = [Number(query.get("per_page")), Number(query.get("page"))];
      return reply(200, { repositories: hub.repositories.slice((page - 1) * size, page * size) });
    }
    assert.deepEqual(grant.repository_ids, [42]);
    if (request === "GET /repos/owner/repo/pulls") {
      return reply(
        200,
        query.get("state") === "all" ? hub.pulls.filter((pull) => `owner:${pull.head.ref}` === query.get("head")) : [],
      );
    }
    const single = /^GET \/repos\/owner\/repo\/pulls\/(\d+)$/.exec(request);
    if (single) {
      const pull = hub.pulls.find((item) => item.number === Number(single[1]));
      if (!pull) return reply(404, { message: "Not Found" });
      const { default_branch } = hub.repositories.find((item) => item.id === 42)!;
      return reply(200, { ...pull, base: { ...pull.base, repo: { default_branch } } });
    }
    assert.equal(request, "POST /repos/owner/repo/pulls");
    assert.equal(grant.permissions.pull_requests, "write");
    const { head, base, title } = json as { head: string; base: string; title: string };
    if (hub.pulls.some((pull) => pull.state === "open" && pull.head.ref === head)) {
      return reply(422, { message: "Validation Failed", errors: [{ message: "A pull request already exists" }] });
    }
    const number = hub.pulls.length + 1;
    const pull: FakePullRequest = {
      number,
      title,
      user: { login: "test-app[bot]", type: "Bot" },
      html_url: `https://github.com/owner/repo/pull/${number}`,
      state: "open",
      head: { ref: head, sha: git(options.upstream, "rev-parse", `refs/heads/${head}`), repo: { id: 42 } },
      base: { ref: base },
    };
    hub.pulls.push(pull);
    return reply(201, pull);
  };
  return hub;
}

interface FixtureOptions {
  defaultBranch?: string;
  limits?: Partial<GithubRelayLimits>;
  authorize?: () => Promise<void>;
  /** push の前後に割り込む。`run` を呼ばなければ push しない */
  onPush?: (run: () => Promise<GitResult>) => Promise<GitResult>;
}

export async function fixture(
  t: TestContext,
  { defaultBranch = "main", limits, authorize, onPush }: FixtureOptions = {},
) {
  const root = mkdtempSync(join(tmpdir(), "github-relay-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = join(root, "upstream");
  const workspace = join(root, "workspace");
  const chat = join(workspace, "chat");
  const workDir = join(root, "relay");
  mkdirSync(upstream);
  mkdirSync(chat, { recursive: true });
  git(upstream, "init", "-q", "-b", defaultBranch);
  git(upstream, "config", "uploadpack.allowFilter", "true");
  commit(upstream, { "a.txt": "one\ntwo\n", "old.txt": "old\n", "logo.bin": Buffer.from([0, 1, 2]) }, "first");
  commit(upstream, { "dir/b.txt": "b\n" }, "second");

  let clock = Date.now();
  const runner = createGitRunner({
    readable: [workDir, upstream],
    landlockExec: LANDLOCK,
    allowProtocol: "file",
    memoryBytes: GITHUB_RELAY_LIMITS.gitMemoryBytes,
    fileBytes: GITHUB_RELAY_LIMITS.basePackBytes,
    timeoutMs: 30_000,
  });
  const pushes: GitRun[] = [];
  const relayGit: RunGit = (run) => {
    if (run.args[0] !== "push") return runner(run);
    pushes.push(run);
    // file の push は受け側も同じ制限の下で動くため、公開先にだけ書けるようにする
    const push = () => runner({ ...run, writable: upstream });
    return onPush ? onPush(push) : push();
  };
  const hub = createFakeGithub({ upstream, defaultBranch, now: () => clock });
  const pem = hub.credentials.privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  /** BFF に登録した App。中継へはクライアントが渡す */
  const registered = { app: { appId: hub.credentials.appId, privateKey: pem } as ReturnType<GithubAppSource> };
  const credentials: GithubAppCredentialStore = { current: undefined, fingerprint: null };
  const app = createGithubApp({ credentials: () => credentials.current, fetchImpl: hub.fetch, now: () => clock });
  const store = await createGithubCandidateStore({
    workDir,
    git: relayGit,
    github: {
      repository: async (owner, repo) => {
        if (repo !== "repo") throw httpError(404, "公開リポジトリが見つかりません");
        return { id: 42, owner, repo, defaultBranch };
      },
      headCommit: () => assert.fail("unused"),
      archive: () => assert.fail("unused"),
    },
    ...(limits ? { limits } : {}),
    ...(authorize ? { authorizeRepository: authorize } : {}),
    resolvePushTarget: (repository, number, signal) => resolvePushTarget(app, repository, number, signal),
    remoteUrl: () => `file://${upstream}`,
    now: () => clock,
  });
  /** 記録を引き継いで、中継を作り直す */
  const openPublications = () =>
    createGithubPublications({
      dir: join(workDir, "publications"),
      store,
      app,
      remote: createGithubRemote({ git: relayGit, workDir, timeoutMs: 30_000 }),
      now: () => clock,
      headRetryDelayMs: 1,
    });
  const publications = await openPublications();
  const relayApp = createGithubRelayService({
    token: RELAY_TOKEN,
    store,
    app,
    credentials,
    publications,
    reader: createGithubReader(app),
    comments: await createGithubComments({ dir: join(workDir, "comment-posts"), app, now: () => clock }),
    reviews: await createGithubReviews({ dir: join(workDir, "review-posts"), app, now: () => clock }),
    issues: await createGithubIssues({ dir: join(workDir, "issue-posts"), app, now: () => clock }),
  });
  const relay = createGithubRelayClient({
    baseUrl: "http://relay.test",
    token: RELAY_TOKEN,
    app: () => registered.app,
    fetchImpl: async (url, init) => relayApp.request(String(url), init),
  });
  const service = createSandboxService({
    token: TOKEN,
    rootCwd: workspace,
    homeDir: join(root, "home"),
    resolveLandlockExec: () => LANDLOCK,
  });
  t.after(() => service.close());
  const sandbox = createSandboxToolClient({
    baseUrl: "http://sandbox.test",
    token: TOKEN,
    fetchImpl: async (url, init) => service.app.request(String(url), init),
  });

  const clone = (name = "repo", ...args: string[]): string => {
    git(chat, "clone", "-q", ...args, `file://${upstream}`, name);
    const repo = join(chat, name);
    git(repo, "remote", "set-url", "origin", "https://github.com/owner/repo.git");
    return repo;
  };
  const prepare = (directory = "repo", base?: string, pullRequest?: number) =>
    prepareGithubCandidate({
      sandbox,
      relay,
      masker: createSecretMasker([REGISTERED_SECRET, "multi-line-1\nmulti-line-2"]),
      cwd: "chat",
      directory,
      base,
      pullRequest,
    });
  const rejects = async (code: string, directory?: string, base?: string, pullRequest?: number): Promise<string> => {
    let message = "";
    await assert.rejects(prepare(directory, base, pullRequest), (error: unknown) => {
      assert.ok(error instanceof GithubRelayRejection, String(error));
      assert.equal(error.code, code, error.message);
      message = error.message;
      return true;
    });
    assert.deepEqual(leftovers(), [], "サンドボックスに bundle を残さない");
    return message;
  };
  const leftovers = () => readdirSync(chat).filter((name) => name.startsWith(".u7agent"));
  const storedCandidates = () => readdirSync(join(workDir, "candidates"));
  const candidateRepo = (id: string) => join(workDir, "candidates", id, "repo.git");
  return {
    root,
    upstream,
    chat,
    store,
    relayApp,
    relay,
    sandbox,
    runner,
    hub,
    registered,
    credentials,
    pushes,
    publications,
    openPublications,
    clone,
    prepare,
    rejects,
    leftovers,
    storedCandidates,
    candidateRepo,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

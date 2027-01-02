/**
 * GitHub 中継の起動エントリ (BFF とは別コンテナ。同一イメージを command 差し替えで共用する)。
 * 環境変数は docs/github-relay.md を参照。
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { messageFor } from "../errors";
import { probeLandlockStatus, landlockUnavailableMessage, resolveLandlockWrapper } from "../sandbox/landlock";
import { createGithubCandidateStore } from "./candidates";
import { createGithubComments } from "./comments";
import { createGitRunner, restrictsReads } from "./git-runner";
import { createGithubApp } from "./github-app";
import { createGithubIssues } from "./issues";
import { resolveGithubRelayPort } from "./port";
import { GITHUB_RELAY_LIMITS } from "./protocol";
import { createGithubPublications } from "./publications";
import { resolvePushTarget } from "./push-target";
import { createGithubReader } from "./reader";
import { createGithubRemote } from "./remote";
import { createGithubReviews } from "./reviews";
import { createGithubRelayService, type GithubAppCredentialStore } from "./service";

const SWEEP_INTERVAL_MS = 60_000;

async function main() {
  const port = resolveGithubRelayPort(process.env.GITHUB_RELAY_PORT);
  const hostname = process.env.GITHUB_RELAY_HOST || "0.0.0.0";
  const workDir = resolve(process.env.GITHUB_RELAY_DIR || join(homedir(), ".local", "share", "u7agent-github-relay"));
  const landlockExec = resolveLandlockWrapper();
  const landlock = await probeLandlockStatus(landlockExec);
  if (landlock.state !== "enabled") throw new Error(landlockUnavailableMessage(landlock));
  if (!landlockExec || !(await restrictsReads(landlockExec))) {
    throw new Error(
      "Landlock のラッパーが読み取りの制限に対応していません。イメージを作り直すか、`pnpm dev` を実行してラッパーを更新してください",
    );
  }

  const git = createGitRunner({
    landlockExec,
    readable: [workDir],
    memoryBytes: GITHUB_RELAY_LIMITS.gitMemoryBytes,
    fileBytes: GITHUB_RELAY_LIMITS.basePackBytes,
    timeoutMs: GITHUB_RELAY_LIMITS.gitCommandMs,
  });
  const credentials: GithubAppCredentialStore = { current: undefined, fingerprint: null };
  const github = createGithubApp({ credentials: () => credentials.current });
  const store = await createGithubCandidateStore({
    workDir,
    git,
    authorizeRepository: (repository, signal) => github.requireRepository(repository, signal),
    resolvePushTarget: (repository, number, signal) => resolvePushTarget(github, repository, number, signal),
  });
  const publications = await createGithubPublications({
    dir: join(workDir, "publications"),
    store,
    app: github,
    remote: createGithubRemote({ git, workDir, timeoutMs: GITHUB_RELAY_LIMITS.pushMs }),
  });
  const comments = await createGithubComments({ dir: join(workDir, "comment-posts"), app: github });
  const reviews = await createGithubReviews({ dir: join(workDir, "review-posts"), app: github });
  const issues = await createGithubIssues({ dir: join(workDir, "issue-posts"), app: github });
  const app = createGithubRelayService({
    token: process.env.PI_GITHUB_RELAY_TOKEN?.trim() ?? "",
    store,
    app: github,
    credentials,
    publications,
    reader: createGithubReader(github),
    comments,
    reviews,
    issues,
  });
  const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(`[u7agent-github-relay] http://${hostname}:${info.port}`);
  });
  const sweeper = setInterval(
    () =>
      void store
        .sweep()
        .then(() => publications.sweep())
        .then(() => comments.sweep())
        .then(() => reviews.sweep())
        .then(() => issues.sweep())
        .catch(() => {}),
    SWEEP_INTERVAL_MS,
  );

  const shutdown = () => {
    clearInterval(sweeper);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error: unknown) => {
    console.error(`[u7agent-github-relay] ${messageFor(error)}`);
    process.exit(1);
  });
}

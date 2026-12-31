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
import { createGitRunner } from "./git-runner";
import { resolveGithubRelayPort } from "./port";
import { GITHUB_RELAY_LIMITS } from "./protocol";
import { createGithubRelayService } from "./service";

const SWEEP_INTERVAL_MS = 60_000;

async function main() {
  const port = resolveGithubRelayPort(process.env.GITHUB_RELAY_PORT);
  const hostname = process.env.GITHUB_RELAY_HOST || "0.0.0.0";
  const landlock = await probeLandlockStatus(resolveLandlockWrapper());
  if (landlock.state !== "enabled") throw new Error(landlockUnavailableMessage(landlock));

  const git = createGitRunner({
    memoryBytes: GITHUB_RELAY_LIMITS.gitMemoryBytes,
    fileBytes: GITHUB_RELAY_LIMITS.basePackBytes,
    timeoutMs: GITHUB_RELAY_LIMITS.gitCommandMs,
  });
  const workDir = resolve(process.env.GITHUB_RELAY_DIR || join(homedir(), ".local", "share", "u7agent-github-relay"));
  const store = await createGithubCandidateStore({ workDir, git });
  const app = createGithubRelayService({ token: process.env.PI_GITHUB_RELAY_TOKEN?.trim() ?? "", store });
  const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(`[u7agent-github-relay] http://${hostname}:${info.port}`);
  });
  const sweeper = setInterval(() => void store.sweep().catch(() => {}), SWEEP_INTERVAL_MS);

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

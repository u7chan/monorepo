/** コミットを追加してよい PR かの判定。候補を作るときと push の直前に、同じ条件で確かめる。 */
import type { GithubApp } from "./github-app";
import { GithubRelayRejection, type GithubCandidate, type GithubPushTarget } from "./protocol";

/** 中継が作るブランチの接頭辞。これ以外のブランチへは push しない */
export const RELAY_BRANCH_PREFIX = "u7agent/";

export type ResolvedPushTarget = { target: GithubPushTarget; branch: string; headOid: string };

export async function resolvePushTarget(
  app: GithubApp,
  repository: GithubCandidate["repository"],
  number: number,
  signal?: AbortSignal,
): Promise<ResolvedPushTarget> {
  const token = await app.repositoryToken(repository.id, { pull_requests: "read" }, signal);
  const found = await app.getPullRequest({ token, repository, number, signal });
  if (!found.open) {
    throw new GithubRelayRejection("pull_request_closed", `PR #${number} は開いていません。新しい PR を作ってください`);
  }
  const own =
    found.ownedByApp && found.headRepositoryId === repository.id && found.branch.startsWith(RELAY_BRANCH_PREFIX);
  if (!own) {
    throw new GithubRelayRejection(
      "pull_request_not_owned",
      `PR #${number} は u7agent が作った PR ではないため、コミットを追加できません`,
    );
  }
  const { url, title, base, branch, headOid } = found;
  if (branch === found.defaultBranch) {
    throw new GithubRelayRejection(
      "pull_request_not_owned",
      `PR #${number} のブランチは既定のブランチになっているため、コミットを追加できません`,
    );
  }
  return { target: { number, url, title, base }, branch, headOid };
}

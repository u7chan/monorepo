// GHCR / GitHub Releases のタグ一覧と、self-hosted-runner の manual-deploy 起動。
// デプロイの実体は workflow に任せ、portal は対象とイメージタグを渡すだけにする。

import type { ImageTagOption } from "../types/container";
import {
  compareSemver,
  isDeployableImageTag,
  isValidDeployTarget,
  parseStableSemver,
  type ImageSource,
} from "../lib/image";

const GITHUB_API = "https://api.github.com";
const PACKAGE_OWNER = "u7chan";
const PACKAGE_PREFIX = "monorepo";
const RELEASE_REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEPLOY_REPOSITORY = "u7chan/self-hosted-runner";
const DEPLOY_WORKFLOW = "manual-deploy.yml";
const DEPLOY_REF = "main";

export const DEPLOY_WORKFLOW_URL = `https://github.com/${DEPLOY_REPOSITORY}/actions/workflows/${DEPLOY_WORKFLOW}`;

export class GithubServiceError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "GithubServiceError";
  }
}

interface PackageVersion {
  created_at: string;
  metadata?: {
    container?: {
      tags?: string[];
    };
  };
}

interface GithubRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  created_at?: string | null;
}

function getToken(name: "PORTAL_GITHUB_TOKEN" | "PORTAL_GHCR_TOKEN"): string | undefined {
  return process.env[name]?.trim() || undefined;
}

function requireDeployToken(): string {
  const token = getToken("PORTAL_GITHUB_TOKEN");
  if (!token) {
    throw new GithubServiceError(
      "Deploy is not configured. Set PORTAL_GITHUB_TOKEN on the host.",
      503,
    );
  }
  return token;
}

function requireGhcrToken(): string {
  const token = getToken("PORTAL_GHCR_TOKEN");
  if (!token) {
    throw new GithubServiceError(
      "Image tags are not configured. Set PORTAL_GHCR_TOKEN on the host.",
      503,
    );
  }
  return token;
}

function githubHeaders(token?: string): HeadersInit {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "portal-deploy",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function mapGithubStatus(status: number): number {
  // 401/403/429 は portal 側の設定・レート制限。404/422 は対象や入力の問題。
  return status === 401 || status === 403 || status === 429 ? 503 : 502;
}

async function readGithubMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body.message === "string" && body.message.length > 0) {
      return body.message;
    }
  } catch {
    // JSON でない応答はステータスだけを返す
  }
  return `GitHub API returned ${response.status}`;
}

function isPackageVersion(value: unknown): value is PackageVersion {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return typeof (value as Record<string, unknown>).created_at === "string";
}

function isGithubRelease(value: unknown): value is GithubRelease {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return typeof (value as Record<string, unknown>).tag_name === "string";
}

/**
 * GitHub Releases の応答から安定版 semver タグ（vX.Y.Z）だけを抽出し、新しいバージョン順に並べる。
 *
 * Why not: published_at 順ではなく semver 順にする。LTS 系統へのバックポートが最新系統より
 * 後にリリースされたとき、古い系統が先頭へ割り込まないようにするため。
 */
export function toReleaseTagOptions(releases: readonly GithubRelease[]): ImageTagOption[] {
  const entries: { tag: string; createdAt?: string; version: readonly [number, number, number] }[] =
    [];
  const seen = new Set<string>();

  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    const tag = release.tag_name;
    if (!isDeployableImageTag(tag) || seen.has(tag)) continue;
    const version = parseStableSemver(tag);
    if (!version) continue;

    seen.add(tag);
    const timestamp =
      typeof release.published_at === "string" && release.published_at.length > 0
        ? release.published_at
        : typeof release.created_at === "string" && release.created_at.length > 0
          ? release.created_at
          : undefined;
    entries.push({ tag, createdAt: timestamp, version });
  }

  return entries
    .sort((a, b) => compareSemver(b.version, a.version))
    .map(({ tag, createdAt }) => (createdAt ? { tag, createdAt } : { tag }));
}

/**
 * GitHub Packages の versions を、タグの選択肢へ平坦化する。
 * 同じタグが複数 version に出ることはないが、念のため新しい方を残す。
 */
export function toImageTagOptions(versions: PackageVersion[]): ImageTagOption[] {
  const seen = new Set<string>();
  const options: ImageTagOption[] = [];

  for (const version of [...versions].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    for (const tag of version.metadata?.container?.tags ?? []) {
      // latest は可変タグで、require_image_tag の target が拒否する。
      // 同じ version の sha-* を選べば最新ビルドへ更新できる。
      if (!tag || !isDeployableImageTag(tag) || seen.has(tag)) continue;
      seen.add(tag);
      options.push({ tag, createdAt: version.created_at });
    }
  }

  return options;
}

export async function listImageTags(project: string): Promise<ImageTagOption[]> {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(project)) {
    throw new GithubServiceError(`Invalid image project: ${project}`, 400);
  }

  const token = requireGhcrToken();
  const packageName = encodeURIComponent(`${PACKAGE_PREFIX}/${project}`);
  const url = `${GITHUB_API}/users/${PACKAGE_OWNER}/packages/container/${packageName}/versions?per_page=100`;

  let response: Response;
  try {
    response = await fetch(url, {
      headers: githubHeaders(token),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new GithubServiceError("GitHub API is unreachable", 502);
  }

  if (!response.ok) {
    throw new GithubServiceError(
      await readGithubMessage(response),
      mapGithubStatus(response.status),
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new GithubServiceError("GitHub API returned an invalid response", 502);
  }

  if (!Array.isArray(body)) {
    throw new GithubServiceError("GitHub API returned an invalid response", 502);
  }

  return toImageTagOptions(body.filter(isPackageVersion));
}

export async function listReleaseImageTags(repository: string): Promise<ImageTagOption[]> {
  if (!RELEASE_REPOSITORY_PATTERN.test(repository)) {
    throw new GithubServiceError(`Invalid release repository: ${repository}`, 400);
  }

  // public repo の Releases は未認証でも取れるが、PORTAL_GHCR_TOKEN があれば
  // 認証済みのレート制限枠を使うため付与する。
  const token = getToken("PORTAL_GHCR_TOKEN");
  const url = `${GITHUB_API}/repos/${repository}/releases?per_page=100`;

  let response: Response;
  try {
    response = await fetch(url, {
      headers: githubHeaders(token),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new GithubServiceError("GitHub API is unreachable", 502);
  }

  if (!response.ok) {
    throw new GithubServiceError(
      await readGithubMessage(response),
      mapGithubStatus(response.status),
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new GithubServiceError("GitHub API returned an invalid response", 502);
  }

  if (!Array.isArray(body)) {
    throw new GithubServiceError("GitHub API returned an invalid response", 502);
  }

  return toReleaseTagOptions(body.filter(isGithubRelease));
}

export async function listImageTagsForSource(source: ImageSource): Promise<ImageTagOption[]> {
  return source.kind === "monorepo"
    ? listImageTags(source.project)
    : listReleaseImageTags(source.repository);
}

export async function dispatchDeploy(target: string, tag: string): Promise<string> {
  if (!isValidDeployTarget(target)) {
    throw new GithubServiceError(`Invalid deploy target: ${target}`, 400);
  }
  if (!isDeployableImageTag(tag)) {
    throw new GithubServiceError(`Invalid image tag: ${tag}`, 400);
  }

  const token = requireDeployToken();
  const url = `${GITHUB_API}/repos/${DEPLOY_REPOSITORY}/actions/workflows/${DEPLOY_WORKFLOW}/dispatches`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        ...githubHeaders(token),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ref: DEPLOY_REF,
        inputs: {
          target,
          image_tag: tag,
          action: "deploy",
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new GithubServiceError("GitHub API is unreachable", 502);
  }

  if (!response.ok) {
    throw new GithubServiceError(
      await readGithubMessage(response),
      mapGithubStatus(response.status),
    );
  }

  return DEPLOY_WORKFLOW_URL;
}

/**
 * GitHub 同期元の URL と、エージェント定義に保存するスキル参照の表記。
 * 画面と BFF とサンドボックスが同じ判定を使うため、node に依存しない。
 */
export const GITHUB_REPOSITORY_URL_EXAMPLE = "https://github.com/<owner>/<repo>";

export type GithubRepositoryUrl =
  | { ok: true; owner: string; repo: string; url: string }
  | { ok: false; reason: string };

/** 同期スキルの由来。一覧の表示と許可リストの照合に使う */
export interface SkillSourceOrigin {
  repoId: number;
  owner: string;
  repo: string;
}

export function isGithubName(value: string): boolean {
  return /^[A-Za-z0-9._-]{1,100}$/.test(value) && value !== "." && value !== "..";
}

export function isGithubCommit(value: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
}

export function githubRepositoryUrl(owner: string, repo: string): string {
  return `https://github.com/${owner}/${repo}`;
}

/** 受け付けるのはリポジトリそのものの URL だけ。末尾の `/` と `.git` は正規化で落とす */
export function parseGithubRepositoryUrl(input: string): GithubRepositoryUrl {
  const text = input.trim();
  const format = `${GITHUB_REPOSITORY_URL_EXAMPLE} の形式で入力してください`;
  if (text === "") return { ok: false, reason: "リポジトリの URL を入力してください" };
  const prefix = /^https:\/\/github\.com\//i.exec(text);
  if (!prefix) return { ok: false, reason: format };
  const rest = text.slice(prefix[0].length);
  if (/[?#]/.test(rest)) return { ok: false, reason: `クエリや # の付いた URL は指定できません。${format}` };
  const segments = rest.replace(/\/$/, "").split("/");
  if (segments.length > 2) {
    return { ok: false, reason: `ブランチやファイルの URL は指定できません。${format}` };
  }
  const owner = segments[0] ?? "";
  const repo = (segments[1] ?? "").replace(/\.git$/i, "");
  if (!isGithubName(owner) || !isGithubName(repo)) return { ok: false, reason: format };
  return { ok: true, owner, repo, url: githubRepositoryUrl(owner, repo) };
}

const SKILL_REF_PATTERN = /^github:([1-9][0-9]{0,15})\/(.+)$/;

export function githubSkillRef(repoId: number, name: string): string {
  return `github:${repoId}/${name}`;
}

export function parseGithubSkillRef(entry: string): { repoId: number; name: string } | undefined {
  const match = SKILL_REF_PATTERN.exec(entry);
  return match ? { repoId: Number(match[1]), name: match[2]! } : undefined;
}

/**
 * 共通スキルの許可リストに載せる値。手動のスキルは名前、同期スキルは同期元の ID 付きの参照にして、
 * 名前だけの指定と別の同期元の同名スキルを取り違えない。
 */
export function commonSkillKey(skill: { name: string; source?: { repoId: number } | undefined }): string {
  return skill.source ? githubSkillRef(skill.source.repoId, skill.name) : skill.name;
}

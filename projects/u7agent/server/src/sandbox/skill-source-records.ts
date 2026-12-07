/**
 * 同期元の登録情報 (`<管理領域>/repos/<repoId>/source.json`) の読み取り。実体と同じディレクトリに置き、
 * 反映と解除はディレクトリごと入れ替える。手動スキルの経路は名前の衝突確認にここだけを使う。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SKILL_SOURCES_DIR_REL } from "../app-paths";
import { messageFor } from "../errors";
import { isGithubCommit, isGithubName } from "../skill-source";
import { realpathNative } from "./fs-path";
import { isValidEntryName } from "./protocol";

export const SKILL_SOURCE_FILE = "source.json";

export interface SkillSourceRecord {
  repoId: number;
  owner: string;
  repo: string;
  url: string;
  commit: string;
  syncedAt: number;
  revision: string;
  skills: { name: string; folder: string; description: string }[];
}

export async function skillSourcesDir(rootCwd: string): Promise<string> {
  return join(await realpathNative(rootCwd), SKILL_SOURCES_DIR_REL);
}

function parseRecord(value: unknown, directory: string): SkillSourceRecord | undefined {
  const record = value as Partial<SkillSourceRecord> | null;
  if (!record || typeof record !== "object") return undefined;
  const { repoId, owner, repo, url, commit, syncedAt, revision, skills } = record;
  if (!Number.isSafeInteger(repoId) || String(repoId) !== directory) return undefined;
  if (typeof owner !== "string" || !isGithubName(owner) || typeof repo !== "string" || !isGithubName(repo)) {
    return undefined;
  }
  if (typeof url !== "string" || typeof commit !== "string" || !isGithubCommit(commit)) return undefined;
  if (typeof syncedAt !== "number" || typeof revision !== "string" || !Array.isArray(skills)) return undefined;
  const valid = skills.every(
    (skill) =>
      typeof skill?.name === "string" &&
      typeof skill.description === "string" &&
      typeof skill.folder === "string" &&
      isValidEntryName(skill.folder),
  );
  return valid ? (record as SkillSourceRecord) : undefined;
}

export async function readSkillSourceRecords(rootCwd: string): Promise<SkillSourceRecord[]> {
  const repos = join(await skillSourcesDir(rootCwd), "repos");
  const names = await readdir(repos).catch((error: unknown) => {
    // 読めないまま空を返すと、衝突確認が素通りする
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [] as string[];
    throw error;
  });
  const records: SkillSourceRecord[] = [];
  for (const name of names) {
    try {
      const record = parseRecord(JSON.parse(await readFile(join(repos, name, SKILL_SOURCE_FILE), "utf8")), name);
      if (record) records.push(record);
      else console.warn(`[u7agent-sandbox] 同期元の登録情報が壊れています: ${name}`);
    } catch (error) {
      console.warn(`[u7agent-sandbox] 同期元の登録情報を読めません: ${name}: ${messageFor(error)}`);
    }
  }
  return records.sort((a, b) => `${a.owner}/${a.repo}`.localeCompare(`${b.owner}/${b.repo}`));
}

/** 同期中のスキル名 → 同期元 (`owner/repo`) */
export async function syncedSkillOwners(rootCwd: string): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  for (const record of await readSkillSourceRecords(rootCwd)) {
    for (const skill of record.skills) owners.set(skill.name, `${record.owner}/${record.repo}`);
  }
  return owners;
}

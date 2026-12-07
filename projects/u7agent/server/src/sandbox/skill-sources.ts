/**
 * GitHub 同期元の確認・反映・解除。確認 (preview) は ZIP を一時領域へ展開して全件を検証し、反映はその
 * 展開結果と登録情報を 1 つのディレクトリとして入れ替える。確認は 1 回限りで、プロセスの再起動で消える。
 */
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { COMMON_SKILLS_DIR } from "../app-paths";
import { messageFor, pathError } from "../errors";
import { githubRepositoryUrl, isGithubCommit, isGithubName } from "../skill-source";
import { diagnoseSkillFolder, listWorkspaceSkills, type SkillCrudContext } from "./common-skills";
import { throwIfAborted } from "./fs-path";
import type {
  SandboxSkillSource,
  SandboxSkillSourcePreview,
  SandboxSkillSourcePreviewEntry,
  SandboxSkillSourcesResponse,
} from "./protocol";
import { folderFileDigests, receiveImportArchive, sameFileDigests } from "./skill-import";
import {
  readSkillSourceRecords,
  SKILL_SOURCE_FILE,
  skillSourcesDir,
  type SkillSourceRecord,
} from "./skill-source-records";
import { selectSkillSourceFiles, type SelectedSkill } from "./skill-source-selection";
import { extractZipEntry, readZipArchive, type ZipReadArchive } from "./zip-read";

export const SKILL_SOURCE_PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEWS = 8;
const STALE_PREVIEW_MESSAGE = "確認が無効になりました。もう一度内容を確認してください";
const PREVIOUS_PREFIX = "previous-";

type Candidate = SkillSourceRecord["skills"][number];

interface PendingPreview {
  repoId: number;
  owner: string;
  repo: string;
  commit: string;
  workDir: string;
  publishDir: string;
  candidates: Candidate[];
  baseRevision: string | undefined;
  generation: number;
  expiresAt: number;
}

export interface SkillSourcePreviewInput {
  repoId: number;
  owner: string;
  repo: string;
  commit: string;
  body: ReadableStream<Uint8Array> | null;
  signal?: AbortSignal;
}

export interface SkillSourceStore {
  list(): Promise<SandboxSkillSourcesResponse>;
  preview(input: SkillSourcePreviewInput): Promise<SandboxSkillSourcePreview>;
  apply(token: string): Promise<SandboxSkillSource>;
  remove(repoId: number, revision: string): Promise<void>;
}

/** 反映の途中で停止した場合は旧版へ戻し、残った一時展開を消す。要求を受ける前に 1 回だけ呼ぶ */
export async function recoverSkillSources(rootCwd: string): Promise<void> {
  const base = await skillSourcesDir(rootCwd);
  const temp = join(base, "tmp");
  for (const name of await readdir(temp).catch(() => [])) {
    if (name.startsWith(PREVIOUS_PREFIX)) {
      const target = join(base, "repos", name.slice(PREVIOUS_PREFIX.length));
      if (!(await lstat(target).catch(() => undefined))) {
        await rename(join(temp, name), target);
        continue;
      }
    }
    await rm(join(temp, name), { recursive: true, force: true });
  }
}

/** OS のメッセージ (絶対パスを含む) は応答に載せない */
function storeFailure(message: string, error: unknown): Error {
  if ((error as { statusCode?: number }).statusCode !== undefined) return error as Error;
  console.warn(`[u7agent-sandbox] ${message}: ${messageFor(error)}`);
  return pathError(500, message);
}

async function extractSkill(input: {
  archivePath: string;
  archive: ZipReadArchive;
  selected: SelectedSkill;
  skillsDir: string;
}): Promise<Candidate> {
  const { selected, skillsDir } = input;
  const label = selected.folder === undefined ? "SKILL.md" : `${selected.folder}/SKILL.md`;
  // 直下のフォルダ名と衝突しないよう、hidden の仮の名前へ展開する (hidden は選定対象にならない)
  const staging = join(skillsDir, selected.folder ?? ".single");
  await mkdir(staging, { recursive: true });
  for (const file of selected.files) {
    const target = join(staging, ...file.segments);
    if (!file.entry.isDirectory) {
      await mkdir(dirname(target), { recursive: true }).catch(() => {
        throw pathError(400, `ZIP を展開できません: ${file.entry.name}`);
      });
    }
    await extractZipEntry({
      archive: input.archivePath,
      entry: file.entry,
      target,
      dataLimit: input.archive.dataLimit,
    });
  }
  const diagnosed = await diagnoseSkillFolder(staging);
  if (!diagnosed.ok) throw pathError(400, `${label} を取り込めません: ${diagnosed.message}`);
  const { frontmatter } = parseFrontmatter(await readFile(join(staging, "SKILL.md"), "utf8"));
  // SDK はフォルダ名で補うが、同期の照合には明記された名前を使う
  if (frontmatter["name"] !== diagnosed.name) throw pathError(400, `${label} の frontmatter に name がありません`);
  const folder = selected.folder ?? diagnosed.name;
  if (selected.folder === undefined) await rename(staging, join(skillsDir, folder));
  return { name: diagnosed.name, description: diagnosed.description, folder };
}

export function createSkillSourceStore(context: SkillCrudContext, now: () => number = Date.now): SkillSourceStore {
  const previews = new Map<string, PendingPreview>();
  /** 反映と解除のたびに進める。解除して登録し直すと revision は両方とも「なし」を経由するため */
  const generations = new Map<number, number>();
  const generationOf = (repoId: number): number => generations.get(repoId) ?? 0;

  const discard = async (token: string): Promise<void> => {
    const preview = previews.get(token);
    previews.delete(token);
    if (preview) await rm(preview.workDir, { recursive: true, force: true }).catch(() => {});
  };

  const sweep = async (): Promise<void> => {
    for (const [token, preview] of previews) if (preview.expiresAt <= now()) await discard(token);
    // Map は登録順なので、先頭が最も古い
    while (previews.size >= MAX_PREVIEWS) await discard(previews.keys().next().value!);
  };

  const toSource = (base: string, record: SkillSourceRecord): SandboxSkillSource => ({
    repoId: record.repoId,
    owner: record.owner,
    repo: record.repo,
    url: record.url,
    commit: record.commit,
    syncedAt: record.syncedAt,
    revision: record.revision,
    skills: record.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      path: join(base, "repos", String(record.repoId), "skills", skill.folder, "SKILL.md"),
      disableModelInvocation: true,
    })),
  });

  const manualSkillNames = async (): Promise<Set<string>> => {
    try {
      const { skills } = await listWorkspaceSkills(context.rootCwd, COMMON_SKILLS_DIR, context.scanTimeoutMs);
      return new Set(skills.map((skill) => skill.name));
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return new Set();
      throw error;
    }
  };

  const assertNoNameConflict = async (
    repoId: number,
    candidates: readonly Candidate[],
    records: readonly SkillSourceRecord[],
  ): Promise<void> => {
    const manual = await manualSkillNames();
    const others = new Map<string, string>();
    for (const record of records) {
      if (record.repoId === repoId) continue;
      for (const skill of record.skills) others.set(skill.name, `${record.owner}/${record.repo}`);
    }
    const seen = new Set<string>();
    const conflicts: string[] = [];
    for (const { name } of candidates) {
      if (seen.has(name)) conflicts.push(`${name}（リポジトリ内で重複）`);
      else if (manual.has(name)) conflicts.push(`${name}（手動の共通スキル）`);
      else if (others.has(name)) conflicts.push(`${name}（${others.get(name)}）`);
      seen.add(name);
    }
    if (conflicts.length > 0) {
      throw pathError(409, `同じ名前のスキルがあるため取り込めません: ${conflicts.join("、")}`);
    }
  };

  const describeChanges = async (
    current: SkillSourceRecord | undefined,
    candidates: readonly Candidate[],
    publishDir: string,
  ): Promise<SandboxSkillSourcePreviewEntry[]> => {
    const base = await skillSourcesDir(context.rootCwd);
    const entries: SandboxSkillSourcePreviewEntry[] = [];
    for (const { name, description, folder } of candidates) {
      const previous = current?.skills.find((skill) => skill.name === name);
      if (!current || !previous) {
        entries.push({ name, description, change: "added" });
        continue;
      }
      const [applied, staged] = await Promise.all([
        folderFileDigests(
          join(base, "repos", String(current.repoId), "skills", previous.folder),
          context.archiveLimits,
        ),
        folderFileDigests(join(publishDir, "skills", folder), context.archiveLimits),
      ]);
      const same = previous.folder === folder && applied && staged && sameFileDigests(applied, staged);
      entries.push({ name, description, change: same ? "unchanged" : "updated" });
    }
    for (const { name, description } of current?.skills ?? []) {
      if (!candidates.some((candidate) => candidate.name === name)) {
        entries.push({ name, description, change: "removed" });
      }
    }
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  };

  const publish = async (repoId: number, publishDir: string): Promise<void> => {
    const base = await skillSourcesDir(context.rootCwd);
    const target = join(base, "repos", String(repoId));
    const previous = join(base, "tmp", `${PREVIOUS_PREFIX}${repoId}`);
    await mkdir(join(base, "repos"), { recursive: true });
    await rm(previous, { recursive: true, force: true });
    const replacing = (await lstat(target).catch(() => undefined)) !== undefined;
    if (replacing) await rename(target, previous);
    try {
      await rename(publishDir, target);
    } catch (error) {
      if (replacing) await rename(previous, target);
      throw error;
    }
    await rm(previous, { recursive: true, force: true }).catch(() => {});
  };

  return {
    list: () =>
      context.gate.run(async () => {
        const base = await skillSourcesDir(context.rootCwd);
        return { sources: (await readSkillSourceRecords(context.rootCwd)).map((record) => toSource(base, record)) };
      }),

    async preview({ repoId, owner, repo, commit, body, signal }) {
      if (!Number.isSafeInteger(repoId) || repoId <= 0) throw pathError(400, "Invalid repository id");
      if (!isGithubName(owner) || !isGithubName(repo)) throw pathError(400, "Invalid repository name");
      if (!isGithubCommit(commit)) throw pathError(400, "Invalid commit");
      await sweep();
      const token = randomUUID();
      const workDir = join(await skillSourcesDir(context.rootCwd), "tmp", `preview-${token}`);
      try {
        await mkdir(workDir, { recursive: true });
        const archivePath = await receiveImportArchive({
          dir: workDir,
          body,
          maxBytes: context.maxUploadBytes,
          signal,
        });
        const archive = await readZipArchive(archivePath, context.archiveLimits);
        const publishDir = join(workDir, "publish");
        const skillsDir = join(publishDir, "skills");
        await mkdir(skillsDir, { recursive: true });
        const candidates: Candidate[] = [];
        for (const selected of selectSkillSourceFiles(archive.entries)) {
          throwIfAborted(signal);
          candidates.push(await extractSkill({ archivePath, archive, selected, skillsDir }));
        }
        await rm(archivePath, { force: true });
        return await context.gate.run(async () => {
          const records = await readSkillSourceRecords(context.rootCwd);
          const current = records.find((record) => record.repoId === repoId);
          if (!current && candidates.length === 0) {
            throw pathError(400, "取り込めるスキルがありません（ルートか直下のフォルダに SKILL.md が必要です）");
          }
          await assertNoNameConflict(repoId, candidates, records);
          const skills = await describeChanges(current, candidates, publishDir);
          previews.set(token, {
            repoId,
            owner,
            repo,
            commit,
            workDir,
            publishDir,
            candidates,
            baseRevision: current?.revision,
            generation: generationOf(repoId),
            expiresAt: now() + SKILL_SOURCE_PREVIEW_TTL_MS,
          });
          return {
            token,
            mode: current ? ("sync" as const) : ("new" as const),
            repoId,
            owner,
            repo,
            url: githubRepositoryUrl(owner, repo),
            commit,
            ...(current ? { currentCommit: current.commit } : {}),
            skills,
          };
        });
      } catch (error) {
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
        throw storeFailure("同期の確認に失敗しました", error);
      }
    },

    async apply(token) {
      const preview = previews.get(token);
      // 同じ確認の二重送信は、先に取り出した 1 件だけを進める
      previews.delete(token);
      if (!preview) throw pathError(409, STALE_PREVIEW_MESSAGE);
      try {
        return await context.gate.run(async () => {
          const records = await readSkillSourceRecords(context.rootCwd);
          const current = records.find((record) => record.repoId === preview.repoId);
          if (
            preview.expiresAt <= now() ||
            generationOf(preview.repoId) !== preview.generation ||
            current?.revision !== preview.baseRevision
          ) {
            throw pathError(409, STALE_PREVIEW_MESSAGE);
          }
          await assertNoNameConflict(preview.repoId, preview.candidates, records);
          const record: SkillSourceRecord = {
            repoId: preview.repoId,
            owner: preview.owner,
            repo: preview.repo,
            url: githubRepositoryUrl(preview.owner, preview.repo),
            commit: preview.commit,
            syncedAt: now(),
            revision: randomUUID(),
            skills: preview.candidates,
          };
          await writeFile(join(preview.publishDir, SKILL_SOURCE_FILE), `${JSON.stringify(record, null, 2)}\n`);
          await publish(preview.repoId, preview.publishDir);
          generations.set(preview.repoId, preview.generation + 1);
          return toSource(await skillSourcesDir(context.rootCwd), record);
        });
      } catch (error) {
        throw storeFailure("同期の反映に失敗しました", error);
      } finally {
        await rm(preview.workDir, { recursive: true, force: true }).catch(() => {});
      }
    },

    remove: (repoId, revision) =>
      context.gate.run(async () => {
        const current = (await readSkillSourceRecords(context.rootCwd)).find((record) => record.repoId === repoId);
        if (!current) throw pathError(404, "同期元が見つかりません");
        if (current.revision !== revision) {
          throw pathError(409, "確認のあとに同期元が更新されました。もう一度内容を確認してください");
        }
        const base = await skillSourcesDir(context.rootCwd);
        const removed = join(base, "tmp", `removed-${randomUUID()}`);
        try {
          await mkdir(join(base, "tmp"), { recursive: true });
          await rename(join(base, "repos", String(repoId)), removed);
        } catch (error) {
          throw storeFailure("同期元を解除できませんでした", error);
        }
        generations.set(repoId, generationOf(repoId) + 1);
        await rm(removed, { recursive: true, force: true }).catch(() => {});
      }),
  };
}

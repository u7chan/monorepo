/**
 * エクスポートの計画 (純関数)。どの会話をどのフォルダ構造で出し、どの実フォルダを何回だけ格納するかを決める。
 * 「単独所有」は今回のエクスポート対象内でその実パスを参照する会話が 1 件のみのこと。複数の会話が参照する実体
 * (fork の共有スクラッチ・同一プロジェクト) は 1 回だけ格納し、リンクは `posix.relative` で結ぶ (docs/conversations-data.md)。
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { isAppDirPath } from "../app-paths";
import type { Space } from "../schema";
import type { ConversationDataRow } from "../sessions";
import { composeSegment, sanitizePathSegment, stampOf } from "./export-paths";

export type ExportScope = { kind: "all" } | { kind: "space"; spaceId: string };

export interface ExportOptions {
  /** 会話の添付 (`.u7agent/uploads/<owner>/`) を同梱する */
  includeAttachments: boolean;
  /** 未所属の会話の作業フォルダ (スクラッチ) を同梱する */
  includeWorkspaces: boolean;
  /** プロジェクトの実ディレクトリを同梱する (既定 OFF。ON のときはダウンロード除外設定を適用する) */
  includeProjects: boolean;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  includeAttachments: true,
  includeWorkspaces: true,
  includeProjects: false,
};

export type ExportFolderKind = "workspace" | "uploads" | "project";

export interface PlanFolder {
  /** 実フォルダ (root 相対)。同じ値を参照する会話は 1 つの `PlanFolder` を共有する */
  sourcePath: string;
  kind: ExportFolderKind;
  /** ZIP 内の格納先 (ディレクトリ。末尾 `/` なし) */
  zipDir: string;
  /** この実フォルダを参照する会話 ID (今回の対象内) */
  owners: string[];
  /** 単独所有か (会話フォルダの中へ格納する) */
  sole: boolean;
}

export interface PlanSession {
  id: string;
  row: ConversationDataRow;
  spaceId: string;
  dir: string;
  conversationPath: string;
  metaPath: string;
  workspace?: PlanFolder;
  uploads?: PlanFolder;
  project?: PlanFolder;
}

export interface PlanSpace {
  id: string;
  name: string;
  dir: string;
}

export interface ExportPlan {
  sessions: PlanSession[];
  /** 重複を除いた格納対象の実フォルダ (共有の先 → 単独の順ではなく、出現順) */
  folders: PlanFolder[];
  spaces: PlanSpace[];
}

export function spaceDirName(space: Space): string {
  return space.id === "default" ? "default" : `${sanitizePathSegment(space.name, 120)}__${space.id}`;
}

/** 実パスの末尾セグメント。スクラッチ / 添付は `<root>/<10 hex>` の形で、その 10 hex が持ち主の会話 ID */
function ownerSegment(sourcePath: string): string {
  return posix.basename(sourcePath);
}

function projectDirName(cwd: string, name: string | undefined): string {
  const hash = createHash("sha256").update(cwd).digest("hex").slice(0, 8);
  return `${sanitizePathSegment(name ?? posix.basename(cwd), 120)}__${hash}`;
}

/** 単独所有の格納先は会話フォルダの中。2 会話以上が参照するなら共有領域へ 1 回だけ置く */
function folderZipDir(
  kind: ExportFolderKind,
  input: { sourcePath: string; sole: boolean; sessionDir: string; name?: string },
): string {
  if (kind === "project") return `projects/${projectDirName(input.sourcePath, input.name)}`;
  if (input.sole) {
    const leaf = kind === "workspace" ? "workspace" : "attachments";
    return input.sessionDir === "" ? leaf : `${input.sessionDir}/${leaf}`;
  }
  return `shared/${kind === "workspace" ? "workspaces" : "uploads"}/${ownerSegment(input.sourcePath)}`;
}

export function planExport(input: {
  rows: readonly ConversationDataRow[];
  spaces: readonly Space[];
  scope: ExportScope;
  options: ExportOptions;
  /** single は会話 1 件をトップ直下へ置く (会話フォルダを作らない) */
  layout?: "bulk" | "single";
}): ExportPlan {
  const { options } = input;
  const layout = input.layout ?? "bulk";
  const spaceById = new Map(input.spaces.map((space) => [space.id, space]));
  const selected = input.rows
    .filter((row) => input.scope.kind === "all" || (row.meta.spaceId ?? "default") === input.scope.spaceId)
    // 新しい会話を先に出す。同時刻は ID で安定させる
    .sort((a, b) => b.meta.lastUsedAt - a.meta.lastUsedAt || (a.id < b.id ? -1 : 1));

  // 実パス → 参照する会話 ID。種別ごとに別の集計にする (同じパスでも作業フォルダと添付は別物)
  const refs = new Map<string, { kind: ExportFolderKind; owners: string[]; name?: string }>();
  const refKey = (kind: ExportFolderKind, path: string) => `${kind}\u0000${path}`;
  const touch = (kind: ExportFolderKind, path: string, id: string, name?: string): void => {
    const key = refKey(kind, path);
    const current = refs.get(key) ?? { kind, owners: [], ...(name === undefined ? {} : { name }) };
    current.owners.push(id);
    refs.set(key, current);
  };
  for (const row of selected) {
    const project = row.meta.projectCwd;
    if (project) {
      // プロジェクトの実ディレクトリは .u7agent の外。万一 .u7agent 配下を指す値は同梱しない (削除側と同じ防御)
      if (options.includeProjects && !isAppDirPath(project)) touch("project", project, row.id, row.meta.projectName);
    } else if (options.includeWorkspaces && row.workdir !== "") {
      touch("workspace", row.workdir, row.id);
    }
    if (options.includeAttachments) touch("uploads", row.uploads, row.id);
  }

  const folders = new Map<string, PlanFolder>();
  const sessions: PlanSession[] = [];
  const usedSpaces = new Set<string>();
  for (const row of selected) {
    const spaceId = row.meta.spaceId ?? "default";
    usedSpaces.add(spaceId);
    const space = spaceById.get(spaceId) ?? { id: spaceId, name: spaceId, createdAt: 0 };
    const dir =
      layout === "single"
        ? ""
        : `spaces/${spaceDirName(space)}/sessions/${composeSegment(stampOf(row.meta.createdAt), row.meta.title, row.id)}`;
    const join = (leaf: string) => (dir === "" ? leaf : `${dir}/${leaf}`);
    const session: PlanSession = {
      id: row.id,
      row,
      spaceId,
      dir,
      conversationPath: join("conversation.md"),
      metaPath: join("meta.json"),
    };
    const attach = (kind: ExportFolderKind, sourcePath: string | undefined): PlanFolder | undefined => {
      if (sourcePath === undefined) return undefined;
      const ref = refs.get(refKey(kind, sourcePath));
      if (!ref) return undefined;
      const key = refKey(kind, sourcePath);
      const existing = folders.get(key);
      if (existing) return existing;
      const sole = kind !== "project" && ref.owners.length === 1;
      const folder: PlanFolder = {
        sourcePath,
        kind,
        sole,
        owners: [...ref.owners],
        zipDir: folderZipDir(kind, {
          sourcePath,
          sole,
          sessionDir: dir,
          ...(ref.name === undefined ? {} : { name: ref.name }),
        }),
      };
      folders.set(key, folder);
      return folder;
    };
    const projectCwd = row.meta.projectCwd;
    if (projectCwd) {
      const project = attach("project", projectCwd);
      if (project) session.project = project;
    } else if (row.workdir !== "") {
      const workspace = attach("workspace", row.workdir);
      if (workspace) session.workspace = workspace;
    }
    const uploads = attach("uploads", row.uploads);
    if (uploads) session.uploads = uploads;
    sessions.push(session);
  }
  const spaces = [...usedSpaces]
    .map((id) => spaceById.get(id) ?? { id, name: id, createdAt: 0 })
    .map((space) => ({ id: space.id, name: space.name, dir: `spaces/${spaceDirName(space)}` }));
  return { sessions, folders: [...folders.values()], spaces };
}

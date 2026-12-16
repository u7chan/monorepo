import type { Dirent, Stats } from "node:fs";
import { randomUUID } from "node:crypto";
import { cp, lstat, open, readdir, rename, rm, rmdir, stat, unlink } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { messageFor, pathError } from "../errors";
import { isInsideRoot } from "../path-strings";
import {
  realpathNative,
  relativeToRoot,
  resolveWorkspaceDirectory,
  resolveWorkspaceEntry,
  resolveWorkspaceEntryParent,
  workspaceEntryName,
  type ResolveWorkspaceEntryOptions,
} from "./fs-path";
import {
  isValidEntryName,
  SANDBOX_MAX_FILE_ENTRIES,
  SANDBOX_MAX_FIND_QUERY_LENGTH,
  SANDBOX_MAX_FIND_RESULTS,
  SANDBOX_MAX_FIND_VISITED,
  SANDBOX_MAX_PREVIEW_BYTES,
  type SandboxFileEntry,
  type SandboxFileFindMatch,
  type SandboxFileFindResult,
  type SandboxFileListing,
  type SandboxCopyDirResult,
  type SandboxMoveResult,
  type SandboxRenameResult,
} from "./protocol";

export async function readWorkspacePreview(rootCwd: string, requested: string): Promise<string> {
  const { target } = await resolveWorkspaceDirectory(rootCwd, requested, false);
  return readBoundedText(target, SANDBOX_MAX_PREVIEW_BYTES, {
    tooLarge: "プレビューは2 MiB以下のファイルに対応しています",
    invalidUtf8: "UTF-8のテキストファイルのみプレビューできます",
    binary: "バイナリファイルはプレビューできません",
  });
}

export async function readBoundedText(
  target: string,
  limit: number,
  messages: { tooLarge: string; invalidUtf8: string; binary: string },
): Promise<string> {
  const handle = await open(target, "r");
  try {
    if (!(await handle.stat()).isFile()) throw pathError(400, "Not a regular file");
    // stat 時点のサイズだけに頼ると、その後の増大を止められない。
    const buffer = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > limit) throw pathError(400, messages.tooLarge);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
    } catch {
      throw pathError(400, messages.invalidUtf8);
    }
    // oxlint-disable-next-line no-control-regex -- バイナリ判定のため制御文字を検出する。
    if (/[\u0000-\u0008\u000e-\u001f]/u.test(text)) throw pathError(400, messages.binary);
    return text;
  } finally {
    await handle.close();
  }
}

export async function removeWorkspaceFile(rootCwd: string, requested: string): Promise<void> {
  const name = workspaceEntryName(requested);
  if (name === undefined) throw pathError(400, `Not a regular file: ${requested}`);
  const { target } = await resolveWorkspaceEntry(
    rootCwd,
    requested,
    name,
    "regular file",
    "Symbolic links cannot be deleted",
  );

  await unlink(target).catch((error: unknown) => {
    // lstat の直後に bash などが消した場合は目的を達しているため成功にする
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw pathError(400, `Cannot delete the file: ${messageFor(error)}`);
  });
}

export async function removeWorkspaceDirectory(
  rootCwd: string,
  requested: string,
  recursive: boolean,
  options: ResolveWorkspaceEntryOptions = {},
): Promise<void> {
  const name = workspaceEntryName(requested);
  if (name === undefined) throw pathError(400, `Not a directory: ${requested}`);
  const { target } = await resolveWorkspaceEntry(
    rootCwd,
    requested,
    name,
    "directory",
    "Symbolic links cannot be deleted",
    options,
  );

  if (recursive) {
    // fs.rm は配下の symlink を辿らない (リンク先は削除しない)。
    await rm(target, { recursive: true }).catch((error: unknown) => {
      // lstat の直後に bash などが消した場合は目的を達しているため成功にする
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw pathError(400, `Cannot delete the directory: ${messageFor(error)}`);
    });
    return;
  }

  await rmdir(target).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    // 非空ディレクトリは recursive の明示が無い限り消さない (部分削除も起こさない)
    if (code === "ENOTEMPTY" || code === "EEXIST") throw pathError(400, `Directory is not empty: ${target}`);
    throw pathError(400, `Cannot delete the directory: ${messageFor(error)}`);
  });
}

export async function renameWorkspaceEntry(
  rootCwd: string,
  requested: string,
  name: string,
): Promise<SandboxRenameResult> {
  const currentName = workspaceEntryName(requested);
  if (currentName === undefined) throw pathError(400, `Not a file or directory: ${requested}`);
  const { parent, target } = await resolveWorkspaceEntry(
    rootCwd,
    requested,
    currentName,
    "file or directory",
    "Symbolic links cannot be renamed",
  );

  // 名前は 1 セグメントだけなので、親の実パスへ連結すれば root 内に収まる
  const nextPath = join(parent.target, name);
  // 大文字小文字だけの変更は許すが、symlink は実体が同じでも別のエントリなので上書きしない。
  const existing = await lstat(nextPath).catch(() => undefined);
  if (existing && (existing.isSymbolicLink() || (await realpathNative(nextPath).catch(() => undefined)) !== target)) {
    throw pathError(409, `Already exists: ${nextPath}`);
  }

  await rename(target, nextPath).catch((error: unknown) => {
    // lstat の直後に他の実行が消した場合は動かす対象が無い
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw pathError(404, `Path not found: ${target}`);
    throw pathError(400, `Cannot rename: ${messageFor(error)}`);
  });
  return { path: relativeToRoot(parent.root, nextPath), name };
}

export async function moveWorkspaceEntry(rootCwd: string, from: string, to: string): Promise<SandboxMoveResult> {
  const currentName = workspaceEntryName(from);
  if (currentName === undefined) throw pathError(400, `Not a file or directory: ${from}`);

  // 移動元を先に解決すると、名前の誤り (400) が移動元の不存在 (404) に隠れる。
  const nextName = workspaceEntryName(to);
  if (nextName === undefined || !isValidEntryName(nextName)) throw pathError(400, `Invalid name: ${to}`);

  const { target } = await resolveWorkspaceEntry(
    rootCwd,
    from,
    currentName,
    "file or directory",
    "Symbolic links cannot be moved",
  );

  // 移動先の親は root 内の実在ディレクトリ。無ければ呼び出し側が POST /v1/dirs で作ってから呼ぶ
  const nextParent = await resolveWorkspaceDirectory(rootCwd, dirname(to));
  const nextPath = join(nextParent.target, nextName);

  // 既存があっても実体が同じなら通す (リネームと同じ規則)。symlink は実体が同じでも上書きしない
  const existing = await lstat(nextPath).catch(() => undefined);
  if (existing && (existing.isSymbolicLink() || (await realpathNative(nextPath).catch(() => undefined)) !== target)) {
    throw pathError(409, `Already exists: ${nextPath}`);
  }

  await rename(target, nextPath).catch((error: unknown) => {
    // lstat の直後に他の実行が消した場合は動かす対象が無い
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw pathError(404, `Path not found: ${target}`);
    throw pathError(400, `Cannot move: ${messageFor(error)}`);
  });
  return { path: relativeToRoot(nextParent.root, nextPath) };
}

/**
 * root 相対のディレクトリを別の親へ複製する。親の symlink は辿らず、一時ディレクトリへ写してから
 * rename する (途中で失敗した部分ディレクトリを残さない)。配下の symlink はリンクのまま複製する。
 */
export async function copyWorkspaceDirectory(rootCwd: string, from: string, to: string): Promise<SandboxCopyDirResult> {
  const fromName = workspaceEntryName(from);
  if (fromName === undefined) throw pathError(400, `Not a directory: ${from}`);
  const source = await resolveWorkspaceEntry(rootCwd, from, fromName, "directory", "Symbolic links cannot be copied", {
    noFollowParents: true,
  });
  const destination = await resolveWorkspaceEntryParent(rootCwd, to, { noFollowParents: true });
  if (source.target === destination.target || isInsideRoot(source.target, destination.target, sep)) {
    throw pathError(400, `Cannot copy a directory into itself: ${to}`);
  }
  const existing = await lstat(destination.target).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw pathError(400, `Cannot copy the directory: ${messageFor(error)}`);
  });
  if (existing) throw pathError(409, `Already exists: ${destination.target}`);

  const temp = join(destination.parent.target, `.copy-${randomUUID()}`);
  try {
    await cp(source.target, temp, {
      recursive: true,
      errorOnExist: true,
      force: false,
      verbatimSymlinks: true,
    }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw pathError(409, `Already exists: ${destination.target}`);
      }
      throw pathError(400, `Cannot copy the directory: ${messageFor(error)}`);
    });
    const raced = await lstat(destination.target).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw pathError(400, `Cannot copy the directory: ${messageFor(error)}`);
    });
    if (raced) throw pathError(409, `Already exists: ${destination.target}`);
    await rename(temp, destination.target).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST" || code === "ENOTEMPTY") throw pathError(409, `Already exists: ${destination.target}`);
      throw pathError(400, `Cannot copy the directory: ${messageFor(error)}`);
    });
  } catch (error) {
    await rm(temp, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return { path: relativeToRoot(destination.root, destination.target) };
}

/**
 * root 相対の要求パスを解決して一覧を返す。root 内外は「`..` の有無」ではなく realpath で解決した実パスで判定するため、
 * root 外にある symlink (`../link-in` など) から root 内へ解決する要求も 200 になる。
 * エラー文言は SDK の ls ツールに寄せる (BFF はサンドボックスの文言をそのままクライアントへ返す)。
 */
export async function listWorkspaceDirectory(rootCwd: string, requested: string): Promise<SandboxFileListing> {
  const { root, target } = await resolveWorkspaceDirectory(rootCwd, requested);

  const dirents = await readdir(target, { withFileTypes: true }).catch((error: unknown) => {
    throw pathError(400, `Cannot read directory: ${messageFor(error)}`);
  });
  // 並び替え (ディレクトリ先 → ファイル) には実体の種別が要るため、先に symlink だけ辿る。
  // その stat は size / mtime に再利用し、下の走査で取る stat は打ち切り分だけに抑える。
  const candidates = await Promise.all(dirents.map((dirent) => classifyEntry(target, dirent)));
  candidates.sort(compareEntries);
  const truncated = candidates.length > SANDBOX_MAX_FILE_ENTRIES;

  const entries: SandboxFileEntry[] = [];
  for (const candidateEntry of candidates.slice(0, SANDBOX_MAX_FILE_ENTRIES)) {
    const entry: SandboxFileEntry = { name: candidateEntry.name, type: candidateEntry.type };
    if (candidateEntry.symlink) entry.symlink = true;
    // symlink は辿った先、それ以外は lstat。壊れた symlink は stat が無いので size / mtime を付けない
    const stats = candidateEntry.symlink
      ? candidateEntry.target
      : await lstat(join(target, candidateEntry.name)).catch(() => undefined);
    if (stats) {
      // size はファイルだけ。ディレクトリの size はファイルの内容量を表さない
      if (candidateEntry.type === "file") entry.size = stats.size;
      entry.mtime = Math.round(stats.mtimeMs);
    }
    entries.push(entry);
  }

  return {
    // 解決後の実ディレクトリを root 相対で返す (root 外の別名から解決した場合も root 内のパスになる)
    path: relativeToRoot(root, target),
    entries,
    truncated,
  };
}

/**
 * symlink は辿った先の種別に寄せる (壊れた symlink は file として出す)。
 * 辿った stat は一覧の mtime に再利用するため捨てずに返す (壊れた symlink は undefined)。
 */
async function classifyEntry(
  dirPath: string,
  dirent: Dirent,
): Promise<{ name: string; type: "file" | "dir"; symlink: boolean; target: Stats | undefined }> {
  const name = dirent.name;
  if (!dirent.isSymbolicLink()) {
    return { name, type: dirent.isDirectory() ? "dir" : "file", symlink: false, target: undefined };
  }
  const followed = await stat(join(dirPath, name)).catch(() => undefined);
  return { name, type: followed?.isDirectory() ? "dir" : "file", symlink: true, target: followed };
}

/** 名前検索の照合。大小と Unicode の正規化 (NFC) だけを揃え、部分一致で見る */
export function matchFileFindName(name: string, query: string): boolean {
  return name.normalize("NFC").toLowerCase().includes(query.normalize("NFC").toLowerCase());
}

export interface FindWorkspaceFilesOptions {
  maxResults?: number;
  maxVisited?: number;
}

/** 名前検索で走査しない名前。一覧には出るが、依存と VCS の巨大なツリーは検索対象から外す */
export const FILE_FIND_SKIPPED_NAMES: readonly string[] = [".git", "node_modules"];

/**
 * root 相対のディレクトリから名前で再帰検索する。中身は読まず、依存と VCS の巨大なツリー、symlink は辿らない。
 * 幅優先で浅い階層から返し、結果件数と走査件数の上限で打ち切る (`truncated: true`)。
 */
export async function findWorkspaceFiles(
  rootCwd: string,
  requested: string,
  query: string,
  options: FindWorkspaceFilesOptions = {},
): Promise<SandboxFileFindResult> {
  const normalizedQuery = query.trim().normalize("NFC");
  if (normalizedQuery === "") throw pathError(400, "Search query is required");
  if (normalizedQuery.length > SANDBOX_MAX_FIND_QUERY_LENGTH) {
    throw pathError(400, `Search query is too long (max ${SANDBOX_MAX_FIND_QUERY_LENGTH} characters)`);
  }
  const { root, target } = await resolveWorkspaceDirectory(rootCwd, requested);
  const maxResults = options.maxResults ?? SANDBOX_MAX_FIND_RESULTS;
  const maxVisited = options.maxVisited ?? SANDBOX_MAX_FIND_VISITED;
  const matches: SandboxFileFindMatch[] = [];
  const queue: Array<{ dir: string; rel: string }> = [{ dir: target, rel: "" }];
  let visited = 0;
  let truncated = false;
  walk: for (let index = 0; index < queue.length; index += 1) {
    const { dir, rel } = queue[index];
    let dirents: Dirent[];
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      // 起点は一覧と同じく失敗にするが、読めないサブディレクトリは検索全体を止めない
      if (index === 0) throw pathError(400, `Cannot read directory: ${messageFor(error)}`);
      continue;
    }
    dirents.sort((a, b) => compareEntryNames(a.name, b.name));
    for (const dirent of dirents) {
      if (visited >= maxVisited) {
        truncated = true;
        break walk;
      }
      visited += 1;
      if (FILE_FIND_SKIPPED_NAMES.includes(dirent.name)) continue;
      const entryPath = rel === "" ? dirent.name : `${rel}/${dirent.name}`;
      if (matchFileFindName(dirent.name, normalizedQuery)) {
        if (matches.length >= maxResults) {
          truncated = true;
          break walk;
        }
        matches.push(await findMatchEntry(dir, dirent, entryPath));
      }
      if (dirent.isDirectory()) queue.push({ dir: join(dir, dirent.name), rel: entryPath });
    }
  }
  return { path: relativeToRoot(root, target), matches, truncated };
}

/** 一致した 1 件。symlink は一覧と同じく辿った先の種別に寄せ、壊れていれば file として出す */
async function findMatchEntry(dir: string, dirent: Dirent, path: string): Promise<SandboxFileFindMatch> {
  if (!dirent.isSymbolicLink()) {
    return { path, name: dirent.name, type: dirent.isDirectory() ? "dir" : "file" };
  }
  const followed = await stat(join(dir, dirent.name)).catch(() => undefined);
  return { path, name: dirent.name, type: followed?.isDirectory() ? "dir" : "file", symlink: true };
}

/** ディレクトリ先 → ファイル、各グループ内は大文字小文字を無視した昇順 (同順はコード順で安定させる)。 */
function compareEntries(a: { name: string; type: "file" | "dir" }, b: { name: string; type: "file" | "dir" }): number {
  if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
  return compareEntryNames(a.name, b.name);
}

/** 名前の昇順。大文字小文字は無視し、同順はコード順で安定させる */
function compareEntryNames(a: string, b: string): number {
  const ignoringCase = a.toLowerCase().localeCompare(b.toLowerCase());
  if (ignoringCase !== 0) return ignoringCase;
  return a < b ? -1 : a > b ? 1 : 0;
}

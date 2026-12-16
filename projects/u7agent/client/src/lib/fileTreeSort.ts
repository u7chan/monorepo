/**
 * ファイルツリーの並び順の規則と保存。名前順はサーバーの一覧順をそのまま使い、
 * 日付順だけ表示時にディレクトリ先・更新日時の新しい順へ並べ替える。
 */
import type { FileEntry } from "../types";
import { createDeviceSettingsStore, type DeviceSettingsStorage, type DeviceSettingsStore } from "./deviceSettingsStore";

export const FILE_TREE_SORT_ITEMS = [
  { value: "name", label: "名前順" },
  { value: "date", label: "日付順" },
] as const;

export type FileTreeSort = (typeof FILE_TREE_SORT_ITEMS)[number]["value"];

export const DEFAULT_FILE_TREE_SORT: FileTreeSort = "name";
export const FILE_TREE_SORT_KEY = "u7agent-file-tree-sort";

export function isFileTreeSort(value: unknown): value is FileTreeSort {
  return value === "name" || value === "date";
}

export function parseFileTreeSort(raw: string | null): FileTreeSort {
  return isFileTreeSort(raw) ? raw : DEFAULT_FILE_TREE_SORT;
}

/**
 * 表示用に並べ替える。名前順はサーバーの並び (ディレクトリ先 → 名前) をそのまま返し、
 * 日付順はディレクトリ先を保って更新日時の新しい順にする (同時刻は元の並び、mtime なしは末尾)。
 */
export function sortFileTreeEntries(entries: readonly FileEntry[], sort: FileTreeSort): readonly FileEntry[] {
  if (sort === "name") return entries;
  return [...entries].sort((a, b) => {
    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
    if (a.mtime === b.mtime) return 0;
    if (a.mtime === undefined) return 1;
    if (b.mtime === undefined) return -1;
    return b.mtime - a.mtime;
  });
}

export function createFileTreeSortStore(storage?: DeviceSettingsStorage | null): DeviceSettingsStore<FileTreeSort> {
  return createDeviceSettingsStore<FileTreeSort>(storage, {
    key: FILE_TREE_SORT_KEY,
    parse: parseFileTreeSort,
    serialize: (sort) => sort,
    fallback: () => DEFAULT_FILE_TREE_SORT,
  });
}

/** アプリが使う既定の store */
export const fileTreeSortStore = createFileTreeSortStore();

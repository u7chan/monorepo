/**
 * チャット本文の参照が引く、作業フォルダ直下の一覧。判定は「実在の候補」までで、確定はクリック時の
 * 実在確認とダウンロードの check が持つ (docs/file-tree.md#作業フォルダ直下の一覧)。
 */
import type { FileListing } from "../types";
import { isArchiveExcludedName } from "./archive";

/** 参照 1 つが購読する値。一覧に無い名前と、一意に決まらない名前は null */
export type WorkFileMatch = {
  /** 一覧の実名。リンクの開き先とダウンロード先は字面ではなくこの名前にそろえる */
  readonly name: string;
  /** ダウンロードのアイコンを出せるか (symlink と除外名は出さない) */
  readonly download: boolean;
};

export type WorkFolderIndexDeps = {
  /** cwd 直下の一覧 */
  list: (cwd: string) => Promise<FileListing>;
  /** 会話の切替で進む世代。切替をまたいだ応答を捨てる */
  selectionSeq: () => number;
};

export type WorkFolderIndex = {
  subscribe: (listener: () => void) => () => void;
  /** cwd 直下の名前に対する候補。結果が変わらない限り同じ参照を返す */
  match: (name: string) => WorkFileMatch | null;
  /** 取得の契機で呼ぶ。cwd が空なら一覧を持たない */
  refresh: (cwd: string) => void;
  setExcludeNames: (names: readonly string[]) => void;
};

type Built = {
  exact: Map<string, WorkFileMatch>;
  normalized: Map<string, WorkFileMatch[]>;
  directories: Set<string>;
  truncated: boolean;
};

const EMPTY: Built = { exact: new Map(), normalized: new Map(), directories: new Set(), truncated: false };

function build(listing: FileListing | null, excludeNames: readonly string[], previous: Built): Built {
  if (listing === null) return EMPTY;
  const exact = new Map<string, WorkFileMatch>();
  const normalized = new Map<string, WorkFileMatch[]>();
  const directories = new Set<string>();
  for (const entry of listing.entries) {
    if (entry.type === "dir") {
      directories.add(entry.name);
      continue;
    }
    const download = entry.symlink !== true && !isArchiveExcludedName(entry.name, excludeNames);
    const before = previous.exact.get(entry.name);
    // 内容が同じ候補は同じ参照を使い回す。変わっていない葉を再描画させない
    const match = before?.download === download ? before : { name: entry.name, download };
    exact.set(entry.name, match);
    const key = entry.name.normalize("NFC");
    normalized.set(key, [...(normalized.get(key) ?? []), match]);
  }
  return { exact, normalized, directories, truncated: listing.truncated };
}

function sameBuilt(a: Built, b: Built): boolean {
  if (a === b) return true;
  if (a.truncated !== b.truncated || a.exact.size !== b.exact.size || a.directories.size !== b.directories.size) {
    return false;
  }
  for (const [name, match] of b.exact) if (a.exact.get(name) !== match) return false;
  for (const name of b.directories) if (!a.directories.has(name)) return false;
  return true;
}

export function createWorkFolderIndex(deps: WorkFolderIndexDeps): WorkFolderIndex {
  let cwd = "";
  let listing: FileListing | null = null;
  let excludeNames: readonly string[] = [];
  let built = EMPTY;
  let requestSeq = 0;
  const listeners = new Set<() => void>();

  const rebuild = () => {
    const next = build(listing, excludeNames, built);
    if (sameBuilt(built, next)) return;
    built = next;
    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    match(name) {
      const exact = built.exact.get(name);
      if (exact !== undefined) return exact;
      // 打ち切りでは完全一致のファイルが載っていないことがあり、別表記のファイルへ付け替えてしまう
      if (built.truncated || built.directories.has(name)) return null;
      const candidates = built.normalized.get(name.normalize("NFC"));
      return candidates?.length === 1 ? (candidates[0] ?? null) : null;
    },
    refresh(nextCwd) {
      const request = (requestSeq += 1);
      if (nextCwd !== cwd) {
        cwd = nextCwd;
        listing = null;
        rebuild();
      }
      if (nextCwd === "") return;
      const selection = deps.selectionSeq();
      deps.list(nextCwd).then(
        (value) => {
          if (request !== requestSeq || selection !== deps.selectionSeq()) return;
          listing = value;
          rebuild();
        },
        // 失敗で一覧を空にすると、直前まで開けていた参照がリンクでなくなる
        () => undefined,
      );
    },
    setExcludeNames(names) {
      if (names.length === excludeNames.length && names.every((name, index) => name === excludeNames[index])) return;
      excludeNames = names;
      rebuild();
    },
  };
}

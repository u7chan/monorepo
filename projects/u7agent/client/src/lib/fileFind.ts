import type { FileFind, FileFindMatch } from "../types";

export const FILE_FIND_DEBOUNCE_MS = 250;

/** ファイル名検索の表示状態。query は前後の空白を除いた照合語で、古い応答を当てない判定に使う */
export type FileFindState =
  | { status: "idle" }
  | { status: "loading"; query: string }
  | { status: "ready"; query: string; matches: FileFindMatch[]; truncated: boolean }
  | { status: "error"; query: string; message: string };

export const IDLE_FILE_FIND_STATE: FileFindState = { status: "idle" };

/** 入力欄の値を照合語にする。空白だけは未検索として扱う */
export function normalizeFileFindQuery(value: string): string {
  return value.trim();
}

export function beginFileFind(query: string): FileFindState {
  return { status: "loading", query };
}

/** loading 中の同じ照合語の結果だけを採る。照合語が変わった後に届いた応答は捨てる */
export function applyFileFindResult(state: FileFindState, query: string, result: FileFind): FileFindState {
  if (state.status !== "loading" || state.query !== query) return state;
  return { status: "ready", query, matches: result.matches, truncated: result.truncated };
}

export function applyFileFindError(state: FileFindState, query: string, message: string): FileFindState {
  if (state.status !== "loading" || state.query !== query) return state;
  return { status: "error", query, message };
}

/** 結果の行に出す親ディレクトリ。root 直下は空文字 (パスを足さない) */
export function fileFindParentLabel(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

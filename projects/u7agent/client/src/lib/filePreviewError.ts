import { isCommonSkillPath } from "./fileRef";

const MISSING_FILE_HINT = "共通スキル配下のファイルは 設定 → スキル から開けます。";

/**
 * プレビューの失敗に添える補助文。共通スキルへ誘導する案内は、失敗したファイルが共通スキル配下の
 * ときだけ出す (作業フォルダ側にその面に合わない案内を出さない)。path は root 相対の fetchPath。
 */
export function filePreviewErrorHint(error: string, path: string): string | undefined {
  if (!error.startsWith("Path not found:")) return undefined;
  return isCommonSkillPath(path) ? MISSING_FILE_HINT : undefined;
}

export type PreviewFailureKind = "unavailable" | "error";

/**
 * 400 は「プレビューできない」として中立に出す。内容の非対応 (2 MiB 超・UTF-8 不正・制御文字) のほかに
 * 通常ファイルでないなども 400 になるが、文言ではなく status で分類する (サーバーの文言は変わりうる)。
 */
export function previewFailureKind(status: number | undefined): PreviewFailureKind {
  return status === 400 ? "unavailable" : "error";
}

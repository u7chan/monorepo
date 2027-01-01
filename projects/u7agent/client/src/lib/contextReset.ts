// 表示仕様は docs/compaction.md を正とする (locale に依存させない)
import type { HistoryContextState } from "../types";
import type { ConfirmRequest } from "./confirmDialog";

/** 境界の区切りに出す 1 行。色だけに頼らず、上の会話がモデルへ渡らないことを言葉で示す */
export const CONTEXT_RESET_LABEL = "ここから新しいコンテキスト（上の会話はモデルに渡りません）";

/**
 * 文脈のリセットの確認。履歴は消えないが、圧縮した要約も渡さなくなることと、元に戻せないことを実行の前に伝える。
 * 作業フォルダのファイルと添付は残る (会話は忘れるがファイルは読める、という前提を誤解させない)。
 */
export function resetContextConfirmRequest(): ConfirmRequest {
  return {
    kind: "confirm",
    title: "コンテキストをクリア",
    body: [
      "これまでの会話は画面に残りますが、以降はモデルに渡りません。圧縮した要約も渡さなくなります。",
      "要約は作らないため、モデルの利用は発生しません。元に戻す操作はありません。",
      "作業フォルダのファイルと添付はそのまま残ります。",
      "エージェントの設定（プロンプト・ツール・スキル）は最新の内容になります。モデルと Effort は変わりません。",
      "クリア後の入力欄で、別のエージェントを選び直せます。",
    ],
    confirmLabel: "クリアする",
  };
}

/** 発言の状態タグ。要約済みと除外のほかに、リセットで文脈外になった発言を区別する */
export function contextTagOf(context: HistoryContextState | undefined): string | undefined {
  if (context === "summarized") return "要約済み";
  if (context === "excluded") return "除外";
  if (context === "reset") return "コンテキスト外";
  return undefined;
}

export function contextTagTitle(context: HistoryContextState | undefined): string {
  if (context === "summarized") return "要約に置き換わり、現在のコンテキストには含まれていません";
  if (context === "reset")
    return "コンテキストのクリアより前の発言で、現在のコンテキストには含まれていません（要約も残りません）";
  return "再試行や上限超過の回復でコンテキストから外れました";
}

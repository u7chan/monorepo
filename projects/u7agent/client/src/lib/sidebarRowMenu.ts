/**
 * 左サイドバーの行の ⋯ メニューの出し分けと確認文言。client に DOM テスト基盤が無いため、項目とラベルは
 * この純関数で固定する。折りたたみとベルは行に残し、診断は設定 → ランタイムのタブが上位集合なので出さない。
 */
import type { ConfirmRequest, PromptRequest } from "./confirmDialog";
import type { RowMenuAction } from "./rowMenu";
import { sessionTitleStatusOf } from "./sessionTitleStatus";
import type { SessionTitleSummary } from "../types";

/** セッション行の ⋯ の種別 (通知のベルとピンは状態の印として行にも残す) */
export type SessionRowKind =
  | "pin"
  | "rename"
  | "title-summary"
  | "analytics"
  | "handoff"
  | "fork"
  | "export"
  | "clear-history"
  | "delete";

/** セッション行の ⋯ の出し分けに使う状態。省略は「ピン無し / 引き継ぎ不可」 */
export type SessionRowMenuOptions = {
  pinned?: boolean;
  /** 操作の受け取りがあるか (未指定 = 項目を出さない) */
  canHandoff?: boolean;
  /** 引き継ぎを止める理由。空なら実行できる (項目ごと隠さず、理由を説明行へ出す) */
  handoffBlockedReason?: string;
  /** 分岐の受け取りがあるか (未指定 = 項目を出さない) */
  canFork?: boolean;
  /** 分岐を止める理由。空なら実行できる (引き継ぎと同じ条件) */
  forkBlockedReason?: string;
  /** エクスポートの受け取りがあるか (未指定 = 項目を出さない) */
  canExport?: boolean;
  /** エクスポートを止める理由。空なら実行できる (引き継ぎと同じ扱い) */
  exportBlockedReason?: string;
  /** 履歴のクリアの受け取りがあるか (未指定 = 項目を出さない) */
  canClearHistory?: boolean;
  /** 履歴のクリアを止める理由。空なら実行できる (引き継ぎと同じ扱い) */
  clearHistoryBlockedReason?: string;
  /** AI要約の状態。状態を出せる呼び出し側だけ項目を出す (旧呼び出しは出さない) */
  titleSummary?: SessionTitleSummary;
  /** AI要約のダイアログを開けるか。false の呼び出し側は項目を出さない */
  canTitleSummary?: boolean;
  /** 分析の受け取りがあるか (未指定 = 項目を出さない)。見るだけなので実行中でも止めない */
  canAnalytics?: boolean;
};

/**
 * ピンの切替を先頭に置き、リネームは削除の手前に残す。引き継ぎは受取りがある行に出し、
 * 実行中・圧縮中・片付け中は無効にして理由を説明行へ出す (項目ごと隠さない)。
 */
export function sessionRowActions(options: SessionRowMenuOptions = {}): RowMenuAction<SessionRowKind>[] {
  const {
    pinned = false,
    canHandoff = false,
    handoffBlockedReason = "",
    canFork = false,
    forkBlockedReason = "",
    canExport = false,
    exportBlockedReason = "",
    canClearHistory = false,
    clearHistoryBlockedReason = "",
    titleSummary,
    canTitleSummary = false,
    canAnalytics = false,
  } = options;
  const titleStatus = sessionTitleStatusOf(titleSummary);
  const titleSummaryAction: RowMenuAction<SessionRowKind>[] = canTitleSummary
    ? [
        {
          kind: "title-summary",
          label: "AI要約",
          status: { text: titleStatus.text, tone: titleStatus.tone },
          descriptionKind: "note",
        },
      ]
    : [];
  const analytics: RowMenuAction<SessionRowKind>[] = canAnalytics
    ? [
        {
          kind: "analytics",
          label: "会話を分析",
          description: "ターンごとの時間とトークンの推移を見ます",
          descriptionKind: "note",
        },
      ]
    : [];
  const handoff: RowMenuAction<SessionRowKind>[] = canHandoff
    ? [
        {
          kind: "handoff",
          label: "会話を引き継ぐ",
          description: handoffBlockedReason || "エージェント / スペースを変えて続けます。履歴は破棄されます",
          descriptionKind: "disclosure",
          disabled: handoffBlockedReason !== "",
        },
      ]
    : [];
  const fork: RowMenuAction<SessionRowKind>[] = canFork
    ? [
        {
          kind: "fork",
          label: "会話を分岐",
          description: forkBlockedReason || "ここまでの流れとファイルを複製した別の会話を作ります。元の会話は残ります",
          descriptionKind: "disclosure",
          disabled: forkBlockedReason !== "",
        },
      ]
    : [];
  const exportAction: RowMenuAction<SessionRowKind>[] = canExport
    ? [
        {
          kind: "export",
          label: "会話をエクスポート",
          description: exportBlockedReason || "会話と作業フォルダ・添付を ZIP で書き出します。元の会話は変わりません",
          descriptionKind: "disclosure",
          disabled: exportBlockedReason !== "",
        },
      ]
    : [];
  const clearHistory: RowMenuAction<SessionRowKind>[] = canClearHistory
    ? [
        {
          kind: "clear-history",
          label: "会話履歴をクリア",
          description:
            clearHistoryBlockedReason ||
            "同じ URL のまま、メッセージと未送信を消して空の履歴から再開します。元に戻せません",
          descriptionKind: "disclosure",
          disabled: clearHistoryBlockedReason !== "",
        },
      ]
    : [];
  return [
    { kind: "pin", label: pinned ? "ピン留めを解除" : "ピン留め" },
    { kind: "rename", label: "名前を変更" },
    ...titleSummaryAction,
    ...analytics,
    ...handoff,
    ...fork,
    ...exportAction,
    ...clearHistory,
    { kind: "delete", label: "セッションを削除", danger: true },
  ];
}

/** セッション削除の確認で、作業フォルダと添付も消す選択肢の id */
export const SESSION_DELETE_FILES_OPTION = "delete-files";

/**
 * セッション削除の確認。履歴・作業フォルダ・添付の扱いと実行中の停止を伝え、対象のタイトルは
 * clamp した独立した行へ出す。削除できる会話だけ作業フォルダと添付の選択肢を添える。
 */
export function sessionDeleteConfirmRequest(title: string, options: { canDeleteFiles?: boolean } = {}): ConfirmRequest {
  const canDeleteFiles = options.canDeleteFiles === true;
  return {
    kind: "confirm",
    title: "セッションを削除",
    ...(title ? { subject: { label: "削除するセッション", value: title } } : {}),
    body: [
      canDeleteFiles
        ? "履歴を削除します。実行中の処理は停止されます。"
        : "履歴を削除します。作業フォルダのファイルと添付は残ります。実行中の処理は停止されます。",
    ],
    ...(canDeleteFiles
      ? {
          checkboxes: [
            {
              id: SESSION_DELETE_FILES_OPTION,
              label: "作業フォルダと添付も削除する",
              description: "チェックしなければ残ります。元に戻せません",
            },
          ],
        }
      : {}),
    confirmLabel: "削除する",
    danger: true,
  };
}

/**
 * リネームの入力。初期値 (現在のタイトル) は入力欄へ入れ、空・未変更は取り消しと同じで何もしない
 * (空にすると自動タイトルへは戻らないため、`renameInputValue` が弾く)。
 */
export function sessionRenameRequest(currentTitle: string): PromptRequest {
  return {
    kind: "prompt",
    title: "名前を変更",
    body: ["セッションの新しい名前を入力してください。"],
    label: "新しい名前",
    defaultValue: currentTitle,
    confirmLabel: "名前を変更",
  };
}

/**
 * 設定 → バックアップ → 会話 と、会話行の「会話をエクスポート」の文言と表示判定。
 * サーバーは件数・容量・固定文言だけを返すため、見出しと注意書きはここへ集める (docs/conversations-data.md)。
 */
import type { ConversationExportOptions, ConversationExportScope } from "../api/conversations";
import { formatBytes } from "./attachments";
import { apiFailureStatus, messageFor } from "./errors";
import { sessionBusy } from "./sessionBusy";
import type {
  ConversationExportCheck,
  ConversationExportFolder,
  ConversationResetBody,
  ConversationResetCheck,
  ConversationResetResult,
  SessionSummary,
} from "../types";

export const CONVERSATION_EXPORT_HEADING = "会話をエクスポート";
export const CONVERSATION_RESET_HEADING = "会話をすべて削除";
export const CONVERSATION_RESET_DIALOG_TITLE = "会話をすべて削除";
export const CONVERSATION_RESET_CHECK_LABEL = "エクスポート済み、または失ってもよい";
export const CONVERSATION_RESET_APPLY_LABEL = "すべて削除する";
export const CONVERSATION_RESET_RETRY_LABEL = "残りを削除する";
export const CONVERSATION_RESET_APPLYING_LABEL = "削除しています…";
export const CONVERSATION_EXPORT_STARTED_NOTE = "会話のエクスポートを開始しました。";
export const SESSION_EXPORT_DIALOG_TITLE = "会話をエクスポート";

export const CONVERSATION_EXPORT_SUMMARY =
  "会話を Markdown に書き出し、作業フォルダ・添付と一緒に 1 つの ZIP にまとめます。持ち出し専用で、この ZIP から会話を復元することはできません。";

/** 値のマスクは登録済みの値の一致だけで行う。マスクされない範囲を先に明示する (docs/conversations-data.md) */
export const CONVERSATION_PLAINTEXT_NOTE =
  "ZIP は暗号化されない平文です。会話本文は登録済みのシークレット値をマスクしますが、作業フォルダ・プロジェクトの実ファイル (.env など)・添付ファイルはそのまま含まれます。OAuth トークン、削除済みの古いキー、8 文字未満の値はマスクされません。";

export const CONVERSATION_RESET_SUMMARY =
  "会話・作業フォルダ・添付・会話に紐づくプロジェクト登録と環境変数を削除します。元に戻せません。";

export const CONVERSATION_RESET_KEPT_NOTE =
  "エージェント・定型プロンプト・スキル・設定・API キー・コンテンツ生成の試行は残ります。プロジェクトは登録だけを解除し、実フォルダは消しません。";

export const CONVERSATION_SHARED_CONTENT_NOTE =
  "公開中の共有コンテンツは削除も停止もしません。URL は残り、元の会話が無いため更新はできなくなります。";

export const CONVERSATION_DEBUG_SERVER_NOTE =
  "稼働中のデバッグ用サービスは止めません。不要なものは削除の前後に手動で停止してください。";

/** サーバーの既定 (添付・作業フォルダは含め、プロジェクトの実フォルダは含めない) と同じ値を画面の初期値にする */
export const DEFAULT_CONVERSATION_EXPORT_OPTIONS: ConversationExportOptions = {
  attachments: true,
  workspaces: true,
  projects: false,
};

export const CONVERSATION_EXPORT_OPTION_LABELS: {
  key: keyof ConversationExportOptions;
  label: string;
  hint: string;
}[] = [
  { key: "attachments", label: "添付ファイル", hint: "会話に添付したファイル" },
  { key: "workspaces", label: "作業フォルダ", hint: "エージェントが作ったファイル" },
  {
    key: "projects",
    label: "過去のプロジェクトのフォルダ",
    hint: "プロジェクトとして登録していたフォルダの実ファイル。大きくなりがちです",
  },
];

/** UI の範囲の選択。スペースは選択中のものに解決する (別スペースを選ぶ入口は持たない) */
export type ConversationDataScopeChoice = "all" | "space";

export function exportScopeOf(choice: ConversationDataScopeChoice, spaceId: string): ConversationExportScope {
  return choice === "all" ? { kind: "all" } : { kind: "space", spaceId };
}

export const CONVERSATION_EXPORT_PROJECTS_UNAVAILABLE_HINT =
  "追加スペースでは選べません (プロジェクトは既定スペースにだけ属します)";

/** サーバーは、追加スペース 1 つだけの書き出しにプロジェクトを含める要求を 400 で断る */
export function canIncludeProjects(choice: ConversationDataScopeChoice, spaceId: string): boolean {
  return choice === "all" || spaceId === "default";
}

/** 選べない項目が前の選択のまま残っていても、送る値と画面の表示からは外す */
export function effectiveExportOptions(
  options: ConversationExportOptions,
  choice: ConversationDataScopeChoice,
  spaceId: string,
): ConversationExportOptions {
  return canIncludeProjects(choice, spaceId) ? options : { ...options, projects: false };
}

export function resetBodyOf(
  choice: ConversationDataScopeChoice,
  spaceId: string,
  deleteSpaces: boolean,
): ConversationResetBody {
  return choice === "all" ? { scope: "all", deleteSpaces } : { scope: "space", spaceId, deleteSpaces };
}

/** 追加スペースの行を消す選択肢を出せるか。既定スペースは行ごと消せない */
export function canDeleteSpaces(choice: ConversationDataScopeChoice, spaceId: string, extraSpaces: number): boolean {
  return choice === "all" ? extraSpaces > 0 : spaceId !== "default";
}

export function exportCheckHeadline(check: ConversationExportCheck): string {
  return `${check.conversations} 件の会話 / ${formatBytes(check.bytes)} / ${check.entries} ファイル`;
}

export function exportCheckLimitNote(check: ConversationExportCheck): string {
  return `上限は ${formatBytes(check.limits.bytes)} / ${check.limits.entries.toLocaleString("ja-JP")} ファイルです。`;
}

/** 大きいフォルダから最大 3 件。上限を超えたとき、何を外せば収まるかを示す */
export function largestFolders(folders: readonly ConversationExportFolder[]): ConversationExportFolder[] {
  return [...folders].sort((a, b) => b.bytes - a.bytes).slice(0, 3);
}

const FOLDER_KIND_LABELS: Record<ConversationExportFolder["kind"], string> = {
  workspace: "作業フォルダ",
  uploads: "添付",
  project: "プロジェクト",
};

export function folderLine(folder: ConversationExportFolder): string {
  return `${folder.label} (${FOLDER_KIND_LABELS[folder.kind]}) ${formatBytes(folder.bytes)}`;
}

/** 413 / 409 / 503 の本文。サーバーの日本語をそのまま使い、413 だけ大きいフォルダを添える */
export function exportFailureNote(error: unknown): string {
  const message = messageFor(error);
  const folders = error instanceof Error ? (error as { folders?: unknown }).folders : undefined;
  if (apiFailureStatus(error) !== 413 || !Array.isArray(folders) || folders.length === 0) return message;
  return `${message} 大きいフォルダ: ${largestFolders(folders as ConversationExportFolder[])
    .map(folderLine)
    .join(" / ")}`;
}

export type ConversationResetRow = { label: string; value: string };

export function resetCheckRows(check: ConversationResetCheck): ConversationResetRow[] {
  const rows: ConversationResetRow[] = [
    { label: "会話", value: `${check.sessions} 件` },
    { label: "プロジェクトの登録", value: `${check.projects} 件` },
    { label: "環境変数・シークレット", value: `${check.variables} 件` },
    { label: "追加スペース", value: `${check.spaces} 件` },
  ];
  return rows.filter((row) => !row.value.startsWith("0 "));
}

export function resetCautions(check: ConversationResetCheck): string[] {
  const cautions: string[] = [];
  if (check.running > 0) cautions.push(`実行中・圧縮中の会話 ${check.running} 件は中断して削除します。`);
  if (check.sharedContents > 0)
    cautions.push(`${check.sharedContents} 件の共有コンテンツ: ${CONVERSATION_SHARED_CONTENT_NOTE}`);
  if (check.debugServers > 0)
    cautions.push(`${check.debugServers} 件のデバッグ用サービス: ${CONVERSATION_DEBUG_SERVER_NOTE}`);
  if (check.orphans) cautions.push("会話に紐づかない作業フォルダ・添付・壊れた会話フォルダも合わせて削除します。");
  return cautions;
}

export function resetResultSummary(result: ConversationResetResult): string {
  const { sessions, projects, variables, spaces } = result.deleted;
  const parts = [`会話 ${sessions} 件`, `プロジェクトの登録 ${projects} 件`, `環境変数・シークレット ${variables} 件`];
  if (spaces > 0) parts.push(`スペース ${spaces} 件`);
  return `${result.complete ? "削除しました" : "一部だけ削除しました"}: ${parts.join(" / ")}`;
}

/** 会話単位のエクスポートを止める理由。実行できるなら空文字 (サーバーの 409 と同じ条件) */
export function sessionExportBlockedReason(
  item: Pick<SessionSummary, "status" | "queueDepth" | "handoffCleanup" | "historyCleanup">,
): string {
  if (item.handoffCleanup === true || item.historyCleanup === true) {
    return "前回の片付けが残っています。会話を開いてから、もう一度お試しください。";
  }
  if (sessionBusy(item.status) || item.queueDepth > 0) {
    return "実行中・キュー待ち・圧縮中は書き出せません。完了を待ってから開き直してください。";
  }
  return "";
}

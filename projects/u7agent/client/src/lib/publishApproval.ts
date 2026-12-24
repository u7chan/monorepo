/**
 * エージェントの公開ツールの承認カードの文言と状態。中身は BFF が計算した事実だけで、ここでは判定し直さない
 * （契約は docs/static-sharing-design.md#エージェントからの公開）。
 */
import type { PublishApproval } from "../types";
import type { ToolCard } from "./chatTypes";
import { formatByteSize } from "./sharedContentPreview";
import { SHARE_CONFIRM_SUMMARY } from "./sharedContents";

export const PUBLISH_PUBLIC_NOTE = SHARE_CONFIRM_SUMMARY;
export const PUBLISH_RELEASE_NOTE =
  "除外はここでは解除できません。公開に含めたいファイルがあるときは「やめる」を選び、共有ダイアログで解除してください。";
export const PUBLISH_CHANGED_NOTE =
  "待っている間に公開するファイルや除外の設定が変わったときは、公開せずに確認をやり直します。";
export const PUBLISH_AGENT_NOTE = "ここはエージェントが書いた説明です。上の内容はアプリが確かめたものです。";
export const PUBLISH_DIALOG_RUNNING_NOTE = "会話の実行が終わると開けます";

export type PublishTone = "neutral" | "ok" | "warn" | "danger";

/** 記録の 1 行。`answers` が空配列なのは、回答の前に止まったとき */
export type PublishRecord = { label: string; tone: PublishTone; detail?: string };

export function publishRecordOf(card: Pick<ToolCard, "answers" | "publish" | "phase">): PublishRecord {
  const approval = card.answers?.find((answer) => answer.index === 0)?.approval;
  const result = card.publish?.result;
  if (approval === undefined) return { label: "回答なしで終了（公開していません）", tone: "neutral" };
  if (!approval) return { label: "公開をやめました", tone: "neutral" };
  switch (result?.status) {
    case "published":
      return { label: "公開しました", tone: "ok" };
    case "failed":
      return { label: "公開できませんでした", tone: "danger", detail: result.message };
    case "unconfirmed":
      return {
        label: "公開の結果を確認できませんでした",
        tone: "warn",
        detail: `新しい内容が公開されている可能性があります。設定 → 共有 で状態を確認し、必要なら停止してください。\n${result.message}`,
      };
    case "changed":
      return { label: "公開していません", tone: "warn", detail: result.message };
    case "detached":
      return {
        label: "完了を待たずに停止しました",
        tone: "warn",
        detail: "公開処理は続いています。結果は 設定 → 共有 で確認できます。",
      };
    case undefined:
      return card.phase === "running"
        ? { label: "公開しています…", tone: "neutral" }
        : { label: "停止しました（公開していません）", tone: "neutral" };
  }
}

/** 記録に添える URL。結果が未確認でも、見えているかを確かめられるように出す */
export function publishRecordUrl({ result }: PublishApproval): string | undefined {
  if (result?.status === "published") return result.url;
  return result?.status === "unconfirmed" ? (result.url ?? undefined) : undefined;
}

/** 「やめる」の後だけ、除外を見直すための共有ダイアログを開ける */
export function canOpenShareDialog(card: Pick<ToolCard, "answers" | "publish">): boolean {
  return card.publish !== undefined && card.answers?.find((answer) => answer.index === 0)?.approval === false;
}

export function publishTargetNote(target: PublishApproval["target"]): { text: string; warn: boolean } {
  if (target.kind === "create") return { text: "新しい URL で公開します", warn: false };
  switch (target.status) {
    case "stopped":
      return { text: "停止中の共有物です。公開すると、同じ URL で再び誰でも見られるようになります", warn: true };
    case "failed":
      return { text: "前回の公開は完了していません。同じ URL に公開し直します", warn: false };
    default:
      return { text: "公開中の共有物を、同じ URL のまま更新します", warn: false };
  }
}

export function publishSizeLabel({ files, bytes }: Pick<PublishApproval, "files" | "bytes">): string {
  return `${files.toLocaleString("en-US")} ファイル・${formatByteSize(bytes)}`;
}

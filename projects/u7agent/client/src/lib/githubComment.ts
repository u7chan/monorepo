/** コメント投稿の承認カードの文言・導出（契約は docs/github-relay.md#コメントの投稿） */
import type { GithubCommentCard, GithubCommentPostState } from "../types";
import type { ToolCard } from "./chatTypes";
import type { PublishTone } from "./publishApproval";

export const COMMENT_PUBLIC_NOTE =
  "「投稿する」を押した時点で、表示した全文が GitHub に公開され、関係者に通知されます。始めた後は取り消せません。";

type ItemState = GithubCommentPostState["items"][number];

export const POST_ENDED = {
  off: "「GitHub 連携」がオフになったため終了",
  expired: "確認の期限が切れて終了",
  stopped: "停止したため終了",
};

/** 記録の 1 行。1 件でも分からないものがあれば、投稿していないとは言わない */
export function commentRecordOf(
  card: Pick<ToolCard, "answers" | "phase">,
  comment: GithubCommentCard,
  state: GithubCommentPostState | undefined = comment.result,
): { label: string; tone: PublishTone } {
  const approval = card.answers?.find((answer) => answer.index === 0)?.approval;
  if (approval === false) return { label: "投稿をやめました（投稿していません）", tone: "neutral" };
  if (approval === undefined && state === undefined) {
    const reason = comment.ended ? POST_ENDED[comment.ended] : "回答なしで終了";
    return { label: `${reason}（投稿していません）`, tone: "neutral" };
  }
  const total = comment.comments.length;
  const count = (status: ItemState["status"]) => state?.items.filter((item) => item.status === status).length ?? 0;
  const posted = count("posted");
  if (state === undefined || !state.finished) {
    return { label: `投稿しています…（${posted} / ${total} 件。取り消せません）`, tone: "neutral" };
  }
  if (posted === total) return { label: `${total} 件を投稿しました`, tone: "ok" };
  const unclear = count("needs_check");
  if (unclear > 0) {
    return { label: `${total} 件のうち ${unclear} 件は、投稿できたかを確かめてください`, tone: "warn" };
  }
  return posted === 0
    ? { label: "投稿できませんでした（投稿していません）", tone: "danger" }
    : { label: `${total} 件のうち ${posted} 件だけを投稿しました`, tone: "warn" };
}

const ITEM: Record<ItemState["status"], { label: string; tone: PublishTone }> = {
  waiting: { label: "順番待ち", tone: "neutral" },
  posting: { label: "投稿中", tone: "neutral" },
  posted: { label: "投稿済み", tone: "ok" },
  not_posted: { label: "投稿していません", tone: "danger" },
  needs_check: { label: "要確認", tone: "warn" },
};

export const commentItemOf = (state: ItemState) => ITEM[state.status];

/** 記録に残る結果が途中のもの。中継へ確かめ直すと進んでいることがある */
export function isUnsettledComments(state: GithubCommentPostState | undefined): boolean {
  return state !== undefined && (!state.finished || state.items.some(({ status }) => status === "needs_check"));
}

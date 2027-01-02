/** Issue の起票と更新の承認カードの文言・導出（契約は docs/github-relay.md#issue-の起票と更新） */
import type { GithubIssueCard, GithubIssuePostState } from "../types";
import type { ToolCard } from "./chatTypes";
import { POST_ENDED } from "./githubComment";
import type { PublishTone } from "./publishApproval";

export const issuePublicNote = (action: string) =>
  `「${action}」を押した時点で、表示した内容が GitHub に公開され、関係者に通知されます。始めた後は取り消せません。`;

export const issueActionOf = ({ issue }: Pick<GithubIssueCard, "issue">) => (issue ? "更新" : "起票");

const STATE_LABEL = {
  open: "開いている",
  completed: "閉じた（完了）",
  not_planned: "閉じた（対応しない）",
  duplicate: "閉じた（重複）",
} as const;

export const issueStateLabel = (state: keyof typeof STATE_LABEL) => STATE_LABEL[state];

/** ラベルの増減。起票では全部が追加になる */
export function labelChanges(before: readonly string[], after: readonly string[]) {
  return {
    kept: after.filter((label) => before.includes(label)),
    added: after.filter((label) => !before.includes(label)),
    removed: before.filter((label) => !after.includes(label)),
  };
}

/** 記録の 1 行。分からないときは、書き込んでいないとは言わない */
export function issueRecordOf(
  card: Pick<ToolCard, "answers">,
  issue: GithubIssueCard,
  state: GithubIssuePostState | undefined = issue.result,
): { label: string; tone: PublishTone } {
  const action = issueActionOf(issue);
  const approval = card.answers?.find((answer) => answer.index === 0)?.approval;
  if (approval === false) return { label: `${action}をやめました（${action}していません）`, tone: "neutral" };
  if (approval === undefined && state === undefined) {
    const reason = issue.ended ? POST_ENDED[issue.ended] : "回答なしで終了";
    return { label: `${reason}（${action}していません）`, tone: "neutral" };
  }
  switch (state?.status) {
    case "posted":
      return state.error
        ? { label: `Issue を${action}しましたが、一部が指定と違います`, tone: "warn" }
        : { label: `Issue を${action}しました`, tone: "ok" };
    case "not_posted":
      return { label: `Issue を${action}できませんでした（${action}していません）`, tone: "danger" };
    case "needs_check":
      return { label: `Issue を${action}できたかを確かめてください`, tone: "warn" };
    default:
      return { label: `Issue を${action}しています…（取り消せません）`, tone: "neutral" };
  }
}

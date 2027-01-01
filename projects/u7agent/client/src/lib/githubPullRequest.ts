/**
 * PR 作成の承認カードと、会話の切替の文言・導出。載せる値は中継が固定したもので、ここでは判定し直さない
 * （契約は docs/github-relay.md#会話からの利用）。
 */
import type { GithubPublicationState, GithubPullRequestCard } from "../types";
import { createRequestGate } from "../hooks/requestGate";
import type { GithubPublishBlocked, GithubPublishRecovery } from "./composerSettings";
import type { ToolCard } from "./chatTypes";
import type { PublishTone } from "./publishApproval";

export const GITHUB_PUBLISH_LABEL = "GitHub への PR 作成";
export const GITHUB_PUBLISH_NOTE =
  "オンにすると、エージェントが PR の作成と、作成した PR へのコミットの追加を提案できます。公開の前に毎回カードを出し、内容の確認と PIN の入力を求めます。通信モードが Auto でも省きません。";
export const GITHUB_PUBLISH_BLOCKED_NOTES: Record<GithubPublishBlocked, string> = {
  agent: "このエージェントでは github_pull_request がオフです。エージェントの編集の「ツール」でオンにすると使えます。",
  session: "この会話は、github_pull_request がオフだったときの設定で動いています。今のエージェントの設定ではオンです。",
  "session-agent":
    "このエージェントでは github_pull_request がオフです。エージェントの編集の「ツール」でオンにすると、コンテキストをクリアした後か、新しい会話で使えます。",
  "agent-missing":
    "この会話では github_pull_request がオフで、エージェントが今の一覧にないため、設定を反映できません。オンのエージェントで新しい会話を始めると使えます。",
};
export const APPLY_LATEST_AGENT_LABEL = "最新の設定を反映";
export const GITHUB_PUBLISH_RECOVERIES: Record<GithubPublishRecovery, { label: string; note: string }> = {
  apply: {
    label: APPLY_LATEST_AGENT_LABEL,
    note: "最新の設定を反映すると、ここでオンにできます。",
  },
  reset: {
    label: "コンテキストをクリア",
    note: "コンテキストをクリアすると最新の設定が反映され、ここでオンにできます。画面の履歴と作業フォルダは残ります。",
  },
};
export const GITHUB_PUBLISH_NO_RECOVERY_NOTE = "オンのエージェントで新しい会話を始めると使えます。";
export const PULL_REQUEST_PUBLIC_NOTE =
  "「PR を作る」を押した時点で、この内容は GitHub に公開され、誰でも読めるようになります。始めた後は取り消せません。";
export const PUSH_PUBLIC_NOTE =
  "「PR に追加」を押した時点で、このコミットは GitHub に公開され、誰でも読めるようになります。始めた後は取り消せません。";
export const PUSH_DIFF_NOTE = "今回追加する 1 コミットの差分だけです。PR 全体の差分ではありません。";
export const PULL_REQUEST_UNCOMMITTED_NOTE =
  "作業フォルダに、このコミットに含まれない変更が残っています（コミットされていないファイルがあります）。";

export function pullRequestBaseNote({ base, defaultBranch }: GithubPullRequestCard): string | undefined {
  return base === defaultBranch ? undefined : `取り込み先は既定のブランチ（${defaultBranch}）ではありません`;
}

export type PullRequestRecord = { label: string; tone: PublishTone; detail?: string };

const ENDED: Record<NonNullable<GithubPullRequestCard["ended"]>, string> = {
  off: "GitHub への公開がオフになったため終了",
  expired: "確認の期限が切れて終了",
  stopped: "停止したため終了",
};

/** 記録の 1 行。`state` は、画面から確かめ直した新しい状態があればそれを使う */
export function pullRequestRecordOf(
  card: Pick<ToolCard, "answers" | "phase">,
  pullRequest: GithubPullRequestCard,
  state: GithubPublicationState | undefined = pullRequest.result,
): PullRequestRecord {
  const approval = card.answers?.find((answer) => answer.index === 0)?.approval;
  if (approval === undefined && state === undefined) {
    const reason = pullRequest.ended ? ENDED[pullRequest.ended] : "回答なしで終了";
    return { label: `${reason}（公開していません）`, tone: "neutral" };
  }
  if (pullRequest.target) return pushRecordOf(approval, state);
  if (approval === false) return { label: "PR の作成をやめました（公開していません）", tone: "neutral" };
  const detail = state?.error ? { detail: state.error } : {};
  const running = card.phase === "running";
  switch (state?.stage) {
    case "completed":
      return { label: "PR を作成しました", tone: "ok" };
    case "failed":
      return { label: "PR を作成できませんでした（公開していません）", tone: "danger", ...detail };
    case "needs_check":
      return { label: "公開の結果を確かめてください", tone: "warn", ...detail };
    case "pushed":
      return running && state.error === null
        ? { label: "PR を作成しています…", tone: "neutral" }
        : { label: "ブランチは公開済みです。PR はまだ確認できていません", tone: "warn", ...detail };
    case "creating_pull_request":
      return { label: "ブランチを公開しました。PR を作成しています…", tone: "neutral" };
    case "pushing":
    case undefined:
      return { label: "ブランチを公開しています…（取り消せません）", tone: "neutral" };
  }
}

function pushRecordOf(approval: boolean | undefined, state: GithubPublicationState | undefined): PullRequestRecord {
  if (approval === false) return { label: "PR への追加をやめました（公開していません）", tone: "neutral" };
  const detail = state?.error ? { detail: state.error } : {};
  switch (state?.stage) {
    case "completed":
      return { label: "PR にコミットを追加しました", tone: "ok" };
    case "failed":
      return { label: "PR にコミットを追加できませんでした（公開していません）", tone: "danger", ...detail };
    case "needs_check":
      return { label: "コミットを追加できたかを確かめてください", tone: "warn", ...detail };
    default:
      return { label: "PR にコミットを追加しています…（取り消せません）", tone: "neutral" };
  }
}

/** 記録に残る結果が途中のもの。中継へ確かめ直すと進んでいることがある */
export function isUnsettledPublication(state: GithubPublicationState | undefined): boolean {
  return state !== undefined && state.stage !== "completed" && state.stage !== "failed";
}

/**
 * カードの状態の取り直し。表示したときの自動取得より後に操作を始めたら、遅れて届いた自動取得の応答は
 * 使わない（作成済みの表示が古い状態へ戻るため）
 */
export function createPublicationUpdates(apply: (state: GithubPublicationState) => void) {
  const begin = createRequestGate();
  const update = async (load: () => Promise<GithubPublicationState>): Promise<void> => {
    const isLatest = begin();
    const state = await load();
    if (isLatest()) apply(state);
  };
  return {
    /** 自動取得。失敗しても、残っている状態のまま見せる */
    refresh: (load: () => Promise<GithubPublicationState>) => update(load).catch(() => {}),
    run: update,
  };
}

export function pullRequestBranchUrl({ repository, branch }: GithubPullRequestCard): string {
  return `https://github.com/${repository}/tree/${branch}`;
}

export type DiffSection = { lines: string[] };

/** 差分をファイルごとに分ける。本文の行は必ず記号か空白で始まるので、見出しと取り違えない */
export function splitDiff(diff: string): DiffSection[] {
  const sections: DiffSection[] = [];
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    if (line.startsWith("diff --git ") || sections.length === 0) sections.push({ lines: [] });
    sections.at(-1)!.lines.push(line);
  }
  return sections;
}

export type DiffLineKind = "added" | "deleted" | "hunk" | "meta" | "context";

/** 見出し部分の `+++` / `---` を、追加・削除の行と区別する */
export function diffLineKinds(lines: readonly string[]): DiffLineKind[] {
  let inBody = false;
  return lines.map((line) => {
    if (line.startsWith("@@")) {
      inBody = true;
      return "hunk";
    }
    if (!inBody) return "meta";
    if (line.startsWith("+")) return "added";
    if (line.startsWith("-")) return "deleted";
    return line.startsWith("\\") ? "meta" : "context";
  });
}

const FILE_STATUS = { added: "追加", modified: "変更", deleted: "削除" } as const;

/** 種類と実行権の変化。どちらも差分の本文には出にくい */
export function fileChangeLabel(file: GithubPullRequestCard["files"][number]): string {
  const notes: string[] = [FILE_STATUS[file.status]];
  const mode = file.status === "deleted" ? file.oldMode : file.newMode;
  if (mode === "120000") notes.push("シンボリックリンク");
  if (file.status !== "deleted" && file.newMode === "100755" && file.oldMode !== "100755") notes.push("実行権あり");
  if (file.status === "modified" && file.oldMode === "100755" && file.newMode === "100644") notes.push("実行権を外す");
  return notes.join("・");
}

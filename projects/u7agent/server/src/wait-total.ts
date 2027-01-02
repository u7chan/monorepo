/**
 * 回答待ちの区間を union で合計する計算の正。client (表示) と server (metrics) の両方が使うため、
 * このファイルは import を持たない (`node:sqlite` などが client bundle に入るのを防ぐ)。
 */
export const ASK_USER_TOOL_NAME = "ask_user";
export const REQUEST_NETWORK_ACCESS_TOOL_NAME = "request_network_access";
export const PUBLISH_STATIC_CONTENT_TOOL_NAME = "publish_static_content";
export const GITHUB_PULL_REQUEST_TOOL_NAME = "github_pull_request";
export const GITHUB_READ_TOOL_NAME = "github_read";
export const GITHUB_COMMENT_TOOL_NAME = "github_comment";
export const GITHUB_REVIEW_TOOL_NAME = "github_review";
export const GITHUB_ISSUE_TOOL_NAME = "github_issue";
/** 会話の「GitHub 連携」の切替が効くツール */
export const GITHUB_TOOL_NAMES: readonly string[] = [
  GITHUB_PULL_REQUEST_TOOL_NAME,
  GITHUB_READ_TOOL_NAME,
  GITHUB_COMMENT_TOOL_NAME,
  GITHUB_REVIEW_TOOL_NAME,
  GITHUB_ISSUE_TOOL_NAME,
];

type ToolInterval = {
  name: string;
  startedAt?: number;
  endedAt?: number;
  waitStartedAt?: number;
  waitEndedAt?: number;
};

/** 回答待ちの区間。途中で待機に入るツールは自分の区間を持ち、質問だけのツールは実行の全体が待機になる */
function waitOf(tool: ToolInterval): { startedAt: number; endedAt?: number } | undefined {
  if (tool.waitStartedAt !== undefined) {
    return { startedAt: tool.waitStartedAt, endedAt: tool.waitEndedAt ?? tool.endedAt };
  }
  // 承認待ちもユーザーの応答待ちなので、同じ「待ち時間」として数える
  if (tool.name !== ASK_USER_TOOL_NAME && tool.name !== REQUEST_NETWORK_ACCESS_TOOL_NAME) return undefined;
  return tool.startedAt === undefined ? undefined : { startedAt: tool.startedAt, endedAt: tool.endedAt };
}

/**
 * 登録 / settle の時刻を使わないのは、片方だけ閉じる経路で値が食い違うため。重なった区間を 1 回だけ
 * 数えるのは、並行した質問で実時間より多く引かないため。
 */
export function askUserWaitTotalMs(tools: Iterable<ToolInterval>, at: number): number {
  const intervals: Array<{ startedAt: number; endedAt: number }> = [];
  for (const tool of tools) {
    const wait = waitOf(tool);
    if (wait === undefined) continue;
    const endedAt = Math.min(wait.endedAt ?? at, at);
    if (endedAt > wait.startedAt) intervals.push({ startedAt: wait.startedAt, endedAt });
  }
  if (intervals.length === 0) return 0;
  intervals.sort((a, b) => a.startedAt - b.startedAt);
  const [first, ...rest] = intervals;
  let total = 0;
  let start = first.startedAt;
  let end = first.endedAt;
  for (const interval of rest) {
    if (interval.startedAt > end) {
      total += end - start;
      start = interval.startedAt;
      end = interval.endedAt;
      continue;
    }
    if (interval.endedAt > end) end = interval.endedAt;
  }
  return total + (end - start);
}

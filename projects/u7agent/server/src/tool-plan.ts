/**
 * セッションへ公開するツール名の計画。エージェント定義の許可リストとアプリ側の実効の積をここ 1 箇所で取り、
 * `tools` の登録名と customTools の有効判定へ同じ結果を渡す。
 */
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { withAskUserTool } from "./ask-user-tool";
import {
  ASK_USER_TOOL_NAME,
  GITHUB_COMMENT_TOOL_NAME,
  GITHUB_READ_TOOL_NAME,
  GITHUB_REVIEW_TOOL_NAME,
  GITHUB_ISSUE_TOOL_NAME,
} from "./wait-total";
import { BGM_TOOL_NAME } from "./bgm-tools";
import { IMAGE_TOOL_NAME, sessionToolNames } from "./image-tools";
import { INVESTIGATE_TOOL_NAME, withInvestigateTool } from "./investigate-tool";
import { GITHUB_PULL_REQUEST_TOOL_NAME, withGithubPullRequestTool } from "./github-pull-request-tool";
import { withGithubCommentTool } from "./github-comment-tool";
import { withGithubReadTool } from "./github-read-tool";
import { withGithubIssueTool } from "./github-issue-tool";
import { withGithubReviewTool } from "./github-review-tool";
import { UPDATE_PLAN_TOOL_NAME, withPlanTool } from "./plan-tool";
import { PUBLISH_STATIC_CONTENT_TOOL_NAME, withPublishStaticContentTool } from "./publish-static-content-tool";
import { REQUEST_NETWORK_ACCESS_TOOL_NAME, withRequestNetworkAccessTool } from "./request-network-access-tool";
import { SERVE_TOOL_NAME, withServeTool } from "./serve-tool";
import { SPEECH_TOOL_NAME } from "./speech-tools";
import { toolCatalog, type ToolAvailability } from "./tool-catalog";
import { WEB_SEARCH_TOOL_NAME, withWebSearchTool } from "./web-search-tool";

const DEFAULT_TOOLS =
  process.platform === "win32"
    ? ["read", "powershell", "edit", "write", "grep", "find", "ls"]
    : ["read", "bash", "edit", "write", "grep", "find", "ls"];

export function configuredTools(): string[] {
  const value = process.env.PI_AGENT_TOOLS?.trim();
  if (!value) return DEFAULT_TOOLS;
  const tools = value
    .split(",")
    .map((tool) => tool.trim())
    .filter(Boolean);
  return tools.length > 0 ? tools : DEFAULT_TOOLS;
}

/** 子 (investigation モード) へ渡してよいツール。読み取り専用で、project のファイルを変えない */
export const INVESTIGATION_TOOLS = ["read", "grep", "find", "ls", "bash"] as const;

/** 子の allowlist。`PI_AGENT_TOOLS` で絞られている運用では子にも入らない (積を取る) */
export function investigationTools(base: readonly string[]): string[] {
  return INVESTIGATION_TOOLS.filter((tool) => base.includes(tool));
}

/** BFF ローカルのアプリのツール。レジストリの並びとは独立で、ここでは公開の判定にだけ使う */
const APP_TOOL_NAMES = [
  WEB_SEARCH_TOOL_NAME,
  IMAGE_TOOL_NAME,
  SPEECH_TOOL_NAME,
  BGM_TOOL_NAME,
  SERVE_TOOL_NAME,
  ASK_USER_TOOL_NAME,
  UPDATE_PLAN_TOOL_NAME,
  PUBLISH_STATIC_CONTENT_TOOL_NAME,
  GITHUB_PULL_REQUEST_TOOL_NAME,
  GITHUB_READ_TOOL_NAME,
  GITHUB_COMMENT_TOOL_NAME,
  GITHUB_REVIEW_TOOL_NAME,
  GITHUB_ISSUE_TOOL_NAME,
  INVESTIGATE_TOOL_NAME,
] as const;

export interface SessionToolPlan {
  /** 許可リストを通した作業ツール (`createRemoteToolDefinitions` へ渡す集合) */
  sandbox: string[];
  /** SDK の `tools` へ渡す登録名 */
  names: string[];
  /** customTools を組むときの enabled。`names` と同じ判定から作る (片方だけに当てると食い違う) */
  enabled: ReadonlySet<string>;
}

/**
 * 公開ツールの実効 (許可リスト `undefined`=全部 ON/`[]`=全部 OFF とアプリ可否の積。`request_network_access` だけは `bash` の有無で決め、子は作業ツールのみ)。
 * `PI_AGENT_TOOLS` の設定ミス検出 (`UnknownRemoteToolError`) を残すため作業ツールはレジストリで引かない。
 */
export function sessionToolPlan(input: {
  base: readonly string[];
  toolNames?: readonly string[] | undefined;
  availability: ToolAvailability;
  investigation: boolean;
}): SessionToolPlan {
  const allowed = (name: string) => input.toolNames === undefined || input.toolNames.includes(name);
  const available = new Set(
    toolCatalog(input.availability)
      .filter((tool) => tool.available)
      .map((tool) => tool.name),
  );
  const open = (name: string) => allowed(name) && available.has(name);
  const enabled = new Set<string>(APP_TOOL_NAMES.filter(open));
  const sandbox = input.base.filter(allowed);
  // 承認を求める手段だけが外れると、443 が閉じたまま開けない会話になる。許可リストではなく bash の有無で決める
  if (input.availability.requestNetworkAccess && sandbox.includes("bash")) {
    enabled.add(REQUEST_NETWORK_ACCESS_TOOL_NAME);
  }
  if (input.investigation) return { sandbox, names: sandbox, enabled: new Set() };
  return {
    sandbox,
    enabled,
    names: withInvestigateTool(
      withGithubIssueTool(
        withGithubReviewTool(
          withGithubCommentTool(
            withGithubReadTool(
              withGithubPullRequestTool(
                withPublishStaticContentTool(
                  withRequestNetworkAccessTool(
                    withPlanTool(
                      withAskUserTool(
                        withWebSearchTool(
                          withServeTool(
                            sessionToolNames(sandbox, {
                              image: enabled.has(IMAGE_TOOL_NAME),
                              speech: enabled.has(SPEECH_TOOL_NAME),
                              bgm: enabled.has(BGM_TOOL_NAME),
                            }),
                            enabled.has(SERVE_TOOL_NAME),
                          ),
                          enabled.has(WEB_SEARCH_TOOL_NAME),
                        ),
                        enabled.has(ASK_USER_TOOL_NAME),
                      ),
                      enabled.has(UPDATE_PLAN_TOOL_NAME),
                    ),
                    enabled.has(REQUEST_NETWORK_ACCESS_TOOL_NAME),
                  ),
                  enabled.has(PUBLISH_STATIC_CONTENT_TOOL_NAME),
                ),
                enabled.has(GITHUB_PULL_REQUEST_TOOL_NAME),
              ),
              enabled.has(GITHUB_READ_TOOL_NAME),
            ),
            enabled.has(GITHUB_COMMENT_TOOL_NAME),
          ),
          enabled.has(GITHUB_REVIEW_TOOL_NAME),
        ),
        enabled.has(GITHUB_ISSUE_TOOL_NAME),
      ),
      enabled.has(INVESTIGATE_TOOL_NAME),
    ),
  };
}

/**
 * 実体を後から差し込むツールの定義。実体が未設定なら組まない (公開の判定 `sessionToolPlan` が同じ束を
 * 読むため、公開だけされて実体の無いツールは作れない)。
 */
export function hostToolDefinitions<T>(host: T | null, build: (host: T) => ToolDefinition[]): ToolDefinition[] {
  return host === null ? [] : build(host);
}

/** 会話が持つエージェントのスナップショットの比較と、そこから決まる許可 (docs/api-session-state.md) */
import { allowsNaturalInvocation } from "./agents";
import { GITHUB_PULL_REQUEST_TOOL_NAME } from "./wait-total";
import type { AgentPayloadInfo } from "./schema";
import type { PromptSnapshot } from "./session-store";

export interface AgentSnapshot {
  agent: AgentPayloadInfo;
  promptSnapshot: PromptSnapshot;
}

export function allowsGithubPullRequest(agent: Pick<AgentPayloadInfo, "toolNames">): boolean {
  return agent.toolNames === undefined || agent.toolNames.includes(GITHUB_PULL_REQUEST_TOOL_NAME);
}

/** 後からツールが付いた会話を勝手にオンへ戻さないよう、切り替える前後の両方で使えるときだけ許可を残す */
export function keepsGithubPublish(previous: AgentPayloadInfo, next: AgentPayloadInfo): boolean {
  return allowsGithubPullRequest(previous) && allowsGithubPullRequest(next);
}

/** 未指定 (すべて許可) と `[]` (すべてオフ) は別の値。並びだけの違いは同じとみなす */
function sameNames(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((name) => right.has(name));
}

export function sameAgentSnapshot(a: AgentSnapshot, b: AgentSnapshot): boolean {
  return (
    a.agent.id === b.agent.id &&
    a.agent.name === b.agent.name &&
    (a.agent.description ?? "") === (b.agent.description ?? "") &&
    a.promptSnapshot.agent === b.promptSnapshot.agent &&
    sameNames(a.agent.toolNames, b.agent.toolNames) &&
    sameNames(a.agent.commonSkillNames, b.agent.commonSkillNames) &&
    sameNames(a.agent.builtinSkillNames, b.agent.builtinSkillNames) &&
    // 旧 meta のビルトインには値が無いことがあるため、キーではなく実効値で比べる
    allowsNaturalInvocation(a.agent, "builtin") === allowsNaturalInvocation(b.agent, "builtin") &&
    allowsNaturalInvocation(a.agent, "file") === allowsNaturalInvocation(b.agent, "file")
  );
}

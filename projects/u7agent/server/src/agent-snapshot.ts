/** 会話が持つエージェントのスナップショットの比較と、そこから決まる許可 (docs/api-session-state.md) */
import { allowsNaturalInvocation } from "./agents";
import { GITHUB_PULL_REQUEST_TOOL_NAME, GITHUB_TOOL_NAMES } from "./wait-total";
import type { AgentPayloadInfo } from "./schema";
import type { PromptSnapshot } from "./session-store";

export interface AgentSnapshot {
  agent: AgentPayloadInfo;
  promptSnapshot: PromptSnapshot;
}

export function githubToolsOf({ toolNames }: Pick<AgentPayloadInfo, "toolNames">): string[] {
  return toolNames === undefined
    ? [...GITHUB_TOOL_NAMES]
    : GITHUB_TOOL_NAMES.filter((name) => toolNames.includes(name));
}

/** 「GitHub 連携」の切替を出すか。GitHub のツールが 1 つでも使えれば出す */
export function allowsGithub(agent: Pick<AgentPayloadInfo, "toolNames">): boolean {
  return githubToolsOf(agent).length > 0;
}

/** 後から付いたツールまで勝手にオンにしないよう、GitHub のツールが増えていないときだけ許可を残す */
export function keepsGithubPublish(previous: AgentPayloadInfo, next: AgentPayloadInfo): boolean {
  const before = githubToolsOf(previous);
  return allowsGithub(next) && githubToolsOf(next).every((name) => before.includes(name));
}

/**
 * 保存された許可を読む。許可したときに無かったツールが更新で使えるようになっていれば、許可を捨てる。
 * `true` は、ツールが PR 作成だけだった頃の記録
 */
export function restoredGithubPublish(
  saved: unknown,
  agent: Pick<AgentPayloadInfo, "toolNames">,
): string[] | undefined {
  const granted = saved === true ? [GITHUB_PULL_REQUEST_TOOL_NAME] : Array.isArray(saved) ? saved : [];
  const tools = githubToolsOf(agent);
  return tools.length > 0 && tools.every((name) => granted.includes(name)) ? tools : undefined;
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

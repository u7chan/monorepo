import type { AgentDef } from "../../types";
import { AgentLabel } from "./AgentLabel";
import { AgentPicker } from "./AgentPicker";

export function AgentField({
  agents,
  agentId,
  singleColumn,
  sessionAgent,
  onChangeAgent,
}: {
  agents: AgentDef[];
  agentId: string;
  singleColumn: boolean;
  /**
   * セッションを開いているときの表示 (作成時のスナップショット)。文脈が空の間は `settable` にして、
   * 未作成チャットと同じプルダウンで選び直せるようにする
   */
  sessionAgent?: { id: string; name: string; icon?: string; settable?: boolean };
  onChangeAgent: (agentId: string) => void;
}) {
  // カタログから消えたエージェントはプルダウンで表現できないため、スナップショットのラベルを残す
  const pickable =
    sessionAgent !== undefined &&
    sessionAgent.settable === true &&
    agents.some((agent) => agent.id === sessionAgent.id);
  return sessionAgent !== undefined && !pickable ? (
    <AgentLabel agents={agents} name={sessionAgent.name} icon={sessionAgent.icon} singleColumn={singleColumn} />
  ) : (
    <AgentPicker
      agents={agents}
      agentId={sessionAgent?.id ?? agentId}
      singleColumn={singleColumn}
      onChangeAgent={onChangeAgent}
    />
  );
}

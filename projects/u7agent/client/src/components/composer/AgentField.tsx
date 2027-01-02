import { useCallback, type Ref } from "react";
import type { AgentDef, ToolCatalogEntry } from "../../types";
import { AgentLabel } from "./AgentLabel";
import { AgentPicker } from "./AgentPicker";

export type SessionAgent = {
  /** 空文字は、会話の定義がまだ届いていないこと */
  id: string;
  name: string;
  icon?: string;
  settable?: boolean;
  /** 作成時の許可リスト。undefined は絞っていない */
  toolNames?: string[];
};

export function AgentField({
  agents,
  agentId,
  singleColumn,
  visible = true,
  sessionAgent,
  onChangeAgent,
  toolCatalog,
  githubPublishAvailable,
  githubPublish,
  onOpenTools,
  openToolsRef,
  applyDisabledReason,
}: {
  agents: AgentDef[];
  agentId: string;
  singleColumn: boolean;
  /** チャットが見えているか (設定ページなどの間は false) */
  visible?: boolean;
  /**
   * セッションを開いているときの表示 (作成時のスナップショット)。文脈が空の間は `settable` にして、
   * 未作成チャットと同じプルダウンで選び直せるようにする
   */
  sessionAgent?: SessionAgent;
  onChangeAgent: (agentId: string) => void;
  toolCatalog: ToolCatalogEntry[];
  githubPublishAvailable: boolean;
  githubPublish: boolean | undefined;
  onOpenTools?: () => void;
  /** 使えるツールの面を、別の操作 (PR 作成の理由) から開く */
  openToolsRef?: Ref<() => void>;
  /** 今の定義を反映できない理由 (実行中など) */
  applyDisabledReason?: string;
}) {
  // カタログから消えたエージェントはプルダウンで表現できないため、スナップショットのラベルを残す
  const pickable =
    sessionAgent !== undefined &&
    sessionAgent.settable === true &&
    agents.some((agent) => agent.id === sessionAgent.id);
  const definition = agents.find((agent) => agent.id === (sessionAgent?.id ?? agentId));
  const sessionAgentId = sessionAgent?.id;
  const applyLatest = useCallback(() => {
    if (sessionAgentId) onChangeAgent(sessionAgentId);
  }, [onChangeAgent, sessionAgentId]);
  const tools = {
    tools: toolCatalog,
    githubPublishAvailable,
    githubPublish,
    ...(sessionAgent === undefined
      ? { title: "新しい会話で使えるツール", agentName: definition?.name ?? "", toolNames: definition?.toolNames }
      : {
          title: "この会話で使えるツール",
          agentName: sessionAgent.name,
          toolNames: sessionAgent.toolNames,
          current: definition ?? null,
          loading: sessionAgent.id === "",
          ...(pickable ? { onApplyLatest: applyLatest, applyDisabledReason } : {}),
        }),
  };
  return sessionAgent !== undefined && !pickable ? (
    <AgentLabel
      agents={agents}
      name={sessionAgent.name}
      icon={sessionAgent.icon}
      singleColumn={singleColumn}
      visible={visible}
      tools={tools}
      onOpenTools={onOpenTools}
      openToolsRef={openToolsRef}
    />
  ) : (
    <AgentPicker
      agents={agents}
      agentId={sessionAgent?.id ?? agentId}
      singleColumn={singleColumn}
      visible={visible}
      onChangeAgent={onChangeAgent}
      reselectable={sessionAgent !== undefined}
      tools={agents.length > 0 ? tools : undefined}
      onOpenTools={onOpenTools}
      openToolsRef={openToolsRef}
    />
  );
}

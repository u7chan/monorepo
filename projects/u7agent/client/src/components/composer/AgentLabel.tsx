import { useId, useImperativeHandle, type Ref } from "react";
import { cn } from "../../lib/cn";
import type { AgentDef } from "../../types";
import { AgentIcon } from "../AgentIcon";
import { AgentToolsPopover, useAgentToolsShell, type AgentToolsSource } from "./AgentToolsPopover";
import { agentFrameClass, agentLabelBoxClass } from "./fieldStyles";

/**
 * セッションを開いているときのエージェント欄。定義は作成時に固定され変えられないので、選べる見た目にせず、
 * 押すと使えるツールを出す (寸法は AgentPicker と共有し、送信後も行を動かさない)。
 */
export function AgentLabel({
  agents,
  name,
  icon,
  singleColumn,
  tools,
  onOpenTools,
  openToolsRef,
}: {
  agents: AgentDef[];
  name: string;
  icon?: string;
  singleColumn: boolean;
  tools: AgentToolsSource;
  onOpenTools?: () => void;
  openToolsRef?: Ref<() => void>;
}) {
  const panelId = useId();
  const shell = useAgentToolsShell(onOpenTools);
  useImperativeHandle(openToolsRef, () => shell.open, [shell.open]);
  const label = `${name}が使えるツールを見る`;
  return (
    <>
      <span className={agentFrameClass(singleColumn)}>
        <button
          type="button"
          {...shell.triggerProps}
          aria-haspopup="dialog"
          aria-controls={panelId}
          aria-label={label}
          title={label}
          popoverTarget={panelId}
          popoverTargetAction="toggle"
          className={cn("cursor-pointer", agentLabelBoxClass(singleColumn))}
        >
          {/* sizer は AgentPicker と同じ (最長の候補名で幅が決まる)。入れ替わりで欄の幅を変えない */}
          {agents.map((agent) => (
            <span key={agent.id} aria-hidden="true" className="invisible col-start-1 row-start-1 truncate">
              {agent.name}
            </span>
          ))}
          <span className="col-start-1 row-start-1 min-w-0 truncate">{name}</span>
        </button>
        <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center">
          <AgentIcon icon={icon} variant="inline" />
        </span>
      </span>
      <AgentToolsPopover id={panelId} shell={shell} source={tools} />
    </>
  );
}

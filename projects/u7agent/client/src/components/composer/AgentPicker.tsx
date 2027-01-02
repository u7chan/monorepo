import { useId, useImperativeHandle, type Ref } from "react";
import { AGENT_PICKER_MARGIN } from "../../lib/agentPicker";
import { cn } from "../../lib/cn";
import { useAgentPickerPopover } from "../../hooks/useAgentPickerPopover";
import { usePopoverShell } from "../../hooks/usePopoverShell";
import type { AgentDef } from "../../types";
import { AgentIcon } from "../AgentIcon";
import { MenuItem } from "../MenuItem";
import { AgentToolsPanel, useAgentToolsShell, type AgentToolsSource } from "./AgentToolsPopover";
import { agentBoxClass, agentFrameClass } from "./fieldStyles";

/**
 * コンポーザーのエージェント選択。`<option>` に画像を描けないため button + popover の listbox で出す。
 * 開閉は native popover に任せ、本体は常時 mount する (条件付き mount は二重管理になる)。
 */
export function AgentPicker({
  agents,
  agentId,
  singleColumn,
  visible = true,
  onChangeAgent,
  reselectable = false,
  tools,
  onOpenTools,
  openToolsRef,
}: {
  agents: AgentDef[];
  agentId: string;
  singleColumn: boolean;
  visible?: boolean;
  onChangeAgent: (agentId: string) => void;
  /** 選択中のエージェントを選び直したときも伝える。文脈が空の会話へ、今の定義を反映する */
  reselectable?: boolean;
  /** 選択中のエージェントで使えるツール。渡すと一覧の下に入口を出す */
  tools?: AgentToolsSource;
  onOpenTools?: () => void;
  openToolsRef?: Ref<() => void>;
}) {
  const pickerId = useId();
  const triggerId = `${pickerId}-trigger`;
  const selected = agents.find((agent) => agent.id === agentId);
  const selectedIndex = agents.findIndex((agent) => agent.id === agentId);

  const { listRef, size: sizePicker, place } = useAgentPickerPopover();

  // ツリーのスクロールでも閉じずトリガーへ追随させ、焦点が外れたら閉じる (この画面の殻の使い方)。
  // 開いた直後は選択中の行へ入る (native select と同じ)
  const picker = usePopoverShell(place, AGENT_PICKER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close }) => close(),
    size: sizePicker,
    openOnArrowKeys: true,
    isCompanionOpen: () => toolsShell.popover.isOpen,
    openFocus: (items) => items[Math.min(Math.max(selectedIndex, 0), items.length - 1)] ?? null,
  });

  const toolsId = `${pickerId}-tools`;
  const toolsShell = useAgentToolsShell(
    onOpenTools,
    { singleColumn, sheetEnabled: visible && tools !== undefined },
    picker.triggerProps.ref,
  );
  useImperativeHandle(openToolsRef, () => toolsShell.open, [toolsShell.open]);
  const showTools = () => {
    // 先に閉じて焦点をトリガーへ戻す。ツールの面を閉じたとき、native の復帰先がトリガーになる
    picker.closeBySelection();
    toolsShell.open();
  };

  const selectAgent = (next: string) => {
    if (reselectable || next !== agentId) onChangeAgent(next);
    picker.close();
  };

  return (
    <>
      <span className={agentFrameClass(singleColumn)}>
        <button
          type="button"
          {...picker.triggerProps}
          id={triggerId}
          aria-haspopup="listbox"
          aria-controls={pickerId}
          aria-label={selected === undefined ? "エージェントを選択" : `エージェントを選択（${selected.name}）`}
          popoverTarget={pickerId}
          popoverTargetAction="toggle"
          disabled={agents.length === 0}
          className={cn(
            "peer cursor-pointer border-line-strong focus:border-focus disabled:cursor-not-allowed disabled:opacity-55",
            agentBoxClass(singleColumn),
          )}
        >
          {/* 不可視の sizer を全候補ぶん同じセルに重ね、実際の描画幅の最大値を欄の幅にする。文字数では
              幅の広い名前を取りこぼし、選択のたびに欄と chevron が動く (選択で幅を動かさない) */}
          {agents.map((agent) => (
            <span key={agent.id} aria-hidden="true" className="invisible col-start-1 row-start-1 truncate">
              {agent.name}
            </span>
          ))}
          <span className="col-start-1 row-start-1 min-w-0 truncate">{selected?.name ?? ""}</span>
        </button>
        <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center peer-disabled:opacity-55">
          <AgentIcon icon={selected?.icon} variant="inline" />
        </span>
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="pointer-events-none absolute right-2.5 size-3 shrink-0 text-ink-faint peer-disabled:opacity-55"
        >
          <path d="M4 6.75 8 10.75 12 6.75" />
        </svg>
      </span>
      {/* popover の UA 既定 (fixed 以外に margin / border / padding / overflow を持つ) を打ち消してから
          テーマのトークンを当てる。位置と幅は place() が left / top / min-width / max-width を直接書く */}
      <div
        {...picker.popoverProps}
        {...picker.exitProps}
        id={pickerId}
        popover="auto"
        className="popover-panel popover-panel-pop fixed inset-auto m-0 w-max overflow-visible rounded-lg border border-line bg-panel p-1 shadow-panel singleColumn:p-2"
      >
        <div ref={listRef} role="listbox" aria-labelledby={triggerId} className="scrollbar-thin overflow-y-auto">
          {agents.map((agent, index) => (
            <MenuItem
              key={agent.id}
              ref={picker.itemRef(index)}
              role="option"
              tabIndex={-1}
              icon={<AgentIcon icon={agent.icon} variant="list" />}
              label={agent.name}
              selected={agent.id === agentId}
              onClick={() => selectAgent(agent.id)}
            />
          ))}
        </div>
        {tools ? (
          <div className="mt-1 border-t border-line/60 pt-1">
            <MenuItem
              ref={picker.itemRef(agents.length)}
              label={`${tools.agentName}が使えるツールを見る`}
              onClick={showTools}
            />
          </div>
        ) : null}
      </div>
      {tools ? <AgentToolsPanel id={toolsId} shell={toolsShell} source={tools} /> : null}
    </>
  );
}

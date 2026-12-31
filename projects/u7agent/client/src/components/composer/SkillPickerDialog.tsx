import { useRef, useState, type CSSProperties } from "react";
import type { SessionSkillsState } from "../../hooks/useSessionSkills";
import { useVisualViewportFit } from "../../hooks/useVisualViewportFit";
import { sessionSkillsView } from "../../lib/sessionSkills";
import { CloseIcon } from "../icons";
import { ModalDialog, type ModalDialogHandle } from "../ModalDialog";
import { SkillPickerList, SkillSearchField } from "./SkillPickerList";

/** singleColumn のスキル選択。全画面にする理由は docs/ui-layout.md */
export function SkillPickerDialog({
  state,
  recentSkills,
  rootCwd,
  onSelect,
  onReload,
  onClose,
}: {
  state: SessionSkillsState;
  recentSkills: readonly string[];
  rootCwd: string;
  onSelect: (name: string) => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const handleRef = useRef<ModalDialogHandle | null>(null);
  const selectedRef = useRef<string | null>(null);
  const [query, setQuery] = useState("");
  const fit = useVisualViewportFit();
  const view = state.status === "ready" ? sessionSkillsView(state.skills, query, recentSkills) : null;

  // 閉じ切る前に挿入すると、dialog の焦点の復帰が入力欄から焦点を奪う
  const select = (name: string) => {
    selectedRef.current = name;
    handleRef.current?.requestClose();
  };
  const handleClosed = () => {
    onClose();
    if (selectedRef.current !== null) onSelect(selectedRef.current);
  };

  return (
    <ModalDialog
      label="スキルを選択"
      frame="fullscreen"
      className="overflow-hidden"
      handleRef={handleRef}
      onClosed={handleClosed}
    >
      <div
        style={
          fit === null
            ? undefined
            : ({ "--fit-height": `${fit.height}px`, "--fit-top": `${fit.offsetTop}px` } as CSSProperties)
        }
        className="viewport-fit flex min-h-0 flex-col"
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-line py-2 pr-2 pl-3">
          {/* dialog の初期焦点は DOM の先頭へ入る。検索欄を先に置くとソフトキーボードが開く */}
          <button
            type="button"
            aria-label="閉じる"
            title="閉じる"
            onClick={() => handleRef.current?.requestClose()}
            className="btn-quiet order-last size-11 shrink-0 p-0"
          >
            <CloseIcon />
          </button>
          {view !== null && state.status === "ready" && state.skills.length > 0 ? (
            <SkillSearchField query={query} view={view} onChange={setQuery} onSelect={select} />
          ) : (
            <h2 className="min-w-0 flex-1 truncate text-md font-semibold text-ink-strong">スキルを選択</h2>
          )}
        </header>
        <div className="min-h-0 flex-1 scrollbar-thin overflow-x-hidden overflow-y-auto overscroll-contain px-2 pb-2">
          <SkillPickerList state={state} view={view} rootCwd={rootCwd} onSelect={select} onReload={onReload} />
        </div>
      </div>
    </ModalDialog>
  );
}

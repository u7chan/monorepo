import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { hasCoarsePointer } from "../../lib/composerFocus";
import { sessionSkillsView } from "../../lib/sessionSkills";
import { skillPickerLayout, skillPickerLeft, skillPickerTop, skillPickerWidth } from "../../lib/skillPicker";
import { POPOVER_MARGIN } from "../../lib/popoverPlacement";
import { usePopoverShell, type PopoverPlaceInput } from "../../hooks/usePopoverShell";
import type { SessionSkillsState } from "../../hooks/useSessionSkills";
import { SkillPickerDialog } from "./SkillPickerDialog";
import { SkillPickerList, SkillSearchField } from "./SkillPickerList";

type PickerProps = {
  state: SessionSkillsState;
  /** 最近使ったスキルの名前 (新しい順) */
  recentSkills: readonly string[];
  /** ワークスペース root の絶対パス (health.cwd)。場所を root 相対で示すのに使う */
  rootCwd: string;
  /** 一覧を開く位置の基準 (「＋」ボタン)。開く操作は「＋」メニューが持つ */
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (name: string) => void;
  onReload: () => void;
};

/**
 * desktop のスキル一覧。行に置くと開閉でコンポーザーが伸びるため popover (top layer) に出し、
 * 開閉は native popover に任せる (常時 mount。位置は lib/skillPicker.ts。docs/ui-layout.md)。
 */
function SkillPickerPopover({
  state,
  recentSkills,
  rootCwd,
  anchorRef,
  open,
  onOpenChange,
  onSelect,
  onReload,
}: PickerProps) {
  const pickerId = useId();
  // 本文と検索欄の高さは size が測るので、要素はここで持つ (popover の開閉は hook が持つ)
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const view = state.status === "ready" ? sessionSkillsView(state.skills, query, recentSkills) : null;

  /**
   * 幅と高さの上限を先に確定させる (折り返しと内部スクロールが決まり rect が最終の大きさになる)。
   * 上限はスクロールする本文に当て、検索欄の高さは本文から引いて残す (popover は flex にできない)。
   */
  const sizePicker = useCallback(
    ({ popover, viewport }: PopoverPlaceInput) => {
      if (anchorRef.current === null) return;
      const { maxHeight } = skillPickerLayout(anchorRef.current.getBoundingClientRect(), viewport);
      popover.style.width = `${skillPickerWidth(viewport.width)}px`;
      const chrome = (searchRef.current?.getBoundingClientRect().height ?? 0) + 2;
      if (bodyRef.current !== null) bodyRef.current.style.maxHeight = `${Math.max(0, maxHeight - chrome)}px`;
    },
    [anchorRef],
  );

  const place = useCallback(
    ({ popover, viewport }: PopoverPlaceInput) => {
      if (anchorRef.current === null) return null;
      const anchor = anchorRef.current.getBoundingClientRect();
      const { above } = skillPickerLayout(anchor, viewport);
      return {
        left: skillPickerLeft(anchor, skillPickerWidth(viewport.width), viewport.width),
        top: skillPickerTop(anchor, popover.getBoundingClientRect().height, above, viewport.height),
      };
    },
    [anchorRef],
  );

  const {
    popoverProps,
    exitProps,
    itemRef,
    open: show,
    close,
  } = usePopoverShell(place, POPOVER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close: closeNow }) => closeNow(),
    size: sizePicker,
    // すぐ打って絞り込めるよう検索欄へ入る。タッチではソフトキーボードが開くので面そのものに置く
    openFocus: () => (hasCoarsePointer() ? null : inputRef.current) ?? panelRef.current,
    // 開いた通知は返さない (親が開いた時点で取り直しており、返すと 2 回取り直す)
    onOpenChange: (next) => {
      if (!next) onOpenChange(false);
    },
  });

  const attachPopover = popoverProps.ref;
  const attachPanel = useCallback(
    (element: HTMLDivElement | null) => {
      panelRef.current = element;
      attachPopover(element);
    },
    [attachPopover],
  );

  const select = (name: string) => {
    close();
    onSelect(name);
  };

  // 開閉の正は親の open。light dismiss は onOpenChange で親へ戻るので、再描画で開き直すことはない
  useEffect(() => {
    if (open) {
      show();
      return;
    }
    close();
    setQuery("");
  }, [close, open, show]);

  return (
    // popover の UA 既定 (margin / border / padding / overflow) を打ち消してからテーマのトークンを当てる。
    // 位置と幅は place() が left / top / width / max-height を直接書く
    <div
      {...popoverProps}
      {...exitProps}
      ref={attachPanel}
      id={pickerId}
      popover="auto"
      role="dialog"
      aria-label="スキル一覧"
      className="popover-panel fixed inset-auto m-0 overflow-hidden rounded-lg border border-line bg-panel shadow-panel"
    >
      {view !== null && state.status === "ready" && state.skills.length > 0 ? (
        <div ref={searchRef} className="border-b border-line p-2">
          <SkillSearchField query={query} view={view} inputRef={inputRef} onChange={setQuery} onSelect={select} />
        </div>
      ) : null}
      <div ref={bodyRef} className="min-w-0 scrollbar-thin overflow-x-hidden overflow-y-auto px-1.5 pb-1.5">
        <SkillPickerList
          state={state}
          view={view}
          rootCwd={rootCwd}
          itemRef={itemRef}
          onSelect={select}
          onReload={onReload}
        />
      </div>
    </div>
  );
}

/** チャットのスキルピッカー。desktop は popover、singleColumn は全画面で開く (docs/ui-layout.md) */
export function SkillPicker({ singleColumn, ...props }: PickerProps & { singleColumn: boolean }) {
  const { state, recentSkills, rootCwd, open, onOpenChange, onSelect, onReload } = props;
  // 開いたまま幅の区分が変わると面が入れ替わる。もう一方の面を勝手に開かない
  const previousRef = useRef(singleColumn);
  useEffect(() => {
    if (previousRef.current === singleColumn) return;
    previousRef.current = singleColumn;
    onOpenChange(false);
  }, [onOpenChange, singleColumn]);

  if (!singleColumn) return <SkillPickerPopover {...props} />;
  if (!open) return null;
  return (
    <SkillPickerDialog
      state={state}
      recentSkills={recentSkills}
      rootCwd={rootCwd}
      onSelect={onSelect}
      onReload={onReload}
      onClose={() => onOpenChange(false)}
    />
  );
}

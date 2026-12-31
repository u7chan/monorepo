import { useCallback, useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { cn } from "../../lib/cn";
import { hasCoarsePointer } from "../../lib/composerFocus";
import { SESSION_SKILL_UNAVAILABLE_NOTE, sessionSkillsNotice, sessionSkillsView } from "../../lib/sessionSkills";
import { skillPickerLayout, skillPickerLeft, skillPickerTop, skillPickerWidth } from "../../lib/skillPicker";
import { POPOVER_MARGIN } from "../../lib/popoverPlacement";
import { usePopoverShell, type PopoverPlaceInput } from "../../hooks/usePopoverShell";
import type { SessionSkillsState } from "../../hooks/useSessionSkills";
import { SkillListIcon } from "../icons";
import { SkillPickerDialog } from "./SkillPickerDialog";
import { SkillPickerList, SkillSearchField } from "./SkillPickerList";

type PickerProps = {
  state: SessionSkillsState;
  /** 最近使ったスキルの名前 (新しい順) */
  recentSkills: readonly string[];
  /** ワークスペース root の絶対パス (health.cwd)。場所を root 相対で示すのに使う */
  rootCwd: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (name: string) => void;
  onReload: () => void;
};

/** 失敗している間は warn 色にし、理由を title へ出す (開かなくても気付ける。本文の 1 行と同じ文言) */
function SkillTrigger({
  state,
  open,
  singleColumn,
  ...props
}: { state: SessionSkillsState; open: boolean; singleColumn: boolean } & Omit<
  ComponentProps<"button">,
  "className" | "title" | "type" | "disabled" | "children"
>) {
  const notice = sessionSkillsNotice(state);
  const title =
    state.status === "unavailable"
      ? SESSION_SKILL_UNAVAILABLE_NOTE
      : notice?.warn
        ? `スキル一覧（${notice.text}）`
        : "スキル一覧（選択で /skill: を入力）";
  return (
    <button
      {...props}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label="スキル一覧"
      title={title}
      disabled={state.status === "unavailable"}
      className={cn(
        "grid shrink-0 cursor-pointer place-items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-45",
        singleColumn ? "size-9" : "size-7",
        notice?.warn
          ? "border-warn/50 text-warn"
          : open
            ? "border-accent/50 bg-accent-wash text-accent-text"
            : "border-line bg-raised text-ink-faint hover:text-ink-soft",
      )}
    >
      <SkillListIcon />
    </button>
  );
}

/**
 * desktop のスキル一覧。行に置くと開閉でコンポーザーが伸びるため popover (top layer) に出し、
 * 開閉は native popover に任せる (常時 mount。位置は lib/skillPicker.ts。docs/ui-layout.md)。
 */
function SkillPickerPopover({ state, recentSkills, rootCwd, open, onOpenChange, onSelect, onReload }: PickerProps) {
  const pickerId = useId();
  // 本文と検索欄の高さは size が測るので、要素はここで持つ (popover の開閉は hook が持つ)
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const view = state.status === "ready" ? sessionSkillsView(state.skills, query, recentSkills) : null;

  /**
   * 幅と高さの上限を先に確定させる (折り返しと内部スクロールが決まり rect が最終の大きさになる)。
   * 上限はスクロールする本文に当て、検索欄の高さは本文から引いて残す (popover は flex にできない)。
   */
  const sizePicker = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return;
    const { maxHeight } = skillPickerLayout(trigger.getBoundingClientRect(), viewport);
    popover.style.width = `${skillPickerWidth(viewport.width)}px`;
    const chrome = (searchRef.current?.getBoundingClientRect().height ?? 0) + 2;
    if (bodyRef.current !== null) bodyRef.current.style.maxHeight = `${Math.max(0, maxHeight - chrome)}px`;
  }, []);

  const place = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return null;
    const anchor = trigger.getBoundingClientRect();
    const { above } = skillPickerLayout(anchor, viewport);
    return {
      left: skillPickerLeft(anchor, skillPickerWidth(viewport.width), viewport.width),
      top: skillPickerTop(anchor, popover.getBoundingClientRect().height, above, viewport.height),
    };
  }, []);

  const { triggerProps, popoverProps, containerProps, itemRef, close } = usePopoverShell(place, POPOVER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close: closeNow }) => closeNow(),
    size: sizePicker,
    // すぐ打って絞り込めるよう検索欄へ入る。タッチではソフトキーボードが開くのでトリガーに残す
    openFocus: () => (hasCoarsePointer() ? null : inputRef.current),
    onOpenChange,
  });

  const select = (name: string) => {
    close();
    onSelect(name);
  };

  // 親から畳まれたとき (送信の成立) だけ閉じる。開くのはトリガーだけにする
  // (再取得の完了などの再描画で勝手に開き直さない)
  useEffect(() => {
    if (open) return;
    close();
    setQuery("");
  }, [close, open]);

  return (
    // トリガーとポップアップを 1 つのフォーカス範囲として扱う (display: contents は行の flex 配置を変えない)
    <span className="contents" {...containerProps}>
      <SkillTrigger
        {...triggerProps}
        state={state}
        open={open}
        singleColumn={false}
        aria-controls={pickerId}
        popoverTarget={pickerId}
        popoverTargetAction="toggle"
      />
      {/* popover の UA 既定 (fixed 以外に margin / border / padding / overflow を持つ) を打ち消してから
          テーマのトークンを当てる。位置と幅は place() が left / top / width / max-height を直接書く */}
      <div
        {...popoverProps}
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
    </span>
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
  return (
    <>
      <SkillTrigger state={state} open={open} singleColumn onClick={() => onOpenChange(true)} />
      {open ? (
        <SkillPickerDialog
          state={state}
          recentSkills={recentSkills}
          rootCwd={rootCwd}
          onSelect={onSelect}
          onReload={onReload}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </>
  );
}

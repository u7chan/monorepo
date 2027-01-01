import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { cn } from "../../lib/cn";
import { POPOVER_GAP, popoverLeft } from "../../lib/popoverPlacement";
import { skillPickerLayout, skillPickerWidth } from "../../lib/skillPicker";
import type { SlashItem, SlashMenu as SlashMenuModel } from "../../lib/slashMenu";

export function slashOptionId(listId: string, key: string): string {
  return `${listId}-${key}`;
}

/** 入力欄の `/` 補完の候補。フォーカスは入力欄に残し、選択中は aria-activedescendant で伝える (docs/ui-layout.md) */
export function SlashMenu({
  menu,
  listId,
  activeKey,
  expanded,
  inputRef,
  onActivate,
  onChoose,
}: {
  menu: SlashMenuModel | null;
  listId: string;
  activeKey: string | undefined;
  /** 入力欄を拡大中か。拡大中は欄の上に空きが無いので、打っている行の下へ開く */
  expanded: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onActivate: (key: string) => void;
  onChoose: (item: SlashItem) => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const open = menu !== null;
  // 閉じる遷移の間も直前の中身を残す (空の箱が縮んで見えるのを防ぐ)
  const [shown, setShown] = useState(menu);
  if (menu !== null && menu !== shown) setShown(menu);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (panel === null) return;
    if (!open) {
      if (panel.matches(":popover-open")) panel.hidePopover();
      return;
    }
    const place = () => {
      const input = inputRef.current;
      const form = input?.form;
      if (!input || !form) return;
      const inputRect = input.getBoundingClientRect();
      const firstLine = Number.parseFloat(getComputedStyle(input).lineHeight) || 0;
      const box = form.getBoundingClientRect();
      const anchor = expanded ? { top: inputRect.top, bottom: inputRect.top + firstLine + POPOVER_GAP } : box;
      const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
      const { above, maxHeight } = skillPickerLayout(anchor, viewport);
      const width = Math.min(skillPickerWidth(viewport.width), box.width);
      panel.style.width = `${width}px`;
      panel.style.maxHeight = `${maxHeight}px`;
      panel.style.left = `${popoverLeft(box, width, viewport.width)}px`;
      // 上に開くときは下端で固定し、絞り込みで高さが変わっても入力欄から離さない
      panel.style.top = above ? "auto" : `${anchor.bottom + POPOVER_GAP}px`;
      panel.style.bottom = above ? `${viewport.height - anchor.top + POPOVER_GAP}px` : "auto";
    };
    place();
    if (!panel.matches(":popover-open")) panel.showPopover();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [expanded, inputRef, menu, open]);

  const first = shown?.items[0]?.key;
  useEffect(() => {
    if (!open || activeKey === undefined) return;
    if (activeKey === first) panelRef.current?.scrollTo({ top: 0 });
    else document.getElementById(slashOptionId(listId, activeKey))?.scrollIntoView({ block: "nearest" });
  }, [activeKey, first, listId, open]);

  return (
    <div
      ref={panelRef}
      popover="manual"
      // 押しても入力欄からフォーカスを奪わない (奪うと blur で閉じ、選べない)
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      className="popover-panel fixed inset-auto m-0 scrollbar-thin overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-panel"
    >
      <div id={listId} role="listbox" aria-label="コマンドとスキルの候補">
        {shown?.sections.map((section, index) => (
          <div
            key={section.key}
            role="group"
            aria-label={section.label}
            className={cn(index > 0 && "mt-1 border-t border-line pt-1")}
          >
            <div aria-hidden className="px-2.5 pt-1 pb-0.5 text-2xs text-ink-soft">
              {section.label}
            </div>
            {section.items.map((item) => (
              <SlashRow
                key={item.key}
                item={item}
                id={slashOptionId(listId, item.key)}
                active={item.key === activeKey}
                onActivate={onActivate}
                onChoose={onChoose}
              />
            ))}
            {section.key === "skills" && shown.notice ? (
              <p
                className={cn(
                  "px-2.5 py-1 text-2xs break-words",
                  shown.notice.warn ? "text-warn-text" : "text-ink-soft",
                )}
              >
                {shown.notice.text}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function SlashRow({
  item,
  id,
  active,
  onActivate,
  onChoose,
}: {
  item: SlashItem;
  id: string;
  active: boolean;
  onActivate: (key: string) => void;
  onChoose: (item: SlashItem) => void;
}) {
  const command = item.type === "command" ? item.name : item.label;
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={item.disabled}
      title={item.description}
      // enter だと、キーで送ったスクロールが静止中のポインタの下の行へ選択を奪われる
      onPointerMove={() => {
        if (!active) onActivate(item.key);
      }}
      onClick={() => onChoose(item)}
      className={cn(
        "grid min-w-0 gap-0.5 rounded-lg px-2.5 py-1.5 transition-colors",
        item.disabled ? "cursor-not-allowed text-ink-faint" : "cursor-pointer text-ink",
        active && (item.disabled ? "bg-hover" : "bg-accent-wash text-accent-text"),
      )}
    >
      <span className="flex min-w-0 items-baseline gap-2 text-xs leading-4">
        <span className="min-w-0 truncate font-mono">{command}</span>
        {item.type === "command" ? <span className="shrink-0">{item.label}</span> : null}
      </span>
      {item.description ? <span className="truncate text-2xs leading-4 text-ink-soft">{item.description}</span> : null}
    </div>
  );
}

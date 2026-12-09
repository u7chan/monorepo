import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useVisualViewportFit } from "../../hooks/useVisualViewportFit";
import { cn } from "../../lib/cn";
import { filterSelectMenuOptions } from "../../lib/selectMenu";
import { CheckIcon, CloseIcon, SearchIcon } from "../icons";
import { ModalDialog, type ModalDialogHandle } from "../ModalDialog";
import { SegmentedControl } from "../SegmentedControl";
import type { SelectMenuOption } from "../SelectMenu";

export type ImageModelPickerDialogProps<TSort extends string> = {
  options: readonly SelectMenuOption[];
  value: string;
  sort: TSort;
  sortItems: readonly { value: TSort; label: string }[];
  onChangeSort: (sort: TSort) => void;
  onSelect: (value: string) => void;
  onClose: () => void;
};

/** singleColumn のモデル選択。選択は下書きへ渡すだけで、保存は呼び出し側の [保存] が担う */
export function ImageModelPickerDialog<TSort extends string>({
  options,
  value,
  sort,
  sortItems,
  onChangeSort,
  onSelect,
  onClose,
}: ImageModelPickerDialogProps<TSort>) {
  const handleRef = useRef<ModalDialogHandle | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const searchId = useId();
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const fit = useVisualViewportFit();
  const visible = filterSelectMenuOptions(options, query);

  const groups: { key: string | undefined; label: string | undefined; items: SelectMenuOption[] }[] = [];
  for (const option of visible) {
    const key = option.groupKey ?? option.group;
    const last = groups[groups.length - 1];
    if (last !== undefined && last.key === key) last.items.push(option);
    else groups.push({ key, label: option.group, items: [option] });
  }

  // Tab で入れる行は 1 つだけにし、行の間は矢印キーで動く (数十件を Tab で歩かせない)
  const tabStop = (
    visible.find((option) => option.value === value && !option.disabled) ?? visible.find((option) => !option.disabled)
  )?.value;

  const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)'));
    const index = items.findIndex((item) => item === document.activeElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined || items.length === 0) return;
    event.preventDefault();
    items[Math.min(Math.max(next, 0), items.length - 1)]?.focus();
  };

  // 検索欄を初期焦点にするとソフトキーボードが開くため、閉じる導線へ置く
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "center" });
  }, []);

  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  const toggleSearch = () => {
    if (searching) setQuery("");
    setSearching(!searching);
  };

  return (
    <ModalDialog
      label="画像生成のモデルを選択"
      frame="fullscreen"
      className="overflow-hidden"
      handleRef={handleRef}
      onClosed={onClose}
    >
      <div
        style={
          fit === null
            ? undefined
            : ({ "--fit-height": `${fit.height}px`, "--fit-top": `${fit.offsetTop}px` } as CSSProperties)
        }
        className="viewport-fit flex min-h-0 flex-col"
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-line py-2 pr-2 pl-4">
          {searching ? (
            <input
              ref={searchRef}
              id={searchId}
              type="search"
              enterKeyHint="search"
              className="field min-h-11 min-w-0 flex-1 px-3 py-1 text-md"
              value={query}
              placeholder="モデル名 / ベンダーで絞り込み"
              aria-label="モデル名 / ベンダーで絞り込み"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          ) : (
            <h2 className="min-w-0 flex-1 truncate text-md font-semibold text-ink-strong">モデルを選択</h2>
          )}
          <button
            type="button"
            aria-label="モデルを検索"
            aria-expanded={searching}
            aria-controls={searching ? searchId : undefined}
            onClick={toggleSearch}
            className={cn(
              "btn-quiet size-11 shrink-0 p-0",
              searching && "border-accent/50 bg-accent-wash text-accent-text",
            )}
          >
            <SearchIcon />
          </button>
          <button
            ref={closeRef}
            type="button"
            aria-label="閉じる"
            title="閉じる"
            onClick={() => handleRef.current?.requestClose()}
            className="btn-quiet size-11 shrink-0 p-0"
          >
            <CloseIcon />
          </button>
        </header>

        {/* 横向きでキーボードが出ると固定の段が一覧を押し潰すため、検索中は並び順を畳む */}
        {searching ? null : (
          <div className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-2">
            <span className="shrink-0 text-xs text-ink-faint">並び順</span>
            {/* 幅を決めて渡さないと、flex-1 の各項目が最小幅に潰れて「ベンダー」が折り返す */}
            <div className="min-w-0 flex-1">
              <SegmentedControl
                items={sortItems}
                value={sort}
                onChange={onChangeSort}
                ariaLabel="モデルの並び順"
                size="comfortable"
              />
            </div>
          </div>
        )}

        {visible.length === 0 ? (
          <p role="status" className="px-4 py-3 text-xs text-ink-muted">
            該当する項目がありません。
          </p>
        ) : null}
        <div
          role="listbox"
          aria-label="画像生成のモデル"
          onKeyDown={moveFocus}
          className={cn(
            "grid min-h-0 flex-1 scrollbar-thin content-start overflow-x-hidden overflow-y-auto overscroll-contain p-2",
            visible.length === 0 && "hidden",
          )}
        >
          {groups.map((section) => (
            <div key={section.key ?? ""} role="group" aria-label={section.label}>
              {section.label ? (
                <span className="block px-2 pt-2 pb-1 text-2xs tracking-label text-ink-ghost uppercase">
                  {section.label}
                </span>
              ) : null}
              {section.items.map((option) => {
                const selected = option.value === value;
                return (
                  <button
                    key={option.value}
                    ref={selected ? selectedRef : undefined}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    tabIndex={option.value === tabStop ? 0 : -1}
                    disabled={option.disabled}
                    onClick={() => {
                      if (!selected) onSelect(option.value);
                      handleRef.current?.requestClose();
                    }}
                    className={cn(
                      "flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-55",
                      selected ? "bg-accent-wash" : "active:bg-accent-wash",
                    )}
                  >
                    {/* 長いモデル名を省略すると似た名前を見分けられないため、折り返して全文を出す */}
                    <span className="min-w-0 flex-1 text-sm leading-snug break-words text-ink">{option.label}</span>
                    {option.detail ? (
                      <span className="shrink-0 font-mono text-1xs text-ink-faint">{option.detail}</span>
                    ) : null}
                    {selected ? (
                      <span className="shrink-0 text-accent-text">
                        <CheckIcon />
                      </span>
                    ) : (
                      <span aria-hidden="true" className="size-4 shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </ModalDialog>
  );
}

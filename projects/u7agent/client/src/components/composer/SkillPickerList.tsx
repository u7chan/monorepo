import type { KeyboardEvent, Ref } from "react";
import type { SessionSkillsState } from "../../hooks/useSessionSkills";
import {
  SESSION_SKILL_FILTER_LABEL,
  SESSION_SKILL_NO_MATCH_NOTE,
  sessionSkillLocation,
  sessionSkillsNotice,
  sessionSkillWarning,
  type SessionSkillsView,
} from "../../lib/sessionSkills";
import { cn } from "../../lib/cn";
import type { SessionSkillInfo } from "../../types";
import { GitHubIcon, SearchIcon } from "../icons";

/** 絞り込み欄。Enter は先頭の一致を選ぶ (絞り込んでいない間は何も選ばない) */
export function SkillSearchField({
  query,
  view,
  inputRef,
  onChange,
  onSelect,
}: {
  query: string;
  view: SessionSkillsView;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (query: string) => void;
  onSelect: (name: string) => void;
}) {
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Home / End は caret の移動に使う (popover 殻が既定動作を止めるため)
    if (event.key === "Home" || event.key === "End") event.stopPropagation();
    // Safari は変換確定の Enter を isComposing なしで届けるため keyCode も見る
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    // 外側の composer form を送信させない
    event.preventDefault();
    const first = view.groups[0]?.skills[0];
    if (query.trim() !== "" && first) onSelect(first.name);
  };
  return (
    <label className="relative block min-w-0 flex-1">
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-2 grid place-items-center text-ink-faint singleColumn:left-3"
      >
        <SearchIcon />
      </span>
      <input
        ref={inputRef}
        type="search"
        // singleColumn の text-md は、focus で iOS Safari にズームさせないため
        className="min-h-8 w-full rounded-md border border-line bg-raised py-1 pr-2 pl-8 text-2xs text-ink transition-colors outline-none focus:border-focus singleColumn:min-h-11 singleColumn:pl-10 singleColumn:text-md"
        value={query}
        aria-label={SESSION_SKILL_FILTER_LABEL}
        placeholder={SESSION_SKILL_FILTER_LABEL}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="go"
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
      />
    </label>
  );
}

/** 1 行分。同名は優先順位で一意に解決されるため、行の識別は名前で足りる */
function SkillRow({
  skill,
  rootCwd,
  groupLabel,
  buttonRef,
  onSelect,
}: {
  skill: SessionSkillInfo;
  rootCwd: string;
  groupLabel: string;
  buttonRef?: Ref<HTMLButtonElement>;
  onSelect: (name: string) => void;
}) {
  const warning = sessionSkillWarning(skill, rootCwd);
  const location = sessionSkillLocation(skill, rootCwd);
  return (
    <li className="min-w-0">
      <button
        ref={buttonRef}
        type="button"
        aria-label={`${skill.name}（${groupLabel}）を /skill: として入力`}
        onClick={() => onSelect(skill.name)}
        // 説明は 2 行で切るので、全文と置き場は title へ逃がす (hover で読める)
        title={[skill.description, location, warning].filter((line) => Boolean(line)).join("\n")}
        className="grid w-full min-w-0 cursor-pointer content-center gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-hover active:bg-accent-wash singleColumn:min-h-14 singleColumn:py-2.5"
      >
        <span className="min-w-0 text-xs font-medium break-words text-ink-strong singleColumn:text-sm">
          {skill.name}
        </span>
        {skill.description ? (
          <span className="line-clamp-2 min-w-0 text-2xs leading-snug text-ink-soft singleColumn:text-xs">
            {skill.description}
          </span>
        ) : null}
        {warning ? <span className="text-3xs break-words text-warn singleColumn:text-1xs">{warning}</span> : null}
      </button>
    </li>
  );
}

/** 状態の 1 行と、見出しごとの行。スクロールは呼び出し側の面が持つ */
export function SkillPickerList({
  state,
  view,
  rootCwd,
  itemRef,
  onSelect,
  onReload,
}: {
  state: SessionSkillsState;
  view: SessionSkillsView | null;
  rootCwd: string;
  /** 矢印キーの移動対象に登録する (popover の殻が使う) */
  itemRef?: (index: number) => Ref<HTMLButtonElement>;
  onSelect: (name: string) => void;
  onReload: () => void;
}) {
  const notice = sessionSkillsNotice(state);
  const noMatch = view !== null && view.total === 0 && notice === null;
  let index = 0;
  return (
    <>
      {/* テキストの末尾に再取得を流す (エラーが長いときは折り返した行の末尾に付く) */}
      {notice ? (
        <p
          className={cn(
            "px-2 pt-2 text-2xs break-words singleColumn:text-xs",
            notice.warn ? "text-warn" : "text-ink-faint",
          )}
        >
          {notice.text}
          {notice.retry ? (
            <button
              type="button"
              onClick={onReload}
              className="ml-1.5 cursor-pointer rounded-full border border-line bg-raised px-2 py-0.5 align-baseline text-2xs text-ink-soft transition-colors hover:border-accent/50 hover:text-accent-text singleColumn:min-h-11 singleColumn:px-4 singleColumn:text-xs"
            >
              再取得
            </button>
          ) : null}
        </p>
      ) : null}
      <p
        role="status"
        className={cn("text-2xs text-ink-faint singleColumn:text-xs", noMatch ? "px-2 pt-2" : "sr-only")}
      >
        {noMatch ? SESSION_SKILL_NO_MATCH_NOTE : ""}
      </p>
      {view?.groups.map((group) => (
        <section key={group.key} aria-label={group.label} className="min-w-0">
          <div className="sticky top-0 z-1 flex items-center gap-1 bg-panel px-2 pt-2 pb-1 text-3xs tracking-wide text-ink-faint singleColumn:text-1xs">
            {group.github ? <GitHubIcon /> : null}
            <span className="min-w-0 truncate">{group.label}</span>
            <span className="ml-auto shrink-0 text-ink-ghost tabular-nums">{group.skills.length} 件</span>
          </div>
          <ul className="grid min-w-0">
            {group.skills.map((skill) => (
              <SkillRow
                key={skill.name}
                skill={skill}
                rootCwd={rootCwd}
                groupLabel={group.label}
                buttonRef={itemRef?.(index++)}
                onSelect={onSelect}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

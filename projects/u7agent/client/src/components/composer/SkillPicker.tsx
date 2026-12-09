import { useCallback, useEffect, useId, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import {
  SESSION_SKILL_BODY_NOTE,
  SESSION_SKILL_DISABLED_NOTE,
  SESSION_SKILL_FILTER_LABEL,
  SESSION_SKILL_GROUP_LABEL,
  SESSION_SKILL_NO_MATCH_NOTE,
  SESSION_SKILL_UNAVAILABLE_NOTE,
  sessionSkillLocation,
  sessionSkillRepoCountLabel,
  sessionSkillsNotice,
  sessionSkillsView,
  sessionSkillWarning,
  skillCommandText,
  type SessionSkillSourceGroup,
} from "../../lib/sessionSkills";
import { normalizeQuery } from "../../lib/settingsSearch";
import { skillPickerLayout, skillPickerLeft, skillPickerTop, skillPickerWidth } from "../../lib/skillPicker";
import { POPOVER_MARGIN } from "../../lib/popoverPlacement";
import { usePopoverShell, type PopoverPlaceInput } from "../../hooks/usePopoverShell";
import type { SessionSkillsState } from "../../hooks/useSessionSkills";
import type { SessionSkillInfo } from "../../types";
import { ChevronIcon, GitHubIcon, SearchIcon, SkillListIcon } from "../icons";

/** 1 行分。同名は優先順位で一意に解決されるため、行の識別は名前で足りる */
function SessionSkillRow({
  skill,
  rootCwd,
  groupLabel,
  onSelect,
}: {
  skill: SessionSkillInfo;
  rootCwd: string;
  groupLabel: string;
  onSelect: (name: string) => void;
}) {
  const warning = sessionSkillWarning(skill, rootCwd);
  const location = sessionSkillLocation(skill, rootCwd);
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-label={skill.name + "（" + groupLabel + "）を /skill: として入力"}
        onClick={() => onSelect(skill.name)}
        // 説明は 1 行に切るので、全文と置き場は title へ逃がす (hover で読める)
        title={[skill.description, location, warning].filter((line) => Boolean(line)).join("\n")}
        className="grid w-full min-w-0 cursor-pointer gap-0.5 rounded-md border border-line bg-raised px-2 py-1.5 text-left transition-colors hover:border-accent/50 hover:bg-raised singleColumn:min-h-11"
      >
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="min-w-0 truncate text-xs font-medium text-ink-strong singleColumn:text-sm">
            {skill.name}
          </span>
          <span className="ml-auto shrink-0 font-mono text-3xs text-ink-ghost singleColumn:text-1xs">
            {skillCommandText(skill.name).trim()}
          </span>
        </span>
        {skill.description ? (
          <span className="min-w-0 truncate text-2xs text-ink-soft singleColumn:text-xs">{skill.description}</span>
        ) : null}
        {warning ? <span className="text-3xs text-warn singleColumn:text-1xs">{warning}</span> : null}
        {skill.disableModelInvocation ? (
          <span className="text-3xs text-ink-faint singleColumn:text-1xs">{SESSION_SKILL_DISABLED_NOTE}</span>
        ) : null}
      </button>
    </li>
  );
}

/** スコープ 1 つの見出しと行。空なら何も出さない */
function SessionSkillGroup({
  label,
  skills,
  rootCwd,
  onSelect,
}: {
  label: string;
  skills: SessionSkillInfo[];
  rootCwd: string;
  onSelect: (name: string) => void;
}) {
  if (skills.length === 0) return null;
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex items-baseline gap-1 font-sans text-3xs tracking-wide text-ink-faint uppercase singleColumn:text-1xs">
        <span>{label}</span>
        <span className="ml-auto text-ink-ghost tabular-nums">{skills.length} 件</span>
      </div>
      <ul className="grid min-w-0 gap-1">
        {skills.map((skill) => (
          <SessionSkillRow
            key={skill.scope + ":" + skill.name}
            skill={skill}
            rootCwd={rootCwd}
            groupLabel={label}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </div>
  );
}

/** GitHub 同期のリポジトリ 1 つ分。行の同期元は見出しが持つので、行には出さない */
function SessionSkillSourceGroupView({
  group,
  rootCwd,
  onSelect,
}: {
  group: SessionSkillSourceGroup;
  rootCwd: string;
  onSelect: (name: string) => void;
}) {
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex items-baseline gap-1 px-1 font-sans text-3xs tracking-wide text-ink-faint singleColumn:text-1xs">
        <GitHubIcon />
        <span className="min-w-0 truncate">{group.label}</span>
        <span className="ml-auto shrink-0 text-ink-ghost tabular-nums">{group.skills.length} 件</span>
      </div>
      <ul className="grid min-w-0 gap-1">
        {group.skills.map((skill) => (
          <SessionSkillRow
            key={skill.scope + ":" + skill.name}
            skill={skill}
            rootCwd={rootCwd}
            groupLabel={SESSION_SKILL_GROUP_LABEL.github}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * チャットのスキルピッカー。行に置くと開閉でコンポーザーが伸びるため popover (top layer) に出し、
 * 開閉は native popover に任せる (常時 mount。位置は lib/skillPicker.ts。docs/ui-layout.md)。
 */
export function SkillPicker({
  state,
  rootCwd,
  singleColumn,
  open,
  onOpenChange,
  onSelect,
  onReload,
}: {
  state: SessionSkillsState;
  /** ワークスペース root の絶対パス (health.cwd)。場所を root 相対で示すのに使う */
  rootCwd: string;
  singleColumn: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (name: string) => void;
  onReload: () => void;
}) {
  const pickerId = useId();
  const githubId = pickerId + "-github";
  // 本文と注記の高さは place / size が測るので、要素はここで持つ (popover の開閉は hook が持つ)
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const footerRef = useRef<HTMLParagraphElement | null>(null);
  const searchRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const [githubOpen, setGithubOpen] = useState(false);
  const view = state.status === "ready" ? sessionSkillsView(state.skills, query) : null;
  const queryActive = normalizeQuery(query) !== "";
  const showSearch = state.status === "ready" && state.skills.length > 0;
  const notice = sessionSkillsNotice(state);
  const enabled = state.status !== "unavailable";
  // 失敗している間はトリガーを warn 色にし、理由を title へ出す (開かなくても気付ける。本文の 1 行と同じ文言)
  const triggerTitle =
    state.status === "unavailable"
      ? SESSION_SKILL_UNAVAILABLE_NOTE
      : notice?.warn
        ? `スキル一覧（${notice.text}）`
        : "スキル一覧（選択で /skill: を入力）";

  /**
   * 幅と高さの上限を先に確定させる (折り返しと内部スクロールが決まり rect が最終の大きさになる)。
   * 上限はスクロールする本文に当て、検索欄と注記の高さは本文から引いて残す (popover は flex にできない)。
   */
  const sizePicker = useCallback(
    ({ popover, trigger, viewport }: PopoverPlaceInput) => {
      if (trigger === null) return;
      const anchor = trigger.getBoundingClientRect();
      const { maxHeight } = skillPickerLayout(anchor, viewport, singleColumn);
      popover.style.width = `${skillPickerWidth(viewport.width)}px`;
      const chrome =
        (searchRef.current?.getBoundingClientRect().height ?? 0) +
        (footerRef.current?.getBoundingClientRect().height ?? 0) +
        2;
      if (bodyRef.current !== null) bodyRef.current.style.maxHeight = `${Math.max(0, maxHeight - chrome)}px`;
    },
    [singleColumn],
  );

  const place = useCallback(
    ({ popover, trigger, viewport }: PopoverPlaceInput) => {
      if (trigger === null) return null;
      const anchor = trigger.getBoundingClientRect();
      const width = skillPickerWidth(viewport.width);
      const { above } = skillPickerLayout(anchor, viewport, singleColumn);
      return {
        left: skillPickerLeft(anchor, width, viewport.width),
        top: skillPickerTop(anchor, popover.getBoundingClientRect().height, above, viewport.height),
      };
    },
    [singleColumn],
  );

  // 開いた直後の焦点はトリガーに残す (一覧は Tab で入る)。開閉は親が持ち、標準の close も
  // `onOpenChange` で伝わる
  const { triggerProps, popoverProps, containerProps, close } = usePopoverShell(place, POPOVER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close: closeNow }) => closeNow(),
    size: sizePicker,
    // 開いた直後の焦点はトリガーに残す (一覧は Tab で入る)
    openFocus: () => null,
    onOpenChange,
  });

  /** 一覧の選択はコマンドの挿入だけ。本文の展開は送信時に BFF が行う (docs/api-session-turns.md) */
  const select = (name: string) => {
    close();
    onSelect(name);
  };

  // 親から畳まれたとき (送信の成立) だけ閉じる。開くのはトリガーだけにする
  // (再取得の完了などの再描画で勝手に開き直さない)
  useEffect(() => {
    if (!open) close();
  }, [close, open]);

  // 閉じたら絞り込みと折りたたみを戻す (次に開いたときは全件から探せる)
  useEffect(() => {
    if (!open) {
      setQuery("");
      setGithubOpen(false);
    }
  }, [open]);

  // 検索中は一致が畳まれて隠れないよう開く (入力を消しても開いたまま)
  useEffect(() => {
    if (normalizeQuery(query) !== "") setGithubOpen(true);
  }, [query]);

  return (
    // トリガーとポップアップを 1 つのフォーカス範囲として扱う (display: contents は行の flex 配置を変えない)
    <span className="contents" {...containerProps}>
      <button
        type="button"
        {...triggerProps}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={pickerId}
        aria-label="スキル一覧"
        title={triggerTitle}
        popoverTarget={pickerId}
        popoverTargetAction="toggle"
        disabled={!enabled}
        className={cn(
          "grid shrink-0 cursor-pointer place-items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-45",
          singleColumn ? "size-9" : "size-7",
          state.status === "error" || (state.status === "ready" && state.reloadError !== undefined)
            ? "border-warn/50 text-warn"
            : open
              ? "border-accent/50 bg-accent-wash text-accent-text"
              : "border-line bg-raised text-ink-faint hover:text-ink-soft",
        )}
      >
        <SkillListIcon />
      </button>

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
        {showSearch ? (
          <div ref={searchRef} className="px-2.5 pt-2">
            <div className="flex items-center gap-1.5">
              <label className="relative block min-w-0 flex-1">
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-y-0 left-2 grid place-items-center text-ink-faint"
                >
                  <SearchIcon />
                </span>
                <input
                  type="search"
                  className="min-h-8 w-full rounded-md border border-line bg-raised py-1 pr-2 pl-8 text-2xs text-ink transition-colors outline-none focus:border-focus singleColumn:min-h-11 singleColumn:text-xs"
                  value={query}
                  aria-label={SESSION_SKILL_FILTER_LABEL}
                  placeholder={SESSION_SKILL_FILTER_LABEL}
                  autoComplete="off"
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    // Enter は外側の composer form を送信させない。IME の確定は妨げない
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
                    // Home / End は caret の移動に使う (popover 殻が既定動作を止めるため)
                    if (event.key === "Home" || event.key === "End") event.stopPropagation();
                  }}
                />
              </label>
              {queryActive ? (
                <span
                  className="shrink-0 text-3xs text-ink-ghost tabular-nums singleColumn:text-1xs"
                  aria-live="polite"
                >
                  {view?.total ?? 0} 件
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        <div ref={bodyRef} className="grid min-w-0 scrollbar-thin gap-2 overflow-x-hidden overflow-y-auto px-2.5 py-2">
          {/* 状態の 1 行。テキストの末尾に再取得を流す (エラーが長いときは折り返した行の末尾に付く) */}
          {notice ? (
            <p
              className={cn("text-2xs break-words singleColumn:text-xs", notice.warn ? "text-warn" : "text-ink-faint")}
            >
              {notice.text}
              {notice.retry ? (
                <button
                  type="button"
                  onClick={onReload}
                  className="ml-1.5 cursor-pointer rounded-full border border-line bg-raised px-2 py-0.5 align-baseline text-2xs text-ink-soft transition-colors hover:border-accent/50 hover:text-accent-text singleColumn:text-xs"
                >
                  再取得
                </button>
              ) : null}
            </p>
          ) : null}

          {queryActive && view?.total === 0 ? (
            <p className="text-2xs text-ink-faint singleColumn:text-xs">{SESSION_SKILL_NO_MATCH_NOTE}</p>
          ) : null}

          {view ? (
            <>
              <SessionSkillGroup
                label={SESSION_SKILL_GROUP_LABEL.project}
                skills={view.project}
                rootCwd={rootCwd}
                onSelect={select}
              />
              <SessionSkillGroup
                label={SESSION_SKILL_GROUP_LABEL.common}
                skills={view.common}
                rootCwd={rootCwd}
                onSelect={select}
              />
              {view.sources.length > 0 ? (
                <div className="grid min-w-0 gap-1">
                  <button
                    type="button"
                    aria-expanded={githubOpen}
                    aria-controls={githubOpen ? githubId : undefined}
                    onClick={() => setGithubOpen((current) => !current)}
                    className="flex min-h-8 min-w-0 cursor-pointer items-center gap-1 rounded-md px-1 text-left font-sans text-3xs tracking-wide text-ink-faint transition-colors hover:text-ink-soft singleColumn:min-h-11 singleColumn:text-1xs"
                  >
                    <span
                      className={cn(
                        "shrink-0 text-ink-faint transition-transform motion-reduce:transition-none",
                        githubOpen && "rotate-90",
                      )}
                    >
                      <ChevronIcon />
                    </span>
                    <span>{SESSION_SKILL_GROUP_LABEL.github}</span>
                    <span className="text-ink-ghost">{sessionSkillRepoCountLabel(view.sources.length)}</span>
                    <span className="ml-auto shrink-0 text-ink-ghost tabular-nums">{view.githubCount} 件</span>
                  </button>
                  {githubOpen ? (
                    <div id={githubId} className="grid min-w-0 gap-1">
                      {view.sources.map((source) => (
                        <SessionSkillSourceGroupView
                          key={source.repoId}
                          group={source}
                          rootCwd={rootCwd}
                          onSelect={select}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              <SessionSkillGroup
                label={SESSION_SKILL_GROUP_LABEL.builtin}
                skills={view.builtin}
                rootCwd={rootCwd}
                onSelect={select}
              />
            </>
          ) : null}
        </div>

        {view !== null && view.total > 0 ? (
          <p
            ref={footerRef}
            className="border-t border-line px-2.5 py-1.5 text-3xs text-ink-ghost singleColumn:text-1xs"
          >
            {SESSION_SKILL_BODY_NOTE}
          </p>
        ) : null}
      </div>
    </span>
  );
}

import type { ReactNode } from "react";
import type { FileSkillsState } from "../../hooks/useFileSkills";
import { ALLOWLIST_SEARCH_EMPTY_NOTE } from "../../lib/allowlistText";
import { cn } from "../../lib/cn";
import {
  BUILTIN_SKILL_GROUP_LABEL,
  BUILTIN_SKILL_OVERRIDE_NOTE,
  FILE_SKILL_ERROR_PREFIX,
  FILE_SKILL_GROUP_LABEL,
  FILE_SKILL_LIST_COMMON_EMPTY_NOTE,
  FILE_SKILL_LOADING_NOTE,
  FILE_SKILL_SCOPE_LABEL,
  FILE_SKILL_SCOPE_EMPTY_NOTE,
  fileSkillScopeCounts,
  fileSkillUsageLabel,
  fileSkillWarning,
  filterFileSkills,
  isGithubSkill,
  type FileSkillScopeTab,
} from "../../lib/fileSkills";
import { groupSkillsBySource, SKILL_SOURCE_ERROR_PREFIX } from "../../lib/skillSources";
import { skillUsageCount, type SkillUsage } from "../../lib/skillUsage";
import type { FileSkillInfo, SkillSource } from "../../types";
import { SkillListIcon, SparkleIcon } from "../icons";
import { SkillSourceSection } from "./SkillSourceSection";

export type FileSkillListProps = {
  state: FileSkillsState;
  /** スコープタブ。「すべて」では組み込みを先頭に並べる */
  scope: FileSkillScopeTab;
  /** 検索語。表示だけを絞る */
  query: string;
  /** 使用中エージェント数。カタログ未取得のときは渡さない (0 と断定しない) */
  usage?: SkillUsage;
  /** 同期元。取得できていないときは空で、同期スキルはリポジトリ名だけでまとめる */
  sources?: readonly SkillSource[];
  sourcesError?: string | null;
  onSync?: (source: SkillSource) => void;
  onUnsync?: (source: SkillSource) => void;
  /**
   * 選択中のファイルスキル。上書きされた組み込みは同名の共通行と並ぶため、名前では 1 件に定まらない。
   * 行固有の path で照合する
   */
  selectedRelativePath?: string | null;
  onSelect: (skill: FileSkillInfo) => void;
};

/** 行の右端に出す使用中エージェント数。未取得なら何も出さない */
function usageText(usage: SkillUsage | undefined, skill: FileSkillInfo): string | undefined {
  const count = skillUsageCount(usage, skill.relativePath);
  return count === undefined ? undefined : fileSkillUsageLabel(count);
}

/**
 * 共通スキル・組み込みスキル・GitHub 同期を、リポジトリ単位の sticky 見出しで並べる。同期元の一覧と
 * スキル一覧は別の応答なので、同期元が取れていないスキルも見出しだけのフォールバックで残す。
 */
export function FileSkillList({
  state,
  scope,
  query,
  usage,
  sources = [],
  sourcesError = null,
  onSync,
  onUnsync,
  selectedRelativePath = null,
  onSelect,
}: FileSkillListProps) {
  const sourceErrorNote = sourcesError ? (
    <ListNote tone="warn">
      {SKILL_SOURCE_ERROR_PREFIX}: {sourcesError}
    </ListNote>
  ) : null;

  if (state.status === "loading") {
    return (
      <>
        {sourceErrorNote}
        <ListNote>{FILE_SKILL_LOADING_NOTE}</ListNote>
      </>
    );
  }
  if (state.status === "error") {
    return (
      <>
        {sourceErrorNote}
        <ListNote tone="warn">
          {FILE_SKILL_ERROR_PREFIX}: {state.message}
        </ListNote>
      </>
    );
  }

  const counts = fileSkillScopeCounts(state.skills);
  const visible = filterFileSkills(state.skills, scope, query);
  const visiblePaths = new Set(visible.map((skill) => skill.relativePath));
  const row = (skill: FileSkillInfo) => (
    <FileSkillRow
      key={skill.path}
      skill={skill}
      usage={usageText(usage, skill)}
      selected={selectedRelativePath === skill.relativePath}
      onOpen={() => onSelect(skill)}
    />
  );
  const builtin = visible.filter((skill) => skill.scope === "builtin");
  const common = visible.filter((skill) => skill.scope !== "builtin" && !isGithubSkill(skill));
  const groups = scope === "all" || scope === "github" ? groupSkillsBySource(state.skills, sources) : [];
  const repoSections = groups
    .map((group) => ({ group, rows: group.skills.filter((skill) => visiblePaths.has(skill.relativePath)) }))
    .filter(({ group, rows }) => rows.length > 0 || (query.trim() === "" && group.source !== undefined));
  const scopeEmpty = scope === "all" ? FILE_SKILL_LIST_COMMON_EMPTY_NOTE : FILE_SKILL_SCOPE_EMPTY_NOTE[scope];

  if (builtin.length === 0 && common.length === 0 && repoSections.length === 0) {
    // 同期元だけがあり 0 件のときは見出しを残す。検索で 0 件になったときは検索外れとして案内する
    const note = query.trim() !== "" && counts[scope] > 0 ? ALLOWLIST_SEARCH_EMPTY_NOTE : scopeEmpty;
    return (
      <>
        {sourceErrorNote}
        <ListNote>{note}</ListNote>
      </>
    );
  }

  return (
    <>
      {sourceErrorNote}
      <div className="grid min-w-0">
        {builtin.length > 0 ? (
          <SkillGroup title={BUILTIN_SKILL_GROUP_LABEL} count={counts.builtin} icon={<SparkleIcon />}>
            {builtin.map(row)}
          </SkillGroup>
        ) : null}
        {common.length > 0 ? (
          <SkillGroup title={FILE_SKILL_GROUP_LABEL} count={counts.common} icon={<SkillListIcon />}>
            {common.map(row)}
          </SkillGroup>
        ) : null}
        {repoSections.map(({ group, rows }) => (
          <SkillSourceSection key={group.repoId} group={group} onSync={onSync} onUnsync={onUnsync}>
            {rows.map(row)}
          </SkillSourceSection>
        ))}
      </div>
    </>
  );
}

/** 組み込み / 手元の共通の sticky 見出し。同期元の見出しと違い、操作は持たない */
function SkillGroup({
  title,
  count,
  icon,
  children,
}: {
  title: string;
  count: number;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <div className="sticky top-0 z-10 flex min-w-0 items-center gap-2 border-y border-line bg-panel px-3 py-2">
        <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center text-ink-muted">
          {icon}
        </span>
        <h4 className="min-w-0 flex-1 truncate text-xs font-semibold text-ink-strong">{title}</h4>
        <span className="shrink-0 rounded-full border border-line bg-soft px-1.5 text-2xs leading-4 text-ink-muted">
          {count} 件
        </span>
      </div>
      <div className="grid min-w-0 gap-0.5 px-1 py-0.5">{children}</div>
    </section>
  );
}

function ListNote({ tone = "muted", children }: { tone?: "muted" | "warn"; children: ReactNode }) {
  return (
    <p className={cn("px-3 py-2 text-2xs leading-4 break-words", tone === "warn" ? "text-warn" : "text-ink-muted")}>
      {children}
    </p>
  );
}

/**
 * 行全体が本文ビューを開く button になる。読み上げ名は名前行 (名前 / スコープ / 版) に閉じ、
 * 説明・警告・使用中エージェント数は button の外へ出して行全体のクリックは overlay で保つ。
 */
function FileSkillRow({
  skill,
  usage,
  selected,
  onOpen,
}: {
  skill: FileSkillInfo;
  usage: string | undefined;
  selected: boolean;
  onOpen: () => void;
}) {
  const warning = fileSkillWarning(skill);
  const identity = (
    // 同期スキルは必ず「自動起動なし」も並ぶので、名前を切らずに補足を次の行へ送る
    <span className={cn("flex min-w-0 items-baseline gap-x-1.5", skill.source && "flex-wrap")}>
      <span className="min-w-0 truncate text-xs leading-4">{skill.name}</span>
      <span className="shrink-0 text-2xs leading-4 text-ink-ghost">{FILE_SKILL_SCOPE_LABEL[skill.scope]}</span>
      {skill.version ? <span className="shrink-0 text-2xs leading-4 text-ink-ghost">v{skill.version}</span> : null}
      {skill.disableModelInvocation ? (
        <span className="shrink-0 text-2xs leading-4 text-ink-ghost">自動起動なし</span>
      ) : null}
    </span>
  );
  return (
    <div
      data-skill-row={skill.relativePath}
      // 行全体をボタンの after が覆うので、子要素の title は hover で出ない。行に置いて全文を出す
      title={skill.description || undefined}
      className={cn(
        "relative grid min-w-0 gap-1 rounded-lg px-2 py-1.5 transition-colors",
        selected ? "bg-accent-wash text-accent-text" : "text-ink hover:bg-hover",
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <button
            type="button"
            aria-pressed={selected}
            onClick={onOpen}
            className="min-w-0 text-left after:absolute after:inset-0"
          >
            {identity}
          </button>
          <span className="truncate text-2xs leading-4 text-ink-soft">{skill.description || "説明なし"}</span>
        </div>
        {usage ? <span className="shrink-0 text-2xs leading-4 text-ink-muted">{usage}</span> : null}
      </div>
      {warning ? (
        <span className={cn("text-2xs leading-4 break-words", warning === BUILTIN_SKILL_OVERRIDE_NOTE && "text-warn")}>
          {warning}
        </span>
      ) : null}
    </div>
  );
}

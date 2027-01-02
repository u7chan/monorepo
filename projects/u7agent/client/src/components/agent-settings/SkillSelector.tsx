import { useState, type ReactNode } from "react";
import { commonSkillKey, parseGithubSkillRef } from "server/skill-source";
import type { FileSkillsState } from "../../hooks/useFileSkills";
import { allowlistCount, allowlistCountLabel, isNameAllowed } from "../../lib/agentAllowlist";
import {
  ALLOWLIST_DEFAULT_LABEL,
  ALLOWLIST_DIRTY_LABEL,
  ALLOWLIST_DISABLE_GROUP_LABEL,
  ALLOWLIST_RESET_LABEL,
  ALLOWLIST_SEARCH_EMPTY_NOTE,
} from "../../lib/allowlistText";
import {
  COMMON_SKILL_SECTION_LABEL,
  FILE_SKILL_EMPTY_NOTE,
  FILE_SKILL_ERROR_PREFIX,
  FILE_SKILL_LOADING_NOTE,
  FILE_SKILL_RELOAD_ARIA_LABEL,
  FILE_SKILL_RELOAD_LABEL,
  groupFileSkills,
} from "../../lib/fileSkills";
import { RELOAD_ABOVE_NOTE } from "../../lib/settingsNotes";
import { skillSourceName, splitSkillsBySource } from "../../lib/skillSources";
import { filterBySearch } from "../../lib/settingsSearch";
import type { BuiltinSkillInfo, FileSkillInfo } from "../../types";
import { GitHubIcon } from "../icons";
import { ReloadButton } from "../ReloadButton";
import { SettingsSearchField } from "../SettingsSearchField";
import {
  InvocationModeRow,
  NATURAL_INVOCATION_BUILTIN_SCOPE_LABEL,
  NATURAL_INVOCATION_FILE_SCOPE_LABEL,
} from "./InvocationModeRow";
import { SkillGroup } from "./SkillRow";
import { SwitchRow } from "./SwitchRow";

/** 組み込み行の見出し。ビルトインの閲覧ビューも同じ語で出す */
export const BUILTIN_SECTION_LABEL = "組み込み";
export const SKILL_SEARCH_PLACEHOLDER = "スキル名や説明で絞り込む";
export const SKILL_SEARCH_ARIA_LABEL = "スキルを絞り込む";
/**
 * 組み込み行の注記。スイッチを外すとこのエージェントの会話へ読み込まれなくなることをここ 1 箇所で伝える
 * (同梱物そのものは変更しない。docs/api-catalog.md#組み込みスキル)。
 */
export const BUILTIN_SECTION_NOTE =
  "組み込みスキルは外しても変わりません。このエージェントの会話で使わなくなるだけです。";
/** 明示リストは対象の名前だけを使う。同梱物が増えても勝手に有効にしないことを注記で知らせる */
export const BUILTIN_SKILL_EXPLICIT_NOTE =
  "選んだ組み込みスキルだけを使います。あとから増えた分は自動では選ばれません。";

/**
 * 共通スキルの注記。行の「自動起動なし」(`disable-model-invocation`) とは別で、スイッチを外すと
 * このエージェントの会話へ読み込まれなくなることを伝える (共通スキルのファイルは変えない)。
 */
export const COMMON_SKILL_SECTION_NOTE =
  "共通スキルは外してもファイルは消えません。このエージェントの会話で使わなくなるだけです。";
/** 明示リストは対象の名前だけを使う。一覧が後から増えても勝手に有効にしないことを注記で知らせる */
export const COMMON_SKILL_EXPLICIT_NOTE = "選んだ共通スキルだけを使います。あとから増えた分は自動では選ばれません。";
/** ファイル側の起動モードがどこまでを対象にするかの注記 (docs/api-catalog.md#自然文での発火) */
export const FILE_INVOCATION_SCOPE_NOTE =
  "ユーザー作成側は、共通スキル（ワークスペース直下の .agents/skills）が対象です。GitHub 同期のスキルは常に明示起動だけです。";

/** 保存名のうち一覧に無いもの (削除・改名・同期の解除)。落とさず残すので、自動では直らないことを知らせる */
function commonSkillMissingNote(names: string[]): string {
  const shown = names.map((name) => {
    const ref = parseGithubSkillRef(name);
    return ref ? `${ref.name}（GitHub 同期）` : name;
  });
  return `見つかりません: ${shown.join("、")}（削除・改名や同期の解除があっても、保存した指定はそのまま残ります）`;
}

/** 組み込み側の同じ注記。同梱物が入れ替わったときに保存名が残ることを知らせる */
function builtinSkillMissingNote(names: string[]): string {
  return `見つかりません: ${names.join("、")}（同梱物が入れ替わっても、保存した名前はそのまま残ります）`;
}

function missingOf(names: string[] | null | undefined, visible: readonly string[]): string[] {
  if (!Array.isArray(names)) return [];
  return names.filter((name) => !visible.includes(name));
}

/**
 * エージェント編集のスキルタブ。1 枚のパネルに「組み込み → 共通 → リポジトリごとの GitHub 同期」の順で積む。検索は表示だけを絞り、
 * 切替と一括操作の母集合・件数は未絞込の visible 行で数える。
 */
export function SkillSelector({
  builtinSkills,
  fileSkills,
  onReloadFileSkills,
  commonSkillNames,
  builtinSkillNames,
  onToggleCommonSkill,
  onToggleBuiltinSkill,
  onDisableCommonSkills,
  onDisableBuiltinSkills,
  onResetSkills,
  allowNaturalInvocationBuiltin,
  onToggleNaturalInvocationBuiltin,
  allowNaturalInvocationFile,
  onToggleNaturalInvocationFile,
}: {
  /** アプリに同梱する組み込みスキル。エージェント定義の許可リストで外せるので、スイッチ行で出す */
  builtinSkills: BuiltinSkillInfo[];
  /** 共通スキル (`.agents/skills`) の取得状態。取得できないときは行を出さず、理由だけを出す */
  fileSkills: FileSkillsState;
  onReloadFileSkills: () => void;
  /** undefined = 未指定 (全可視)、null = 解除 (全可視)、配列 = 明示リスト ([] はすべて OFF) */
  commonSkillNames?: string[] | null;
  builtinSkillNames?: string[] | null;
  onToggleCommonSkill: (name: string, checked: boolean) => void;
  onToggleBuiltinSkill: (name: string, checked: boolean) => void;
  /** 渡した行 (手動の共通 / リポジトリ 1 つ分) だけを外す */
  onDisableCommonSkills: (names: string[]) => void;
  onDisableBuiltinSkills: () => void;
  /** 明示リストを null へ戻す (既定 = 全可視) */
  onResetSkills: () => void;
  /** true = 自然文でも発火する (既定)。false なら組み込みスキルは /skill: とスキルボタンだけ */
  allowNaturalInvocationBuiltin: boolean;
  onToggleNaturalInvocationBuiltin: (allowed: boolean) => void;
  /** 共通スキル側の同じスイッチ。組み込み側とは独立 */
  allowNaturalInvocationFile: boolean;
  onToggleNaturalInvocationFile: (allowed: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  // 一覧 API は共通 (user) と組み込みだけを返すので、組み込みを除いた側がそのまま共通スキル
  const commonSkills = fileSkills.status === "ready" ? groupFileSkills(fileSkills.skills).common : [];
  const commonVisible = commonSkills.map(commonSkillKey);
  const builtinVisible = builtinSkills.map((skill) => skill.name);
  const commonCount = allowlistCount(commonSkillNames, commonVisible);
  const builtinCount = allowlistCount(builtinSkillNames, builtinVisible);
  const explicit = Array.isArray(commonSkillNames) || Array.isArray(builtinSkillNames);
  const total = commonCount.total + builtinCount.total;
  const used = commonCount.used + builtinCount.used;
  const missingCommonNames = missingOf(commonSkillNames, commonVisible);
  const missingBuiltinNames = missingOf(builtinSkillNames, builtinVisible);

  const { manual, repos } = splitSkillsBySource(commonSkills);

  const builtinRows = filterBySearch(builtinSkills, query, (skill: BuiltinSkillInfo) => [
    skill.name,
    skill.description,
  ]);
  const commonGroup = ({
    key,
    label,
    icon,
    skills,
    toggleScope,
  }: {
    key: string;
    label: string;
    icon?: ReactNode;
    skills: FileSkillInfo[];
    /** 同名の行が別グループにも並ぶので、読み上げ名で区別する (表示は変えない) */
    toggleScope: string;
  }) => {
    const names = skills.map(commonSkillKey);
    const count = allowlistCount(commonSkillNames, names);
    const rows = filterBySearch(skills, query, (skill) => [
      skill.name,
      skill.description,
      ...(skill.source ? [skillSourceName(skill.source)] : []),
    ]);
    return (
      <SkillGroup
        key={key}
        divider
        icon={icon}
        label={label}
        countText={allowlistCountLabel(count)}
        actions={
          count.used > 0 ? (
            <button type="button" className="link-quiet" onClick={() => onDisableCommonSkills(names)}>
              {ALLOWLIST_DISABLE_GROUP_LABEL}
            </button>
          ) : undefined
        }
      >
        {skills.length === 0 ? (
          <p className="px-2.5 text-2xs leading-4 text-ink-faint">{FILE_SKILL_EMPTY_NOTE}</p>
        ) : rows.length === 0 ? (
          <p className="px-2.5 text-2xs leading-4 text-ink-faint">{ALLOWLIST_SEARCH_EMPTY_NOTE}</p>
        ) : (
          rows.map((skill) => (
            <SwitchRow
              key={skill.path}
              name={skill.name}
              description={skill.description || ""}
              checked={isNameAllowed(commonSkillNames, commonVisible, commonSkillKey(skill))}
              onToggle={(checked) => onToggleCommonSkill(commonSkillKey(skill), checked)}
              toggleLabel={`${toggleScope} ${skill.name} を使う`}
              // モデルが自分からは起動しないというスキル側の性質。外すスイッチとは別物なので語を分ける
              badge={skill.disableModelInvocation ? "自動起動なし" : undefined}
            />
          ))
        )}
      </SkillGroup>
    );
  };

  return (
    <div className="grid min-w-0 content-start gap-2.5">
      <AllowlistStatus used={used} total={total} dirty={explicit} onReset={explicit ? onResetSkills : undefined} />
      <SettingsSearchField
        value={query}
        onChange={setQuery}
        placeholder={SKILL_SEARCH_PLACEHOLDER}
        ariaLabel={SKILL_SEARCH_ARIA_LABEL}
      />
      {/* 行の「使用」とは別の軸。ON = 自然文でも発火、OFF = /skill: とスキルボタンだけ。スコープごとに独立 */}
      <div className="grid gap-1.5">
        <InvocationModeRow
          scopeLabel={NATURAL_INVOCATION_BUILTIN_SCOPE_LABEL}
          allowNaturalInvocation={allowNaturalInvocationBuiltin}
          onChange={onToggleNaturalInvocationBuiltin}
        />
        {/* ファイル一覧の取得状態と起動モードは別の設定なので、一覧が取れなくても行は残す */}
        <InvocationModeRow
          scopeLabel={NATURAL_INVOCATION_FILE_SCOPE_LABEL}
          allowNaturalInvocation={allowNaturalInvocationFile}
          onChange={onToggleNaturalInvocationFile}
        />
        <p className="text-2xs leading-4 break-words text-ink-faint">{FILE_INVOCATION_SCOPE_NOTE}</p>
      </div>
      <div className="grid gap-2 rounded-lg border border-line bg-soft px-2.5 py-2">
        {fileSkills.status === "loading" ? (
          <p className="text-2xs leading-4 break-words text-ink-muted">{FILE_SKILL_LOADING_NOTE}</p>
        ) : null}
        {fileSkills.status === "error" ? (
          // 行ごと消すと「このエージェントには共通スキルが無い」と読めるので、取得できていない理由を出す
          <>
            <div className="flex items-baseline justify-between gap-2">
              <p className="min-w-0 text-2xs leading-4 break-words text-warn">
                {FILE_SKILL_ERROR_PREFIX}: {fileSkills.message}
              </p>
              <ReloadButton size="sm" onClick={onReloadFileSkills} aria-label={FILE_SKILL_RELOAD_ARIA_LABEL}>
                {FILE_SKILL_RELOAD_LABEL}
              </ReloadButton>
            </div>
            <p className="text-2xs leading-4 break-words text-ink-muted">{RELOAD_ABOVE_NOTE}</p>
          </>
        ) : null}
        <SkillGroup
          label={BUILTIN_SECTION_LABEL}
          countText={allowlistCountLabel(builtinCount)}
          actions={
            builtinCount.used > 0 ? (
              <button type="button" className="link-quiet" onClick={onDisableBuiltinSkills}>
                {ALLOWLIST_DISABLE_GROUP_LABEL}
              </button>
            ) : undefined
          }
        >
          {builtinSkills.length === 0 ? (
            <p className="px-2.5 text-2xs leading-4 text-ink-faint">組み込みスキルはありません。</p>
          ) : builtinRows.length === 0 ? (
            <p className="px-2.5 text-2xs leading-4 text-ink-faint">{ALLOWLIST_SEARCH_EMPTY_NOTE}</p>
          ) : (
            builtinRows.map((skill) => (
              <SwitchRow
                key={skill.name}
                name={skill.name}
                description={skill.description}
                badge={skill.version ? `v${skill.version}` : undefined}
                checked={isNameAllowed(builtinSkillNames, builtinVisible, skill.name)}
                onToggle={(checked) => onToggleBuiltinSkill(skill.name, checked)}
                // 同名の共通行と並ぶので、読み上げ名にスコープを付ける (表示は変えない)
                toggleLabel={`${BUILTIN_SECTION_LABEL}スキル ${skill.name} を使う`}
              />
            ))
          )}
        </SkillGroup>
        {missingBuiltinNames.length > 0 ? (
          <p className="text-2xs leading-4 break-words text-ink-faint">
            {builtinSkillMissingNote(missingBuiltinNames)}
          </p>
        ) : null}
        <div className="grid gap-1">
          <p className="text-2xs leading-4 break-words text-ink-faint">{BUILTIN_SECTION_NOTE}</p>
          {Array.isArray(builtinSkillNames) ? (
            <p className="text-2xs leading-4 break-words text-ink-faint">{BUILTIN_SKILL_EXPLICIT_NOTE}</p>
          ) : null}
        </div>
        {fileSkills.status === "ready" ? (
          <>
            {manual.length > 0 || repos.length === 0
              ? commonGroup({
                  key: "manual",
                  label: COMMON_SKILL_SECTION_LABEL,
                  skills: manual,
                  toggleScope: `${COMMON_SKILL_SECTION_LABEL}スキル`,
                })
              : null}
            {repos.map((repo) =>
              commonGroup({
                key: `github:${repo.repoId}`,
                label: repo.name,
                icon: <GitHubIcon />,
                skills: repo.skills,
                toggleScope: `${repo.name} のスキル`,
              }),
            )}
          </>
        ) : null}
        {fileSkills.status === "ready" ? (
          <>
            {missingCommonNames.length > 0 ? (
              <p className="text-2xs leading-4 break-words text-ink-faint">
                {commonSkillMissingNote(missingCommonNames)}
              </p>
            ) : null}
            <div className="grid gap-1">
              <p className="text-2xs leading-4 break-words text-ink-faint">{COMMON_SKILL_SECTION_NOTE}</p>
              {Array.isArray(commonSkillNames) ? (
                <p className="text-2xs leading-4 break-words text-ink-faint">{COMMON_SKILL_EXPLICIT_NOTE}</p>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * スキル / ツールのタブ上部に出す件数と既定からの変更。`used` は未絞込の visible 行での割当件数で、
 * スキル一覧の「使用中エージェント数」(実効) とは数え方が違うため、タブ側では「割当」と添える。
 */
export function AllowlistStatus({
  used,
  total,
  dirty,
  onReset,
}: {
  used: number;
  total: number;
  dirty: boolean;
  onReset?: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
      <span className="flex min-w-0 items-baseline gap-1.5 text-2xs text-ink-muted">
        <span className="font-semibold text-ink">
          使用 {used} / 全 {total}
        </span>
        <span className="text-ink-faint">{dirty ? ALLOWLIST_DIRTY_LABEL : ALLOWLIST_DEFAULT_LABEL}</span>
      </span>
      {onReset ? (
        <button type="button" className="link-quiet min-h-9 shrink-0 px-1 text-2xs" onClick={onReset}>
          {ALLOWLIST_RESET_LABEL}
        </button>
      ) : null}
    </div>
  );
}

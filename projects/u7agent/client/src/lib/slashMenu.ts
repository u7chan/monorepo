/** 入力欄の `/` 補完の候補・絞り込み・選択後の本文。キーと描画は `hooks/useSlashMenu.ts` / `components/composer/SlashMenu.tsx` */
import { composerMenuSections, type ComposerMenuInput } from "./composerMenu";
import {
  knownSkillOf,
  sessionSkillsNotice,
  sessionSkillsView,
  skillCommandText,
  splitLeadingSkillCommands,
} from "./sessionSkills";
import { matchesQuery, normalizeQuery } from "./settingsSearch";

export type SlashCommandKind = "new" | "compact" | "reset-context";

export type SlashCommand = {
  kind: SlashCommandKind;
  name: string;
  label: string;
  /** 押せないときは理由が入る */
  description: string;
  disabled: boolean;
};

export type SlashItem =
  | ({ type: "command"; key: string } & SlashCommand)
  | { type: "skill"; key: string; name: string; label: string; description: string; disabled: false };

export type SlashSection = {
  key: string;
  label: string;
  github: boolean;
  kind: "commands" | "skills";
  items: SlashItem[];
};

export type SlashMenu = {
  sections: SlashSection[];
  items: SlashItem[];
  /** スキルを出せない理由や読込中の 1 行 */
  notice: { text: string; warn: boolean } | null;
};

const SKILL_PREFIX = "skill:";

const COMMAND_NAMES = { compact: "/compact", "reset-context": "/clear" } as const;

/** 可否と理由は「＋」メニューと同じ判定を使う。元に戻せない履歴のクリアは打ち間違いを避けて載せない */
export function slashCommands(input: ComposerMenuInput): SlashCommand[] {
  const commands: SlashCommand[] = [
    { kind: "new", name: "/new", label: "新しい会話", description: "新しい会話を始めます", disabled: false },
  ];
  for (const { kind, label, description = "", disabled = false } of composerMenuSections(input).flat()) {
    if (kind !== "compact" && kind !== "reset-context") continue;
    commands.push({ kind, name: COMMAND_NAMES[kind], label, description, disabled });
  }
  return commands;
}

/** 本文全体がコマンドだけのときの一致。後ろに文章が続けば普通の文章として扱う */
export function exactSlashCommand(value: string, commands: readonly SlashCommand[]): SlashCommand | undefined {
  const text = value.trim();
  return commands.find((command) => command.name === text);
}

type SlashToken = {
  /** `/` の後ろ */
  query: string;
  lead: string;
  after: string;
  leadingSkills: string[];
};

/** カーソルが、本文の先頭か先頭に並ぶ `/skill:` の直後にある `/…` の末尾にあるときだけ補完の対象にする */
function slashToken(value: string, caret: number, skills: ComposerMenuInput["skills"]): SlashToken | null {
  const text = value.trimStart();
  // 一覧が無い間の knownSkillOf はすべて既知とみなし、書きかけの名前まで確定扱いにする
  const isKnown = skills.status === "ready" ? knownSkillOf(skills) : () => false;
  const { names, lead, rest } = splitLeadingSkillCommands(text, isKnown);
  const token = /^\/\S*/.exec(rest)?.[0];
  if (token === undefined) return null;
  if (caret !== value.length - rest.length + token.length) return null;
  return { query: token.slice(1), lead, after: rest.slice(token.length), leadingSkills: names };
}

function skillSections(token: SlashToken, input: ComposerMenuInput, recentSkills: readonly string[]): SlashSection[] {
  if (input.skills.status !== "ready") return [];
  const query = normalizeQuery(token.query);
  // `/sk` のように `skill:` を打っている途中は、全件を残したまま名前の一致を上に出す
  const typingPrefix = SKILL_PREFIX.startsWith(query);
  const term = query.startsWith(SKILL_PREFIX) ? query.slice(SKILL_PREFIX.length) : query;
  const view = sessionSkillsView(input.skills.skills, typingPrefix ? "" : term, recentSkills);
  const rank = (name: string) => {
    const lower = name.toLowerCase();
    return lower.startsWith(term) ? 0 : lower.includes(term) ? 1 : 2;
  };
  const sections: { section: SlashSection; best: number }[] = [];
  for (const group of view.groups) {
    const sorted = group.skills
      .filter((skill) => !token.leadingSkills.includes(skill.name))
      .sort((a, b) => rank(a.name) - rank(b.name));
    const top = sorted[0];
    if (top === undefined) continue;
    // 「最近使った」は元のセクションにも同じスキルが残るため、option の key / id を分ける
    const keyPrefix = group.key === "recent" ? "recent:skill:" : "skill:";
    const items: SlashItem[] = sorted.map((skill) => ({
      type: "skill",
      key: `${keyPrefix}${skill.name}`,
      name: skill.name,
      label: `/skill:${skill.name}`,
      description: skill.description,
      disabled: false,
    }));
    sections.push({
      section: {
        key: `skills:${group.key}`,
        label: group.label,
        github: group.github,
        kind: "skills",
        items,
      },
      best: rank(top.name),
    });
  }
  return sections.sort((a, b) => a.best - b.best).map(({ section }) => section);
}

/** 候補。出すものが無ければ null (Enter は通常の送信になる) */
export function slashMenu(
  value: string,
  caret: number,
  input: ComposerMenuInput,
  recentSkills: readonly string[] = [],
): SlashMenu | null {
  const token = slashToken(value, caret, input.skills);
  if (token === null) return null;
  const query = normalizeQuery(token.query);
  const commandsAllowed = token.lead === "" && token.after.trim() === "";
  const commands = commandsAllowed
    ? slashCommands(input)
        .filter((command) => command.name.startsWith(`/${query}`) || matchesQuery(query, [command.label]))
        .map((command): SlashItem => ({ type: "command", key: command.name, ...command }))
    : [];
  const skills = skillSections(token, input, recentSkills);
  const notice = query === "" || query.startsWith(SKILL_PREFIX) ? sessionSkillsNotice(input.skills) : null;
  const sections: SlashSection[] = [];
  if (commands.length > 0)
    sections.push({ key: "commands", label: "コマンド", github: false, kind: "commands", items: commands });
  if (skills.length > 0) sections.push(...skills);
  else if (notice !== null) sections.push({ key: "skills", label: "スキル", github: false, kind: "skills", items: [] });
  const items = sections.flatMap((section) => section.items);
  if (items.length === 0 && notice === null) return null;
  return { sections, items, notice };
}

/** 打ちかけの `/…` を選んだスキルへ置き換える。後ろの本文は残す */
export function completeSlashSkill(
  value: string,
  caret: number,
  skills: ComposerMenuInput["skills"],
  name: string,
): { value: string; caret: number } | null {
  const token = slashToken(value, caret, skills);
  if (token === null) return null;
  const head = `${token.lead}${skillCommandText(name)}`;
  // 改行だけでは続けて打つ引数が名前につながるため、空白で始まるときだけ既存の区切りを使う
  const after = /^[ \t]/.test(token.after) ? token.after.slice(1) : token.after;
  return { value: `${head}${after}`, caret: head.length };
}

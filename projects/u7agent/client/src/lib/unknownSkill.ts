/** 送信しても発動しない先頭の `/skill:` を、入力欄の注意にする (docs/api-session-turns.md)。 */
import { splitLeadingSkillCommands, type KnownSkill, type SessionSkillsState } from "./sessionSkills";

/** 入力がこれだけ止まったら、書きかけの名前も確定とみなす */
export const SKILL_TYPING_SETTLE_MS = 600;

const MAX_SHOWN_NAME_CHARS = 40;
const MAX_SHOWN_BLOCKED = 3;

/** 発動しない指定。`blocked` は後ろに並び、`unknown` で展開が打ち切られるために発動しない名前 */
export type UnknownSkill = { unknown: string; blocked: string[] };

/**
 * 先頭に並ぶ `/skill:` から最初の未知の名前を探す。`typingCaret` は入力中のカーソル位置で、
 * そこに接する名前は書きかけとして判定しない (null は入力が止まっている)。
 */
export function findUnknownSkill(
  value: string,
  isKnown: KnownSkill,
  typingCaret: number | null = null,
): UnknownSkill | null {
  const { rest } = splitLeadingSkillCommands(value.trimStart(), isKnown);
  const start = value.length - rest.length;
  const names: string[] = [];
  for (const match of rest.matchAll(/\/skill:(\S+)(?:\s+|$)/gy)) {
    const name = match[1] as string;
    const from = start + match.index;
    const to = from + "/skill:".length + name.length;
    if (typingCaret !== null && from <= typingCaret && typingCaret <= to) break;
    names.push(name);
  }
  const [unknown, ...following] = names;
  if (unknown === undefined) return null;
  return { unknown, blocked: [...new Set(following)].filter((name) => name !== unknown) };
}

/** 一覧の取り直しを頼んだ記録。`skills` は頼んだ時点の一覧で、差し替わったら取り直しが済んでいる */
export type SkillRecheck = { key: string; skills: unknown };

/**
 * 未知の名前の扱い。手元の一覧は後から追加されたスキルを知らないため、名前ごとに 1 回取り直し、
 * 新しい一覧にも無いときだけ `show` にする。取得中・失敗中は未知と決めつけない。
 */
export function unknownSkillStep(
  key: string,
  state: SessionSkillsState,
  asked: SkillRecheck | null,
): "none" | "recheck" | "show" {
  if (key === "" || state.status !== "ready") return "none";
  if (asked?.key !== key) return "recheck";
  return state.reloadError === undefined && asked.skills !== state.skills ? "show" : "none";
}

function quoted(name: string): string {
  const chars = [...name];
  return `「${chars.length > MAX_SHOWN_NAME_CHARS ? `${chars.slice(0, MAX_SHOWN_NAME_CHARS).join("")}…` : name}」`;
}

export function unknownSkillText({ unknown, blocked }: UnknownSkill, source: "body" | "suggestion"): string {
  const subject = `${source === "suggestion" ? "定型プロンプトの" : ""}${quoted(unknown)}`;
  const shown = blocked.slice(0, MAX_SHOWN_BLOCKED).map(quoted).join("");
  const hidden = blocked.length - MAX_SHOWN_BLOCKED;
  const effect =
    blocked.length > 0 ? `後ろの${shown}${hidden > 0 ? `ほか${hidden}件` : ""}も発動しません` : "発動しません";
  return `${subject}はこのエージェントで使えないスキルのため、${effect}`;
}

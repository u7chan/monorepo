/**
 * セッションのスキル一覧の取得先と表示用の導出。切替・文言・グループ分け・注意書きをここ 1 箇所へ
 * 閉じ、フックとコンポーネントは結果を使うだけにする (docs/api-session-turns.md)。
 */
import type { SessionSkillInfo, SessionSkillsPreview, SessionSkillsResponse } from "../types";
import { messageFor } from "./errors";
import { filterBySearch } from "./settingsSearch";
import { skillSourceName } from "./skillSources";

/** ピッカーのグループ名。GitHub 同期の行はリポジトリ名を見出しにする */
export const SESSION_SKILL_GROUP_LABEL = {
  recent: "最近使った",
  common: "共通",
  builtin: "組み込み",
} as const;

/** 「最近使った」に出す件数。singleColumn は 1 行が高く、増やすと通常の一覧が画面の外へ押し出される */
export const MAX_SHOWN_RECENT_SKILLS = 3;

export const SESSION_SKILL_LOADING_NOTE = "スキルを読み込んでいます…";
export const SESSION_SKILL_EMPTY_NOTE = "使えるスキルはありません。";
export const SESSION_SKILL_FILTER_LABEL = "スキルを絞り込む";
export const SESSION_SKILL_NO_MATCH_NOTE = "一致するスキルはありません。";
export const SESSION_SKILL_ERROR_PREFIX = "スキルを取得できませんでした";
/** 取得先がまだ判明していないときだけ出す (その間はボタンを押せない)。セッションの有無とは別 */
export const SESSION_SKILL_UNAVAILABLE_NOTE =
  "スキル一覧を取得できる状態ではありません（起動処理の完了後に使えます）。";
/** 再取得だけが失敗したときの 1 行。持っている一覧は残すので、空 / 失敗とは別の文言にする */
export const SESSION_SKILL_RELOAD_ERROR_PREFIX = "一覧を更新できませんでした";
export const SESSION_SKILL_SHADOWED_NOTE = "同名のスキルが優先されます（この行は使われません）";

/**
 * 一覧の状態。`unavailable` は取得先がまだ判明していないときだけで、その間はボタンを押せない。
 * 取得先がある状態での失敗は `error` にして理由を出し、ボタンは押せるままにする。
 */
export type SessionSkillsState =
  | { status: "unavailable" }
  | { status: "loading" }
  /** `reloadError` は一覧を保ったまま再取得に失敗したときだけ入る (一覧は索引なので捨てない) */
  | { status: "ready"; skills: SessionSkillInfo[]; reloadError?: string }
  | { status: "error"; message: string };

/** 一覧の取得先。セッションが確定していればセッション基準、無ければ新規チャットのプレビュー */
export type SessionSkillsSource =
  | { kind: "session"; sessionId: string; agentId: string }
  | { kind: "preview"; agentId: string };

/**
 * 取得先。sessionId があれば既存 API (セッションのスナップショットで解決する)、無ければ作成前の
 * エージェントの選択 (未選択は "") を使う。
 */
export function sessionSkillsSource(sessionId: string, agentId: string, sessionAgentId = ""): SessionSkillsSource {
  return sessionId ? { kind: "session", sessionId, agentId: sessionAgentId } : { kind: "preview", agentId };
}

export function sessionAgentSkillsKey(agent: {
  id: string;
  commonSkillNames?: string[];
  builtinSkillNames?: string[];
}): string {
  return JSON.stringify([agent.id, agent.commonSkillNames ?? null, agent.builtinSkillNames ?? null]);
}

/** 取得キー。これが変わるときだけ取り直す。セッション中はスナップショットのエージェントも含める */
export function sessionSkillsSourceKey(source: SessionSkillsSource): string {
  return source.kind === "session" ? `session:${source.sessionId}:${source.agentId}` : `preview:${source.agentId}`;
}

/** 一覧の取得。フックは `api/sessions.ts` の取得関数を渡し、テストは stub を渡す */
export type SessionSkillsFetchers = {
  session: (sessionId: string) => Promise<SessionSkillsResponse>;
  preview: (input: { agentId: string }) => Promise<SessionSkillsPreview>;
};

/**
 * 取得先 1 つ分の一覧を取り、`canApply` が真のときだけ `setState` へ渡す (切替中に届いた古い応答は
 * ここで捨てる)。適用は functional な更新で、前の状態を保つ判断は呼び出し側が持つ。
 */
export async function fetchSessionSkills(
  source: SessionSkillsSource,
  fetchers: SessionSkillsFetchers,
  canApply: () => boolean,
  setState: (update: (previous: SessionSkillsState) => SessionSkillsState) => void,
): Promise<void> {
  try {
    const response =
      source.kind === "session" ? await fetchers.session(source.sessionId) : await fetchers.preview(source);
    if (canApply()) setState((previous) => reduceSessionSkills(previous, { ok: true, skills: response.skills }));
  } catch (error) {
    const message = messageFor(error);
    if (canApply()) setState((previous) => reduceSessionSkills(previous, { ok: false, message }));
  }
}

/** 取得の結果。`ok` は一覧が取れたことだけを指し、失敗の行き先は前の状態が決める */
export type SessionSkillsResult = { ok: true; skills: SessionSkillInfo[] } | { ok: false; message: string };

/**
 * 取得の結果を今の状態へ重ねる。一覧を持っている間の失敗は `reloadError` にして一覧を残す
 * (索引として使える方が得なので、一瞬の失敗で消さない)。持っていなければ `error` にする。
 */
export function reduceSessionSkills(previous: SessionSkillsState, result: SessionSkillsResult): SessionSkillsState {
  if (result.ok) return { status: "ready", skills: result.skills };
  if (previous.status === "ready") return { ...previous, reloadError: result.message };
  return { status: "error", message: result.message };
}

/**
 * 再取得の開始。持っている一覧は消さない (消すと読込表示へ戻ってポップアップの高さが跳ねる)。
 * 一覧が無い (`loading` / `error` / `unavailable`) ときは通常の読込表示へ戻す。
 */
export function startSessionSkillsReload(previous: SessionSkillsState): SessionSkillsState {
  return previous.status === "ready" ? previous : { status: "loading" };
}

/** パネルに出す状態の 1 行。一覧を出せている (ready かつ 1 件以上で再取得も成功) ときは何も出さない */
export function sessionSkillsNotice(state: SessionSkillsState): { text: string; warn: boolean; retry: boolean } | null {
  if (state.status === "loading") return { text: SESSION_SKILL_LOADING_NOTE, warn: false, retry: false };
  if (state.status === "unavailable") return { text: SESSION_SKILL_UNAVAILABLE_NOTE, warn: false, retry: false };
  if (state.status === "error")
    return { text: `${SESSION_SKILL_ERROR_PREFIX}: ${state.message}`, warn: true, retry: true };
  // 失敗していても一覧は出せるので、0 件の注意より先に理由を見せる
  if (state.reloadError)
    return { text: `${SESSION_SKILL_RELOAD_ERROR_PREFIX}: ${state.reloadError}`, warn: true, retry: true };
  return state.skills.length === 0 ? { text: SESSION_SKILL_EMPTY_NOTE, warn: false, retry: true } : null;
}

/** 選択で入力欄へ入れるコマンド。末尾の空白は引数を続けて書くため */
export function skillCommandText(name: string): string {
  return `/skill:${name} `;
}

/** 送信時に展開できる名前か。一覧が取れていない間は判定できないので、すべて展開できるものとして扱う */
export type KnownSkill = (name: string) => boolean;

export function knownSkillOf(state: SessionSkillsState): KnownSkill {
  if (state.status !== "ready") return () => true;
  const names = new Set(state.skills.map((skill) => skill.name));
  return (name) => names.has(name);
}

/** 先頭に並ぶ `/skill:` のうち、BFF が展開する範囲 (最初の未知の名前の手前まで) を切り出す */
export function splitLeadingSkillCommands(
  text: string,
  isKnown: KnownSkill,
): { names: string[]; lead: string; rest: string } {
  const names: string[] = [];
  let rest = text;
  for (;;) {
    const match = /^\/skill:(\S+)(?:\s+|$)/.exec(rest);
    const name = match?.[1];
    if (!match || name === undefined || !isKnown(name)) break;
    names.push(name);
    rest = rest.slice(match[0].length);
  }
  return { names, lead: text.slice(0, text.length - rest.length), rest };
}

/**
 * 選んだスキルを本文へ足す。BFF は先頭に並ぶ `/skill:` を最初の未知の名前までしか展開しないため、
 * カーソル位置ではなくその範囲の末尾へ入れる。`caret` は書きかけの位置を保つ (範囲より前には置かない)。
 */
export function insertSkillCommand(
  value: string,
  name: string,
  caret: number,
  isKnown: KnownSkill,
): { value: string; caret: number } {
  const text = value.trimStart();
  const position = Math.max(0, caret - (value.length - text.length));
  const { names, lead, rest } = splitLeadingSkillCommands(text, isKnown);
  const head = lead === "" || /\s$/.test(lead) ? lead : `${lead} `;
  const inserted = names.includes(name) ? head : `${head}${skillCommandText(name)}`;
  return { value: `${inserted}${rest}`, caret: inserted.length + Math.max(0, position - lead.length) };
}

/** location を表示用にする。root 配下は root 相対へ落とし、root の外の値はそのまま返す */
export function skillLocationLabel(rootCwd: string, location: string): string {
  const normalized = location.replace(/\\/g, "/");
  const root = rootCwd.replace(/\\/g, "/").replace(/\/+$/, "");
  if (root && normalized.startsWith(`${root}/`)) return normalized.slice(root.length + 1);
  return normalized;
}

/** ピッカーの見出し 1 つ分。`github` はリポジトリ単位 */
export type SessionSkillGroup = {
  key: string;
  label: string;
  github: boolean;
  skills: SessionSkillInfo[];
};

/** ピッカーに出す表示用の一覧。使われない行 (shadowed) と空の見出しは落とす */
export type SessionSkillsView = { groups: SessionSkillGroup[]; total: number };

/**
 * 検索とグループ分け。**表示だけ**を絞る (選択や送信の解決には使わない)。並びは最近使った (絞り込み中は
 * 二重になるので出さず、`total` にも数えない) → 共通 → GitHub 同期 (リポジトリ名順) → 組み込み。
 */
export function sessionSkillsView(
  skills: readonly SessionSkillInfo[],
  query: string,
  recentNames: readonly string[] = [],
): SessionSkillsView {
  const visible = filterBySearch(
    skills.filter((skill) => !skill.shadowed),
    query,
    (skill) => [skill.name, skill.description, ...(skill.source ? [skillSourceName(skill.source)] : [])],
  );
  const byName = new Map(visible.map((skill) => [skill.name, skill]));
  const recent =
    query.trim() === "" ? recentNames.flatMap((name) => byName.get(name) ?? []).slice(0, MAX_SHOWN_RECENT_SKILLS) : [];
  const common: SessionSkillInfo[] = [];
  const builtin: SessionSkillInfo[] = [];
  const bySource = new Map<number, SessionSkillGroup>();
  for (const skill of visible) {
    if (skill.scope === "builtin") builtin.push(skill);
    else if (skill.source) {
      const { repoId } = skill.source;
      const group = bySource.get(repoId);
      if (group) group.skills.push(skill);
      else
        bySource.set(repoId, {
          key: `github:${repoId}`,
          label: skillSourceName(skill.source),
          github: true,
          skills: [skill],
        });
    } else common.push(skill);
  }
  const sources = [...bySource.values()].sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const groups: SessionSkillGroup[] = [
    { key: "recent", label: SESSION_SKILL_GROUP_LABEL.recent, github: false, skills: recent },
    { key: "common", label: SESSION_SKILL_GROUP_LABEL.common, github: false, skills: common },
    ...sources,
    { key: "builtin", label: SESSION_SKILL_GROUP_LABEL.builtin, github: false, skills: builtin },
  ];
  return { groups: groups.filter((group) => group.skills.length > 0), total: visible.length };
}

/**
 * 行に出す注意書き。使われない行 (同名の上位スコープがある) はその理由と優先される側を示し、
 * 採用された行は隠している側を示す。注意が無ければ null。
 */
export function sessionSkillWarning(skill: SessionSkillInfo, rootCwd: string): string | null {
  if (skill.shadowed) {
    const winner = skill.shadowedBy ? `: ${skillLocationLabel(rootCwd, skill.shadowedBy)}` : "";
    return `${SESSION_SKILL_SHADOWED_NOTE}${winner}`;
  }
  if (skill.shadows.length === 0) return null;
  const hidden = skill.shadows.map((location) => skillLocationLabel(rootCwd, location)).join(", ");
  return `同名のスキルは読み込まれません: ${hidden}`;
}

/** 行の補足 (場所)。 */
export function sessionSkillLocation(skill: SessionSkillInfo, rootCwd: string): string {
  if (skill.relativePath) return skill.relativePath;
  return skillLocationLabel(rootCwd, skill.location);
}

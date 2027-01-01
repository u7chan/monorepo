/**
 * 定型プロンプトのマスタと、エージェントからの参照 (選択・解除・並べ替え) の純粋なロジック。
 * 表示の同一性はマスタの `id` で持ち、同じ本文の別マスタを本文でまとめない (docs/api-catalog.md)。
 */
import type { PromptDef, PromptUsage } from "../types";

/** サーバーの検証と同じ上限。入力欄の `maxLength` と残量の表示に使う */
export const PROMPT_LABEL_MAX = 60;
export const PROMPT_TEXT_MAX = 500;
/** エージェント 1 体が参照できるマスタの上限 (マスタ全体には上限を掛けない) */
export const AGENT_PROMPT_LIMIT = 6;
/** 使用先チップを折りたたまずに出す上限。超えた分は件数で畳み、展開で全件見せる */
export const PROMPT_USAGE_PREVIEW_LIMIT = 8;
/** 削除できない理由に名前を並べる上限。件数が多いときに固定フッターが膨らむのを防ぐ */
export const PROMPT_DELETE_REASON_NAME_LIMIT = 3;

export const PROMPT_LIST_EMPTY_NOTE = "条件に合う定型プロンプトがありません。";
export const BUILTIN_PROMPT_READONLY_NOTE =
  "組み込みの定型プロンプトは編集・削除できません。変更したい内容は自作として登録してください。";
export const AGENT_PROMPT_SELECT_LIMIT_NOTE = `追加できるのは ${AGENT_PROMPT_LIMIT} 件までです。`;
export const AGENT_PROMPT_SELECT_EMPTY_NOTE =
  "まだ選択していません。設定 → 定型プロンプトで登録したマスタを選ぶと、空の会話にボタンとして出ます。";

export type PromptDraft = { label: string; prompt: string };

/** 下書きはページが持つ。選択対象から初期値を作る (ビルトインは閲覧のみなので下書きも作らない) */
export function promptDraftOf(prompt: PromptDef | undefined): PromptDraft {
  return { label: prompt?.label ?? "", prompt: prompt?.prompt ?? "" };
}

/** 下書きの同一性。参照ではなく内容で比べ、同じ内容の取り直しで入力中の未保存の値を消さない */
export function promptDraftKey(draft: PromptDraft): string {
  return JSON.stringify(draft);
}

/**
 * 下書きが基準 (最後に読み込んだ / 保存した内容のキー) から変わったか。
 * 一覧の取り直しが遅れている / 失敗している間も、保存した内容を「未保存」と誤認しない。
 */
export function promptDraftChanged(draft: PromptDraft, baselineKey: string): boolean {
  return promptDraftKey(draft) !== baselineKey;
}

/** 下書きの状態。`key` は最後に読み込んだ / 保存した内容で、未保存の判定の基準になる */
export type PromptDraftState = { id: string | null; draft: PromptDraft; key: string };

const EMPTY_DRAFT: PromptDraft = { label: "", prompt: "" };

/** 対象なし (新規) の下書き。対象が決まるまでこの基準を保つ */
export function emptyPromptDraftState(): PromptDraftState {
  return { id: null, draft: EMPTY_DRAFT, key: promptDraftKey(EMPTY_DRAFT) };
}

/** 一覧の 1 件を基準にした下書き (対象を開いたときと、保存が成立したときに使う) */
export function promptDraftStateOf(id: string, draft: PromptDraft): PromptDraftState {
  return { id, draft, key: promptDraftKey(draft) };
}

/**
 * 一覧 / 選択の変化から下書きの状態を決める。対象が変われば一覧から初期化し、同じ対象では一覧が
 * サーバーの正で未編集で内容が変わったときだけ追随する (失敗して保持した一覧では巻き戻さない)。
 */
export function syncPromptDraft(
  current: PromptDraftState,
  input: { editingId: string | null; prompt: PromptDef | undefined; authoritative: boolean },
): PromptDraftState {
  const { editingId, prompt, authoritative } = input;
  if (editingId === null) return current.id === null ? current : emptyPromptDraftState();
  if (editingId !== current.id) {
    return prompt
      ? promptDraftStateOf(editingId, promptDraftOf(prompt))
      : { ...emptyPromptDraftState(), id: editingId };
  }
  if (!prompt || !authoritative) return current;
  // 入力中の内容は、サーバーの値が届いても書き換えない
  if (promptDraftChanged(current.draft, current.key)) return current;
  const next = promptDraftOf(prompt);
  const nextKey = promptDraftKey(next);
  return nextKey === current.key ? current : { id: editingId, draft: next, key: nextKey };
}

/** 保存前の検証。サーバーも同じ条件で 400 にするが、押せない理由を先に読めるようにする */
export function promptDraftError(draft: PromptDraft): string | undefined {
  if (draft.label.trim() === "") return "ラベルを入力してください。";
  if (draft.prompt.trim() === "") return "プロンプトを入力してください。";
  return undefined;
}

/** 保存ペイロード。trim はサーバーも行うが、前後の空白を残したまま差分表示しないようここで揃える */
export function promptPayloadOf(draft: PromptDraft): PromptDraft {
  return { label: draft.label.trim(), prompt: draft.prompt.trim() };
}

/**
 * 変更後の注記。保存 / 削除そのものの成立と、その後の一覧 / カタログ再取得の失敗を 1 文に混ぜず、
 * 「保存できていない」と読ませない (失敗の印は付けるが、文面は成功を先に言う)。
 */
export function promptMutationNote(
  action: "saved" | "deleted",
  refreshError: string | undefined,
): { text: string; error: boolean } {
  const done = action === "saved" ? "保存" : "削除";
  return refreshError === undefined
    ? { text: `定型プロンプトを${done}しました。`, error: false }
    : { text: `定型プロンプトを${done}しましたが、${refreshError}`, error: true };
}

/** 再取得の失敗理由。一覧とカタログのどちらが失敗したかを保ち、両方なら連結する */
export function promptRefreshFailure(
  listReason: string | undefined,
  catalogReason: string | undefined,
): string | undefined {
  const reasons = [
    listReason === undefined ? undefined : `一覧を取り直せませんでした。${listReason}`,
    catalogReason === undefined ? undefined : `エージェントのカタログを取り直せませんでした。${catalogReason}`,
  ].filter((reason): reason is string => reason !== undefined);
  return reasons.length > 0 ? reasons.join(" ") : undefined;
}

/** 使用先の 1 件 (エージェント名) */
export function promptUsageLabel(usage: PromptUsage): string {
  return usage.agentName;
}

/** 使用先の表示スライス。上限を超える間は先頭だけ出し、残りの件数を返す */
export function promptUsagePreview(
  usedBy: readonly PromptUsage[],
  expanded: boolean,
): { visible: readonly PromptUsage[]; hiddenCount: number } {
  if (expanded || usedBy.length <= PROMPT_USAGE_PREVIEW_LIMIT) {
    return { visible: usedBy, hiddenCount: 0 };
  }
  return {
    visible: usedBy.slice(0, PROMPT_USAGE_PREVIEW_LIMIT),
    hiddenCount: usedBy.length - PROMPT_USAGE_PREVIEW_LIMIT,
  };
}

/** 使用中の削除を止める理由。空なら削除できる */
export function promptDeleteBlockedReason(prompt: PromptDef): string | undefined {
  if (prompt.kind === "builtin") return BUILTIN_PROMPT_READONLY_NOTE;
  if (prompt.usedBy.length === 0) return undefined;
  const shown = prompt.usedBy.slice(0, PROMPT_DELETE_REASON_NAME_LIMIT).map(promptUsageLabel).join("、");
  const rest = prompt.usedBy.length - PROMPT_DELETE_REASON_NAME_LIMIT;
  const subject = rest > 0 ? `${shown} ほか ${rest} 体` : shown;
  return `${subject} が使用中です。すべての紐づけを解除すると削除できます。`;
}

/** 上限に達しているか (新規の追加を止める理由の判定) */
export function atPromptLimit(ids: readonly string[]): boolean {
  return ids.length >= AGENT_PROMPT_LIMIT;
}

/** 追加。上限と重複は無視する (UI は押せないが、二重送信でも選択が壊れないようにする) */
export function withPromptSelected(ids: readonly string[], id: string): string[] {
  if (ids.includes(id) || atPromptLimit(ids)) return [...ids];
  return [...ids, id];
}

/** 解除。マスタ自体は消さない (削除はマスタの独立画面の操作) */
export function withPromptRemoved(ids: readonly string[], id: string): string[] {
  return ids.filter((entry) => entry !== id);
}

/** 並べ替え。端では動かさない (位置は 1..6 の範囲に閉じる) */
export function withPromptMoved(ids: readonly string[], id: string, delta: -1 | 1): string[] {
  const index = ids.indexOf(id);
  if (index < 0) return [...ids];
  const next = index + delta;
  if (next < 0 || next >= ids.length) return [...ids];
  const result = [...ids];
  result[index] = ids[next];
  result[next] = id;
  return result;
}

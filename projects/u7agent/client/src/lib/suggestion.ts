/** 定型プロンプトのマスタから選んだチップ。送信本文の組み立てと、外す操作の判定だけを持ち、
 * 文面の正はマスタ (設定 → 定型プロンプト) に残す。 */
import { isImeComposing } from "./composerKeys";
import { skillCommandText, splitLeadingSkillCommands, type KnownSkill } from "./sessionSkills";

/** チップを外すかの判定材料。keydown と textarea の選択範囲から読む分だけ */
export type SuggestionKeyState = {
  key: string;
  /** event.nativeEvent.isComposing */
  isComposing: boolean;
  /** event.nativeEvent.keyCode。compositionend が keydown より先に来る実装の保険で見る */
  keyCode: number;
  selectionStart: number | null;
  selectionEnd: number | null;
};

/** チップを持つ下書きの範囲 */
export type SuggestionScope = {
  agentId: string | undefined;
  /** newChat / 別の会話を開くで進む世代。添付の暗黙の会話作成では進まない */
  selectionSeq: number;
  /** 会話 id。未作成チャットは "" で、添付が会話を作った時点で新しい id になる */
  sessionId: string;
};

export type SuggestionScopeChange = "keep" | "drop";

/**
 * チップの範囲が変わったか。エージェント切替と会話の選び直しは捨て、未作成チャットの添付が会話を
 * 暗黙に作ったとき (世代は同じで "" から新しい id) は同じ下書きの続きとして残す。
 */
export function suggestionScopeChange(prev: SuggestionScope, next: SuggestionScope): SuggestionScopeChange {
  if (prev.agentId !== next.agentId) return "drop";
  if (prev.selectionSeq !== next.selectionSeq) return "drop";
  if (prev.sessionId === next.sessionId) return "keep";
  return prev.sessionId === "" ? "keep" : "drop";
}

/**
 * 送信本文を 1 通へ組み立てる (prompt → 空行 → 本文)。本文が空なら prompt だけを送る。
 * BFF は送信本文の先頭に並ぶ `/skill:` しか展開しないため、本文のスキルは prompt のスキルの直後へ寄せる。
 */
export function suggestionSendText(prompt: string, text: string, isKnownSkill: KnownSkill): string {
  const body = text.trim();
  if (body === "") return prompt;
  if (prompt === "") return body;
  const fromBody = splitLeadingSkillCommands(body, isKnownSkill);
  if (fromBody.names.length === 0) return `${prompt}\n\n${body}`;
  const fromPrompt = splitLeadingSkillCommands(prompt.trimStart(), isKnownSkill);
  const commands = [...fromPrompt.names, ...fromBody.names].map((name) => skillCommandText(name).trim());
  const head = [...commands, fromPrompt.rest].filter(Boolean).join(" ");
  return fromBody.rest === "" ? head : `${head}\n\n${fromBody.rest}`;
}

/**
 * タイトル用に送る本文。チップを結合する前の入力を trim するだけで、送信本文の組み立てとは別に持つ
 * (タイトルから固定文を外すため)。空なら undefined を返し、サーバーに本文全体で判定させる。
 */
export function suggestionTitleSource(text: string): string | undefined {
  const body = text.trim();
  return body === "" ? undefined : body;
}

/**
 * 本文の先頭 (位置 0・選択なし) の backspace でチップを外すか。位置 0 以外と全選択はテキストの削除に残す
 * (チップは本文の左に接する要素なので、左上で削り始めたときだけをチップの操作として引き取る)。
 */
export function shouldClearSuggestionOnBackspace(state: SuggestionKeyState): boolean {
  // IME の変換中の削除を奪わない (key を見ない判定を使い、Enter 側の変更に巻き込まれないようにする)
  if (state.key !== "Backspace" || isImeComposing(state)) return false;
  return state.selectionStart === 0 && state.selectionEnd === 0;
}

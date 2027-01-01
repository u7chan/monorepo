/**
 * 入力欄の主ボタン (送信 ↑ / 停止 ■) の出し分け。1 スロットで兼用し、実行中で入力が空のときだけ ■ へ
 * 切り替える (保留時間の根拠は docs/ui-layout.md)。録音中は音声の操作を終えるまで主スロットを占有する。
 */

/** 入力欄の主スロットに出す操作。`send` = ↑ / `stop` = ■ / 音声の操作中 3 種 */
export type ComposerAction =
  | "send"
  | "stop"
  /** マイク許可待ち・接続中。主 = 取消 */
  | "voiceCancel"
  /** 録音中。主 = 録音停止 ● */
  | "voiceStop"
  /** 確定待ち。主 = 送信不可 (スピナー) */
  | "voiceFinalizing";

export type ComposerActionInput = {
  /** 実行中 / 圧縮中 / 待機キューあり (停止できる状態か) */
  stopVisible: boolean;
  /** 本文 / 添付 (アップロード中・失敗を含む) / 定型チップのいずれかがあるか */
  hasInput: boolean;
  /** 送信・録音の終了直後の保留中か (入れ替えた位置の二度押しで停止へ届かせない) */
  stopPrimaryHeld: boolean;
  /** 音声入力の状態。`idle` (音声が待機) のときだけ送信 / 停止の規則を使う */
  voicePhase?: "idle" | "connecting" | "recording" | "finalizing";
};

export function composerAction({
  stopVisible,
  hasInput,
  stopPrimaryHeld,
  voicePhase = "idle",
}: ComposerActionInput): ComposerAction {
  if (voicePhase === "connecting") return "voiceCancel";
  if (voicePhase === "recording") return "voiceStop";
  if (voicePhase === "finalizing") return "voiceFinalizing";
  if (!stopVisible || hasInput || stopPrimaryHeld) return "send";
  return "stop";
}

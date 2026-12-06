import { splitAttachedFiles } from "./attachments";
import { skillCommandForm } from "./skillBlock";
import type { Bubble } from "./chatTypes";

export type EditableUserMessage = {
  bubbleId: number;
  sendId: string;
  /** Composer に入れる本文。添付の注記を外し、`/skill:` はコマンド形へ戻す */
  text: string;
};

/**
 * 送り直せる最後の user バブル。対象は送信済みの本文だけで、添付・未送信・送信IDなしは除く。
 * 最後の user 以外へは戻らない (古いメッセージの巻き戻しは作らない)。
 */
export function editableUserMessageOf(bubbles: readonly Bubble[]): EditableUserMessage | undefined {
  for (let index = bubbles.length - 1; index >= 0; index -= 1) {
    const bubble = bubbles[index];
    if (bubble.role !== "user") continue;
    // 文脈リセット前の履歴はサーバーの現在のブランチに無く、送り直しは必ず 409 になる
    if (bubble.context === "reset") return undefined;
    if (bubble.sendId === undefined || bubble.unsent || bubble.queued) return undefined;
    const { text, files } = splitAttachedFiles(bubble.text);
    if (files.length > 0) return undefined;
    const editable = skillCommandForm(text);
    return editable === "" ? undefined : { bubbleId: bubble.id, sendId: bubble.sendId, text: editable };
  }
  return undefined;
}

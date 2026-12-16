// チャットの描画順と仮想スクロールの見積り・スクロールアンカー補正。
// DOM を使わない純関数だけをここに置き、配線 (virtualizer / scroll ハンドラ) は ChatArea が持つ。
import type { Bubble, CompactionMarker } from "./chatTypes";
import { isToolHostBubble } from "./chatTypes";
import { hasVisibleText } from "./chatText";
import type { CompactionInfo } from "../types";
import { generationBadgesOf } from "./generationInfo";
import type { TurnEnd } from "./turnEnd";
import { USER_MESSAGE_CLAMP_PX } from "./userMessage";

export type ChatRenderItem =
  | { kind: "message"; key: string; bubble: Bubble; turnEnd?: TurnEnd }
  | { kind: "compaction"; key: string; index: number; marker: CompactionMarker }
  | { kind: "context-reset"; key: string; marker: CompactionMarker }
  | { kind: "boundary"; key: string };

export const CONTEXT_BOUNDARY_KEY = "boundary:active-context";

/**
 * 表示順を組む。境界ラベルは「要約済みバブルが実際に読み込まれている」ときだけ、その直前に出す
 * (全件 active や、境界がまだ取れていないページでは出さない)。
 */
export function chatRenderItems({
  bubbles,
  markers,
  compactions,
  activeContextStartId,
  liveTurn = false,
}: {
  bubbles: Bubble[];
  markers: CompactionMarker[];
  compactions: CompactionInfo[];
  activeContextStartId: string | null;
  /** 進行中のターンか。完了したカードがまた無いツールだけの host を描画しない根拠 */
  liveTurn?: boolean;
}): ChatRenderItem[] {
  const compactionIndexById = new Map(compactions.map((compaction, index) => [compaction.id, index]));
  const markersByPosition = new Map<number, CompactionMarker[]>();
  for (const marker of markers) {
    const list = markersByPosition.get(marker.index) ?? [];
    list.push(marker);
    markersByPosition.set(marker.index, list);
  }
  const boundaryIndex = boundaryPosition(bubbles, activeContextStartId);
  // 進行中のターン = 最後の user より後ろ。前のターンで停止したカードは後続 run 中も表示する
  let liveTurnStart = -1;
  if (liveTurn) {
    for (let index = bubbles.length - 1; index >= 0; index -= 1) {
      if (bubbles[index].role === "user" && bubbles[index].queued !== true) {
        liveTurnStart = index;
        break;
      }
    }
  }
  const items: ChatRenderItem[] = [];
  // 進行中のターン (ターンを開いた user バブル)。同じ実行へ注入された追加入力では閉じない
  let openTurn: Bubble | undefined;
  // 閉じるターンの結末を付ける先 = そのターンで最後に積んだ表示メッセージ
  let lastMessageIndex: number | undefined;
  for (let position = 0; position <= bubbles.length; position += 1) {
    const bubble = bubbles[position];
    /**
     * 待機中の送信はターンの区切りに使わない。同じ run の追加入力は実行の続きとして扱い、
     * 先に送った 2 通目が後ろに積まれても結末をそのターンの最後の応答へ付ける。
     */
    if (bubble === undefined || (bubble.role === "user" && bubble.queued !== true && !sameRun(bubble, openTurn))) {
      // 結末はターンを閉じてから付ける。境界ラベル・圧縮の区切りはターンの後ろに並ぶ
      attachTurnEnd(items, lastMessageIndex, openTurn);
      if (bubble) openTurn = bubble;
      lastMessageIndex = undefined;
    }
    if (position === boundaryIndex) items.push({ kind: "boundary", key: CONTEXT_BOUNDARY_KEY });
    // 同じ位置の区切りは履歴の並びのまま出す (id で並べ替えると、圧縮の直後のリセットが入れ替わる)
    for (const marker of markersByPosition.get(position) ?? []) {
      if (marker.reset) {
        items.push({ kind: "context-reset", key: `context-reset:${marker.id}`, marker });
        continue;
      }
      items.push({
        kind: "compaction",
        key: `compaction:${marker.id}`,
        marker,
        // 旧 payload の区切りは全要約を 1 か所に並べるため、番号は先頭から振り直す
        index: marker.compactions.length > 1 ? 0 : (compactionIndexById.get(marker.id) ?? 0),
      });
    }
    if (bubble) {
      const turnEnd = itemTurnEnd(bubble);
      /**
       * 待機中の送信は transcript に出さない (コンポーザー直上のブロックが担う)。配列を filter せず
       * push だけ見送るのは、marker.index とターンの結末の位置算術を 1 つもずらさないため。
       */
      const currentLiveTurn = liveTurn && (liveTurnStart === -1 || position > liveTurnStart);
      if (bubble.queued !== true && !blankAssistant(bubble, currentLiveTurn)) {
        items.push({
          kind: "message",
          key: `message:${bubble.entryId ?? bubble.id}`,
          bubble,
          ...(turnEnd !== undefined ? { turnEnd } : {}),
        });
        lastMessageIndex = items.length - 1;
      }
    }
  }
  return items;
}

/**
 * 進行中のターンのバブルか (ツール履歴の実行中の行とコピーを出さない根拠)。本文 item を引き取った
 * host も run の終端までは進行中として扱い、run_end より前に履歴へ出さない。
 */
export function isLiveTurnBubble(
  bubble: Bubble,
  { currentAssistantId, runInProgress }: { currentAssistantId: number | null; runInProgress: boolean },
): boolean {
  if (bubble.id === currentAssistantId) return true;
  return runInProgress && isToolHostBubble(bubble);
}

/**
 * 本文もカードも持たない assistant の器は描かない。履歴 item の id はページの連続性の基準なので state には残す。
 * 進行中のターンでは実行中のカードも状態行が受けるため、完了分が無い器は表示しない。
 */
function blankAssistant(bubble: Bubble, liveTurn: boolean): boolean {
  if (bubble.role !== "assistant" || hasVisibleText(bubble.text)) return false;
  if (bubble.skillLoads.length > 0) return false;
  if (bubble.tools.some((card) => card.skill !== undefined || (card.questions?.length ?? 0) > 0)) return false;
  return !bubble.tools.some(
    (card) =>
      card.skill === undefined && (card.questions?.length ?? 0) === 0 && (!liveTurn || card.phase !== "running"),
  );
}

/** 追加入力が進行中のターンと同じ実行へ注入されたか (run id が分かる場合だけ同一視する) */
function sameRun(bubble: Bubble, turn: Bubble | undefined): boolean {
  return turn !== undefined && turn.runId !== undefined && bubble.runId === turn.runId;
}

/**
 * 未送信バブルの再送 / 破棄が操作する送信ID。実行IDと取り違えると API が 409 / 404 になるため、
 * 表示に使う run id とは別に引く。run id だけを持つ保存済みの履歴では run id へ縮退する。
 */
export function unsentActionIdOf(bubble: Bubble): string | undefined {
  if (bubble.unsent !== true) return undefined;
  return bubble.sendId ?? bubble.runId;
}

/** 未送信バブルの再送 / 破棄ハンドラー。操作対象は実行IDではなく送信IDへ揃える */
export function unsentActionsOf(
  bubble: Bubble,
  handlers: { onResend?: (sendId: string) => void; onDiscard?: (sendId: string) => void },
): { onResend?: () => void; onDiscard?: () => void } {
  const sendId = unsentActionIdOf(bubble);
  if (sendId === undefined) return {};
  return {
    ...(handlers.onResend ? { onResend: () => handlers.onResend?.(sendId) } : {}),
    ...(handlers.onDiscard ? { onDiscard: () => handlers.onDiscard?.(sendId) } : {}),
  };
}

/**
 * item 自身が持つ結末。ターンを閉じたかに関係なくその item の結末として描く。schema 上はどの
 * message item にも載り得るため、role と本文ありの検査はここでも残す
 */
function itemTurnEnd(bubble: Bubble): TurnEnd | undefined {
  if (bubble.role !== "assistant" || !hasVisibleText(bubble.text)) return undefined;
  return bubble.turnEnd;
}

/**
 * 閉じたターンの結末を、そのターンで最後に積んだ応答のメタ行へ足す (item 自身が持つなら上書きしない)。
 * 本文を持つ応答だけ・user バブルの下には出さない (ライブと履歴で見え方が食い違うため)。
 */
function attachTurnEnd(items: ChatRenderItem[], index: number | undefined, turn: Bubble | undefined): void {
  if (index === undefined || turn === undefined || turn.unsent === true) return;
  const item = items[index];
  if (item.kind !== "message" || item.turnEnd !== undefined) return;
  if (item.bubble.role !== "assistant" || !hasVisibleText(item.bubble.text)) return;
  const { runDurationMs: durationMs, runOutcome: outcome } = turn;
  if (durationMs === undefined || outcome === undefined) return;
  items[index] = { ...item, turnEnd: { outcome, durationMs } };
}

/** 境界の直前に summarized のバブルがあるときだけ位置を返す */
function boundaryPosition(bubbles: Bubble[], activeContextStartId: string | null): number | undefined {
  if (!activeContextStartId) return undefined;
  const index = bubbles.findIndex((bubble) => bubble.entryId === activeContextStartId);
  if (index <= 0) return undefined;
  return bubbles.slice(0, index).some((bubble) => bubble.context === "summarized") ? index : undefined;
}

/** 未計測アイテムの初期見積り (px)。値そのものはスクロール位置に使わず、計測までの暫定 */
export function estimateChatItemHeight(item: ChatRenderItem): number {
  if (item.kind === "compaction") return 56;
  if (item.kind === "boundary" || item.kind === "context-reset") return 36;
  const { bubble } = item;
  // user は収まらないときに折りたたまれるため、見積りの上限が clamp の高さになる
  // (収まる場合の推定はこの上限より小さいまま)
  const estimatedText = Math.min(bubble.text.length, 4000) * 0.55;
  const textHeight = bubble.role === "user" ? Math.min(estimatedText, USER_MESSAGE_CLAMP_PX) : estimatedText;
  const toolHeight = bubble.tools.reduce((total, card) => total + 48 + Math.min(card.output.length, 600) * 0.35, 0);
  // スキル読み込みと生成のバッジは同じ寸法で並ぶため、バッジ 1 件ぶんで数える
  const badges = generationBadgesOf(bubble.tools);
  const badgeCount = bubble.skillLoads.length + badges.length;
  // 生成音声のプレイヤーはブラウザー既定の controls の高さ (実寸は measureElement が補正する)
  const playerCount = badges.filter(
    (badge) => (badge.info.kind === "speech" || badge.info.kind === "bgm") && badge.info.path !== undefined,
  ).length;
  return Math.max(72, Math.min(4000, 64 + textHeight + toolHeight + badgeCount * 28 + playerCount * 64));
}

/**
 * 古いページを前置きした後も閲覧位置を保つための scrollTop。プレフィックス分の高さ増加を
 * 現在位置へ足す (scrollTop は先頭基準なので、増えた高さのぶんだけ下へずらす)。
 */
export function anchoredScrollTop({
  anchorTop,
  anchorHeight,
  nextHeight,
}: {
  anchorTop: number;
  anchorHeight: number;
  nextHeight: number;
}): number {
  return Math.max(0, anchorTop + Math.max(0, nextHeight - anchorHeight));
}

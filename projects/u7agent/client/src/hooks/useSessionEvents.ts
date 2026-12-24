import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import type { EventEntry, SSEEventType } from "../types";
import { handleSseError, isSseSilent, nextRetryDelayMs, SSE_SILENCE_CHECK_MS } from "./sessionStream";
import { useSpace } from "../SpaceContext";

const EVENT_TYPES: SSEEventType[] = [
  "run_start",
  "text",
  "tool_start",
  "tool_end",
  "tool_question",
  "tool_progress",
  "status",
  "queued",
  "queue_cleared",
  "run_end",
  "run_retry",
  "usage",
  "assistant_end",
  "compaction",
  "resync",
  "session_deleted",
  "ping",
];

export type UseSessionEventsParams = {
  sessionId: string | null;
  epoch: number;
  lastSeqRef: RefObject<number>;
  /** SSE の世代。payload から受け取る。seq は再起動で 0 に戻るため、カーソル整合の判定に使う */
  generationRef: RefObject<string>;
  /** 受信イベントと、その接続のセッション (切替直後の旧接続を診断へ混ぜないため) */
  onEvent: (entry: EventEntry, sessionId: string) => void;
  onClosed: () => void;
  /**
   * 切断を検知した (error / 無音 / 明示再接続)。再接続中の古い tail を見せないために使う
   */
  onDisconnect?: () => void;
  /** セッションを開いた / 切り替えた (診断の記録対象を合わせる) */
  onSessionOpen?: (sessionId: string) => void;
  /** 切断を検知して再接続をスケジュールした (診断の再接続回数) */
  onReconnect?: () => void;
};

export function useSessionEvents({
  sessionId,
  epoch,
  lastSeqRef,
  generationRef,
  onEvent,
  onClosed,
  onSessionOpen,
  onReconnect,
  onDisconnect,
}: UseSessionEventsParams): void {
  const spaceId = useSpace().selected.id;
  // 常に最新の処理を呼ぶが、コールバックの変更では再接続させない。
  const handleEvent = useEffectEvent(onEvent);
  const handleClosed = useEffectEvent(onClosed);
  const handleSessionOpen = useEffectEvent((id: string) => onSessionOpen?.(id));
  const handleReconnect = useEffectEvent(() => onReconnect?.());
  const handleDisconnect = useEffectEvent(() => onDisconnect?.());
  // 接続は epoch / sessionId の変更でも作り直すため、無音の判定とバックオフは effect の外に置く
  const lastActivityRef = useRef(0);
  const retryCountRef = useRef(0);
  const retrySessionRef = useRef(sessionId);

  useEffect(() => {
    if (!sessionId) return;
    // セッション切替で診断の保持分を捨てる (別セッションのイベントを持ち越さない)
    handleSessionOpen(sessionId);
    if (retrySessionRef.current !== sessionId) {
      retrySessionRef.current = sessionId;
      retryCountRef.current = 0;
    }
    lastActivityRef.current = Date.now();
    const query = new URLSearchParams({
      spaceId,
      after: String(lastSeqRef.current),
      ...(generationRef.current ? { generation: generationRef.current } : {}),
    });
    const source = new EventSource(`/api/sessions/${sessionId}/events?${query.toString()}`);

    let retryTimer: number | undefined;
    let retryScheduled = false;
    // 502 のような致命的応答ではその場で CLOSED になり、復帰まで HTTP 往復速度で叩き続けてしまう
    const scheduleReconnect = () => {
      if (retryScheduled) return;
      retryScheduled = true;
      const delay = nextRetryDelayMs(retryCountRef.current);
      retryCountRef.current += 1;
      handleReconnect();
      retryTimer = window.setTimeout(() => handleClosed(), delay);
    };

    const silenceTimer = window.setInterval(() => {
      if (!isSseSilent(lastActivityRef.current, Date.now())) return;
      // 半開の接続はブラウザも閉じないため、こちらから切って既存の復帰経路 (onClosed) に乗せる
      window.clearInterval(silenceTimer);
      source.close();
      // 無音も切断として扱い、リプレイでは戻らない live の thinking 末尾を消す
      handleDisconnect();
      scheduleReconnect();
    }, SSE_SILENCE_CHECK_MS);

    for (const type of EVENT_TYPES) {
      source.addEventListener(type, (event) => {
        // 何か届いた時点で生存。バックオフを戻して次の無音判定に備える
        lastActivityRef.current = Date.now();
        retryCountRef.current = 0;
        // ping は生存確認だけ。状態へは流さない
        if (type === "ping") return;
        const messageEvent = event as MessageEvent<string | undefined>;
        let data: object | null = null;
        try {
          data = messageEvent.data ? (JSON.parse(messageEvent.data) as object) : null;
        } catch (error) {
          console.error("Invalid SSE event", error);
          return;
        }
        if (data === null) data = {};
        // id は `<generation>:<seq>`。世代はサーバーが持ち、クライアントは seq だけを使う
        const lastEventId = messageEvent.lastEventId ?? "";
        const seq = Number(
          lastEventId.includes(":") ? lastEventId.slice(lastEventId.lastIndexOf(":") + 1) : lastEventId,
        );
        // type と data の相関はランタイムでは正しいので、ここだけ単一キャストする
        handleEvent(
          {
            seq: Number.isFinite(seq) ? seq : lastSeqRef.current,
            type,
            data,
            at: Date.now(),
          } as EventEntry,
          sessionId,
        );
        // 開いている会話が消えた。再接続の待ち時間 (404 になるまで続く) を挟まず、閉じたときと同じ復帰経路へ移す
        if (type === "session_deleted") {
          retryScheduled = true;
          window.clearInterval(silenceTimer);
          source.close();
          handleClosed();
        }
      });
    }

    source.onerror = () => {
      // 切断の検知 (tail のクリア) は readyState を問わず行う。CONNECTING のまま戻る切断では
      // イベントもリプレイも来ないため、ここで消さないと古い tail が残り続ける
      handleSseError(source, {
        onDisconnect: () => handleDisconnect(),
        onReconnect: scheduleReconnect,
      });
    };

    return () => {
      window.clearInterval(silenceTimer);
      window.clearTimeout(retryTimer);
      source.close();
    };
  }, [sessionId, epoch, lastSeqRef, generationRef, spaceId]);
}

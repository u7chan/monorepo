import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useElapsedMs } from "../../hooks/useElapsedMs";
import { pendingAskUserQuestionCount } from "../../lib/askUser";
import { RESUMED_RUN_ACTIVITY } from "../../lib/chatActivity";
import { cn } from "../../lib/cn";
import { compactionBusy } from "../../lib/composerSettings";
import { elapsedBeatIndex, formatElapsed, isElapsedTier, runElapsedMs } from "../../lib/elapsed";
import {
  liveToolDisplayPlan,
  liveToolStatus,
  liveToolStatusView,
  liveToolViewKey,
  type LiveToolStatusView,
} from "../../lib/liveToolCall";
import { liveThoughtSnippet } from "../../lib/liveThinking";
import { answerWaitQueueReason } from "../../lib/queueWait";
import {
  blockedButtonsNotice,
  retryableRunError,
  RUN_RETRY_LABEL,
  RUN_RETRY_LABEL_SINGLE_COLUMN,
  RUN_RETRY_NOTE,
  type RunErrorInfo,
} from "../../lib/runRetry";
import { contextGauge } from "../../lib/usageFormat";
import type { ContextUsage, RunStatus, ToolCall } from "../../types";
import { CompactIcon, ResetContextIcon, RunSpinnerIcon } from "../icons";
import { ReloadButton } from "../ReloadButton";

/**
 * 状態行のツール文言を短い間隔で間引く。新規ツールは id を観測してから間隔を空け、
 * 短い one-shot を出さない (docs/frontend.md)。
 */
function useLiveToolView(view: LiveToolStatusView | undefined): LiveToolStatusView | undefined {
  const [display, setDisplay] = useState(view);
  const latest = useRef(view);
  const lastShownAt = useRef(0);
  const throttleTimer = useRef<number | null>(null);
  const pendingNewId = useRef<string | undefined>(undefined);
  const newIdTimer = useRef<number | null>(null);
  latest.current = view;

  const viewKey = liveToolViewKey(view);
  const displayKey = liveToolViewKey(display);

  useEffect(() => {
    const clearThrottle = () => {
      if (throttleTimer.current !== null) {
        window.clearTimeout(throttleTimer.current);
        throttleTimer.current = null;
      }
    };
    const clearNewId = () => {
      if (newIdTimer.current !== null) {
        window.clearTimeout(newIdTimer.current);
        newIdTimer.current = null;
      }
      pendingNewId.current = undefined;
    };
    const plan = liveToolDisplayPlan({
      view: latest.current,
      display,
      lastShownAt: lastShownAt.current,
      pendingNewId: pendingNewId.current,
      now: Date.now(),
    });
    switch (plan.type) {
      case "clear":
        clearThrottle();
        clearNewId();
        lastShownAt.current = 0;
        setDisplay(undefined);
        return;
      case "hold":
        clearThrottle();
        if (pendingNewId.current === plan.id) return;
        clearNewId();
        pendingNewId.current = plan.id;
        newIdTimer.current = window.setTimeout(() => {
          newIdTimer.current = null;
          const current = latest.current;
          if (current === undefined || current.latestId !== plan.id) {
            if (pendingNewId.current === plan.id) pendingNewId.current = undefined;
            return;
          }
          pendingNewId.current = undefined;
          lastShownAt.current = Date.now();
          setDisplay(current);
        }, plan.delayMs);
        return;
      case "show":
        clearThrottle();
        clearNewId();
        lastShownAt.current = Date.now();
        setDisplay(latest.current);
        return;
      case "wait":
        clearNewId();
        if (throttleTimer.current !== null) return;
        {
          const shownId = display?.latestId;
          throttleTimer.current = window.setTimeout(() => {
            throttleTimer.current = null;
            const current = latest.current;
            if (current === undefined || current.latestId !== shownId) return;
            lastShownAt.current = Date.now();
            setDisplay(current);
          }, plan.delayMs);
        }
        return;
      case "noop":
        if (pendingNewId.current !== undefined && latest.current?.latestId !== pendingNewId.current) {
          clearNewId();
        }
        if (viewKey === displayKey) clearThrottle();
        return;
    }
  }, [viewKey, displayKey]);

  useEffect(
    () => () => {
      if (throttleTimer.current !== null) window.clearTimeout(throttleTimer.current);
      if (newIdTimer.current !== null) window.clearTimeout(newIdTimer.current);
    },
    [],
  );

  return display;
}

/**
 * 入力欄の上の状態行。入口・ゲージ・圧縮は 1 組で右端へ寄せ、幅が足りないときだけ組ごと折り返す
 * (別々に置くと活動テキストが 1 文字幅まで潰れる。docs/ui-layout.md)。説明は下の行へ出す。
 */
export function ComposerStatus({
  activity,
  activityState,
  thinkingText,
  sending = false,
  runningSince,
  runTools = {},
  queueDepth = 0,
  context,
  modelSlot,
  networkSlot,
  githubSlot,
  onCompact,
  compactDisabled = false,
  compactDisabledReason,
  onResetContext,
  resetContextDisabled = false,
  singleColumn = false,
  runStatus = "idle",
  runError,
  notice,
  onRetry,
  retryDisabled = false,
  retryDisabledReason,
}: {
  activity: string;
  /**
   * 活動表示の由来 (SSE `status` の state)。thinking のときだけラベルに光を流す
   * (ツール実行中や待機の文言まで流すと装飾になる。docs/frontend.md)。
   */
  activityState?: string;
  /**
   * 実行中の thinking 末尾 (live 専用。SSE `status.thinking`)。状態行の上の固定領域に出す
   */
  thinkingText?: string;
  /** 送信の通信中。状態行が「送信中…」を出すため、圧縮と再実行の理由行は出さない */
  sending?: boolean;
  /** 実行中 / 圧縮中だけ渡す (活動行の経過時間の起点) */
  runningSince?: number;
  /** 回答待ちの控除と、実行中ツールの 1 行表示に使う */
  runTools?: Record<string, ToolCall>;
  /** サーバーの待機キュー件数 (status payload と同じ値)。回答待ちの理由を出すかの根拠 */
  queueDepth?: number;
  context?: ContextUsage;
  /** モデル / Effort の入口 (ModelEffortPicker)。モデルが未解決でも行を残し、無いときだけ行を出さない */
  modelSlot?: ReactNode;
  /** 通信モードの切替。環境で固定されているときは出さない */
  networkSlot?: ReactNode;
  /** 「GitHub への PR 作成」の切替。使えない環境では出さない */
  githubSlot?: ReactNode;
  /** 手動圧縮。セッションがあるときだけ渡す (未対応ランタイムはサーバーが 501 を返す) */
  onCompact?: () => void;
  compactDisabled?: boolean;
  /** 押せない理由。状態行の下に 1 行で出し、aria-describedby の参照先にもする */
  compactDisabledReason?: string;
  /** 文脈のリセット。履歴は残したまま、以降の会話をモデルへ渡さなくする。圧縮の隣に置く */
  onResetContext?: () => void;
  resetContextDisabled?: boolean;
  /** 幅の狭いレイアウト。再実行カードのボタンを全幅にする */
  singleColumn?: boolean;
  /** 実行中ツールの表示条件と、エラー時の再実行カードの条件 (`runStatus === "error"`) に使う */
  runStatus?: RunStatus;
  /** 最後に失敗したランの分類コードと文言。runEnd / resync から保持したもの */
  runError?: RunErrorInfo;
  /**
   * 利用者の操作の結果 (待機の取り消しに失敗した理由など)。活動文言とは別の 1 行として出し、
   * 後から届く status / resync の活動文言に上書きさせない
   */
  notice?: string;
  /** 再実行。固定文言を通常の送信経路で送る */
  onRetry?: () => void;
  retryDisabled?: boolean;
  /** 再実行を押せない理由。圧縮と同じ 1 行にまとめて出す */
  retryDisabledReason?: string;
}) {
  const reasonId = useId();
  // モデルの生成中だけ活動ラベルに光を流す。活動の文言 (activity) で判定しないのは、
  // BFF の文面変更で演出が消えないようにするため (由来はサーバーが配る state)
  const shimmer = activityState === "thinking";
  const gauge = contextGauge(context);
  const elapsedMs = useElapsedMs(runningSince);
  // 実行中のツールは状態行の 1 行に出す。文言は短い間隔で間引き、消えたらサーバーの活動へ戻す
  const liveView = useLiveToolView(liveToolStatusView(liveToolStatus(runTools, runStatus)));
  const activityText = liveView?.text ?? (!singleColumn && activity === RESUMED_RUN_ACTIVITY ? "実行中…" : activity);
  // 実行中の経過。ms と表示文を組で持つ (演出の判定は ms、表示は文)
  let elapsed: { ms: number; text: string } | null = null;
  if (runningSince !== undefined && elapsedMs !== undefined) {
    // 回答待ちを別の now で評価しないのは、tick の値とずれて数字が逆行して見えるため。圧縮中の
    // runningSince はランではないため、前の run のカードは控除しない (runTools は run と同じ寿命)
    const waits = runStatus === "running" ? Object.values(runTools) : [];
    const ms = runElapsedMs({ startedAt: runningSince, at: runningSince + elapsedMs, tools: waits });
    elapsed = { ms, text: formatElapsed(ms) };
  }
  // 演出を先頭から流し直す目印。拍の番号を key に渡し、10 秒ごとに作り直す
  // (桁は毎秒書き換わるが、そのたびに演出を流すと数字より演出が大きくなる)
  const beat = elapsed === null ? 0 : elapsedBeatIndex(elapsed.ms);
  // 活動が無いときは活動欄ごと出さない (空の欄が折り返して空行が残るのを避ける)。回答待ちの理由は
  // 出どころが別 (キュー) なので、活動の文言が変わっても表示を落とさない
  const queueReason = answerWaitQueueReason(pendingAskUserQuestionCount(runTools, runStatus), queueDepth);
  const showActivity = activityText !== "" || elapsed !== null || queueReason !== undefined;
  // 再実行カードは時間をおけば回復し得る失敗だけに出す (停止・成功・キュー待ちでは出さない)
  const card = retryableRunError(runStatus, runError);
  const showRetry = card !== undefined && onRetry !== undefined;
  // 領域の高さは thinking の有無で変えず、罫線だけを出す (空の枠が引用の帯に見えるため)
  const thought = liveThoughtSnippet(thinkingText ?? "");
  // カードだけの状態でも描画する (activity は空にして文言をカードへ移す)
  if (
    !showActivity &&
    notice === undefined &&
    !gauge &&
    !modelSlot &&
    onCompact === undefined &&
    onResetContext === undefined &&
    !showRetry
  )
    return null;
  const gaugeColor =
    gauge?.level === "danger" ? "text-danger-text" : gauge?.level === "warn" ? "text-warn" : "text-ink-faint";
  // 押せない理由は状態行の下に 1 行で出す (押せない間の説明を hover だけに閉じると、タッチ端末で読めない)
  const compactBlocked = onCompact !== undefined && compactDisabled && compactDisabledReason !== undefined;
  const retryBlocked = showRetry && retryDisabled && retryDisabledReason !== undefined;
  // 実行中・待機中・圧縮中・送信中は状態行が実行状態を示すため、押せない理由の行を出さない
  // (出し入れで composer の高さを動かさない)
  const compactReasonVisible = compactBlocked && !compactionBusy(runStatus) && !sending;
  const retryReasonVisible = retryBlocked && !sending;
  // 無効な操作と実際の理由だけを並べる (再実行だけが無効なときに圧縮の文言を出さない)
  const blockedNotice = blockedButtonsNotice({
    compact: compactReasonVisible ? compactDisabledReason : undefined,
    retry: retryReasonVisible ? retryDisabledReason : undefined,
  });

  return (
    <>
      {showRetry ? (
        // role="alert" は付けない (同じ文言が RuntimeAlert の alert で読み上げられるため)
        <div
          className={cn(
            "mb-1.5 flex border border-danger/35 bg-soft",
            singleColumn ? "flex-col gap-2 rounded-lg px-2.5 py-2" : "items-center gap-2.5 rounded-xl px-3.5 py-3",
          )}
        >
          <div className={cn("flex min-w-0 items-start gap-2.5", singleColumn ? "" : "flex-1")}>
            <span className="dot dot-danger mt-1" aria-hidden />
            <div className="min-w-0 text-1xs">
              <p className="m-0 leading-relaxed break-words text-ink-soft">{card.text}</p>
              {singleColumn ? null : (
                // 送信内容はデスクトップだけ補助行で示す (singleColumn はボタンのラベルが兼ねる)
                <p className="m-0 mt-1 text-2xs leading-relaxed break-words text-ink-ghost">{RUN_RETRY_NOTE}</p>
              )}
            </div>
          </div>
          <ReloadButton
            onClick={onRetry}
            disabled={retryDisabled}
            aria-describedby={retryReasonVisible ? reasonId : undefined}
            className={cn(singleColumn && "w-full")}
          >
            {singleColumn ? RUN_RETRY_LABEL_SINGLE_COLUMN : RUN_RETRY_LABEL}
          </ReloadButton>
        </div>
      ) : null}
      {/* 実行中の thinking の末尾。状態行の上に 2 行を常時確保する (docs/ui-layout.md) */}
      <div
        className={cn(
          "live-thought mb-1.5 pl-2.5 text-1xs leading-relaxed break-words whitespace-pre-line text-ink-soft",
          // 罫線は空の箱を見せないため text があるときだけ。forced-colors でも透明な罫線が
          // 色を付け直されないよう、太さごと外す (余白は常に同じで高さは変えない)
          thought === "" ? null : "border-l-2 border-line-strong",
        )}
        title={thinkingText}
        aria-hidden="true"
      >
        <span>{thought}</span>
      </div>
      <div className="flex min-h-5.25 flex-wrap items-center justify-end gap-x-2 gap-y-0.5 px-1 pb-1.5 text-1xs text-ink-muted">
        {elapsed === null ? null : <RunSpinnerIcon tone="focus" />}
        {showActivity ? (
          // 活動テキストがあるときは下限幅を置き、0 幅まで潰れる前に組を折り返させる。
          // 活動欄はツールの有無で折り返し方を変えず、常に1行に切る (状態行の高さを動かさない)
          <span className={cn("flex flex-1 items-baseline gap-1.5", activityText ? "min-w-40" : "min-w-0")}>
            <span
              // ツール名は短い間隔で変わるため、読み上げの連発を避けて live の対象から外す。
              // 活動の語 (考え中 / 応答を書いています) だけを polite で読む
              aria-live={liveView === undefined ? "polite" : "off"}
              title={liveView?.title ?? activityText}
              className={cn("min-w-0 flex-1 truncate", shimmer && liveView === undefined && "activity-shimmer")}
            >
              {activityText}
            </span>
            {/* 毎秒変わる数字は aria-live の外に置く (読み上げの連発を避ける) */}
            {elapsed === null ? null : (
              // 秒の桁で幅が変わるので固定幅スロットへ入れる。拍の key は内側の文字だけに付ける (スロットを揺らさないため)
              <span
                aria-hidden="true"
                title="実行の経過時間"
                className="elapsed-slot shrink-0 font-sans text-2xs tabular-nums"
              >
                <span key={beat} className={cn("elapsed-beat", isElapsedTier(elapsed.ms) ? "elapsed-beat-tier" : "")}>
                  {elapsed.text}
                </span>
              </span>
            )}
          </span>
        ) : null}
        <div className="flex min-w-0 shrink items-center gap-2">
          {modelSlot}
          {networkSlot}
          {githubSlot}
          {gauge ? (
            <span className={cn("shrink-0 font-sans text-2xs whitespace-nowrap tabular-nums", gaugeColor)}>
              Context
              <span
                role="progressbar"
                aria-label="コンテキスト使用量"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={gauge.fill === null ? undefined : Math.round(gauge.fill * 100)}
                className="mx-1 inline-block h-1.25 w-10 overflow-hidden rounded-full bg-line-strong align-middle"
              >
                {gauge.fill === null || gauge.fill <= 0 ? null : (
                  // 極小の百分率でも「空」と見分けが付くように最小幅を持たせる
                  <span
                    className="block h-full w-(--gauge-fill) min-w-0.5 rounded-full bg-current"
                    style={{ "--gauge-fill": `${gauge.fill * 100}%` } as CSSProperties}
                  />
                )}
              </span>{" "}
              {gauge.percent} <span className="text-ink-ghost">{gauge.detail}</span>
            </span>
          ) : null}
          {onCompact === undefined ? null : (
            <button
              type="button"
              onClick={onCompact}
              disabled={compactDisabled}
              aria-label="会話を圧縮"
              aria-describedby={compactReasonVisible ? reasonId : undefined}
              className="composer-status-icon"
            >
              <CompactIcon />
            </button>
          )}
          {onResetContext === undefined ? null : (
            <button
              type="button"
              onClick={onResetContext}
              disabled={resetContextDisabled}
              aria-label="文脈をリセット"
              className="composer-status-icon"
            >
              <ResetContextIcon />
            </button>
          )}
        </div>
      </div>
      {queueReason === undefined && blockedNotice === undefined && notice === undefined ? null : (
        // 説明 (待機・結果・押せない理由) の 1 行。状態行と一緒に折り返さないよう外へ出し、
        // 作用の結果だけは自分の live region で読み上げる (活動行は次の status で文言が変わる)
        <div className="flex flex-wrap items-baseline justify-end gap-x-2 px-1 pb-1 text-right text-2xs text-ink-ghost">
          {notice === undefined ? null : (
            <p role="status" className="m-0 min-w-0 break-words text-warn">
              {notice}
            </p>
          )}
          {queueReason === undefined ? null : <p className="m-0 min-w-0 break-words">{queueReason}</p>}
          {blockedNotice === undefined ? null : (
            // aria-describedby (圧縮・再実行ボタン) の参照先は押せない理由だけに残す
            <p id={reasonId} className="m-0 min-w-0 break-words">
              {blockedNotice}
            </p>
          )}
        </div>
      )}
    </>
  );
}

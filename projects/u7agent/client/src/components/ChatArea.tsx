import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { agentIconOf } from "../lib/agentIcon";
import type { Bubble, CompactionMarker } from "../lib/chatTypes";
import { isLiveTurnBubble } from "../lib/chatItems";
import { editableUserMessageOf } from "../lib/userMessageEdit";
import { useMessageCopy } from "../hooks/useMessageCopy";
import {
  anchoredScrollTop,
  chatRenderItems,
  estimateChatItemHeight,
  type ChatRenderItem,
  unsentActionsOf,
} from "../lib/chatItems";
import { chatJumpStep, type ChatJumpRequest } from "../lib/chatJump";
import { resolveScrollFollow, shouldLoadOlder } from "../lib/chatScroll";
import { cn } from "../lib/cn";
import { generationCaptionsOf, generationPreviewsOf } from "../lib/generationInfo";
import { modelRefKey } from "../lib/modelSettings";
import { toolCallCopyText, toolHistoryCopyText } from "../lib/copy-content";
import { nonSkillToolCards, skillBadgesOf } from "../lib/skillLoad";
import type { AgentDef, AskUserAnswer, CompactionInfo, ModelOption, PromptRef, SessionNetworkAccess } from "../types";
import { AgentIcon } from "./AgentIcon";
import { CompactionDivider } from "./chat/CompactionDivider";
import { ContextBoundary } from "./chat/ContextBoundary";
import { ContextResetDivider } from "./chat/ContextResetDivider";
import { MessageView, type PublishCardActions } from "./chat/MessageView";
import { ScrollToBottomButton } from "./chat/ScrollToBottomButton";

export type ChatAreaProps = {
  bubbles: Bubble[];
  /** 圧縮イベントの区切り (index = bubbles の何番目の手前か)。全履歴 API が正 */
  dividers?: CompactionMarker[];
  /** 全体の圧縮履歴 (要約の通し番号に使う) */
  compactions?: CompactionInfo[];
  /** 現在の有効コンテキストの先頭。要約済みが見えているときだけ境界ラベルを出す */
  activeContextStartId?: string | null;
  /** この会話の最初の履歴ページが届いたか (履歴 API が無い場合も含む) */
  historyReady?: boolean;
  /** 上方向の追加取得の状態 (hasMore / 取得中) */
  historyHasMore?: boolean;
  historyLoading?: boolean;
  /** 古いページを前置きした回数。スクロール位置の補正の合図 */
  prependSeq?: number;
  onLoadOlder?: () => void;
  singleColumn?: boolean;
  /** 縦向きの空状態では案内を入力欄の直上に寄せる */
  centerEmpty?: boolean;
  /** 空の会話に出す定型プロンプト (エージェントの参照先を解決した値)。並びが表示順 */
  prompts?: PromptRef[];
  agents: AgentDef[];
  emptyAgentIcon?: string;
  /** 履歴ヘッダーに出すモデル名の解決に使う。候補に無いモデルは provider/id をそのまま出す */
  modelOptions?: ModelOption[];
  /** ワークスペース root の絶対パス (health.cwd)。添付のサムネイル URL を組むのに使う */
  rootCwd?: string;
  /** 選択中セッションの作業フォルダ (payload.cwd)。生成物のプレビューのパス解決に使う */
  cwd?: string;
  /** 解決した root 相対パスから配信 URL を組む (App が版付きの関数を注入する)。未指定は生成物を出さない */
  rawUrl?: (rootRelativePath: string) => string;
  /** 会話の切替 ("" からの遷移 = 新規チャットの作成も含む)。変わったら最下部へ揃える */
  sessionId: string;
  /** 送信のたびに増える (reducer の localUser)。値そのものは表示に使わず、増加だけを追従の合図にする */
  sendSeq: number;
  /** 分析画面などからの発言への移動。この会話宛てのときだけ動く */
  jump?: ChatJumpRequest | null;
  /** 移動を終えた (見つからずに諦めた場合も含む) */
  onJumpSettled?: () => void;
  /** firstview の定型プロンプトの押下。送信はせず、選択を入力欄へ渡す */
  onSuggestion: (prompt: PromptRef) => void;
  /** 未送信メッセージの再送 (サーバーが保存済みの本文を使う) */
  onResendUnsent?: (sendId: string) => void;
  /** 未送信メッセージの破棄 */
  onDiscardUnsent?: (sendId: string) => void;
  /** 送信済みメッセージの編集を開始する (最後の user バブルだけ) */
  onEditUserMessage?: (sendId: string, text: string) => void;
  /** 最後の user バブルを編集できる状態か (実行中・キュー・送信中は false) */
  canEditLastMessage?: boolean;
  /** 実行中の run か (ask_user の回答を受け付けるかの根拠) */
  answerable?: boolean;
  /** ask_user の回答。エラーはカード内に出し、入力は消さない */
  onAnswerQuestion?: (
    toolCallId: string,
    answers: AskUserAnswer[],
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** この会話の egress の承認状態。拒否済みカードの救済の可否に使う (payload を受ける前は undefined) */
  networkAccess?: SessionNetworkAccess;
  /** 拒否済みの承認カードを、モデルを介さずに許可へ変える */
  onApproveNetworkAccess?: (host: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** 公開の承認カードから移る先 (除外の設定 / 共有ダイアログ) */
  publishActions?: PublishCardActions;
  /** 非表示 (設定ページ) の間は scrollHeight を読めないので同期を止める */
  visible?: boolean;
  /** 進行中のターンの assistant バブル id (ChatState.currentAssistantId)。ツール履歴のコピーを
   * run が終わるまで隠す根拠 (履歴ページ由来のバブルは `settled` を持たず使えない) */
  currentAssistantId?: number | null;
  /** 待機列から実行に移った直後の run id (ChatState.startingRunId)。開始の Flash を出す根拠 */
  startingRunId?: string;
  /** 開始の Flash (リングの広がり) が終わった。ライブ専用の合図を落とす根拠 */
  onStartFlashEnd?: () => void;
};

export function ChatArea({
  bubbles,
  dividers = [],
  compactions = [],
  activeContextStartId = null,
  historyReady = false,
  historyHasMore = false,
  historyLoading = false,
  prependSeq = 0,
  onLoadOlder,
  singleColumn = false,
  centerEmpty = false,
  prompts = [],
  agents,
  emptyAgentIcon,
  modelOptions,
  rootCwd = "",
  cwd = "",
  rawUrl,
  sessionId,
  sendSeq,
  jump = null,
  onJumpSettled,
  onSuggestion,
  onResendUnsent,
  onDiscardUnsent,
  onEditUserMessage,
  canEditLastMessage = false,
  answerable = false,
  onAnswerQuestion,
  networkAccess,
  onApproveNetworkAccess,
  publishActions,
  visible = true,
  currentAssistantId = null,
  startingRunId,
  onStartFlashEnd,
}: ChatAreaProps) {
  const chatAreaRef = useRef<HTMLElement>(null);
  // 本文ブロック。ストリーミングで bubbles が増えない伸び (行の折り返し) は resize 側で拾う
  const contentRef = useRef<HTMLDivElement>(null);
  // follow = 最下部付近にいるか。判定は scroll イベントが 1 フレームに複数来るため ref、
  // ボタンの出し分けは state で持つ
  const [follow, setFollow] = useState(true);
  const followRef = useRef(true);
  // 直前に観測したスクロール位置。次に届く scroll が「上へ戻す操作」かを位置の向きで見分ける
  // (snap の代入でも更新する)
  const lastTopRef = useRef(0);
  const prevSendSeqRef = useRef(sendSeq);
  const prevSessionIdRef = useRef(sessionId);
  const prevPrependSeqRef = useRef(prependSeq);
  /** 古いページの前置き前に測った位置。前置き後の高さ増加ぶんだけ scrollTop を戻す */
  const anchorRef = useRef<{ top: number; height: number } | null>(null);
  const jumpRef = useRef<{ seq: number; requestedAt: number | null } | null>(null);
  /** 移動先の発言。一度だけ面を光らせて場所を示す */
  const [jumpedKey, setJumpedKey] = useState<string | null>(null);
  const { copiedId, copyMessage, copyFailure } = useMessageCopy();
  const items = useMemo(
    () => chatRenderItems({ bubbles, markers: dividers, compactions, activeContextStartId, liveTurn: answerable }),
    [bubbles, dividers, compactions, activeContextStartId, answerable],
  );
  // resync では run の toolCall が最後のバブルへまとまるため、全バブル横断で同じ呼び出しをバッジ 1 件に統合する
  const skillBadges = skillBadgesOf(bubbles);
  const editTarget = useMemo(
    () => (canEditLastMessage ? editableUserMessageOf(bubbles) : undefined),
    [bubbles, canEditLastMessage],
  );
  // ヘッダーは狭いので候補の name だけを使う (同名衝突に provider を添えるのは選択リスト側の都合)
  const modelLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const option of modelOptions ?? []) {
      const key = modelRefKey({ provider: option.provider, id: option.id });
      labels.set(key, option.name === "" ? key : option.name);
    }
    return labels;
  }, [modelOptions]);
  // 生成カードと画像・プレイヤーのバブルが分かれる履歴でも対応が取れるよう、ターン単位で対応付ける
  const generationCaptions = useMemo(() => generationCaptionsOf(bubbles, { rootCwd, cwd }), [bubbles, rootCwd, cwd]);
  // 生成物のプレビューもターン単位で組み立て、本文の Markdown 画像と重複させない
  const generationPreviews = useMemo(() => generationPreviewsOf(bubbles, { rootCwd, cwd }), [bubbles, rootCwd, cwd]);

  /**
   * 可変高さを計測し、可視範囲 + overscan だけ DOM に載せる。アイテムは entry id をキーにし、
   * 計測は rAF へずらす (ResizeObserver callback 内の同期レイアウトで警告になるため)。
   */
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => chatAreaRef.current,
    estimateSize: (index) => estimateChatItemHeight(items[index]),
    getItemKey: (index) => items[index].key,
    overscan: 8,
    useAnimationFrameWithResizeObserver: true,
  });
  // 追従中に補正させると、見積りとの差で位置が減り、上へ戻す操作と誤認して追従が外れる
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = follow ? () => false : undefined;
  const totalSize = virtualizer.getTotalSize();

  const loadOlderRef = useRef(onLoadOlder);
  loadOlderRef.current = onLoadOlder;

  function setFollowBoth(value: boolean): void {
    followRef.current = value;
    setFollow(value);
  }

  /** DOM への書き込みはこの 1 か所に閉じる。follow を立ててから書く。非表示中 (scrollHeight が 0) は書かない */
  function snapToBottom(): void {
    setFollowBoth(true);
    const el = chatAreaRef.current;
    if (!visible || !el) return;
    // scrollToIndex の継続補正と、ここでの末尾追従を競合させない。
    el.scrollTop = el.scrollHeight;
    // 代入の後に読んだ位置を基準にする (位置が変わらない代入でも更新する。基準が古いままだと、
    // 直後にレイアウト起因で届く scroll を上へ戻す操作と誤認する)
    lastTopRef.current = el.scrollTop;
  }

  /** 上端付近で古いページを要求する。位置の基準を先に控え、前置き後に補正する */
  function requestOlderHistory(): void {
    const el = chatAreaRef.current;
    if (el) anchorRef.current = { top: el.scrollTop, height: el.scrollHeight };
    loadOlderRef.current?.();
  }

  function readScrollFollow(el: HTMLElement) {
    const top = el.scrollTop;
    const next = resolveScrollFollow({
      follow: followRef.current,
      previousTop: lastTopRef.current,
      scrollTop: top,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    });
    lastTopRef.current = top;
    return next;
  }

  function handleScroll(): void {
    const el = chatAreaRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const next = readScrollFollow(el);
    if (next.snap) snapToBottom();
    else setFollowBoth(next.follow);
    if (shouldLoadOlder({ scrollTop: top, hasMore: historyHasMore, loading: historyLoading })) {
      requestOlderHistory();
    }
  }

  // passive effect では本文の伸びと仮想キャンバスの計測が別フレームに見えるため、描画前に揃える。
  useLayoutEffect(() => {
    const el = chatAreaRef.current;
    if (!visible || !el || !followRef.current) return;
    // scroll イベントの配送前に追従すると、直前の読み返し操作を取り消してしまう。
    if (!readScrollFollow(el).follow) {
      setFollowBoth(false);
      return;
    }
    snapToBottom();
  }, [items, totalSize]);

  // ページが 1 画面に収まる (scroll イベントが来ない) ときも、古いページがあれば読み込む
  useEffect(() => {
    if (!historyHasMore || historyLoading) return;
    const el = chatAreaRef.current;
    if (el && el.scrollHeight <= el.clientHeight + 1) requestOlderHistory();
  }, [items, historyHasMore, historyLoading]);

  // 古いページの前置きは scrollTop を高さの増加分だけずらし、閲覧中の位置を保つ
  useLayoutEffect(() => {
    if (prependSeq === prevPrependSeqRef.current) return;
    prevPrependSeqRef.current = prependSeq;
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const el = chatAreaRef.current;
    if (!anchor || !el) return;
    el.scrollTop = anchoredScrollTop({
      anchorTop: anchor.top,
      anchorHeight: anchor.height,
      nextHeight: el.scrollHeight,
    });
    lastTopRef.current = el.scrollTop;
  }, [prependSeq]);

  // 送信は状態の形から推測せず、ローカルエコーの増加で拾う (再接続の resync も末尾が user になり得る)
  useEffect(() => {
    if (sendSeq === prevSendSeqRef.current) return;
    prevSendSeqRef.current = sendSeq;
    snapToBottom();
  }, [sendSeq]);

  // 会話の切替は "" からの遷移も含めて最新へ揃える (新規チャットは添付のアップロードでも作られる)
  useEffect(() => {
    if (sessionId === prevSessionIdRef.current) return;
    prevSessionIdRef.current = sessionId;
    snapToBottom();
  }, [sessionId]);

  // 会話の切替の追従 (上の Effect) より後に置き、切替と同時の移動でも最下部へ戻されないようにする
  useEffect(() => {
    if (!jump || jump.sessionId !== sessionId || !visible) return;
    if (jumpRef.current?.seq !== jump.seq) jumpRef.current = { seq: jump.seq, requestedAt: null };
    const step = chatJumpStep({
      request: jump,
      items,
      historyReady,
      hasMore: historyHasMore,
      loading: historyLoading,
      requestedAt: jumpRef.current.requestedAt,
    });
    if (step.kind === "wait") return;
    if (step.kind === "load-older") {
      jumpRef.current.requestedAt = items.length;
      requestOlderHistory();
      return;
    }
    if (step.kind === "scroll") {
      setFollowBoth(false);
      virtualizer.scrollToIndex(step.index, { align: "start" });
      setJumpedKey(items[step.index].key);
    }
    onJumpSettled?.();
  }, [jump, sessionId, visible, items, historyReady, historyHasMore, historyLoading]);

  // 設定ページから戻ったときに follow なら最新へ。外れていたときの読み位置は復元しない
  useEffect(() => {
    if (!visible || !followRef.current) return;
    snapToBottom();
  }, [visible]);

  // コンポーザの伸縮 / 右パネルのドラッグ / 添付の遅延ロード / リサイズで最下部が動いても追従を保つ。
  // observer は visible の間だけ張り、callback でも非表示と 0 サイズ (非表示中の通知) を除外する
  useEffect(() => {
    if (!visible) return;
    const section = chatAreaRef.current;
    const content = contentRef.current;
    if (!section || !content) return;
    const observer = new ResizeObserver(() => {
      if (!visible || !followRef.current) return;
      const el = chatAreaRef.current;
      if (!el || el.clientHeight === 0) return;
      snapToBottom();
    });
    observer.observe(section);
    observer.observe(content);
    return () => observer.disconnect();
  }, [visible]);

  function renderItem(item: ChatRenderItem) {
    if (item.kind === "boundary") return <ContextBoundary singleColumn={singleColumn} />;
    if (item.kind === "context-reset") return <ContextResetDivider singleColumn={singleColumn} />;
    if (item.kind === "compaction") {
      return (
        <CompactionDivider compactions={item.marker.compactions} startIndex={item.index} singleColumn={singleColumn} />
      );
    }
    const bubble = item.bubble;
    // 未送信の再送 / 破棄は送信IDで操作する (実行IDとは別の値になり得る)
    const unsentActions = unsentActionsOf(bubble, { onResend: onResendUnsent, onDiscard: onDiscardUnsent });
    return (
      <MessageView
        bubble={bubble}
        skillBadges={skillBadges.get(bubble.id) ?? []}
        copied={copiedId === `bubble_${bubble.id}`}
        singleColumn={singleColumn}
        agentName={bubble.agent?.name}
        agentIcon={bubble.agent && agentIconOf(agents, bubble.agent.id)}
        modelLabel={bubble.model === null || bubble.model === undefined ? undefined : modelLabels.get(bubble.model)}
        rootCwd={rootCwd}
        cwd={cwd}
        rawUrl={rawUrl}
        captions={generationCaptions.get(bubble.id)}
        previews={rawUrl === undefined ? undefined : (generationPreviews.get(bubble.id) ?? [])}
        // 履歴 item はスクロールで再マウントするため、登場アニメーションはライブバブルだけにする
        animate={bubble.entryId === undefined}
        // ターンの結末は最後の応答にだけ付く (導出は chatItems)
        turnEnd={item.turnEnd}
        // 添付の注記を除いた本文をコピーする (MessageView が分解して渡す)
        onCopy={(text) => void copyMessage(text, `bubble_${bubble.id}`)}
        onEdit={
          onEditUserMessage !== undefined && editTarget?.bubbleId === bubble.id
            ? () => onEditUserMessage(editTarget.sendId, editTarget.text)
            : undefined
        }
        copiedId={copiedId}
        copyFailure={copyFailure}
        onCopyTool={(card) => void copyMessage(toolCallCopyText(card), `tool_${card.id}`)}
        copiedAll={copiedId === `tools_${bubble.id}`}
        onCopyAll={() => void copyMessage(toolHistoryCopyText(nonSkillToolCards(bubble.tools)), `tools_${bubble.id}`)}
        onResend={unsentActions.onResend}
        onDiscard={unsentActions.onDiscard}
        answerable={answerable}
        // 進行中のターンだけ、ツール履歴の実行中の行とコピーを出さない。本文だけの応答に加えて、
        // ツールだけの host とそれを引き取った本文 item も run の終端まで進行中として扱う
        live={isLiveTurnBubble(bubble, { currentAssistantId, runInProgress: answerable })}
        streaming={bubble.id === currentAssistantId}
        // 待機列から実行に移った瞬間だけ、リングを 1 回広げる
        queueStarted={startingRunId !== undefined && bubble.runId === startingRunId}
        onStartFlashEnd={onStartFlashEnd}
        onAnswerQuestion={onAnswerQuestion}
        networkAccess={networkAccess}
        {...(onApproveNetworkAccess === undefined ? {} : { onApproveNetworkAccess })}
        {...(publishActions === undefined ? {} : { publishActions })}
      />
    );
  }

  return (
    <div className="relative flex min-h-0 min-w-0">
      <section
        ref={chatAreaRef}
        aria-live="polite"
        onScroll={handleScroll}
        className={cn(
          "min-h-0 min-w-0 flex-1 scrollbar-thin overflow-x-hidden overflow-y-auto",
          follow ? "chat-following" : null,
          singleColumn ? "px-3 pb-4" : "px-6 pb-6 wide:px-8",
        )}
      >
        <div
          ref={contentRef}
          className={cn(
            "mx-auto w-full min-w-0",
            singleColumn ? null : "max-w-220",
            centerEmpty && items.length === 0 ? "flex min-h-full flex-col justify-end" : null,
          )}
        >
          {items.length === 0 ? (
            <div
              className={cn(
                "mx-auto max-w-md text-center",
                centerEmpty ? "pt-4" : singleColumn ? "pt-[8vh]" : "pt-[18vh]",
              )}
            >
              <div className="mx-auto mb-4 w-fit">
                <AgentIcon icon={emptyAgentIcon} variant="hero" />
              </div>
              <h2 className={cn("font-semibold text-ink-strong", singleColumn ? "text-lg" : "text-xl")}>
                プロジェクトの相棒です
              </h2>
              <p className="mt-2 text-1sm leading-relaxed text-ink-soft">
                コードを読んだり、ファイルを編集したり、コマンドを実行できます。
              </p>
              {prompts.length > 0 ? (
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {prompts.map((prompt) => (
                    <button
                      key={prompt.id}
                      type="button"
                      onClick={() => onSuggestion(prompt)}
                      className="min-h-9 rounded-lg border border-line bg-raised px-3 text-xs text-ink-soft transition-colors hover:border-accent/50 hover:text-accent-text"
                    >
                      {prompt.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <div
              className="virtual-canvas relative mt-2 w-full"
              style={{ "--virtual-total-height": `${totalSize}px` } as CSSProperties}
            >
              {virtualizer.getVirtualItems().map((virtualItem) => (
                <div
                  key={virtualItem.key}
                  data-index={virtualItem.index}
                  ref={virtualizer.measureElement}
                  className={cn(
                    "virtual-item",
                    singleColumn ? "pb-3.5" : "pb-5",
                    items[virtualItem.index].key === jumpedKey && "chat-jump-flash",
                  )}
                  onAnimationEnd={(event) => event.animationName === "chat-jump-flash" && setJumpedKey(null)}
                  style={{ "--virtual-start": `${virtualItem.start}px` } as CSSProperties}
                >
                  {renderItem(items[virtualItem.index])}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
      {/* aria-live の中に入れると読み上げに混ざるため、section の外へ浮かせる。退場アニメの完了後に消す
          ための状態を持たなくて済むよう、出す条件だけを渡して置いたままにする */}
      <ScrollToBottomButton
        visible={!follow && items.length > 0}
        onClick={snapToBottom}
        className="absolute bottom-4 left-1/2 z-20 -translate-x-1/2"
      />
    </div>
  );
}

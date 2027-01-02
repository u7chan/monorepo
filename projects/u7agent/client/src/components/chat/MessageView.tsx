import { useEffect, useRef, useState } from "react";
import type { Bubble, ToolCard } from "../../lib/chatTypes";
import { finishOnAnimationEnd } from "../../lib/animationEnd";
import { splitAttachedFiles } from "../../lib/attachments";
import { hasVisibleText } from "../../lib/chatText";
import { cn } from "../../lib/cn";
import { contextTagOf, contextTagTitle } from "../../lib/contextReset";
import { selectCopyTarget } from "../../lib/copyToClipboard";
import { MESSAGE_MEASURE_CLASS } from "../../lib/messageColumn";
import { messageSourceName, sourceIconUrl } from "../../lib/messageSource";
import { messageFullTimeLabel, messageTimeLabel } from "../../lib/messageTime";
import { skillCommandForm, splitSkillBlocks } from "../../lib/skillBlock";
import { hasPublishFacts, isApprovalCard } from "../../lib/askUser";
import { nonSkillToolCards, type SkillBadge } from "../../lib/skillLoad";
import type { GenerationBadge, GenerationInfo } from "../../lib/generationInfo";
import { messageMetaLine, messageMetaTitle } from "../../lib/usageFormat";
import { turnEndText, type TurnEnd } from "../../lib/turnEnd";
import type { AskUserAnswer, RunOutcome, SessionNetworkAccess } from "../../types";
import { AgentIcon } from "../AgentIcon";
import { PencilIcon } from "../icons";
import { MarkdownCaptionProvider } from "../markdown/MarkdownImageRefs";
import { AskUserCard } from "./AskUserCard";
import { GithubCommentApprovalCard } from "./GithubCommentCard";
import { GithubIssueApprovalCard } from "./GithubIssueCard";
import { GithubReviewApprovalCard } from "./GithubReviewCard";
import type { GithubCardActions } from "./GithubApprovalParts";
import { PullRequestApprovalCard } from "./PullRequestCard";
import { PublishApprovalCard, type PublishApprovalCardProps } from "./PublishApprovalCard";
import { AttachedFiles } from "./AttachedFiles";
import { CopyButton } from "./CopyButton";
import { GenerationBadgeList } from "./GenerationBadgeList";
import { SkillInvocation } from "./SkillInvocation";
import { SkillLoadList } from "./SkillLoadList";
import { StreamingMarkdown } from "./StreamingMarkdown";
import { GenerationPreviewList } from "./GenerationPreviewList";
import { ToolHistoryView } from "./ToolHistory";
import { UserMessageBody } from "./UserMessageBody";

export type PublishCardActions = Pick<
  PublishApprovalCardProps,
  "onOpenExclusions" | "onOpenShareDialog" | "shareBlocked"
> & { github?: GithubCardActions };

/** onAnswer 未接続のバブル (履歴の復元など) に渡すフォールバック。カード側の answerable も false になる */
const rejectAnswer = async (): Promise<{ ok: false; error: string }> => ({ ok: false, error: "回答を送信できません" });

/**
 * ターンの結末の色。Done も緑にして、時間を先に読ませる (どれぐらいかかったかが知りたい値)。
 * 異常は warn / danger で残し、色だけでなく語でも区別できる状態を保つ
 */
const TURN_END_TONE: Record<RunOutcome, string> = {
  completed: "text-ok-text",
  stopped: "text-warn",
  error: "text-danger-text",
};

function UserIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5"
    >
      <circle cx="8" cy="5.25" r="2.75" />
      <path d="M2.75 13.5c.9-2.35 2.85-3.75 5.25-3.75s4.35 1.4 5.25 3.75" />
    </svg>
  );
}

/** 送信元の画像。未登録 (404) や読み込みの失敗では人のアイコンへ戻す */
function SourceIcon({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  if (src === undefined || failed) return <UserIcon />;
  return <img src={src} alt="" className="size-full rounded-lg object-contain" onError={() => setFailed(true)} />;
}

export function MessageView({
  bubble,
  skillBadges,
  copied,
  singleColumn,
  agentName,
  agentIcon,
  modelLabel,
  rootCwd,
  cwd = "",
  rawUrl,
  captions,
  previews,
  onCopy,
  copiedId,
  copyFailure,
  onCopyTool,
  copiedAll,
  onCopyAll,
  onResend,
  onDiscard,
  onEdit,
  answerable = false,
  live = false,
  streaming = false,
  queueStarted = false,
  onStartFlashEnd,
  onAnswerQuestion,
  networkAccess,
  onApproveNetworkAccess,
  publishActions,
  animate = true,
  turnEnd,
}: {
  bubble: Bubble;
  /** 全バブル横断の dedup 済みバッジ (履歴優先。ChatArea が skillBadgesOf で組み立てる) */
  skillBadges: SkillBadge[];
  copied: boolean;
  singleColumn: boolean;
  /** 応答したエージェントの表示名。未指定は「アシスタント」 */
  agentName?: string;
  /** 未設定なら SparkleIcon へフォールバックする */
  agentIcon?: string;
  /** 履歴ヘッダーに出すモデル名。候補に引けなければ bubble.model をそのまま出す */
  modelLabel?: string;
  /** ワークスペース root の絶対パス (health.cwd)。添付のサムネイル URL を組むのに使う */
  rootCwd: string;
  /** 選択中セッションの作業フォルダ (payload.cwd)。未確定 ("") のときは生成音声のパスを解決しない */
  cwd?: string;
  /** 解決した root 相対パスから配信 URL を組む (App が版付きの関数を注入する)。未指定は生成物を出さない */
  rawUrl?: (rootRelativePath: string) => string;
  /** このターンの生成物の対応表 (root 相対パス → 生成情報)。未指定はキャプションを出さない */
  captions?: Map<string, GenerationInfo>;
  /** このバブルに出す生成物のプレビュー候補。ChatArea がターン単位で組み立てる */
  previews?: readonly GenerationBadge[];
  onCopy: (text: string) => void;
  copiedId: string;
  /** 失敗の内訳 (id で引く)。通知と選択の導線を出す根拠 */
  copyFailure: (id: string) => string | undefined;
  onCopyTool: (card: ToolCard) => void;
  copiedAll: boolean;
  onCopyAll: () => void;
  /** 未送信メッセージの再送。サーバーが保存済みの本文を使って実行し直す */
  onResend?: () => void;
  /** 未送信メッセージの破棄。再送が実行中の分はサーバーが拒否する */
  onDiscard?: () => void;
  /** 送信済みメッセージの編集を開始する (最後の user バブルだけに渡る) */
  onEdit?: () => void;
  /** このバブルが実行中の run に属するか (ask_user のカードを回答可能にするかの根拠) */
  answerable?: boolean;
  /** 進行中のターンのバブルか。ツール履歴のコピーを完了まで隠す根拠 */
  live?: boolean;
  /** 本文がストリーミング中か。Markdown の表示更新を間引く場合に使う (コピーは全文) */
  streaming?: boolean;
  /** 待機列の先頭から実行に移った直後か。リングを 1 回広げ、チップを一瞬 `実行中` にする */
  queueStarted?: boolean;
  /** 開始の Flash (リングの広がり) が終わった。ライブ専用の合図を落とす根拠 */
  onStartFlashEnd?: () => void;
  /** ask_user の回答。エラーはカード内に出し、入力は消さない */
  onAnswerQuestion?: (
    toolCallId: string,
    answers: AskUserAnswer[],
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** この会話の egress の承認状態。拒否済みの承認カードを許可へ変えられるかの根拠 (payload を受ける前は undefined) */
  networkAccess?: SessionNetworkAccess;
  /** 拒否済みの承認カードを、モデルを介さずに許可へ変える */
  onApproveNetworkAccess?: (host: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** 公開の承認カードから移る先 (除外の設定 / 共有ダイアログ) と、PR 作成の操作 */
  publishActions?: PublishCardActions;
  /** 登場アニメーション。仮想スクロールで再マウントする履歴 item では再生しない (既定 true) */
  animate?: boolean;
  /** このターンの結末 (そのターン最後の応答にだけ渡る。導出は chatItems) */
  turnEnd?: TurnEnd;
}) {
  const isUser = bubble.role === "user";
  const source = isUser ? bubble.source : undefined;
  const sourceIconSrc = sourceIconUrl(source);
  // 要約で置き換わった / context_edit で外れた発言は薄暗くし、理由をタグでも示す
  // (色だけに依存せず、最新の有効範囲の境界は ContextBoundary が担う)
  const contextTag = contextTagOf(bubble.context);
  // 履歴の user 本文には添付の注記と `/skill:` の展開結果が入っている。表示は注記を除き、
  // スキルブロックは畳んで見せる (吹き出しには引数だけを残し、コピーはコマンド形へ戻す)
  const { text: userBody, files } = isUser ? splitAttachedFiles(bubble.text) : { text: bubble.text, files: [] };
  const skillSplit = isUser ? splitSkillBlocks(userBody) : null;
  const skillBlocks = skillSplit?.blocks ?? [];
  const bodyText = skillSplit ? (skillSplit.userMessage ?? "") : userBody;
  const copyText = skillSplit ? skillCommandForm(userBody) : userBody;
  const hasVisibleBody = isUser ? bubble.text !== "" : hasVisibleText(bubble.text);
  const metaLine = isUser ? "" : messageMetaLine(bubble.usage, bubble.metrics, singleColumn);
  const metaTitle = isUser ? undefined : messageMetaTitle(bubble.usage, bubble.metrics);
  // スキル読み込みはバッジ、ask_user は専用カードへ出し、ツール履歴の件数・サマリー・コピーからは外す
  const toolCards = nonSkillToolCards(bubble.tools);
  const questionCards = isUser ? [] : bubble.tools.filter((card) => card.questions?.length);
  // 承認カードは判断の材料としてツール履歴の直後に置き、本文の下へは回さない (docs/ask-user.md#ui)
  const approvalCards = questionCards.filter((card) => isApprovalCard(card) || hasPublishFacts(card));
  const questionCardsAfterBody = questionCards.filter((card) => !approvalCards.includes(card));
  const ringRef = useRef<HTMLDivElement>(null);
  // コピーに失敗したときに選択状態にする本文 (添付の注記とスキルブロックを除く)
  const bodyRef = useRef<HTMLDivElement>(null);
  // 開始の Flash の終端は DOM 側で受ける。run_start の直後に届く status / tool_start と同じ描画に
  // まとまると、状態で先に消したときは演出が出ない / クラスが外れて広がりが途中で切れる
  useEffect(() => {
    const element = ringRef.current;
    if (!element || !queueStarted) return;
    return finishOnAnimationEnd(element, getComputedStyle(element, "::after").animationDuration, () => {
      onStartFlashEnd?.();
    });
  }, [queueStarted, onStartFlashEnd]);

  // user はコピーを時刻より前に置く。コピーは hover で出すが場所は空けたままなので、
  // 末尾に置くと未ホバー時に時刻が本文の右端から内側へずれる
  const editButton = onEdit ? (
    <button
      type="button"
      aria-label="送信済みメッセージを編集して送り直す"
      title="送信済みメッセージを編集して送り直す"
      onClick={onEdit}
      className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-ink-faint transition-[opacity,color] duration-200 hover:text-accent-text focus-visible:opacity-100 can-hover:opacity-0 can-hover:group-hover/bubble:opacity-100"
    >
      <PencilIcon />
    </button>
  ) : null;
  const copyButton =
    hasVisibleBody && copyText ? (
      <CopyButton
        copied={copied}
        failure={copyFailure(`bubble_${bubble.id}`)}
        onClick={() => onCopy(copyText)}
        {...(bodyText ? { onSelect: () => selectCopyTarget(bodyRef.current) } : {})}
        label="メッセージをコピー"
        reveal="message"
      />
    ) : null;
  /** ask_user のカード。承認カードはツール履歴の直後、それ以外は本文の後に置く */
  const renderQuestionCards = (cards: ToolCard[]) =>
    cards.length === 0 ? null : (
      <div className={cn("grid", singleColumn ? "mt-2 gap-2" : "mt-2.5 gap-2.5")}>
        {cards.map((card) =>
          card.pullRequest !== undefined ? (
            <PullRequestApprovalCard
              key={card.id}
              card={card}
              answerable={answerable === true && onAnswerQuestion !== undefined}
              singleColumn={singleColumn}
              {...(publishActions?.github === undefined ? {} : { github: publishActions.github })}
            />
          ) : card.githubComment !== undefined ? (
            <GithubCommentApprovalCard
              key={card.id}
              card={card}
              answerable={answerable === true && onAnswerQuestion !== undefined}
              singleColumn={singleColumn}
              {...(publishActions?.github === undefined ? {} : { github: publishActions.github })}
            />
          ) : card.githubReview !== undefined ? (
            <GithubReviewApprovalCard
              key={card.id}
              card={card}
              answerable={answerable === true && onAnswerQuestion !== undefined}
              singleColumn={singleColumn}
              {...(publishActions?.github === undefined ? {} : { github: publishActions.github })}
            />
          ) : card.githubIssue !== undefined ? (
            <GithubIssueApprovalCard
              key={card.id}
              card={card}
              answerable={answerable === true && onAnswerQuestion !== undefined}
              singleColumn={singleColumn}
              {...(publishActions?.github === undefined ? {} : { github: publishActions.github })}
            />
          ) : card.publish !== undefined ? (
            <PublishApprovalCard
              key={card.id}
              card={card}
              answerable={answerable === true && onAnswerQuestion !== undefined}
              onAnswer={onAnswerQuestion ?? rejectAnswer}
              singleColumn={singleColumn}
              {...publishActions}
            />
          ) : (
            <AskUserCard
              key={card.id}
              card={card}
              answerable={answerable === true && onAnswerQuestion !== undefined}
              onAnswer={onAnswerQuestion ?? rejectAnswer}
              singleColumn={singleColumn}
              networkAccess={networkAccess}
              {...(onApproveNetworkAccess === undefined ? {} : { onApproveNetworkAccess })}
            />
          ),
        )}
      </div>
    );

  return (
    <article
      className={cn(
        "group/bubble flex min-w-0",
        animate ? "animate-rise" : "",
        singleColumn ? "gap-2" : "gap-3",
        isUser ? "justify-end" : "",
        contextTag ? "opacity-60" : "",
      )}
    >
      {isUser ? (
        <div
          ref={ringRef}
          className={cn(
            "relative order-2 grid shrink-0 place-items-center rounded-lg bg-accent-wash font-bold text-accent-text",
            singleColumn ? "size-5.5 text-3xs" : "size-6.5 text-2xs",
            // リングは絶対配置の擬似要素で描き、待機に入る / 抜ける瞬間に行の幅を動かさない
            queueStarted ? "queue-ring-start" : "",
          )}
        >
          <SourceIcon key={sourceIconSrc} src={sourceIconSrc} />
        </div>
      ) : (
        <AgentIcon icon={agentIcon} variant="bubble" singleColumn={singleColumn} />
      )}
      {/* flex-1 は assistant だけ。user に付けるとバブル背景が列幅まで広がる */}
      <div
        className={cn(
          "min-w-0",
          isUser ? "" : "flex-1",
          singleColumn ? (isUser ? "max-w-[88%]" : "max-w-full") : MESSAGE_MEASURE_CLASS,
        )}
      >
        <div
          className={cn(
            "flex flex-wrap items-center gap-2 text-2xs font-medium text-ink-faint",
            singleColumn ? "mb-0.5" : "mb-1",
            isUser ? "justify-end" : "",
          )}
        >
          {source === undefined ? (
            <span>{isUser ? "あなた" : agentName || "アシスタント"}</span>
          ) : (
            <>
              <span title={messageSourceName(source)} className="max-w-40 truncate">
                {messageSourceName(source)}
              </span>
              <span
                title="リレー経由で届いた投稿です"
                className="rounded-sm border border-line px-1 text-3xs font-normal text-ink-muted"
              >
                リレー
              </span>
            </>
          )}
          {!isUser && bubble.model !== undefined ? (
            <span
              // 完全な識別子は tooltip にだけ出す (表示は現在のカタログの名前。引けなければ provider/id)
              title={bubble.model ?? undefined}
              className={cn(
                "inline-block max-w-56 truncate rounded-sm border px-1 text-3xs font-normal",
                bubble.model === null ? "border-warn/40 text-warn" : "border-line text-ink-muted",
              )}
            >
              {bubble.model === null ? "モデル不明" : (modelLabel ?? bubble.model)}
            </span>
          ) : null}
          {isUser && queueStarted ? (
            <span
              // 一瞬で消える演出なので、読み上げは直上ブロックの件数へ委ねる (二重に読ませない)
              aria-live="off"
              title="待機キューから実行を開始しました"
              className="rounded-sm border border-focus/40 px-1 text-3xs font-normal text-focus"
            >
              実行中
            </span>
          ) : null}
          {isUser && bubble.unsent ? (
            <span
              title="実行されなかった送信です（停止・取り消し・サーバーの再起動で中断）。本文を確認して再送するか、破棄してください"
              className="rounded-sm border border-warn/40 px-1 text-3xs font-normal text-warn"
            >
              未送信
            </span>
          ) : null}
          {contextTag ? (
            <span
              title={contextTagTitle(bubble.context)}
              className="rounded-sm border border-line px-1 text-3xs font-normal text-ink-muted"
            >
              {contextTag}
            </span>
          ) : null}
        </div>
        {!isUser ? <SkillLoadList badges={skillBadges} singleColumn={singleColumn} /> : null}
        {!isUser && toolCards.length > 0 ? (
          <ToolHistoryView
            cards={toolCards}
            hasResponse={hasVisibleBody}
            live={live}
            copiedId={copiedId}
            copyFailure={copyFailure}
            failureAll={copyFailure(`tools_${bubble.id}`)}
            copiedAll={copiedAll}
            onCopyAll={onCopyAll}
            singleColumn={singleColumn}
            onCopyTool={onCopyTool}
          />
        ) : null}
        {approvalCards.length === 0 ? null : (
          <div className={hasVisibleBody ? "mb-2.5" : undefined}>{renderQuestionCards(approvalCards)}</div>
        )}
        {/* 本文より上に置く (役割の分担は docs/image-generation.md#チャットのバッジ) */}
        {!isUser ? <GenerationBadgeList cards={toolCards} singleColumn={singleColumn} /> : null}
        {hasVisibleBody ? (
          isUser ? (
            <>
              <AttachedFiles files={files} rootCwd={rootCwd} singleColumn={singleColumn} />
              {skillBlocks.map((block, index) => (
                <SkillInvocation
                  key={`${block.name}-${index}`}
                  block={block}
                  rootCwd={rootCwd}
                  singleColumn={singleColumn}
                />
              ))}
              {bodyText ? (
                // user は打った文字がそのまま見えることを優先し、Markdown として解釈しない
                <div
                  ref={bodyRef}
                  className="rounded-2xl rounded-tr-md bg-hover px-4 py-2.5 text-sm leading-relaxed text-ink-strong"
                >
                  <UserMessageBody text={bodyText} />
                </div>
              ) : null}
            </>
          ) : (
            <div ref={bodyRef}>
              <MarkdownCaptionProvider captions={captions}>
                <StreamingMarkdown text={bubble.text} streaming={streaming} />
              </MarkdownCaptionProvider>
            </div>
          )
        ) : null}
        {/* 本文の直後に置く (位置は docs/image-generation.md#ツールとプレビュー) */}
        {!isUser && rawUrl !== undefined && previews !== undefined ? (
          <GenerationPreviewList
            previews={previews}
            rootCwd={rootCwd}
            cwd={cwd}
            rawUrl={rawUrl}
            singleColumn={singleColumn}
          />
        ) : null}
        {renderQuestionCards(questionCardsAfterBody)}
        {isUser && bubble.unsent ? (
          <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
            <span className="text-2xs text-warn">送信が中断されました</span>
            {onResend ? (
              <button type="button" onClick={onResend} className="btn-quiet min-h-7 px-2.5 text-2xs">
                再送
              </button>
            ) : null}
            {onDiscard ? (
              <button type="button" onClick={onDiscard} className="btn-quiet min-h-7 px-2.5 text-2xs">
                破棄
              </button>
            ) : null}
          </div>
        ) : null}
        {hasVisibleBody || bubble.at !== undefined || metaLine ? (
          <div
            className={cn(
              // メタ情報が長い / 狭いときは時刻行の下へ折り返す (数字の途中で折らない)
              "mt-1 flex flex-wrap items-center gap-x-2 gap-y-1",
              isUser ? "justify-end" : "",
            )}
          >
            {isUser ? editButton : null}
            {isUser ? copyButton : null}
            {bubble.at !== undefined ? (
              <time
                dateTime={new Date(bubble.at).toISOString()}
                title={messageFullTimeLabel(bubble.at)}
                className="shrink-0 font-sans text-2xs whitespace-nowrap text-ink-ghost tabular-nums"
              >
                {messageTimeLabel(bubble.at)}
              </time>
            ) : null}
            {metaLine ? (
              <span
                title={metaTitle}
                className="shrink-0 font-sans text-2xs whitespace-nowrap text-ink-faint tabular-nums"
              >
                {metaLine}
              </span>
            ) : null}
            {turnEnd ? (
              // 会話のスクロール領域は aria-live="polite" なので、状態行の「完了」と同じ結末の二重読み上げを止める
              <span
                aria-live="off"
                lang="en"
                title="ターン全体の所要時間（ツール実行を含む。キュー待ちと回答待ちは含まない）"
                className={cn(
                  "shrink-0 font-sans text-2xs whitespace-nowrap tabular-nums",
                  TURN_END_TONE[turnEnd.outcome],
                )}
              >
                {turnEndText(turnEnd)}
              </span>
            ) : null}
            {isUser ? null : copyButton}
          </div>
        ) : null}
      </div>
    </article>
  );
}

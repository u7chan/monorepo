// チャット表示の型。reducer (chatReducer) と純関数 (lib/chatHistory) の双方から使うため独立させる。
import type {
  AskUserAnswer,
  AskUserQuestion,
  AssistantAgent,
  CompactionInfo,
  HistoryContextState,
  HistoryPage,
  MessageMetrics,
  MessageSource,
  GithubCommentCard,
  GithubPullRequestCard,
  GithubReviewCard,
  GithubIssueCard,
  PublishApproval,
  RunOutcome,
  SkillLoad,
  Usage,
} from "../types";
import type { TurnEnd } from "./turnEnd";

export type ToolPhase = "running" | "done" | "failed";

export type ToolCard = {
  id: string;
  name: string;
  args: string;
  phase: ToolPhase;
  output: string;
  /** BFF 計測の実行開始 / 終了 (epoch ms)。両方が揃ったカードだけが実行時間を出せる */
  startedAt?: number;
  endedAt?: number;
  /** スキル読み込みのときだけ載る (履歴 / ライブのどちらから来ても同じ DTO) */
  skill?: SkillLoad;
  /** ask_user の質問。あるカードはツール履歴ではなく専用カードで描画する */
  questions?: AskUserQuestion[];
  /** ask_user の回答。未回答は undefined、停止・中止の結果は空配列 (回答なしで終了) */
  answers?: AskUserAnswer[];
  /** 公開の承認カードの中身。`questions` と一緒に、BFF が内容を計算し終えた時点で載る */
  publish?: PublishApproval;
  /** PR 作成の承認カードの中身。載る時点は `publish` と同じ */
  pullRequest?: GithubPullRequestCard;
  githubComment?: GithubCommentCard;
  githubReview?: GithubReviewCard;
  githubIssue?: GithubIssueCard;
};

export type Bubble = {
  id: number;
  /**
   * payload.messages から組んだ初期表示のバブル。履歴 API のページが適用されたら、未対応分は
   * 全量復元の組み直しで置き換える対象になる (ライブのバブルとは区別する)
   */
  legacy?: true;
  /** 履歴 item の安定 ID (SDK entry id)。ライブ (ストリーミング / ローカルエコー) は持たない */
  entryId?: string;
  /** サーバーが割り当てた assistant 応答ID。同じ応答の delta / ツール / 履歴を対応付ける */
  assistantId?: string;
  /**
   * 履歴 item のコンテキスト状態 (summarized / excluded / reset は薄暗く、別のタグで区別する)。
   * ライブのバブルは持たない (undefined = 通常表示)。
   */
  context?: HistoryContextState;
  role: "user" | "assistant";
  text: string;
  agent?: AssistantAgent;
  /**
   * assistant を生成したモデル (`provider/id`)。null はモデル情報なし (旧履歴 / 未報告)、
   * undefined は未確定 (ライブの assistant_end 前)
   */
  model?: string | null;
  tools: ToolCard[];
  /** このバブルに出す導出行 (繰り上げ分を含む。カードと重複する分は表示側で落とす) */
  skillLoads: SkillLoad[];
  /**
   * 送信時点で既知だった最新の履歴 item id。run id が分からない旧経路で、run_start の吸収判定を
   * 「これより後に現れた同一文面の entry」に限定するために使う
   */
  since?: string;
  /**
   * 受付ごとの送信ID (POST 応答の sendId)。ローカルエコー / 待機 / 履歴 item / pendingSends を
   * 本文一致に依らず対応付ける。送信IDの記録が無い保存済みの履歴では載らない
   */
  sendId?: string;
  /**
   * この送信を注入した run の id (POST 応答の runId、または run_start / 再送の応答)。
   * 同じ run に複数の送信が属するため、送信の識別には使わない
   */
  runId?: string;
  /** リレー経由の投稿だけが持つ。画面からの送信は省略する */
  source?: MessageSource;
  /**
   * run が終わったターンの所要時間と結末。履歴 item の `turnEnd` と、`run_end` を写した user
   * バブルの `runDurationMs` / `runOutcome` が源で、ターン終端の行と文言の唯一の根拠。
   */
  turnEnd?: TurnEnd;
  runDurationMs?: number;
  runOutcome?: RunOutcome;
  /**
   * 202 で受理されたがサーバー再起動で user entry として保存されなかった送信。通常の user バブルと
   * 見分け、再送 / 破棄を出す。pendingEchoIds には残さない (履歴の item へ黙って吸収させない)
   */
  unsent?: boolean;
  /**
   * 202 で受理済みでまだ entry になっていない送信 (キュー待ち / 実行中)。表示は通常の user バブルで、
   * 履歴ページの吸収を待つ。本文の縮退で別の item へ吸収させず、履歴の位置に関わらず末尾へ置く
   */
  accepted?: boolean;
  /**
   * その受理をサーバーが確認済み (payload の queued / running か run_start)。楽観的に受理済みへ
   * 切り替えた再送と区別し、応答が届かない失敗で実行済みの送信を未送信へ戻さないために使う
   */
  confirmed?: boolean;
  /**
   * 待機キューに積まれている送信。transcript には出さず、コンポーザー直上のブロックが担う。
   * run_start / queue_cleared / run_end / payload で解除する。
   */
  queued?: boolean;
  /**
   * 待機の段階。`steering` は SDK が配送用に取り出して注入待ち (「反映中」、取消・再送・破棄は不可)。
   * `queued` は BFF 待機中か SDK の実キューに残る (取消できる)
   */
  queuedState?: "queued" | "steering";
  /**
   * サーバーが配った待機の順位 (1 始まり)。表示直前に保持分を並べ直すための根拠で、表示する番号は
   * `lib/queueWait` が付ける。順位が不明 (キューに無い送信) は載らない
   */
  queuePosition?: number;
  /**
   * 応答が終わって確定したライブバブル (assistant_end / run_end。履歴ページがまだ拾っていない分)。
   * resync で捨てずに残し、履歴ページが届いたら entryId 付きのバブルと置き換える
   */
  settled?: boolean;
  /**
   * 本文 item になっていないライブの「ツールだけの host」。本文 item が現れるまでカードを 1 枚に
   * 溜め、届けば同じバブルが本文 item になる (来なければツールだけの item として確定する)。
   */
  host?: true;
  at?: number;
  usage?: Usage;
  metrics?: MessageMetrics;
};

/** 本文 item になっていないライブのツールだけの host か (`host` の立て外しは chatReducer が担う) */
export function isToolHostBubble(bubble: Bubble): boolean {
  return bubble.host === true;
}

/** 圧縮イベントの区切り。index は bubbles の何番目の手前に置くか */
export type CompactionMarker = {
  /** compaction entry id (item id) */
  id: string;
  index: number;
  /** この区切りに出す要約。履歴では 1 件、旧 payload では最新区切りの全件。リセットの区切りは空 */
  compactions: CompactionInfo[];
  /** 文脈のリセットの境界 (`at` は epoch ms。時刻を読めなければ無い)。これより前の履歴はモデルへ渡らない */
  reset?: { at?: number };
};

/** 全履歴ページの取得状態。supported=false は履歴 API が使えない (404) ときの表示 */
export type ChatHistoryState = {
  supported: boolean;
  /** 履歴 API の 404 (未知ルート / セッション消滅)。初期表示を payload.messages の全量で組み直す */
  unsupported: boolean;
  hasMore: boolean;
  nextCursor: string | null;
  loading: boolean;
  /** 現行ブランチ全体の表示メッセージ数 / うち summarized の数 (境界の更新に使う) */
  messageCount: number;
  summarizedMessageCount: number;
  activeContextStartId: string | null;
  /**
   * 最後に受けた payload / 最新ページの、最新の文脈のリセットの境界 id。リセット前に要求した古いページ
   * (別の値を持つ) を適用させない照合に使う。リセットが無い会話は未設定
   */
  contextResetId?: string;
  /** 最新ページが保持分と繋がらず、欠落区間を取るために使う before カーソル */
  gapCursor: string | null;
  /** 欠落区間の取得後に適用する保留中の最新ページ */
  pendingPage: HistoryPage | null;
};

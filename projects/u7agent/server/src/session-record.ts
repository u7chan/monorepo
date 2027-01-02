/**
 * セッション 1 件分の状態の形。生成・破棄・競合制御は SessionStore が持ち、
 * projection はこの型を読み取り専用の入力として受け取る。
 */
import type {
  NetworkApproval,
  AgentPayloadInfo,
  AskUserAnswer,
  AskUserQuestion,
  AssistantAgent,
  CompactionReason,
  EventEntry,
  MessageMetrics,
  ModelRef,
  MessageSource,
  RunErrorCode,
  RunOutcome,
  RunRetryState,
  RunStatus,
  ThinkingLevel,
  ToolCall,
  ToolTiming,
} from "./schema";
import type { PiSessionLike } from "./pi-runtime";
import type { EntrySendIds, SessionMeta, SessionFileWriter, PromptSnapshot, UnsentSend } from "./session-store";
import type { TitleAttempt, TitleOrigin } from "./session-title";

export interface RunState {
  id: string;
  /** この実行を開始した送信のID。所要時間・結末はこの送信にだけ写す */
  initialSendId: string;
  initialSource?: MessageSource;
  /** 開始送信の user 注入を観測したか。観測するまで steering は SDK へ渡さない */
  initialInjected?: boolean;
  prompt: string;
  status: RunStatus;
  startedAt: number;
  endedAt?: number;
  error?: string;
  /**
   * 最終失敗の分類コード。status === "error" のときだけ立てる (停止と例外が同時でも停止を正とし、
   * 停止直後の再実行カードを出さない)。成功・停止では載せない
   */
  errorCode?: RunErrorCode;
  /** 進行中の自動再試行 (成功・最終失敗・停止で消える)。累計は totalRetryCount に残す */
  retry?: RunRetryState;
  /** ラン中の auto_retry_start 通知の累計 (再試行のスケジュール回数。待機中の中止も含む) */
  totalRetryCount: number;
  /** BFF の stop で abort したか。待機中は aborted の assistant が残らないため、停止判定に使う */
  stopRequested?: boolean;
  /**
   * live 専用の thinking 末尾の保留配信を取り消す。resync / 再購読の直前に呼び、payload に載らない
   * 古い tail を配らない (保存しないので run の寿命で足りる)
   */
  cancelThinking?: () => void;
}

/** compaction entry id に紐づく、entry へは保存されない表示用の値 */
export interface CompactionMeta {
  reason?: CompactionReason;
  estimatedTokensAfter?: number;
  /** BFF 計測の圧縮時間。失敗・中止では記録しない (区切りごと出さない) */
  durationMs?: number;
}

export interface SessionSubscriber {
  send: (entry: EventEntry) => void;
  close?: () => void;
}

/**
 * BFF 配送の追加入力 (一括ドレイン設定時は待機を受付順でまとめて `steer()` へ渡す)。
 * runId は注入時に確定し、未注入で終端したら外して次の実行へ割り当て直す。
 */
export interface QueuedSend {
  /** 受付ごとに振る送信ID。同じ本文でも別IDとし、再送では変えない */
  sendId: string;
  source?: MessageSource;
  text: string;
  at: number;
  /** 実行へ割り当て済みなら実行ID (未注入・手動圧縮待ちは undefined) */
  runId?: string;
  /** BFF の受付チェーン (`steer()` の直列化) に載せた。実キューに入ったかは `steered` で分ける */
  handedOff?: boolean;
  /**
   * SDK が `steer()` を受け付けて実キューへ入れた。実キューから取り出されたかは保存せず、
   * 実キューに残る件数との差で導出する (この印だけで取消の成否を決めない)
   */
  steered?: boolean;
}

/**
 * ask_user の待機 1 件。settle 済みも map に残し (tools と同じ寿命)、同じ toolCallId への
 * 2 回目の回答を「回答済み」= 409 にする。掃除は次の run の startRun が行う。
 */
/** 回答待ちの種別。承認の種別 (`ask_user` 以外) の回答だけが `approval` を持てる */
export type PendingQuestionKind =
  | "ask_user"
  | "network_access"
  | "publish_content"
  | "github_pull_request"
  | "github_comment"
  | "github_review"
  | "github_issue";

/** GitHub へ書き込む承認。PIN を受ける専用の API だけで答えられる */
export function isGithubApproval(kind: PendingQuestionKind): boolean {
  return (
    kind === "github_pull_request" || kind === "github_comment" || kind === "github_review" || kind === "github_issue"
  );
}

export interface PendingQuestion {
  questions: AskUserQuestion[];
  /** 公開元 (正規化済み) か、PR の宛先のリポジトリ。拒否の記録のキーにする */
  publishSource?: string;
  /** GitHub の承認の対象と期限。`diff` は PR だけが持ち、画面が開いたときにだけ渡す */
  github?: { publicationId: string; diff?: string | undefined; expiresAt: number };
  /**
   * この待機が期待する回答の種別。承認だけが `approval` を受け付け、`ask_user` 側に
   * `approval` が来たら 400 にする (モデルのラベルや受信した answer から種別を推定しない)。
   */
  kind: PendingQuestionKind;
  /** 質問を開いた時刻。一覧の回答待ち経過時間の起点にする */
  createdAt: number;
  resolve: (answers: AskUserAnswer[]) => void;
  reject: (error: Error) => void;
  settled: boolean;
  /** abort listener の解除。settle の直前に呼び、回答済みの等待を後からの abort で消さない */
  detach?: () => void;
}

export interface SessionRecord {
  id: string;
  session: PiSessionLike;
  agentId: string;
  /** セッションの作業ディレクトリ (root 相対)。所属スペースのスクラッチ
   * (root "" は永続化なしの既定スペースだけ)。SDK へも同じ値を cwd として渡す */
  workdir: string;
  /** 会話ストアの絶対パス。空文字は永続化なし */
  storeDir: string;
  /** 作成時のエージェント / スキルプロンプト (定義変更を遡及させない) */
  promptSnapshot: PromptSnapshot;
  /** 会話ストアのメタデータ。永続化なしでも作成時の値を持つ */
  meta: SessionMeta;
  /** このロード世代の識別子。SSE の id は `<generation>:<seq>` */
  generation: string;
  /** JSONL の追記ライター。永続化なしは undefined */
  writer?: SessionFileWriter;
  /** meta / JSONL の書込みを直列化する末尾 (失敗しても reject しない) */
  persistTail: Promise<void>;
  /** 直近の保存失敗 (meta / JSONL 共通)。成功で消える */
  persistError?: string;
  /** 同じエラーを毎回ログに出さないための記録 */
  persistErrorLogged?: string;
  /** 作成時点のスナップショット (定義の編集・削除の影響を受けない) */
  agent: AgentPayloadInfo;
  title: string;
  /**
   * タイトルの由来。手動改名を AI 要約で上書きしないための保護で、旧 meta は既存タイトルを
   * 手動として扱う (titleOriginOf)。
   */
  titleOrigin: TitleOrigin;
  /** AI 要約の判定と試行 (1 会話 1 回。再起動をまたいでも再試行しない) */
  titleAttempt?: TitleAttempt;
  /** タイトルの元にした依頼本文 (AI 要約へ渡す。保存はしない) */
  titleRequest?: string;
  /** 進行中の AI 要約。取消と、古い結果を適用しない判定に使う */
  titleTask?: { runId: string; generation: number; model: string | undefined; abort: AbortController };
  createdAt: number;
  lastUsedAt: number;
  seq: number;
  events: EventEntry[];
  subscribers: Set<SessionSubscriber>;
  queue: QueuedSend[];
  run: RunState | null;
  tools: Map<string, ToolCall>;
  /**
   * toolCallId -> BFF 計測の実行時間。`tools` は run と同じ寿命 (次の run で作り直す) だが、
   * 履歴の投影は前の run のカードも写すため、セッションの寿命で溜める
   */
  toolTimings: Map<string, ToolTiming>;
  /** ask_user の待機 (toolCallId 引き)。run と同じ寿命で、次の run の開始時に初期化する */
  questions: Map<string, PendingQuestion>;
  /** SDK のメッセージオブジェクト -> BFF 計測の応答時間 (履歴へ写すときに同じ参照で引く) */
  messageMetrics: WeakMap<object, MessageMetrics>;
  /**
   * 応答ID -> アプリ DB に保存した実測 (このロード世代の開始時に `session_id` で一括で読む)。
   * `messageMetrics` と違い参照ではなく ID で引くため、再起動後のメッセージでも当たる
   */
  savedMetrics: Map<string, MessageMetrics>;
  /**
   * SDK の user メッセージ -> それを送信した送信IDと実行ID。履歴 item に写し、クライアントが
   * 自分の送信エコーを他クライアントの同一文面 entry と取り違えないようにする
   */
  userMessageSends: WeakMap<object, EntrySendIds>;
  /**
   * SDK の assistant メッセージ -> 実行内で一意な応答ID。live の delta / ツールと、保存する
   * JSONL entry / 履歴 item を同じ ID で対応付ける
   */
  assistantMessageIds: WeakMap<object, string>;
  assistantMessageAgents: WeakMap<object, AssistantAgent>;
  /**
   * 保存済み user entry の id -> 送信IDと実行ID。実行時の `userMessageSends` は再起動で消えるため、
   * JSONL へ書いた entry の対応を復元して履歴に使う。旧保存データは 1送信=1実行として補完する
   */
  entrySends: Map<string, EntrySendIds>;
  /**
   * 実行を開始した送信のID (run id -> sendId)。所要時間・結末を開始送信だけに写すために使う。
   * `runOutcomes` と同じくアプリ DB から復元する
   */
  runInitialSends: Map<string, string>;
  /**
   * 現在の実行で user への注入を観測したがまだ JSONL へ保存されていない送信ID。待機一覧では
   * `running` として扱い、保存が確定したら消す
   */
  injectedSends: Set<string>;
  /** stop の処理中。新規送信を 409 にし、回収後の自動配送を止める */
  stopping: boolean;
  /** 進行中の SDK steering 受付 (取消・停止と直列化する) の末尾。`steer()` の完了順を受付順に保つ */
  steerTask?: Promise<void>;
  /** 進行中の取消の直列化の末尾。並行取消で `clearQueue()` が他の対象まで消さないようにする */
  cancelTask?: Promise<void>;
  /** 進行中の取消の件数。0 に戻るまで配送と次の実行を進めない */
  cancelling: number;
  /**
   * 202 受理済みで未 entry 化の送信 (古い→新しい)。再起動で消えても同一文面履歴へ吸収させず「未送信」で見せる
   * (待機・配送・保存済みの判定はすべて `sendId` キー)。
   */
  unsentSends: UnsentSend[];
  /**
   * 送信対応記録がディスクと食い違っている (受理 / entry の確定で変わったが書けていない)。
   * persist / flush のたびに書込みを再試行し、成功するまで残す
   */
  sendsDirty: boolean;
  /** 直近の送信対応記録の保存失敗。成功で消える (health の dirty にも数える) */
  sendsError?: string;
  /** compaction entry id -> entry に保存されない表示用の値 (compaction_end 受信時に控える) */
  compactionMeta: Map<string, CompactionMeta>;
  /**
   * run id -> ラン全体の所要時間と終端の結末 (finish() で控える)。履歴の user item とライブのパブルへ
   * 写す値の正で、アプリ DB の `run_metrics` から復元する
   */
  runOutcomes: Map<string, { durationMs: number; outcome: RunOutcome }>;
  /** 設定変更中フラグ。非同期 setModel の間、送信と二重変更を 409 で拒否する */
  changingSettings: boolean;
  /** エージェント交代中フラグ。先行の交代が終わる前に来た交代と送信を 409 で拒否する */
  changingAgent: boolean;
  /**
   * 交代の世代。`/skill:` の展開など、record を読んでから時間差で実行する経路が、
   * 途中で交代した送信を受理しないための照合に使う
   */
  agentGeneration: number;
  /**
   * 履歴クリアの確定待ち。true の間は旧世代のタイトル要約を適用・保存せず、persist も行わない
   * (確定前の失敗では戻す。立てる / 戻すのは `history-clear` の手順)。
   */
  clearingHistory: boolean;
  /**
   * 文脈のリセットの確定待ち。true の間は、送信・圧縮・設定変更など、境界の保存が終わる前に会話を進める
   * 操作を 409 にする (保存に失敗したときに境界を取り除くため、その間に履歴を進めさせない)。
   */
  resettingContext: boolean;
  /** 送信の送り直しの確定待ち。true の間は別の送信や停止を 409 にする */
  rewinding: boolean;
  /**
   * 手動 compaction の実行中フラグ。SDK の isCompacting と違い、SDK 実行中と保存待ちの
   * 両方で true (排他の正はここで、busy 判定もこの値で行う)
   */
  compacting: boolean;
  /** 手動 compaction の開始時刻 (epoch ms)。payload / SSE の経過時間の起点 */
  compactionStartedAt?: number;
  /** 実行中 compaction の完了 promise。保存・終端配信と排他の解放までを覆う */
  compactionTask?: Promise<unknown>;
  /** 完了を Discord へ送るか。正は meta.notify (live な record はここを更新して永続化する) */
  notify: boolean;
  /** 会話の通信モード。正は meta.networkApproval (欠落 = 確認) */
  networkApproval: NetworkApproval;
  /**
   * 「GitHub 連携」がオンの間だけ持つ。オフを挟んだら別の値になり、前の承認を使えない。
   * 正は meta.githubPublish
   */
  githubGrant?: object;
  /** サイドバーに固定するか。meta の欠落は false として復元する */
  pinned: boolean;
}

export interface CreateSessionOptions {
  spaceId?: string;
  agentId?: string;
  model?: ModelRef;
  thinkingLevel?: ThinkingLevel;
  /** 新規チャットで選んだ通知トグル (未指定は false) */
  notify?: boolean;
  /** 新規チャットで選んだ通信モード (未指定はエージェント定義 → 確認) */
  networkApproval?: NetworkApproval;
  /** 新規チャットで選んだ「GitHub 連携」(未指定はオフ) */
  githubPublish?: boolean;
}

/** 一覧用の軽量な記述子。SDK セッションを開かずに meta から作る */
export interface SessionDescriptor {
  meta: SessionMeta;
}

export interface UpdateSessionSettingsInput {
  model?: ModelRef;
  thinkingLevel?: ThinkingLevel;
}

export interface PostMessageResultInternal {
  queued: boolean;
  queueDepth: number;
  /** 受付ごとの送信ID。再送では同じ値を返す */
  sendId: string;
  /** 実行へ割り当て済みなら実行ID (待機しただけの送信では省略する) */
  runId?: string;
  /**
   * 引き継ぎの「消費済み」印の保存。この送信が印を立てたか、同じ印の保存が進行中のときに入り、
   * ルートは 202 を返す前に待つ (未保存のまま受理を返すと、再起動でチップが戻る)。
   */
  handoffSaving?: Promise<string | undefined>;
}

/**
 * テスト共通の pi ランタイム / セッションスタブ。実 API は呼ばず、createAgentSession() のイベントフロー
 * (subscribe / prompt / abort / agent_settled) を模倣し、thinkingLevel の能力判定と補正は SDK 公開ヘルパーをそのまま使う。
 */
import type { GithubPullRequestHost } from "../src/github-pull-request-tool";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Api, AuthInteraction, LoginOptions, Model as PiAiModel } from "@earendil-works/pi-ai";
import type { PiBff } from "../src/agent";
import { MODEL_UNSET_MESSAGE, type ModelCatalogRefreshAttempt, type ModelSelection } from "../src/model-state";
import type { AskUserHost } from "../src/ask-user-tool";
import type { PlanHost } from "../src/plan-tool";
import type { NetworkAccessHost } from "../src/request-network-access-tool";
import type { PublishStaticContentHost } from "../src/publish-static-content-tool";
import type { CustomProviderRuntimeConfig } from "../src/custom-providers";
import type { ContentGenerationConfig, ImageGenerationInput, ImageGenerationResult } from "../src/images";
import type { InvestigateHost } from "../src/investigate-tool";
import type { ServeToolHost } from "../src/serve-tool";
import type { SpeechFormatStore, SpeechGenerationInput, SpeechGenerationResult } from "../src/speech";
import type { BgmGenerationInput } from "../src/bgm";
import { toolCatalog } from "../src/tool-catalog";
import type { WebSearchRuntimeConfig } from "../src/web-search-tool";
import type { GitIdentitySource, SessionEnvSource } from "../src/agent";
import { createMutableSecretMasker } from "../src/redact";
import type {
  AgentDef,
  AskUserAnswer,
  AskUserQuestion,
  ContextUsage,
  ModelOption,
  ModelRef,
  RuntimeModelsResponse,
  ThinkingLevel,
  ToolCatalogEntry,
  Usage,
} from "../src/schema";
import type { PiSessionEvent, PiSessionLike, PiSessionEventListener } from "../src/sessions";

export interface StubModelInput {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
  thinkingLevelMap?: Record<string, string | null>;
}

/** SDK の Model として振る舞うのに必要な最小フィールドを埋める */
export function stubModel(input: StubModelInput): PiAiModel<Api> {
  return {
    api: "openai-completions",
    baseUrl: "https://stub.invalid",
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8_192,
    ...input,
  } as PiAiModel<Api>;
}

export const STUB_MODEL = stubModel({
  provider: "stub",
  id: "stub-model",
  name: "Stub Model",
  reasoning: true,
});

/** 非推論モデル (getSupportedThinkingLevels は ["off"] を返す) */
export const STUB_PLAIN_MODEL = stubModel({
  provider: "stub",
  id: "stub-plain",
  name: "Stub Plain",
  reasoning: false,
});

/** xhigh だけ対応している推論モデル (段階の穴の検証用) */
export const STUB_HOLE_MODEL = stubModel({
  provider: "stub",
  id: "stub-hole",
  name: "Stub Hole",
  reasoning: true,
  thinkingLevelMap: { minimal: null, xhigh: "reasoning_effort_xhigh" },
});

export function modelOptionOf(model: PiAiModel<Api>): ModelOption {
  return {
    provider: model.provider,
    id: model.id,
    name: model.name,
    supportsThinking: getSupportedThinkingLevels(model).some((level) => level !== "off"),
    thinkingLevels: getSupportedThinkingLevels(model) as ThinkingLevel[],
  };
}

/**
 * 試行 / ツールの canned 音声。有料 API を呼ばずに、実際に鳴る短い 440Hz の 16-bit LE pcm を作る
 * （BFF が RIFF ヘッダを付けて wav として返す）。
 */
export function stubSpeechAudio(options: { sampleRate?: number; ms?: number; frequency?: number } = {}): ArrayBuffer {
  const sampleRate = options.sampleRate ?? 8_000;
  const samples = Math.round((sampleRate * (options.ms ?? 400)) / 1000);
  const frequency = options.frequency ?? 440;
  const bytes = new ArrayBuffer(samples * 2);
  const view = new DataView(bytes);
  for (let index = 0; index < samples; index += 1) {
    view.setInt16(index * 2, Math.round(Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 8_000), true);
  }
  return bytes;
}

/** 試行ジョブの既定の成功応答（1x1 の png）。バイト列は使わないので最小の base64 で足りる */
export const STUB_IMAGE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+k6VJAAAAAElFTkSuQmCC";

/** assistant メッセージに載せる既定の usage (provider が報告する値を模する) */
export const STUB_USAGE: Usage = {
  input: 1234,
  output: 56,
  cacheRead: 789,
  cacheWrite: 12,
  reasoning: 21,
  totalTokens: 2091,
  cost: { input: 0.001, output: 0.002, cacheRead: 0.0003, cacheWrite: 0.0001, total: 0.0034 },
};

/** getContextUsage() の既定値 (分母はモデルの contextWindow に合わせる) */
export const STUB_CONTEXT_USAGE: ContextUsage = {
  tokens: 43_008,
  contextWindow: 128_000,
  percent: 33.6,
};

export interface StubSessionOptions {
  reply?: string;
  /** false で steering 非対応の SDK を再現する (追加入力は BFF が保持したままになる) */
  steering?: boolean;
  /**
   * SDK の steering モード。既定は u7agent の設定と同じ `"all"` (実キューをまとめてドレインする)。
   * `"one-at-a-time"` は先頭 1 件だけを返す旧挙動の再現
   */
  steeringMode?: "all" | "one-at-a-time";
  /** true で steer() が実キューからすぐ取り出す (注入前で取り出された窓を再現する) */
  steerTaken?: boolean;
  /** steer() の受付を遅らせる (停止・取消との直列化の検証用) */
  steerDelayMs?: number;
  /** 最初の N 回だけ steer() を失敗させる (受付失敗した 1 件だけが未送信に残る経路の検証用) */
  steerFailures?: number;
  /** false で応答後の steering 注入を行わない (終端時の回収を検証する) */
  drainSteering?: boolean;
  /** assistant を最終エラーで終わらせる (エラー終端の競合を検証する) */
  assistantFailure?: string;
  /** steering で注入された追加入力への応答本文 (省略時は反映を伝える固定文) */
  steeringReply?: (text: string, index: number) => string;
  chunkDelayMs?: number;
  /** 先頭 N 文字だけ delta で流し、残りは message_end の本文にだけ載せる (最終本文の補完検証用) */
  streamPrefixChars?: number;
  /** setModel を遅延させる (設定変更中の競合テスト用) */
  setModelDelayMs?: number;
  model?: PiAiModel<Api>;
  thinkingLevel?: string;
  /** 最初の N 回だけ setModel を失敗させる (ガード解除の検証用) */
  setModelFailures?: number;
  /** assistant へ載せる usage。null で usage 非対応プロバイダ (キー省略) を再現する */
  usage?: Usage | null;
  /** getContextUsage() の戻り値。null で SDK 非対応 (undefined を返す) を再現する */
  contextUsage?: ContextUsage | null;
  /** compaction 直後の再現: SDK が履歴へ入れるまで getContextUsage() が返す値 */
  contextUsageBeforeHistory?: ContextUsage;
  /** 最初の delta の前に送る thinking_delta の本文 (TTFT の検証用) */
  thinkingDelta?: string;
  /** 長い thinking と無音を流す (実行中の thinking 末尾の GUI 受入用) */
  liveThinking?: StubLiveThinking | StubLiveThinking[];
  /** 本文を指定の chunk 列で流す (ストリーミング Markdown の GUI 受入用) */
  markdownStream?: StubMarkdownStream | StubMarkdownStream[];
  /** ask_user の質問カードで止まるターン (GUI 受入用) */
  askUserTurn?: StubAskUserTurn;
  /** ask_user の待機を BFF へ渡す口 (未指定ならすべて skip で即答する) */
  onAskUser?: (request: StubAskUserRequest) => Promise<AskUserAnswer[]>;
  /** 復元: BFF が読んだ entry。SDK の inMemory(cwd, id, entries) と同じく初期履歴として使う */
  entries?: unknown[];
  /** 復元: SDK セッションの id (BFF のセッション id) */
  sessionId?: string;
  /**
   * prompt ごとに 1 件消費する preflight compaction (null は圧縮しない)。
   * 実 SDK は送信メッセージを組み立てる前に compaction を走らせる。
   */
  preflightCompactions?: Array<StubCompactionOptions | null>;
  /** BFF からの手動 compaction (引数なしの compact()) に使う options */
  manualCompaction?: StubCompactionOptions;
  /**
   * BFF からの手動 compaction に使う options の列。呼び出しごとに先頭から 1 件消費し、尽きたら
   * `manualCompaction` へ戻る。成功と失敗を 1 つの fixture で順に見るために使う
   */
  manualCompactions?: StubCompactionOptions[];
  /**
   * 本文キーワードで起こす preflight (自動) compaction。option 未設定なら完全に no-op。
   * キーワードは既存のトリガー (`連続ツール` / `高速ツール` / investigate の依頼文) と衝突しない語にする
   */
  preflightCompaction?: StubKeywordCompaction;
  /**
   * investigate の呼び出しと進捗。実モデルの代わりに、prompt 中へ tool_execution_start →
   * tool_execution_update ×N → tool_execution_end を流し、状態行の配信経路だけを再現する
   */
  investigateProgress?: StubInvestigateProgress;
  /**
   * 連続ツール呼び出し受入用 (順次・並列を実 SDK 順で流し reply は最後)。
   * 配列時は prompt に最初に一致したものだけ流す。
   */
  toolBurst?: StubToolBurst | StubToolBurst[];
  /**
   * ツール 1 件につき本文を持たない応答を 1 通積むターン (ライブのツール履歴のターン集約の受入用)
   */
  bodylessToolRounds?: StubBodylessToolRounds | StubBodylessToolRounds[];
  /**
   * prompt が user message を履歴へ積む前に失敗する (認証エラー等)。BFF は user entry の無いまま
   * error で終端するため、受理済みの送信が未送信として残る経路を再現できる
   */
  promptFailureBeforeUser?: string;
  /**
   * `promptFailureBeforeUser` を失敗させる回数 (未指定は毎回)。1 で「1 回目だけ user message を
   * 積む前に失敗させ、同じ run id の再送は通常どおり走らせる」を再現できる
   */
  promptFailuresBeforeUser?: number;
  /**
   * ツール実行を繰り返す長時間の自律ラン (1 run で本文あり応答を複数積む) の再現。
   * 履歴ページの既定 (50 item) より長いターンを作る受入 / 検証用
   */
  longTurn?: StubLongTurn;
}

/**
 * 1 回の prompt で本文ありの assistant を rounds 件積む。実 SDK では 1 run がツール実行と応答を
 * 繰り返すため、履歴 item は user 1 件 + この件数になる。50 件超にすると最新ページから user item が落ちる
 */
export interface StubLongTurn {
  /** この語を本文に含む送信のときだけ流す (省略すると常に) */
  prompt?: string;
  /** 積む応答の件数 (既定 55)。`rounds + 1` が 1 ターンの item 数になる */
  rounds?: number;
  /** 各応答を流す間隔 (ms)。省略は `chunkDelayMs` */
  roundDelayMs?: number;
  /** 各応答の本文。省略は `ラウンド <n> 件目の応答です` */
  replyOf?: (round: number) => string;
}

/**
 * 実行中の thinking 末尾の受入用。本文に `prompt` を含む送信で、本文の前に thinking_delta を
 * 複数回流し、途中で無音を空ける (スロットルと末尾の差し替えを実タイマーで観測できる)。
 */
export interface StubLiveThinking {
  /** この語を本文に含む送信のときだけ流す */
  prompt: string;
  /** 1 要素が 1 回の thinking_delta。長い思考は要素を増やす */
  chunks: string[];
  /** chunk の間隔 (ms)。省略は chunkDelayMs */
  chunkDelayMs?: number;
  /** `afterIndex` 件目の chunk の後に空ける無音 (ms)。delta が途切れた状態を作る */
  silence?: { afterIndex: number; ms: number };
  /**
   * 本文の後に同じ assistant 応答の中で thinking をもう一度始める (commentary → reasoning の再現)。
   * 本文を半分ほど流し、2 つ目の thinking ブロックを挟んで残りの本文へ戻る
   */
  resumeAfterText?: boolean;
  /** `resumeAfterText` の 2 つ目のブロック。省略は `chunks` を使い回す */
  resumeChunks?: string[];
}

/** 送信本文に合う thinking の流れを選ぶ (完全一致 → 最長の部分一致。toolBurst と同じ規則) */
export function stubLiveThinkingOf(
  option: StubLiveThinking | StubLiveThinking[] | undefined,
  text: string,
): StubLiveThinking | undefined {
  const options = option === undefined ? [] : Array.isArray(option) ? option : [option];
  const matched = options.filter((entry) => text.includes(entry.prompt));
  const exact = matched.find((entry) => entry.prompt === text);
  if (exact) return exact;
  return matched.reduce<StubLiveThinking | undefined>(
    (longest, entry) => (longest === undefined || entry.prompt.length > longest.prompt.length ? entry : longest),
    undefined,
  );
}

/** ストリーミング Markdown の受入用。本文を指定の chunk 列と間隔で流す */
export interface StubMarkdownStream {
  /** この語を本文に含む送信のときだけ流す */
  prompt: string;
  /** 1 要素が 1 回の text_delta。連結した文字列が最終本文になる */
  chunks: string[];
  /** chunk の間隔 (ms)。省略は chunkDelayMs */
  chunkDelayMs?: number;
}

/** 送信本文に合う Markdown の流れを選ぶ (完全一致 → 最長の部分一致。liveThinking と同じ規則) */
export function stubMarkdownStreamOf(
  option: StubMarkdownStream | StubMarkdownStream[] | undefined,
  text: string,
): StubMarkdownStream | undefined {
  const options = option === undefined ? [] : Array.isArray(option) ? option : [option];
  const matched = options.filter((entry) => text.includes(entry.prompt));
  const exact = matched.find((entry) => entry.prompt === text);
  if (exact) return exact;
  return matched.reduce<StubMarkdownStream | undefined>(
    (longest, entry) => (longest === undefined || entry.prompt.length > longest.prompt.length ? entry : longest),
    undefined,
  );
}

/**
 * ask_user の質問カードで止まり、回答が届いたら本文を流すターン。待機は BFF の
 * `SessionStore.askQuestion` に登録するため、回答は通常の API (`POST .../questions/:id/answer`) で行う。
 */
export interface StubAskUserTurn {
  /** この語を本文に含む送信のときだけ流す */
  prompt: string;
  questions: AskUserQuestion[];
  /** 回答後に流す本文 (省略時は固定文) */
  reply?: string;
}

/** ask_user の待機を BFF へ渡す口。fixture が `SessionStore.askQuestion` を配線する */
export interface StubAskUserRequest {
  sessionId: string;
  toolCallId: string;
  questions: AskUserQuestion[];
  signal: AbortSignal;
}

/** 送信本文に合う ask_user のターンを選ぶ */
export function stubAskUserOf(option: StubAskUserTurn | undefined, text: string): StubAskUserTurn | undefined {
  return option !== undefined && text.includes(option.prompt) ? option : undefined;
}

/** investigate の進捗をこの送信で流すか (`trigger` があれば部分一致で絞る) */
export function stubInvestigateOf(
  option: StubInvestigateProgress | undefined,
  text: string,
): StubInvestigateProgress | undefined {
  if (option?.trigger !== undefined && !text.includes(option.trigger)) return undefined;
  return option;
}

/** fixture 補助の待ち。session の abortable sleep とは別に、停止まで待たない単純な待ちを使う */
const stubSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** thinking の delta 列を流す。`silence` は指定した index の後にまとめて空ける */
async function streamThinking(
  session: StubSession,
  chunks: readonly string[],
  options: { delayMs: number; silence?: { afterIndex: number; ms: number } },
): Promise<void> {
  for (const [index, chunk] of chunks.entries()) {
    await stubSleep(options.delayMs);
    if (session.abortRequested) return;
    session.emit({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: chunk } });
    if (options.silence?.afterIndex === index) await stubSleep(options.silence.ms);
  }
}

/** 本文の delta を流す (実 SDK と同じく text_start / text_end で挟む) */
async function streamText(
  session: StubSession,
  target: { text: string },
  text: string,
  delayMs: number,
): Promise<void> {
  if (!text) return;
  session.emit({ type: "message_update", assistantMessageEvent: { type: "text_start" } });
  await stubSleep(delayMs);
  if (session.abortRequested) return;
  target.text += text;
  session.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
  session.emit({ type: "message_update", assistantMessageEvent: { type: "text_end" } });
}

/** 履歴ページの既定 (50 item) を超える 1 ターンを作る既定値。user 1 件 + 応答 55 件 = 56 item */
const LONG_TURN_ROUNDS_DEFAULT = 55;

/** SDK の SessionEntry と同じ形の append-only ログ。getBranch() が返す */
export interface StubSessionEntry {
  type: "message" | "model_change" | "compaction" | "custom";
  id: string;
  parentId: string | null;
  timestamp: string;
  /** type === "message" のとき。session.messages と同じ参照を保つ */
  message?: {
    role: string;
    content: unknown;
    stopReason?: string;
    errorMessage?: string;
    timestamp?: number;
    usage?: unknown;
    provider?: string;
    model?: string;
    /** role "toolResult" のとき: 対応する toolCall の id と成否 */
    toolCallId?: string;
    toolName?: string;
    isError?: boolean;
    /** role "toolResult" のとき: ツール固有の結果 (ask_user の質問と回答など) */
    details?: unknown;
  };
  /** type === "compaction" */
  summary?: string;
  firstKeptEntryId?: string;
  tokensBefore?: number;
  usage?: unknown;
  fromHook?: boolean;
  /** type === "model_change" (実 SDK と同じく復元の手がかりになる) */
  provider?: string;
  modelId?: string;
  /** type === "thinking_level_change" */
  thinkingLevel?: string;
  /** type === "custom" (SDK は context に使わない) */
  customType?: string;
  data?: unknown;
}

/** 本文キーワードで起こす preflight (自動) compaction */
export interface StubKeywordCompaction {
  /** この語を本文に含む送信のときだけ、user message を積む前に流す */
  prompt: string;
  /** compact() へ渡す options。省略は既定 (reason は threshold = 自動) */
  compaction?: StubCompactionOptions;
}

/** investigate の進捗を模す。progress の各要素が 1 回の tool_execution_update になる */
export interface StubInvestigateProgress {
  /** モデルが渡す依頼文 (ツールカードの引数になる) */
  prompt?: string;
  /**
   * この語を本文に含む送信のときだけ流す (省略すると毎ターン流す)。fixture で他のシナリオを
   * 流すときに、先頭の investigate tool_start が phase を奪わないようにするために使う
   */
  trigger?: string;
  /** 子の進捗。runner と同じく「現在の活動」と「本文末尾」を 1 本の本文へ詰めて流す */
  progress?: string[];
  /** tool_execution_end の報告本文 */
  result?: string;
  toolCallId?: string;
}

/** 連続するツール呼び出し。at / endAt が同じ呼び出しは並列になる */
export interface StubToolBurst {
  /** この語を本文に含む送信のときだけ流す (省略すると常に) */
  prompt?: string;
  calls?: StubToolBurstCall[];
  /**
   * この送信だけの assistant 本文。省略するとセッションの `reply` を使う (生成物の Markdown 画像を
   * 本文に置く受入で使う。`calls` を空にすると本文だけを流せる)
   */
  reply?: string;
  /**
   * 最後のツールが終わった後に届く一瞬の行。start と end を同じ時刻で流すため、実行中として
   * 一度も出ない。状態行の高速更新 (one-shot) の受入に使う
   */
  trailingOneShot?: StubToolBurstTrailingRow;
}

/**
 * ツール 1 件ごとに本文なし assistant 応答を積む再現 (`toolBurst` は全件 1 通のため応答境界を跨がない)。
 * ライブのツール履歴が 1 ターンに 1 ヘッダーへまとまることの受入に使う。
 */
export interface StubBodylessToolRounds {
  /** この語を本文に含む送信のときだけ流す */
  prompt: string;
  /** 1 通ずつ流すツール (各応答は本文を持たない) */
  calls: StubToolBurstCall[];
  /** 最後に流す本文 (完了したツールの繰り上げ先になる本文 item) */
  reply: string;
  /** 1 件のツールにかける時間 (ms)。省略は chunkDelayMs */
  callDelayMs?: number;
}

export interface StubToolBurstTrailingRow {
  /** 最後のツールが終わってから流すまでの待ち (ms) */
  afterMs?: number;
  name?: string;
  args?: unknown;
  result?: string;
}

/**
 * 送信本文に合う burst を 1 つ選ぶ。完全一致 → 最長の部分一致 → prompt 省略の順に見る (配列順に依存させない。
 * 「音声モデル行なし」が「モデル行なし」に食われるのを避けるため)。
 */
export function stubToolBurstOf(
  option: StubToolBurst | StubToolBurst[] | undefined,
  text: string,
): StubToolBurst | undefined {
  const bursts = option === undefined ? [] : Array.isArray(option) ? option : [option];
  const matched: { burst: StubToolBurst; prompt: string }[] = [];
  for (const burst of bursts) {
    if (burst.prompt !== undefined && text.includes(burst.prompt)) matched.push({ burst, prompt: burst.prompt });
  }
  const exact = matched.find((entry) => entry.prompt === text);
  if (exact) return exact.burst;
  if (matched.length > 0) {
    return matched.reduce((longest, entry) => (entry.prompt.length > longest.prompt.length ? entry : longest)).burst;
  }
  return bursts.find((burst) => burst.prompt === undefined);
}

export interface StubToolBurstCall {
  name?: string;
  /** SDK が渡す引数。`toolArgsSummary` が command / path を拾い、それ以外は JSON になる */
  args?: unknown;
  /** tool_execution_start を出す時刻 (prompt 開始からの相対 ms) */
  at?: number;
  /** tool_execution_end を出す時刻。省略すると at と同じ (一瞬で終わるツール) */
  endAt?: number;
  /** investigate と同じ子の進捗 (start と end の間に等間隔で流す) */
  progress?: string[];
  /** tool_execution_end の報告本文 */
  result?: string;
  /** true で失敗したカードにする (結果本文のない throw の再現。バッジが出ないことの受入に使う) */
  isError?: boolean;
  /** 実物のツール定義を実行し、その details を結果に使う。throw は失敗した結果になる (`bodylessToolRounds` だけが読む) */
  execute?: (toolCallId: string, args: unknown, sessionId: string) => Promise<{ details?: unknown }>;
}

type StubToolBurstEvent = {
  at: number;
  id: string;
  kind: "start" | "update" | "end";
  call: StubToolBurstCall;
  text?: string;
};

const BURST_KIND_ORDER: Record<StubToolBurstEvent["kind"], number> = { start: 0, update: 1, end: 2 };

/** burst を時刻順のイベント列へ潰す。同じ時刻の start が並列になり、進捗は start と end の間へ均す */
function toolBurstTimeline(calls: StubToolBurstCall[], idPrefix: string): StubToolBurstEvent[] {
  const events: StubToolBurstEvent[] = [];
  calls.forEach((call, index) => {
    const id = `${idPrefix}${index + 1}`;
    const at = call.at ?? 0;
    const endAt = Math.max(at, call.endAt ?? at);
    const progress = call.progress ?? [];
    events.push({ at, id, kind: "start", call });
    progress.forEach((text, line) => {
      events.push({
        at: Math.round(at + ((endAt - at) * (line + 1)) / (progress.length + 1)),
        id,
        kind: "update",
        call,
        text,
      });
    });
    events.push({ at: endAt, id, kind: "end", call });
  });
  return events.sort((a, b) => a.at - b.at || BURST_KIND_ORDER[a.kind] - BURST_KIND_ORDER[b.kind]);
}

/** burst のツール名 (未指定は読み取り) */
function toolBurstName(call: StubToolBurstCall): string {
  return call.name ?? "read";
}

export interface StubCompactionOptions {
  reason?: "manual" | "threshold" | "overflow";
  /** 先頭から何件の表示メッセージを要約へ置き換えるか。未指定は最後の 2 件を残す */
  summarizeCount?: number;
  /** "none" / "aborted" / "error" で result が無い異常系を再現する */
  outcome?: "ok" | "none" | "aborted" | "error";
  /**
   * "too-small" で `Nothing to compact (session too small)`、"already" で `Already compacted`、
   * "unknown" で未知の例外を compaction_end の後に投げる (実 SDK と同じ順序)
   */
  failure?: "too-small" | "already" | "unknown";
  /** 要約生成の待ち (ms)。圧縮中の abort / delete / close の検証に使う */
  delayMs?: number;
  summary?: string;
  tokensBefore?: number;
  estimatedTokensAfter?: number;
  /** firstKeptEntryId が metadata entry (model 変更) を指す SDK の挙動を再現する */
  firstKeptIsMetadata?: boolean;
  usage?: Usage;
  fromHook?: boolean;
}

export interface StubSession extends PiSessionLike {
  emit(event: PiSessionEvent): void;
  /** entry へ積むのと同時に agent state (messages) へも入れる (SDK の append と同じ参照を保つ) */
  appendMessage(message: NonNullable<StubSessionEntry["message"]>): StubSessionEntry;
  abortRequested: boolean;
  disposed: boolean;
  /** SDK のモデル切替時の既定 thinking (setModel が上書きする値) */
  modelSwitchDefault: string;
  /** getBranch() が返す append-only の entry ログ */
  readonly entries: StubSessionEntry[];
  /** BFF からの手動呼び出しは customInstructions (string)、テストからの呼び出しは options */
  compact(customInstructions?: string): Promise<unknown>;
  compact(options?: StubCompactionOptions): Promise<void>;
  /** compaction 中に届いた abortCompaction / abort の回数 */
  compactionAborts: number;
  /** overflow 回復の再現: 失敗した assistant を agent state から外す (entry には残す) */
  dropLastAssistantFromState(): void;
}

/**
 * abort は進行中のチャンク遅延を中断し、prompt ループが巻き戻って agent_settled を自発的に発行する (実 SDK と同じ)。
 */
export function createStubSession(options: StubSessionOptions = {}): StubSession {
  const { reply = "スタブの返答です", chunkDelayMs = 0, setModelDelayMs = 0 } = options;
  const listeners = new Set<PiSessionEventListener>();
  // SDK の steering キュー。1 回の prompt の応答とツールが終わった時点で取り出して注入する。
  // "all" (既定) は全件まとめて取り出し、user を全件宣言してから assistant を 1 回だけストリームする
  const steeringMode = options.steeringMode ?? "all";
  const steeringQueue: string[] = [];
  const takenSteering: string[] = [];
  let steeringInjected = 0;
  // 実 SDK はリスナーへ message_end を配った後に SessionManager へ入れるため、その間だけ context が古い
  let historyUpdated = true;
  // 実 SDK の AssistantMessage と同じく、応答に生成元の provider / model を持たせる (応答メトリクスの保存先が使う)
  const assistantModel = () => ({
    provider: session.model?.provider ?? "stub",
    model: session.model?.id ?? "stub-model",
  });
  // 実 SDK の isCompacting / abortCompaction に対応する状態 (BFF の保存待ちは含まない)
  let compacting = false;
  // 呼び出し id は prompt ごとに変える。ライブ表示は同じ id を再び観測した行を「復元カード」とみなして
  // 畳む対象から外すため、同じ id を使い回すと 2 回目以降の行がホールドされない (fixture の再実行で必要)
  let promptSeq = 0;
  let compactionAbortRequested = false;
  const sleepers = new Set<() => void>();
  const sleep = (ms: number) =>
    new Promise<void>((resolveSleep) => {
      if (ms <= 0) {
        resolveSleep();
        return;
      }
      const wake = () => {
        clearTimeout(timer);
        sleepers.delete(wake);
        resolveSleep();
      };
      const timer = setTimeout(wake, ms);
      timer.unref?.();
      sleepers.add(wake);
    });

  // SessionManager と同じく append-only の entry ログを持ち、messages はそこから組み立てる。
  // compaction 後も圧縮前の entry を残す (実 SDK の getBranch() と同じ性質を再現する)。
  const entries: StubSessionEntry[] = [];
  let leafId: string | null = null;
  let entrySeq = 0;
  const appendEntry = (entry: Omit<StubSessionEntry, "id" | "parentId" | "timestamp">): StubSessionEntry => {
    entrySeq += 1;
    const created: StubSessionEntry = {
      ...entry,
      id: `entry-${entrySeq}`,
      parentId: leafId,
      timestamp: new Date().toISOString(),
    };
    entries.push(created);
    leafId = created.id;
    return created;
  };
  /** leaf から root までの現行ブランチ。custom entry が無い会話は従来どおり全 entry (親子を持たない復元データを守る) */
  const branchFrom = (fromId?: string | null): StubSessionEntry[] => {
    if (fromId === undefined && !entries.some((entry) => entry.type === "custom")) return [...entries];
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const path: StubSessionEntry[] = [];
    let current = byId.get(fromId ?? leafId ?? "");
    while (current) {
      path.unshift(current);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return path;
  };
  /** 最新の compaction だけを残す context 組み替え (buildContextEntries と同じ順序) */
  const contextEntries = (): StubSessionEntry[] => {
    const branch = branchFrom();
    let compactionIndex = -1;
    for (let index = 0; index < branch.length; index += 1) {
      if (branch[index].type === "compaction") compactionIndex = index;
    }
    if (compactionIndex < 0) return branch;
    const kept: StubSessionEntry[] = [];
    let keeping = false;
    for (let index = 0; index < compactionIndex; index += 1) {
      if (!keeping && branch[index].id === branch[compactionIndex].firstKeptEntryId) keeping = true;
      if (keeping) kept.push(branch[index]);
    }
    return [branch[compactionIndex], ...kept, ...branch.slice(compactionIndex + 1)];
  };
  const contextMessages = (): PiSessionLike["messages"] =>
    contextEntries().flatMap((entry) => {
      if (entry.type === "message" && entry.message) return [entry.message];
      // 実 SDK と同じく role compactionSummary のメッセージが context の先頭に入る (BFF は payload から落とす)
      if (entry.type === "compaction") {
        return [
          {
            role: "compactionSummary",
            content: entry.summary ?? "",
            timestamp: Date.parse(entry.timestamp),
          },
        ];
      }
      return [];
    });

  const session = {
    sessionId: `pi-${Math.random().toString(36).slice(2, 10)}`,
    model: options.model ?? STUB_MODEL,
    // 実 SDK と同じく、作成時にもモデル能力へ補正する
    thinkingLevel: clampThinkingLevel(
      options.model ?? STUB_MODEL,
      (options.thinkingLevel ?? "low") as Parameters<typeof clampThinkingLevel>[1],
    ) as string,
    messages: [] as PiSessionLike["messages"],
    isStreaming: false,
    /** 手動 / 自動 compaction の実行中 (実 SDK と同じく isIdle へも効く) */
    get isCompacting() {
      return compacting;
    },
    get isIdle() {
      return !session.isStreaming && !compacting;
    },
    sessionManager: {
      getBranch: (fromId?: string) => branchFrom(fromId),
      getEntries: () => [...entries],
      getLeafId: () => leafId,
      branch: (fromId: string) => {
        leafId = fromId;
      },
      resetLeaf: () => {
        leafId = null;
      },
      appendCustomEntry: (customType: string, data?: unknown) => appendEntry({ type: "custom", customType, data }).id,
      // 追記した境界を取り除く手順 (discardAppendedEntry) が触る、実 SDK の内部と同じ形
      get fileEntries(): StubSessionEntry[] {
        return entries;
      },
      get byId(): Map<string, StubSessionEntry> {
        return new Map(entries.map((entry) => [entry.id, entry]));
      },
      get leafId(): string | null {
        return leafId;
      },
      set leafId(value: string | null) {
        leafId = value;
      },
      appendModelChange: (provider: string, modelId: string) => {
        appendEntry({ type: "model_change", provider, modelId });
      },
    },
    get entries(): StubSessionEntry[] {
      return [...entries];
    },
    /** entry へ積むのと同時に agent state へも入れる (compaction では context の組み替えで置き換わる) */
    appendMessage(message: NonNullable<StubSessionEntry["message"]>): StubSessionEntry {
      const entry = appendEntry({ type: "message", message });
      session.messages.push(message);
      return entry;
    },
    /** 実 SDK の refreshContext と同じく、現行ブランチから messages を組み直す */
    refreshContext() {
      session.messages = contextMessages();
    },
    supportsThinking: () => Boolean(session.model?.reasoning),
    getAvailableThinkingLevels: () => getSupportedThinkingLevels(session.model),
    // SDK と同様に非対応値をモデル能力へ補正する
    setThinkingLevel(level: string) {
      session.thinkingLevel = clampThinkingLevel(session.model, level as ThinkingLevel);
    },
    getContextUsage() {
      if (options.contextUsage === null) return undefined;
      const usage = options.contextUsage ?? STUB_CONTEXT_USAGE;
      const contextWindow = session.model?.contextWindow ?? usage.contextWindow;
      if (!historyUpdated && options.contextUsageBeforeHistory) {
        return { ...options.contextUsageBeforeHistory, contextWindow };
      }
      // 分母は実効モデルに合わせる (モデル切替後も整合させる)
      return { ...usage, contextWindow };
    },
    async setModel(model: unknown) {
      if (setModelDelayMs > 0) await sleep(setModelDelayMs);
      if ((options.setModelFailures ?? 0) > 0) {
        options.setModelFailures = (options.setModelFailures ?? 0) - 1;
        throw new Error("No API key for stub/model");
      }
      session.model = model as PiAiModel<Api>;
      // SDK は切替時にセッション既定の thinking を入れる (store 側の再適用を検証できる)
      session.thinkingLevel = session.modelSwitchDefault;
      appendEntry({ type: "model_change", provider: session.model?.provider, modelId: session.model?.id });
    },
    disposed: false,
    abortRequested: false,
    modelSwitchDefault: "medium",
    subscribe(listener: PiSessionEventListener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // 実 SDK と同じ公開面: 実キューの中身 (未注入) を覗き、steering を積み、キューを捨てる。
    // "one-at-a-time" は先頭だけを返す (一括ドレインの前提が成り立たないことの再現)
    steeringMode,
    agent: {
      peekQueuedMessages: () => {
        const queued = steeringQueue.map((text) => ({ role: "user", content: text }));
        return steeringMode === "all" ? queued : queued.slice(0, 1);
      },
      hasQueuedMessages: () => steeringQueue.length > 0,
    },
    /** 取り出し済み (実キューに無い) 入力をテストから確認する */
    get takenSteering(): string[] {
      return [...takenSteering];
    },
    async steer(text: string) {
      if ((options.steerDelayMs ?? 0) > 0) await sleep(options.steerDelayMs ?? 0);
      if ((options.steerFailures ?? 0) > 0) {
        options.steerFailures = (options.steerFailures ?? 0) - 1;
        throw new Error("stub steer failed");
      }
      steeringQueue.push(text);
      if (options.steerTaken) takenSteering.push(steeringQueue.shift() as string);
      return "queued" as const;
    },
    clearQueue() {
      const steering = [...steeringQueue];
      steeringQueue.length = 0;
      return { steering, followUp: [] };
    },
    emit(event: PiSessionEvent) {
      for (const listener of listeners) listener(event);
    },
    async abort() {
      // 実 SDK の abort() は compaction も中止して idle を待つ。BFF の stop もこれを流用する
      session.abortCompaction();
      if (!session.isStreaming) return;
      session.abortRequested = true;
      for (const wake of sleepers) wake();
    },
    compactionAborts: 0,
    abortCompaction() {
      if (!compacting) return;
      compactionAbortRequested = true;
      session.compactionAborts += 1;
      // 要約生成の待ちを起こして、compact() の巻き戻しを進める
      for (const wake of sleepers) wake();
    },
    dispose() {
      session.disposed = true;
    },
    dropLastAssistantFromState() {
      for (let index = session.messages.length - 1; index >= 0; index -= 1) {
        if (session.messages[index].role === "assistant") {
          session.messages.splice(index, 1);
          return;
        }
      }
    },
    /**
     * BFF (手動圧縮) は customInstructions の string で、テストは StubCompactionOptions の object で呼ぶ。
     * 実 SDK と同じ順序 (compaction_start → 負荷 → entry append → compaction_end → 例外) を再現する。
     */
    async compact(instructionsOrOptions?: string | StubCompactionOptions) {
      const fromBff = instructionsOrOptions === undefined || typeof instructionsOrOptions === "string";
      const compaction: StubCompactionOptions = fromBff
        ? (options.manualCompactions?.shift() ?? options.manualCompaction ?? {})
        : instructionsOrOptions;
      // 手動 (BFF / 文字列) は manual、テストの object 指定は従来どおり threshold を既定にする
      const reason = compaction.reason ?? (fromBff ? "manual" : "threshold");
      const outcome = compaction.outcome ?? "ok";
      compacting = true;
      session.emit({ type: "compaction_start", reason });
      try {
        if ((compaction.delayMs ?? 0) > 0) await sleep(compaction.delayMs ?? 0);
        if (compactionAbortRequested) {
          session.emit({
            type: "compaction_end",
            reason,
            result: undefined,
            aborted: true,
            willRetry: false,
          });
          throw new Error("Compaction cancelled");
        }
        if (compaction.failure) {
          const message =
            compaction.failure === "too-small"
              ? "Nothing to compact (session too small)"
              : compaction.failure === "already"
                ? "Already compacted"
                : "stub compaction exploded";
          session.emit({
            type: "compaction_end",
            reason,
            result: undefined,
            aborted: false,
            willRetry: false,
            errorMessage: `Compaction failed: ${message}`,
          });
          throw new Error(message);
        }
        if (outcome !== "ok") {
          session.emit({
            type: "compaction_end",
            reason,
            result: undefined,
            aborted: outcome === "aborted",
            willRetry: false,
            ...(outcome === "error" ? { errorMessage: "Compaction failed: stub" } : {}),
          });
          return;
        }
        const displayable = contextEntries().filter(
          (entry) =>
            entry.type === "message" && (entry.message?.role === "user" || entry.message?.role === "assistant"),
        );
        const summarizeCount = compaction.summarizeCount ?? Math.max(0, displayable.length - 2);
        const firstKept = displayable[Math.min(summarizeCount, displayable.length - 1)];
        let firstKeptEntryId: string | undefined = firstKept?.id;
        if (firstKept && compaction.firstKeptIsMetadata) {
          // 実 SDK の cut point は model 変更などの metadata entry を指し得る。
          // 境界の位置だけを再現したいので、branch の親子関係を保ったまま手前へ差し込む。
          entrySeq += 1;
          const metadata: StubSessionEntry = {
            type: "model_change",
            id: `entry-${entrySeq}`,
            parentId: firstKept.parentId,
            timestamp: new Date().toISOString(),
          };
          const position = entries.indexOf(firstKept);
          firstKept.parentId = metadata.id;
          entries.splice(position, 0, metadata);
          leafId = entries[entries.length - 1].id;
          firstKeptEntryId = metadata.id;
        }
        const tokensBefore = compaction.tokensBefore ?? 68_000;
        const entry = appendEntry({
          type: "compaction",
          summary: compaction.summary ?? "これまでの会話の要約です",
          firstKeptEntryId,
          tokensBefore,
          usage: compaction.usage,
          fromHook: compaction.fromHook,
        });
        session.messages = contextMessages();
        session.emit({
          type: "compaction_end",
          reason,
          result: {
            summary: entry.summary,
            firstKeptEntryId: entry.firstKeptEntryId,
            tokensBefore,
            estimatedTokensAfter: compaction.estimatedTokensAfter ?? 5_000,
            usage: compaction.usage,
          },
          aborted: false,
          willRetry: false,
        });
      } finally {
        compacting = false;
        compactionAbortRequested = false;
      }
    },
    async prompt(text: string) {
      session.abortRequested = false;
      session.isStreaming = true;
      let failedBeforeUser = false;
      try {
        // 実 SDK は送信メッセージを組み立てる前に失敗し得る (認証エラー等)。user entry を積まない
        if (options.promptFailureBeforeUser && (options.promptFailuresBeforeUser ?? Number.POSITIVE_INFINITY) > 0) {
          if (options.promptFailuresBeforeUser !== undefined) options.promptFailuresBeforeUser -= 1;
          failedBeforeUser = true;
          throw new Error(options.promptFailureBeforeUser);
        }
        // 実 SDK は送信メッセージを組み立てる前に preflight の compaction を走らせる
        const preflight = options.preflightCompactions?.shift();
        if (preflight) await session.compact(preflight);
        // 本文キーワードで起こす自動 compaction (option 未設定なら完全に no-op)。実 SDK と同じく
        // user message を積む前なので、区切りはこの送信の手前に位置する
        const keywordCompaction = options.preflightCompaction;
        if (keywordCompaction && text.includes(keywordCompaction.prompt)) {
          await session.compact(keywordCompaction.compaction ?? {});
        }
        session.emit({ type: "agent_start" });
        // SDK と同じく、履歴に積む時点の時刻をメッセージへ持たせる (assistant は生成開始時刻)。
        // 実 SDK は prompt メッセージにも message_start / message_end を出し、message_end の時点で agent state へ入れる。
        const userMessage = { role: "user", content: text, timestamp: Date.now() };
        session.appendMessage(userMessage);
        session.emit({ type: "message_start", message: userMessage });
        session.emit({ type: "message_end", message: userMessage });
        const longTurn = options.longTurn;
        if (longTurn && (longTurn.prompt === undefined || text.includes(longTurn.prompt))) {
          const rounds = longTurn.rounds ?? LONG_TURN_ROUNDS_DEFAULT;
          for (let round = 0; round < rounds; round += 1) {
            session.emit({ type: "message_start", message: { role: "assistant" } });
            const assistantText = {
              type: "text",
              text: longTurn.replyOf?.(round) ?? `ラウンド ${round + 1} 件目の応答です`,
            };
            const assistant = {
              role: "assistant",
              ...assistantModel(),
              content: [assistantText],
              stopReason: "stop",
              timestamp: Date.now(),
              ...(options.usage === null ? {} : { usage: options.usage ?? STUB_USAGE }),
            };
            session.appendMessage(assistant);
            await sleep(longTurn.roundDelayMs ?? chunkDelayMs);
            if (session.abortRequested) {
              assistant.stopReason = "aborted";
            } else {
              session.emit({
                type: "message_update",
                assistantMessageEvent: { type: "text_delta", delta: assistantText.text },
              });
            }
            historyUpdated = false;
            try {
              session.emit({ type: "message_end", message: assistant });
            } finally {
              historyUpdated = true;
            }
            if (session.abortRequested) break;
          }
          return;
        }
        // ツール 1 件につき本文を持たない応答 1 通を積む (ライブのツール履歴のターン集約の受入用)
        const rounds = [options.bodylessToolRounds ?? []].flat().find((item) => text.includes(item.prompt));
        if (rounds) {
          promptSeq += 1;
          for (const [index, call] of rounds.calls.entries()) {
            const toolCallId = `call-rounds-${promptSeq}-${index + 1}`;
            const toolName = toolBurstName(call);
            const args = call.args ?? {};
            // 実 SDK と同じく、ツール呼び出しだけの応答を message_end まで流してから実行する
            session.emit({ type: "message_start", message: { role: "assistant" } });
            const assistant = {
              role: "assistant",
              ...assistantModel(),
              content: [{ type: "toolCall", id: toolCallId, name: toolName, arguments: args }],
              stopReason: "toolUse",
              timestamp: Date.now(),
              ...(options.usage === null ? {} : { usage: options.usage ?? STUB_USAGE }),
            };
            session.appendMessage(assistant);
            historyUpdated = false;
            try {
              session.emit({ type: "message_end", message: assistant });
            } finally {
              historyUpdated = true;
            }
            if (session.abortRequested) break;
            session.emit({ type: "tool_execution_start", toolCallId, toolName, args });
            await sleep(rounds.callDelayMs ?? chunkDelayMs);
            if (session.abortRequested) break;
            const executed = await call
              .execute?.(toolCallId, args, session.sessionId)
              .catch((error: Error) => ({ error: error.message }));
            const failed = executed !== undefined && "error" in executed;
            const isError = failed || (call.isError ?? false);
            const details = failed ? {} : executed?.details;
            const resultText = failed ? executed.error : (call.result ?? `${toolName} の結果`);
            session.emit({
              type: "tool_execution_end",
              toolCallId,
              toolName,
              isError,
              result: { content: [{ type: "text", text: resultText }], details },
            });
            session.appendMessage({
              role: "toolResult",
              content: [{ type: "text", text: resultText }],
              toolCallId,
              toolName,
              details,
              isError,
              timestamp: Date.now(),
            });
          }
          // 最後に本文を 1 通流す (完了したツールの繰り上げ先になる本文 item)
          if (!session.abortRequested) {
            session.emit({ type: "message_start", message: { role: "assistant" } });
            const body = { type: "text", text: rounds.reply };
            const assistant = {
              role: "assistant",
              ...assistantModel(),
              content: [body],
              stopReason: "stop",
              timestamp: Date.now(),
              ...(options.usage === null ? {} : { usage: options.usage ?? STUB_USAGE }),
            };
            session.appendMessage(assistant);
            await sleep(chunkDelayMs);
            session.emit({
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: rounds.reply },
            });
            historyUpdated = false;
            try {
              session.emit({ type: "message_end", message: assistant });
            } finally {
              historyUpdated = true;
            }
          }
          return;
        }
        // ask_user の質問カードで止まるターン (GUI 受入用)。待機は BFF の askQuestion に登録し、
        // 回答は通常の回答 API から届く (ブラウザー側の DOM は書き換えない)
        const askTurn = stubAskUserOf(options.askUserTurn, text);
        if (askTurn) {
          promptSeq += 1;
          const toolCallId = `call-ask-${promptSeq}`;
          const askArgs = { questions: askTurn.questions };
          // 実 SDK と同じく、ツール呼び出しだけの応答を message_end まで流してから実行する。
          // 質問の前に thinking を流すシナリオ (2 行領域を開いたまま question へ移る) も同じ応答で扱う
          session.emit({ type: "message_start", message: { role: "assistant" } });
          const askThinking = stubLiveThinkingOf(options.liveThinking, text);
          if (askThinking) {
            await streamThinking(session, askThinking.chunks, {
              delayMs: askThinking.chunkDelayMs ?? chunkDelayMs,
              silence: askThinking.silence,
            });
          }
          const asked = {
            role: "assistant",
            ...assistantModel(),
            content: [{ type: "toolCall", id: toolCallId, name: "ask_user", arguments: askArgs }],
            stopReason: "toolUse",
            timestamp: Date.now(),
            ...(options.usage === null ? {} : { usage: options.usage ?? STUB_USAGE }),
          };
          session.emit({ type: "message_end", message: asked });
          session.emit({ type: "tool_execution_start", toolCallId, toolName: "ask_user", args: askArgs });
          const controller = new AbortController();
          // 回答・停止・終了のどれでも run を止めない (停止時は BFF が待機を取り消して reject する)
          const answers = await (
            options.onAskUser === undefined
              ? Promise.resolve(askTurn.questions.map((_, index) => ({ index, skipped: true })))
              : options.onAskUser({
                  sessionId: session.sessionId,
                  toolCallId,
                  questions: askTurn.questions,
                  signal: controller.signal,
                })
          ).catch(() => []);
          const resultText = "回答を受け取りました";
          session.emit({
            type: "tool_execution_end",
            toolCallId,
            toolName: "ask_user",
            isError: false,
            result: {
              content: [{ type: "text", text: resultText }],
              details: { questions: askTurn.questions, answers },
            },
          });
          session.appendMessage({
            role: "toolResult",
            content: [{ type: "text", text: resultText }],
            toolCallId,
            isError: false,
            timestamp: Date.now(),
            details: { questions: askTurn.questions, answers },
          });
          if (!session.abortRequested) {
            session.emit({ type: "message_start", message: { role: "assistant" } });
            const textBlock = { type: "text", text: askTurn.reply ?? "回答を受け取りました。続けます。" };
            const finalized = {
              role: "assistant",
              ...assistantModel(),
              content: [textBlock],
              stopReason: "stop",
              timestamp: Date.now(),
              ...(options.usage === null ? {} : { usage: options.usage ?? STUB_USAGE }),
            };
            session.appendMessage(finalized);
            await sleep(chunkDelayMs);
            session.emit({
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: textBlock.text },
            });
            historyUpdated = false;
            try {
              session.emit({ type: "message_end", message: finalized });
            } finally {
              historyUpdated = true;
            }
          }
          return;
        }
        session.emit({ type: "message_start", message: { role: "assistant" } });
        // investigate の呼び出しを模す (状態行の配信経路を作る)。tool_end は本文の後で出す
        promptSeq += 1;
        const investigate = stubInvestigateOf(options.investigateProgress, text);
        const investigateToolCallId = investigate?.toolCallId ?? `call-investigate-${promptSeq}`;
        const burstIdPrefix = `call-burst-${promptSeq}-`;
        const investigateArgs = { prompt: investigate?.prompt ?? "スタブの調査依頼" };
        if (investigate) {
          session.emit({
            type: "tool_execution_start",
            toolCallId: investigateToolCallId,
            toolName: "investigate",
            args: investigateArgs,
          });
        }
        // 連続ツール呼び出しも同じく呼び出しだけ先に知らせ、end は本文の後で出す
        const burst = stubToolBurstOf(options.toolBurst, text);
        const markdownStream = stubMarkdownStreamOf(options.markdownStream, text);
        // 本文は burst ごとに差し替えられる (生成物の Markdown 画像を本文に置く受入で使う)
        const body = markdownStream?.chunks.join("") ?? burst?.reply ?? reply;
        const burstCalls = burst?.calls ?? [];
        const burstEvents = toolBurstTimeline(burstCalls, burstIdPrefix);
        const trailingRow = burst?.trailingOneShot;
        const trailingToolCallId = `${burstIdPrefix}tail`;
        const trailingToolName = trailingRow?.name ?? "bash";
        const trailingArgs = trailingRow?.args ?? {};
        // 実 SDK と同じく toolCall は assistant の本文へ入る (リロード後もカードが履歴から復元される)
        const assistantText = { type: "text", text: "" };
        const assistant = {
          role: "assistant",
          ...assistantModel(),
          content: [
            ...(investigate
              ? [{ type: "toolCall", id: investigateToolCallId, name: "investigate", arguments: investigateArgs }]
              : []),
            ...burstCalls.map((call, index) => ({
              type: "toolCall",
              id: `${burstIdPrefix}${index + 1}`,
              name: toolBurstName(call),
              arguments: call.args ?? {},
            })),
            ...(trailingRow
              ? [{ type: "toolCall", id: trailingToolCallId, name: trailingToolName, arguments: trailingArgs }]
              : []),
            assistantText,
          ],
          stopReason: "stop",
          timestamp: Date.now(),
          // usage 非対応プロバイダを再現するときはキー自体を作らない
          ...(options.usage === null ? {} : { usage: options.usage ?? STUB_USAGE }),
        };
        session.appendMessage(assistant);
        if (options.thinkingDelta) {
          await sleep(chunkDelayMs);
          if (!session.abortRequested) {
            // SDK は thinking を content へ積むが、BFF が見るのは delta の有無だけ
            session.emit({
              type: "message_update",
              assistantMessageEvent: { type: "thinking_delta", delta: options.thinkingDelta },
            });
          }
        }
        // 長い thinking と無音 (実行中の末尾の受入用)。本文より前に流し、phase の遷移は後続が作る
        const liveThinking = stubLiveThinkingOf(options.liveThinking, text);
        // resumeAfterText では本文をここで流し切る (後段の chunk ループと二重に流さない)
        let textStreamed = false;
        if (liveThinking) {
          const thinkingGap = liveThinking.chunkDelayMs ?? chunkDelayMs;
          await streamThinking(session, liveThinking.chunks, { delayMs: thinkingGap, silence: liveThinking.silence });
          if (liveThinking.resumeAfterText && !session.abortRequested) {
            // commentary → reasoning: 同じ assistant 応答の途中で本文 → thinking → 本文へ戻る
            const splitAt = Math.max(1, Math.ceil(body.length / 2));
            await streamText(session, assistantText, body.slice(0, splitAt), chunkDelayMs);
            session.emit({ type: "message_update", assistantMessageEvent: { type: "thinking_start" } });
            await streamThinking(session, liveThinking.resumeChunks ?? liveThinking.chunks, {
              delayMs: thinkingGap,
            });
            session.emit({ type: "message_update", assistantMessageEvent: { type: "thinking_end" } });
            await streamText(session, assistantText, body.slice(splitAt), chunkDelayMs);
            textStreamed = true;
          }
        }
        // 子の進捗 (tool_execution_update) を本文の前に流す。間隔は本文 delta と同じ chunkDelayMs に合わせる
        for (const text of investigate?.progress ?? []) {
          await sleep(chunkDelayMs);
          if (session.abortRequested) break;
          session.emit({
            type: "tool_execution_update",
            toolCallId: investigateToolCallId,
            toolName: "investigate",
            args: investigateArgs,
            partialResult: { content: [{ type: "text", text }] },
          });
        }
        const chunks = markdownStream?.chunks ?? [body.slice(0, 3), body.slice(3)].filter(Boolean);
        const textDelayMs = markdownStream?.chunkDelayMs ?? chunkDelayMs;
        // 連続ツール呼び出しを時刻どおりに流す (速い順次と並列を同じタイムラインで再現する)
        let burstAt = 0;
        for (const event of burstEvents) {
          await sleep(event.at - burstAt);
          burstAt = event.at;
          if (session.abortRequested) break;
          const toolCallId = event.id;
          const toolName = toolBurstName(event.call);
          const args = event.call.args ?? {};
          if (event.kind === "start") {
            session.emit({ type: "tool_execution_start", toolCallId, toolName, args });
            continue;
          }
          if (event.kind === "update") {
            session.emit({
              type: "tool_execution_update",
              toolCallId,
              toolName,
              args,
              partialResult: { content: [{ type: "text", text: event.text ?? "" }] },
            });
            continue;
          }
          const resultText = event.call.result ?? `${toolName} の結果`;
          const isError = event.call.isError ?? false;
          session.emit({
            type: "tool_execution_end",
            toolCallId,
            toolName,
            isError,
            result: { content: [{ type: "text", text: resultText }] },
          });
          // 実 SDK と同じく toolResult も履歴へ積む (履歴のカードはこのメッセージから投影される)
          session.appendMessage({
            role: "toolResult",
            content: [{ type: "text", text: resultText }],
            toolCallId,
            isError,
            timestamp: Date.now(),
          });
        }
        if (textStreamed) {
          // resumeAfterText で本文を流し終えている (同じ本文を二重に流さない)
        } else if (options.streamPrefixChars === undefined) {
          for (const chunk of chunks) {
            await sleep(textDelayMs);
            if (session.abortRequested) break;
            assistantText.text += chunk;
            session.emit({
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: chunk },
            });
          }
        } else {
          const prefix = body.slice(0, Math.max(0, options.streamPrefixChars));
          if (prefix) {
            await sleep(chunkDelayMs);
            if (!session.abortRequested) {
              assistantText.text = prefix;
              session.emit({
                type: "message_update",
                assistantMessageEvent: { type: "text_delta", delta: prefix },
              });
            }
          }
        }
        if (session.abortRequested) assistant.stopReason = "aborted";
        else if (options.assistantFailure !== undefined) {
          Object.assign(assistant, { stopReason: "error", errorMessage: options.assistantFailure });
        }
        if (investigate && !session.abortRequested) {
          const resultText = investigate.result ?? "スタブの調査結果";
          session.emit({
            type: "tool_execution_end",
            toolCallId: investigateToolCallId,
            toolName: "investigate",
            isError: false,
            result: {
              content: [{ type: "text", text: resultText }],
              details: { outcome: "completed", toolCalls: (investigate.progress ?? []).length },
            },
          });
          // 実 SDK と同じく toolResult も履歴へ積む (履歴のカードはこのメッセージから投影される)
          session.appendMessage({
            role: "toolResult",
            content: [{ type: "text", text: resultText }],
            toolCallId: investigateToolCallId,
            isError: false,
            timestamp: Date.now(),
          });
        }
        // 高速ツールの再現: 最後のツールが終わった後、start と end が同じ時刻の行を 1 本だけ流す
        // (実行中として一度も出ない one-shot を、状態行が取りこぼさないかの受入に使う)
        if (trailingRow && !session.abortRequested) {
          await sleep(trailingRow.afterMs ?? 100);
          const resultText = trailingRow.result ?? `${trailingToolName} の結果`;
          session.emit({
            type: "tool_execution_start",
            toolCallId: trailingToolCallId,
            toolName: trailingToolName,
            args: trailingArgs,
          });
          session.emit({
            type: "tool_execution_end",
            toolCallId: trailingToolCallId,
            toolName: trailingToolName,
            isError: false,
            result: { content: [{ type: "text", text: resultText }] },
          });
          // 実 SDK と同じく toolResult も履歴へ積む (履歴のカードはこのメッセージから投影される)
          session.appendMessage({
            role: "toolResult",
            content: [{ type: "text", text: resultText }],
            toolCallId: trailingToolCallId,
            isError: false,
            timestamp: Date.now(),
          });
        }
        // 実 SDK は message_end のメッセージへ最終本文を載せる (delta で流していない末尾を含む)
        if (options.streamPrefixChars !== undefined && !session.abortRequested) assistantText.text = body;
        // SDK は確定したメッセージを agent state へ入れてから (同じ参照で) message_end を出す
        historyUpdated = false;
        try {
          session.emit({ type: "message_end", message: assistant });
        } finally {
          // 実 SDK はリスナーへ配信した後、同じターンで SessionManager へ追加する
          historyUpdated = true;
        }
        // 応答とツールが終わった後、次のモデル呼び出しの前へ steering を渡す。"all" はキューを
        // まとめて取り出し、user を全件宣言してから assistant を 1 回だけストリームする
        while (options.drainSteering !== false && steeringQueue.length > 0 && !session.abortRequested) {
          const batch =
            steeringMode === "all" ? steeringQueue.splice(0, steeringQueue.length) : [steeringQueue.shift() as string];
          const startIndex = steeringInjected + 1;
          steeringInjected += batch.length;
          for (const text of batch) {
            const steeringUser = { role: "user", content: text, timestamp: Date.now() };
            session.emit({ type: "message_start", message: steeringUser });
            session.appendMessage(steeringUser);
            session.emit({ type: "message_end", message: steeringUser });
          }
          session.emit({ type: "message_start", message: { role: "assistant" } });
          const textBlock = {
            type: "text",
            text: options.steeringReply?.(batch[0], startIndex) ?? `追加入力 ${startIndex} を反映しました`,
          };
          const steeringAssistant = {
            role: "assistant",
            ...assistantModel(),
            content: [textBlock],
            stopReason: "stop",
            timestamp: Date.now(),
            ...(options.usage === null ? {} : { usage: options.usage ?? STUB_USAGE }),
          };
          session.appendMessage(steeringAssistant);
          session.emit({
            type: "message_update",
            assistantMessageEvent: { type: "text_delta", delta: textBlock.text },
          });
          historyUpdated = false;
          try {
            session.emit({ type: "message_end", message: steeringAssistant });
          } finally {
            historyUpdated = true;
          }
        }
      } finally {
        // user 積込前失敗 (認証エラー等) は agent 未開始のため settled を出さず reject で error 終端する
        // (回数制限抜けの試行は再送検証のため通常どおり settled を出す)
        if (!failedBeforeUser) session.emit({ type: "agent_settled" });
        session.isStreaming = false;
      }
    },
  };
  if (options.steering === false) delete (session as { steer?: unknown }).steer;
  if (options.sessionId) session.sessionId = options.sessionId;
  if (options.entries && options.entries.length > 0) {
    for (const entry of options.entries) entries.push(entry as StubSessionEntry);
    leafId = entries[entries.length - 1]?.id ?? null;
    // 巻き戻しで末尾の entry を外した会話は id に欠番があるため、件数ではなく最大の番号から続ける (id の重複で親子が循環しない)
    entrySeq = Math.max(
      entries.length,
      ...entries.map((entry) => Number(String(entry.id).replace(/^entry-/, "")) || 0),
    );
    session.messages = contextMessages();
  }
  return session;
}

export interface StubCreateInput {
  agent?: AgentDef;
  model?: ModelRef;
  thinkingLevel?: ThinkingLevel;
  /** rootCwd 相対の作業ディレクトリ (実ランタイムは絶対パスで受ける) */
  cwd?: string;
  sessionId?: string;
  entries?: unknown[];
  promptSnapshot?: { agent: string };
  /** 共通スキルの許可リスト。呼び出し側の検証用に記録するだけ */
  commonSkillNames?: string[];
  /** 組み込みスキルの許可リスト。呼び出し側の検証用に記録するだけ */
  builtinSkillNames?: string[];
  /** 組み込みスキルを自然文で発火させるか。呼び出し側の検証用に記録するだけ */
  allowNaturalInvocationBuiltin?: boolean;
  /** 共通スキル側の同じスイッチ */
  allowNaturalInvocationFile?: boolean;
  /** ツールの許可リスト。呼び出し側の検証用に記録するだけ */
  toolNames?: string[];
  /** 子モード (investigate の子セッション)。呼び出し側の検証用に記録するだけ */
  mode?: "chat" | "investigation";
  /** この会話の添付置き場 (root 相対)。呼び出し側の検証用に記録するだけ */
  uploadsDirRel?: string;
}

export interface StubPiOptions {
  reply?: string;
  /** false で steering 非対応の SDK を再現する (StubSessionOptions と同じ) */
  steering?: boolean;
  /** SDK の steering モード (StubSessionOptions と同じ。既定は "all") */
  steeringMode?: "all" | "one-at-a-time";
  /** StubSessionOptions と同じ (取り出し済み / 受付の遅延 / 受付失敗 / 注入しない / エラー終端) */
  steerTaken?: boolean;
  steerDelayMs?: number;
  steerFailures?: number;
  drainSteering?: boolean;
  assistantFailure?: string;
  chunkDelayMs?: number;
  /** StubSessionOptions と同じ (最終本文だけを message_end で返す) */
  streamPrefixChars?: number;
  setModelDelayMs?: number;
  /** assistant へ載せる usage。null で usage 非対応プロバイダ (キー省略) を再現する */
  usage?: Usage | null;
  /** getContextUsage() の戻り値。null で SDK 非対応 (undefined を返す) を再現する */
  contextUsage?: ContextUsage | null;
  /** compaction 直後の再現: SDK が履歴へ入れるまで getContextUsage() が返す値 */
  contextUsageBeforeHistory?: ContextUsage;
  /** 最初の delta の前に送る thinking_delta の本文 (TTFT の検証用) */
  thinkingDelta?: string;
  /** 長い thinking と無音を流す (実行中の thinking 末尾の GUI 受入用) */
  liveThinking?: StubLiveThinking | StubLiveThinking[];
  /** 本文を指定の chunk 列で流す (ストリーミング Markdown の GUI 受入用) */
  markdownStream?: StubMarkdownStream | StubMarkdownStream[];
  /** ask_user の質問カードで止まるターン (GUI 受入用) */
  askUserTurn?: StubAskUserTurn;
  /**
   * ask_user の待機を BFF へ渡す口。未指定なら「すべて skip」で即答し、他のテストを止めない。
   * fixture は `SessionStore.askQuestion` を配線して、通常の回答 API から回答できるようにする
   */
  onAskUser?: (request: StubAskUserRequest) => Promise<AskUserAnswer[]>;
  /** 最初の N 回だけ setModel を失敗させる (ガード解除の検証用) */
  setModelFailures?: number;
  /** prompt ごとに消費する preflight compaction (StubSessionOptions と同じ) */
  preflightCompactions?: Array<StubCompactionOptions | null>;
  /** BFF からの手動 compaction (引数なしの compact()) に使う options */
  manualCompaction?: StubCompactionOptions;
  /** 呼び出しごとに 1 件消費する手動 compaction の options (StubSessionOptions と同じ) */
  manualCompactions?: StubCompactionOptions[];
  /** 本文キーワードで起こす preflight (自動) compaction (StubSessionOptions と同じ) */
  preflightCompaction?: StubKeywordCompaction;
  /** investigate の状態行を fixture で見るための進捗 (StubSessionOptions と同じ) */
  investigateProgress?: StubInvestigateProgress;
  /** 連続するツール呼び出しの live 受入 (StubSessionOptions と同じ) */
  toolBurst?: StubToolBurst | StubToolBurst[];
  /** ツールごとに本文なしの応答を積むターン (StubSessionOptions と同じ) */
  bodylessToolRounds?: StubBodylessToolRounds | StubBodylessToolRounds[];
  /** prompt が user message を積む前に失敗する (StubSessionOptions と同じ) */
  promptFailureBeforeUser?: string;
  /** `promptFailureBeforeUser` を失敗させる回数 (StubSessionOptions と同じ) */
  promptFailuresBeforeUser?: number;
  /** ツール実行を繰り返す長時間の自律ラン (StubSessionOptions と同じ) */
  longTurn?: StubLongTurn;
  availableModels?: PiAiModel<Api>[];
  /** モデルカタログ (設定 → モデルのモデル一覧表示と診断が使う) */
  catalogModels?: PiAiModel<Api>[];
  /** null を渡すとアプリ既定モデル無し (認証済み候補はある) を再現する */
  selectedModel?: PiAiModel<Api> | null;
  defaultThinkingLevel?: ThinkingLevel;
  defaultModelError?: string;
  /** true で「アプリ既定モデルが未設定 (候補はある)」を再現する */
  defaultModelUnset?: boolean;
  availabilityError?: string;
  /** true で許可リストが候補を全部落とした状態 (ready: false の許可リスト起因エラー) を再現する */
  modelWhitelistExcludesAll?: boolean;
  /** GET /api/runtime/models が返すカタログを直接与える (未指定は undefined = 503) */
  modelCatalog?: RuntimeModelsResponse;
  /**
   * カタログ更新の SDK 面の模倣。throw すると例外経路、`aborted` / `failedProviders` で失敗分類を検証できる。
   * 取得に成功した見せかけは `setModelCatalog()` で新しい一覧へ差し替える。
   */
  onRefreshModelCatalog?: (options: {
    allowNetwork: boolean;
    force: boolean;
    signal: AbortSignal;
  }) => ModelCatalogRefreshAttempt | Promise<ModelCatalogRefreshAttempt>;
  createSessionRejects?: number;
  /** GET /api/agents が返すツールの一覧を固定する (未指定は stub の状態から組む) */
  toolCatalog?: ToolCatalogEntry[];
  /** 設定 → モデルの API が返すプロバイダー。省略時は stub 1 件 (キー登録可) */
  providers?: StubProvider[];
  /**
   * SDK の agent dir。設定 → モデルが auth.json を表示用に覗くときのパスになるので、
   * auth.json の内容で振る舞いを変えるテストはテンポラリディレクトリを渡す。
   */
  agentDir?: string;
  /** テストからツールする SDK 操作の模倣。throw すると CredentialCommit の分類を検証できる */
  onSetRuntimeApiKey?: (provider: string, apiKey: string, signal: AbortSignal | undefined) => Promise<void> | void;
  onRemoveRuntimeApiKey?: (provider: string, signal: AbortSignal | undefined) => Promise<void> | void;
  /** provider の登録 / 解除の模倣。throw すると所有境界と degraded の分類を検証できる */
  onRegisterProvider?: (provider: string) => void;
  onUnregisterProvider?: (provider: string) => void;
  /** 終了時の資格情報書込待ち。close() が完了を待つことを検証できる */
  onSettleCredentialWrites?: () => Promise<void> | void;
  /**
   * OAuth サインインの模倣。`interaction.notify` / `interaction.prompt` を呼べば、UI が見る状態遷移
   * (認可 URL・貼り付け待ち・中断) を再現できる。throw すると失敗系 (port 競合など) を検証できる。
   */
  onOAuthLogin?: (
    provider: string,
    interaction: AuthInteraction,
    options: { deviceId?: string; agentName?: string },
  ) => Promise<void> | void;
  onOAuthLogout?: (provider: string, signal: AbortSignal | undefined) => Promise<void> | void;
  /**
   * 音声生成器の模倣。省略時は canned 音声（pcm）を返す。成功 / 失敗 / 中断を差し替えられる
   * （中断は `input.signal` を待つ実装をテスト側で書く）。
   */
  onGenerateSpeech?: (input: SpeechGenerationInput) => SpeechGenerationResult | Promise<SpeechGenerationResult>;
  /**
   * 試行ジョブの画像生成器の模倣。省略時は成功（1x1 png）を返す。成功 / 失敗 / 中断を差し替えられる
   * （中断は `input.signal` を待つ実装をテスト側で書く）。
   */
  onGenerateImage?: (input: ImageGenerationInput) => ImageGenerationResult | Promise<ImageGenerationResult>;
  /**
   * BGM 生成器の模倣。省略時は最小の MP3（フレーム同期から始まる音声ではないバイト列）を返す。
   * 成功 / 失敗（例外）/ 中断を差し替えられる。
   */
  onGenerateBgm?: (input: BgmGenerationInput) => Uint8Array<ArrayBuffer> | Promise<Uint8Array<ArrayBuffer>>;
}

export interface StubProvider {
  provider: string;
  name?: string;
  canSetApiKey?: boolean;
  supportsOAuth?: boolean;
  /** provider の `oauth.loginLabel`。OAuth の表示名の模倣 */
  oauthLoginLabel?: string;
  /** SDK が資格情報を OAuth として見る (`isUsingOAuth` / `credentialKind` の模倣) */
  oauth?: boolean;
  /** configured の初期値。false (既定) は未認証 */
  configured?: boolean;
  authSource?: string;
}

/** 設定 → モデルの API 用。認証変更の呼び出しを記録し、provider ごとの configured を書き換える */
export interface StubModelRuntimeCall {
  operation: "setRuntimeApiKey" | "removeRuntimeApiKey" | "registerProvider" | "unregisterProvider";
  provider: string;
  apiKey?: string;
}

/** OAuth サインインの SDK 呼び出し。device id が login へ渡ったことを検証できるように記録する */
export interface StubOAuthCall {
  operation: "login" | "logout";
  provider: string;
  deviceId?: string;
  agentName?: string;
}

/** カタログ更新の SDK 呼び出し。実 SDK へ渡す契約 (allowNetwork / force) と呼び出し時の signal を記録する */
export interface StubCatalogRefreshCall {
  allowNetwork: boolean;
  force: boolean;
  aborted: boolean;
  /** 取得に渡された期限。状態再計算へ同じ期限が伝わっているかの検証に使う */
  signal: AbortSignal;
}

export interface StubModelRuntime {
  getProviders(): readonly {
    id: string;
    name: string;
    auth: { apiKey?: { login: unknown }; oauth?: { loginLabel?: string } };
  }[];
  getModels(): readonly PiAiModel<Api>[];
  getProviderAuthStatus(provider: string): { configured: boolean; source?: string } | undefined;
  isUsingOAuth(provider: string): boolean;
  setRuntimeApiKey(provider: string, apiKey: string, options?: { signal?: AbortSignal }): Promise<void>;
  removeRuntimeApiKey(provider: string, options?: { signal?: AbortSignal }): Promise<void>;
  registerProvider(provider: string, config: CustomProviderRuntimeConfig): void;
  unregisterProvider(provider: string): void;
  login(provider: string, type: string, interaction: AuthInteraction, options?: LoginOptions): Promise<unknown>;
  logout(provider: string, options?: { signal?: AbortSignal }): Promise<void>;
  /** 終了時に書き込み中の資格情報を待つ。スタブでは何も書かないので即座に返すのが既定 */
  settleCredentialWrites(): Promise<void>;
}

export function createStubModelRuntime(
  options: StubPiOptions = {},
  calls: StubModelRuntimeCall[] = [],
  oauthCalls: StubOAuthCall[] = [],
): StubModelRuntime {
  const configured = new Map<string, boolean>(
    (options.providers ?? []).map((provider) => [provider.provider, provider.configured ?? false]),
  );
  // runtime overlay は保存済み資格情報より優先される。実 SDK と同じく、overlay がある間は source / isUsingOAuth を
  // overlay へ切り替え、削除で宣言した状態へ戻す。
  const runtimeKeys = new Set<string>();
  // 実行中に登録されたカスタムプロバイダー。実 SDK と同じく、登録解除では runtime overlay を消さない
  const registeredProviders = new Map<string, string>();
  // サインインで OAuth になった provider。実 SDK の isUsingOAuth / provider 一覧と同じ向きに動かす
  const oauthProviders = new Set<string>(
    (options.providers ?? []).filter((provider) => provider.oauth === true).map((provider) => provider.provider),
  );
  return {
    getProviders: () => [
      ...(options.providers ?? []).map((provider) => ({
        id: provider.provider,
        name: provider.name ?? provider.provider,
        auth: {
          apiKey: provider.canSetApiKey === false ? undefined : { login: () => {} },
          oauth: provider.supportsOAuth ? { loginLabel: provider.oauthLoginLabel } : undefined,
        },
      })),
      ...[...registeredProviders].map(([provider, name]) => ({
        id: provider,
        name,
        auth: { apiKey: { login: () => {} }, oauth: undefined },
      })),
    ],
    getModels: () => options.catalogModels ?? [],
    getProviderAuthStatus: (provider) => {
      const entry = (options.providers ?? []).find((candidate) => candidate.provider === provider);
      if (runtimeKeys.has(provider)) return { configured: true, source: "runtime" };
      if (!entry) return { configured: false };
      return configured.get(provider)
        ? { configured: true, source: entry.authSource ?? "environment" }
        : { configured: false };
    },
    isUsingOAuth: (provider) => !runtimeKeys.has(provider) && oauthProviders.has(provider),
    setRuntimeApiKey: async (provider, apiKey, callOptions) => {
      calls.push({ operation: "setRuntimeApiKey", provider, apiKey });
      await options.onSetRuntimeApiKey?.(provider, apiKey, callOptions?.signal);
      runtimeKeys.add(provider);
    },
    removeRuntimeApiKey: async (provider, callOptions) => {
      calls.push({ operation: "removeRuntimeApiKey", provider });
      await options.onRemoveRuntimeApiKey?.(provider, callOptions?.signal);
      runtimeKeys.delete(provider);
    },
    registerProvider: (provider, config) => {
      calls.push({ operation: "registerProvider", provider });
      options.onRegisterProvider?.(provider);
      registeredProviders.set(provider, config.name);
    },
    unregisterProvider: (provider) => {
      calls.push({ operation: "unregisterProvider", provider });
      options.onUnregisterProvider?.(provider);
      registeredProviders.delete(provider);
    },
    // OAuth ログインの SDK 面。呼び出し時の device id を記録し、振る舞いはテストが差し込む
    login: async (provider, type, interaction, loginOptions) => {
      const deviceId = loginOptions?.getDeviceId?.();
      oauthCalls.push({ operation: "login", provider, deviceId, agentName: loginOptions?.agentName });
      await options.onOAuthLogin?.(provider, interaction, { deviceId, agentName: loginOptions?.agentName });
      // 実 SDK と同じく、成功したら configured を立てて OAuth として見せる
      configured.set(provider, true);
      oauthProviders.add(provider);
      return { type: "oauth" };
    },
    logout: async (provider, callOptions) => {
      oauthCalls.push({ operation: "logout", provider });
      await options.onOAuthLogout?.(provider, callOptions?.signal);
      // 実 SDK の logout は保存済み資格情報だけでなく、同じ provider の runtime API キー overlay も消す
      runtimeKeys.delete(provider);
      configured.set(provider, false);
      oauthProviders.delete(provider);
    },
    settleCredentialWrites: async () => {
      await options.onSettleCredentialWrites?.();
    },
  };
}

export function createStubPi(options: StubPiOptions = {}) {
  const available = options.availableModels ?? [STUB_MODEL, STUB_PLAIN_MODEL];
  const selectedModel = options.selectedModel === undefined ? available[0] : (options.selectedModel ?? undefined);
  const sessions: StubSession[] = [];
  const createInputs: StubCreateInput[] = [];
  // 設定 → モデル用の記録。bootstrap がメソッドを剥ぎ取っても動くよう、配列はクロージャで持つ
  const modelRuntimeCalls: StubModelRuntimeCall[] = [];
  const oauthCalls: StubOAuthCall[] = [];
  const catalogRefreshCalls: StubCatalogRefreshCall[] = [];
  // refresh 成功でカタログが差し替わる様子を再現できるよう、GET が読む値を可変にする
  const catalogHolder: { value: RuntimeModelsResponse | undefined } = { value: options.modelCatalog };
  const retainedSecrets: string[] = [];
  const secretMasker = createMutableSecretMasker([]);
  // setter が refresh より先に呼ばれることを順序で確かめられるよう、同じログへ積む
  const modelStateEvents: string[] = [];
  // 取得と再計算が同じ期限を共有すること (signal が同一オブジェクトか) を検証できるようにする
  const modelStateRefreshSignals: (AbortSignal | undefined)[] = [];
  const modelSelections: ModelSelection[] = [];
  const contentGenerationConfigs: ContentGenerationConfig[] = [];
  // 生成器へ渡った入力を記録する（課金前の検証で止めた呼び出しが無いことも見る）
  const speechCalls: SpeechGenerationInput[] = [];
  // 試行ジョブの生成器へ渡った入力を記録する（課金前の検証で止めた呼び出しが無いことも見る）
  const imageCalls: ImageGenerationInput[] = [];
  const bgmCalls: BgmGenerationInput[] = [];
  const webSearchConfigs: WebSearchRuntimeConfig[] = [];
  // 音声の形式メモの保存先 (bootstrap がアプリ DB を写して注入する)
  const speechFormatStores: SpeechFormatStore[] = [];
  // serve ツールの実体 (bootstrap が注入する)。ツールの配線はここに記録して検証する
  const serveHosts: ServeToolHost[] = [];
  // ask_user ツールの実体 (bootstrap が注入する)。待機の所有は実物と同じく store 側にある
  const askUserHosts: AskUserHost[] = [];
  const planHosts: PlanHost[] = [];
  // egress ポリシーの実体 (bootstrap が注入する)。承認の記録は実物と同じく store 側にある
  const networkAccessHosts: NetworkAccessHost[] = [];
  // publish_static_content ツールの実体 (bootstrap が注入する)
  const publishHosts: PublishStaticContentHost[] = [];
  // github_pull_request ツールの実体 (中継があるときだけ bootstrap が注入する)
  const githubHosts: GithubPullRequestHost[] = [];
  // investigate ツールの実体 (bootstrap が注入する)。子は record に載らないので、記録するだけ
  const investigateHosts: InvestigateHost[] = [];
  // 環境変数 (作業環境 → 環境変数) の解決源。bootstrap が注入する
  const sessionEnvs: SessionEnvSource[] = [];
  const gitIdentitySources: GitIdentitySource[] = [];
  let refreshCount = 0;
  // 実物と同じく、保存された既定 Effort があればそれを使う (未設定は起動時の値へ戻る)
  const initialThinkingLevel: ThinkingLevel = options.defaultThinkingLevel ?? "medium";
  let defaultThinkingLevel: ThinkingLevel = initialThinkingLevel;
  return {
    cwd: "/tmp/project",
    agentDir: options.agentDir ?? "/tmp/u7agent-stub-agent",
    selectedModel,
    availableModels: available,
    modelOptions: available.map(modelOptionOf),
    get defaultThinkingLevel() {
      return defaultThinkingLevel;
    },
    defaultModelError: options.defaultModelError,
    defaultModelUnset: options.defaultModelUnset ?? false,
    availabilityError: options.availabilityError,
    modelWhitelistExcludesAll: options.modelWhitelistExcludesAll ?? false,
    get modelCatalog() {
      return catalogHolder.value;
    },
    setModelCatalog: (next: RuntimeModelsResponse | undefined) => {
      catalogHolder.value = next;
    },
    tools: ["read"],
    // 実物と同じく、取得時点のアプリ側の実効を写した一覧を返す。
    // テストが固定したいときは options.toolCatalog で差し替える
    toolCatalog: () =>
      options.toolCatalog ??
      toolCatalog({
        sandboxTools: ["read"],
        imageGeneration: contentGenerationConfigs.at(-1)?.imageAvailability() ?? { enabled: false, reason: "no_key" },
        contentGeneration: contentGenerationConfigs.at(-1)?.enabled === true,
        contentGenerationConfigured: contentGenerationConfigs.at(-1)?.configured === true,
        webSearch: webSearchConfigs.at(-1)?.readEnabled() ?? true,
        serve: serveHosts.length > 0,
        askUser: askUserHosts.length > 0,
        updatePlan: planHosts.length > 0,
        requestNetworkAccess: networkAccessHosts.length > 0,
        publishStaticContent: publishHosts.at(-1)?.configured === true,
        githubPullRequest: githubHosts.at(-1)?.configured() === true,
        investigate: investigateHosts.length > 0,
      }),
    sessions,
    createInputs,
    // 設定 → モデル (bff-runtime の createProviderKeyRuntime) が触る SDK 面の模倣
    modelRuntime: createStubModelRuntime(options, modelRuntimeCalls, oauthCalls),
    modelRuntimeCalls,
    oauthCalls,
    // 実物と同じく、retainSecret で保護対象が増える可変マスカーを返す
    secretMasker,
    retainedSecrets,
    modelSelections,
    modelStateEvents,
    // 画像生成の注入面（bootstrap が AppDb.open 後に写す）。記録だけしてセッション作成には使わない
    contentGenerationConfigs,
    get contentGenerationEnabled() {
      return contentGenerationConfigs.at(-1)?.enabled === true;
    },
    setContentGeneration: (config: ContentGenerationConfig) => {
      contentGenerationConfigs.push(config);
    },
    speechCalls,
    imageCalls,
    bgmCalls,
    generateBgm: async (input: BgmGenerationInput) => {
      bgmCalls.push(input);
      if (options.onGenerateBgm) return options.onGenerateBgm(input);
      // 保存側は先頭のフレーム同期だけを見る（ブラウザーで鳴る音声ではない）
      return new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00]);
    },
    generateImage: async (input: ImageGenerationInput) => {
      imageCalls.push(input);
      if (options.onGenerateImage) return options.onGenerateImage(input);
      return { ok: true, image: { mimeType: "image/png", data: STUB_IMAGE_BASE64 } };
    },
    generateSpeech: async (input: SpeechGenerationInput) => {
      speechCalls.push(input);
      if (options.onGenerateSpeech) return options.onGenerateSpeech(input);
      return {
        ok: true,
        speech: { audio: stubSpeechAudio(), format: "pcm", contentType: "audio/pcm", sampleRate: 8_000, channels: 1 },
      };
    },
    webSearchConfigs,
    // 注入のたびに差し替わる。実行中のセッションが同じ関数を読むことを再現する
    setWebSearch: (config: WebSearchRuntimeConfig) => {
      webSearchConfigs.push(config);
    },
    speechFormatStores,
    setSpeechFormatStore: (store: SpeechFormatStore) => {
      speechFormatStores.push(store);
    },
    serveHosts,
    setServe: (host: ServeToolHost) => {
      serveHosts.push(host);
    },
    askUserHosts,
    setAskUser: (host: AskUserHost) => {
      askUserHosts.push(host);
    },
    planHosts,
    setPlan: (host: PlanHost) => {
      planHosts.push(host);
    },
    networkAccessHosts,
    setNetworkAccess: (host: NetworkAccessHost) => {
      networkAccessHosts.push(host);
    },
    publishHosts,
    setPublishStaticContent: (host: PublishStaticContentHost) => {
      publishHosts.push(host);
    },
    githubHosts,
    setGithubPullRequest: (host: GithubPullRequestHost) => {
      githubHosts.push(host);
    },
    investigateHosts,
    setInvestigate: (host: InvestigateHost) => {
      investigateHosts.push(host);
    },
    sessionEnvs,
    setSessionEnv: (source: SessionEnvSource) => {
      sessionEnvs.push(source);
    },
    gitIdentitySources,
    setGitIdentity: (source: GitIdentitySource) => {
      gitIdentitySources.push(source);
    },
    retainSecret: (value: string) => {
      retainedSecrets.push(value);
      secretMasker.setSecrets(retainedSecrets);
    },
    get refreshCount() {
      return refreshCount;
    },
    setModelSelection: (selection: ModelSelection) => {
      modelStateEvents.push("set");
      modelSelections.push(selection);
      defaultThinkingLevel = selection.defaultThinkingLevel ?? initialThinkingLevel;
    },
    refreshModelState: async (refreshOptions: { signal?: AbortSignal } = {}) => {
      modelStateEvents.push("refresh");
      refreshCount += 1;
      modelStateRefreshSignals.push(refreshOptions.signal);
    },
    modelStateRefreshSignals,
    // カタログ更新 (bff-runtime の createProviderKeyRuntime) が触る SDK 面の模倣。
    // 実 SDK の refresh と同じく、呼び出し時の signal が既に abort 済みなら即座に aborted で返す。
    refreshModelCatalog: async (refreshOptions: { allowNetwork: boolean; force: boolean; signal: AbortSignal }) => {
      catalogRefreshCalls.push({
        allowNetwork: refreshOptions.allowNetwork,
        force: refreshOptions.force,
        aborted: refreshOptions.signal.aborted,
        signal: refreshOptions.signal,
      });
      if (refreshOptions.signal.aborted) return { aborted: true, failedProviders: 0 };
      return options.onRefreshModelCatalog
        ? options.onRefreshModelCatalog(refreshOptions)
        : { aborted: false, failedProviders: 0 };
    },
    catalogRefreshCalls,
    resolveModel: (ref: ModelRef) => available.find((model) => model.provider === ref.provider && model.id === ref.id),
    createSession: async (input: StubCreateInput = {}) => {
      if ((options.createSessionRejects ?? 0) > 0) {
        options.createSessionRejects = (options.createSessionRejects ?? 0) - 1;
        const error = new Error(options.availabilityError ?? "Model is not available") as Error & {
          statusCode?: number;
        };
        error.statusCode = 503;
        throw error;
      }
      createInputs.push(input);
      const model = input.model
        ? available.find(
            (candidate) => candidate.provider === input.model?.provider && candidate.id === input.model?.id,
          )
        : selectedModel;
      if (input.model && !model) {
        const error = new Error(`Model is not available: ${input.model.provider}/${input.model.id}`) as Error & {
          statusCode?: number;
        };
        error.statusCode = 400;
        throw error;
      }
      if (!model) {
        const error = new Error(
          options.defaultModelError ??
            options.availabilityError ??
            (options.defaultModelUnset ? MODEL_UNSET_MESSAGE : "Model is not available"),
        ) as Error & { statusCode?: number };
        error.statusCode = 503;
        throw error;
      }
      const session = createStubSession({
        ...options,
        model,
        thinkingLevel: input.thinkingLevel ?? defaultThinkingLevel,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.entries ? { entries: input.entries } : {}),
      });
      sessions.push(session);
      return { session };
    },
  };
}

/** store が受ける PiBff の最小模倣であることを明示するためのキャスト */
export function asPiBff(pi: unknown): PiBff {
  return pi as PiBff;
}

export async function waitFor(predicate: () => boolean, timeoutMs = 3000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out: ${label}`);
    await new Promise((resolveTick) => setTimeout(resolveTick, 5));
  }
}

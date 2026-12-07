/**
 * pi SDK の型が BFF の用途に合わない箇所を埋める互換層。SDK のイベント・SessionEntry・
 * AgentSession のうち BFF が使う分だけを写し、スタブや復元した古い履歴でも動くよう欠けたフィールドを許す。
 * SDK 自体は同じイメージに入るため、型どおりの形を返す前提でよい。
 */
import type { AgentDef, ContextUsage, ModelRef, ThinkingLevel, Usage } from "./schema";
import type { PromptSnapshot } from "./session-store";
import { ContextUsageSchema, UsageSchema } from "./schema";

/** compaction_end の result (SDK の CompactionResult のうち BFF が控える分) */
export interface PiCompactionResult {
  estimatedTokensAfter?: unknown;
}

/** message_start / message_end で届くメッセージ (BFF が読むフィールドだけ) */
export interface PiSessionMessageLike {
  role?: string;
  content?: unknown;
  /** 生成に使ったモデル。usage と同じく、復元した古い履歴やスタブでは欠ける */
  provider?: string;
  model?: string;
  /** ログの時刻。SDK は epoch ms (number) で、復元した古い履歴やスタブでは欠ける / 別型もあり得る */
  timestamp?: unknown;
  stopReason?: string;
  usage?: unknown;
}

/** pi SDK から届くランタイムイベントの緩い形 (必要なフィールドのみ) */
export interface PiSessionEvent {
  type?: string;
  message?: PiSessionMessageLike | null;
  assistantMessageEvent?: { type?: string; delta?: string } | null;
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  /** tool_execution_update: ツールが onUpdate へ渡した途中結果 (live 表示に使う investigate の進捗) */
  partialResult?: unknown;
  isError?: boolean;
  result?: unknown;
  /** auto_retry_start: SDK が現在の連続失敗系列へ付けた番号と待機幅 */
  attempt?: number;
  maxAttempts?: number;
  delayMs?: number;
  /** auto_retry_end: 系列の成否。待機終了の通知ではない */
  success?: boolean;
  finalError?: string;
  error?: unknown;
  willRetry?: boolean;
  reason?: string;
  aborted?: boolean;
  errorMessage?: string;
  /** entry_appended: SDK が追記した entry (context_edit の検知だけに使う) */
  entry?: { type?: string } | null;
}

/** pi SDK の SessionEntry (BFF が compaction を読むのに必要な分だけ) */
export interface PiSessionEntryLike {
  id?: unknown;
  parentId?: unknown;
  timestamp?: unknown;
  type?: unknown;
  message?: { role?: unknown; content?: unknown } | null;
  summary?: unknown;
  firstKeptEntryId?: unknown;
  tokensBefore?: unknown;
  usage?: unknown;
  fromHook?: unknown;
  /** type "custom" の識別子。文脈の境界 (CONTEXT_RESET_CUSTOM_TYPE) の判定に使う */
  customType?: unknown;
  data?: unknown;
}

export type PiSessionEventListener = (event: PiSessionEvent) => void;

/** pi SDK の AgentSession を差し替え可能にするための最小 interface */
export interface PiSessionLike {
  sessionId: string;
  model?: { provider: string; id: string } | null;
  thinkingLevel?: string;
  messages: Array<{
    role: string;
    content: unknown;
    stopReason?: string;
    errorMessage?: string;
    timestamp?: number;
    usage?: unknown;
    /** SDK の AssistantMessage が持つ生成元モデル。復元した古い履歴やスタブでは欠ける */
    provider?: string;
    model?: string;
    /** SDK が記録した応答 / ツール実行の所要時間。0 を取り得るので、0 は未記録として扱う */
    durationMs?: number;
    /** role "toolResult" のとき: 対応する toolCall の id と成否 (スキル読み込みの導出に使う) */
    toolCallId?: string;
    isError?: boolean;
    /** role "toolResult" のとき: ツールが返した構造化データ (ask_user の質問 / 回答の復元に使う) */
    details?: unknown;
  }>;
  isStreaming: boolean;
  /** SDK の isIdle (実行・compaction・retry が無い) */
  isIdle: boolean;
  /**
   * SDK の steering モード。`"all"` は実キューを次のモデル判断の前に全件注入する。
   * スタブはこの設定を持たない (undefined) ことがあり、BFF は 1 件ずつの配送に留める
   */
  steeringMode?: "all" | "one-at-a-time";
  subscribe(listener: PiSessionEventListener): () => void;
  prompt(text: string): Promise<unknown>;
  abort(): Promise<unknown>;
  /**
   * SDK の Agent。実キューの残存確認 (取消の成否は `peekQueuedMessages()` で判定し、表示用ミラーや
   * private フィールドには依存しない) と、モデル定義の差し替えに使う。スタブでは欠けてもよい
   */
  agent?: {
    state?: { model?: unknown };
    peekQueuedMessages(): unknown[];
    hasQueuedMessages?(): boolean;
  };
  /**
   * 実行中の追加入力。SDK が現在の応答とそのツールの完了後、次のモデル呼び出し前へ渡す。
   * idle ではランを開始しないため、BFF は実行中だけ渡す。拡張の入力ハンドラを await してから
   * 実キューへ積むため、BFF は受付を直列化する。スタブでは欠けてもよい
   */
  steer?(text: string): Promise<"queued" | "handled">;
  /** SDK が保持する未注入の入力を捨てる。実キューを消す (取消・停止で使う) */
  clearQueue?(): unknown;
  setModel(model: unknown, options?: { persist?: boolean }): Promise<void>;
  /**
   * SDK の SessionManager。compaction と文脈の境界の entry を読み、境界を書くために参照する
   * (スタブでは undefined)
   */
  sessionManager?: {
    getBranch?(fromId?: string): unknown[];
    getEntries?(): unknown[];
    getLeafId?(): string | null;
    branch?(fromId: string): void;
    resetLeaf?(): void;
    appendCustomEntry?(customType: string, data?: unknown): string;
  };
  /** SDK の context (messages) を entry 列から組み直す。文脈の境界を書いた直後に呼ぶ */
  refreshContext?(): void;
  /** 手動 compaction。スタブでは undefined */
  compact?(customInstructions?: string): Promise<unknown>;
  /**
   * 実行中の compaction を中断する。SDK の abort() も内部で呼ぶが、BFF は stop と同じ経路
   * (abort) を通すため単体では使わない。SDK が持たない実装では undefined
   */
  abortCompaction?(): void;
  /** SDK の isCompacting。BFF の保存待ちは含まない (busy 判定は SessionRecord の flag で行う) */
  isCompacting?: boolean;
  /** SDK が非対応値を補正する */
  setThinkingLevel(level: string, options?: { persist?: boolean }): void;
  /** 現在のモデルが選べる thinkingLevel (非推論モデルは ["off"] のみ) */
  getAvailableThinkingLevels(): string[];
  supportsThinking(): boolean;
  /** スタブでは undefined を返してよい */
  getContextUsage?(): unknown;
  dispose?(): void;
  disposed?: boolean;
}

/** テストや埋め込み側が差し込む pi ランタイムの最小 interface */
export interface PiRuntimeLike {
  createSession(input?: {
    agent?: AgentDef;
    model?: ModelRef;
    thinkingLevel?: ThinkingLevel;
    /** rootCwd 相対の作業ディレクトリ (省略・空文字は root)。BFF が絶対パスへ解決する */
    cwd?: string;
    /** 復元時: アプリのセッション ID */
    sessionId?: string;
    /** 所有権の束縛に使う会話 id。永続化なしでも渡す (SDK の inMemory へ渡す id とは条件が違う) */
    ownerSessionId?: string;
    /** 復元時: JSONL から読んだ entries (header は含めない) */
    entries?: unknown[];
    /** 復元時: 作成時のプロンプトスナップショット */
    promptSnapshot?: PromptSnapshot;
    /** この会話の添付置き場 (root 相対)。参照画像の許可範囲に使う */
    uploadsDirRel?: string;
    /** 共通スキルの許可リスト。undefined = 全可視、`[]` = すべて OFF */
    commonSkillNames?: string[];
    /** 組み込みスキルの許可リスト。undefined = 全部 ON、`[]` = すべて OFF */
    builtinSkillNames?: string[];
    /** 組み込みスキルを自然文でも発火させるか (false なら索引から外す)。ファイルスキル側とは独立 */
    allowNaturalInvocationBuiltin?: boolean;
    /** ファイルスキル (共通 / プロジェクト) 側の同じスイッチ */
    allowNaturalInvocationFile?: boolean;
    /** ツールの許可リスト。undefined = 全部 ON、`[]` = すべて OFF */
    toolNames?: string[];
    /** 子モード。読み取り専用ツールだけを公開し、常時有効群とスキル発見を落とす (既定 "chat") */
    mode?: "chat" | "investigation";
  }): Promise<{
    session: unknown;
    promptSnapshot?: PromptSnapshot;
    /** SDK がモデルに合わせて寄せる前の Effort (アプリ既定を含む) */
    requestedThinkingLevel?: string;
  }>;
  /** availableModels との厳密一致。スタブでは未実装でもよい */
  resolveModel?(model: ModelRef): unknown;
  /** BFF が登録した provider の今の定義。組み込みは undefined。スタブでは未実装でもよい */
  registeredModel?(model: ModelRef): unknown;
}

/**
 * 文脈のリセットの境界として、SDK の entry 列へ書く `custom` entry の識別子。SDK は `custom` entry を
 * モデルの入力に使わず、`resetLeaf()` の後の最初の追記が新しい root になるため、この entry が
 * 「境界以降だけが SDK の現行ブランチ」になる起点を兼ねる。
 */
export const CONTEXT_RESET_CUSTOM_TYPE = "u7agent:context-reset";
/** 送信の取り消しで、巻き戻した枝の末尾に置く `custom` entry の識別子 */
export const MESSAGE_REWIND_CUSTOM_TYPE = "u7agent:message-rewind";

export function isContextResetEntry(entry: PiSessionEntryLike | undefined): boolean {
  return entry?.type === "custom" && entry.customType === CONTEXT_RESET_CUSTOM_TYPE;
}

/**
 * SDK の現行ブランチ (root から leaf)。リセットの後は境界以降だけになる。
 * sessionManager を持たないスタブでは空配列へ落とす (compaction 履歴が無いものとして扱う)
 */
export function branchEntriesOf(session: PiSessionLike): PiSessionEntryLike[] {
  const entries = session.sessionManager?.getBranch?.();
  return Array.isArray(entries) ? (entries as PiSessionEntryLike[]) : [];
}

/**
 * 全履歴の entry 列 (リセットの境界をまたいで、古い順)。境界ごとに、その直前の leaf だったブランチを
 * 前に繋げる。リセットが無い会話では現行ブランチと同じで、境界の直前の leaf は常に file 順で
 * 1 つ前の entry である (BFF は leaf にしか追記しないため)。
 */
export function historyEntriesOf(session: PiSessionLike): PiSessionEntryLike[] {
  const manager = session.sessionManager;
  const branch = branchEntriesOf(session);
  if (branch.length === 0 || !isContextResetEntry(branch[0])) return branch;
  const all = manager?.getEntries?.();
  if (!Array.isArray(all)) return branch;
  const entries = all as PiSessionEntryLike[];
  const indexById = new Map<unknown, number>();
  entries.forEach((entry, index) => indexById.set(entry.id, index));
  const segments: PiSessionEntryLike[][] = [branch];
  let root = branch[0];
  const visited = new Set<unknown>([root.id]);
  while (isContextResetEntry(root)) {
    const rootIndex = indexById.get(root.id);
    const previous = rootIndex === undefined ? undefined : entries[rootIndex - 1];
    if (previous === undefined || visited.has(previous.id)) break;
    const previousBranch = manager?.getBranch?.(String(previous.id));
    if (!Array.isArray(previousBranch) || previousBranch.length === 0) break;
    segments.unshift(previousBranch as PiSessionEntryLike[]);
    root = (previousBranch as PiSessionEntryLike[])[0];
    visited.add(root.id);
  }
  return segments.flat();
}

/**
 * 追記した直後の末尾 entry を取り除き、leaf を戻す。公開 API に entry を消す手段は無く、`branch()` で戻すだけだと
 * 残った境界が保存の後に末尾の entry として leaf へ戻り、再起動で文脈が空になるため、内部の並びから外す。
 * 内部の形が変わって外せないときは false を返し、呼び出し側が境界を残す (固定版の実 SDK のテストが拾う)。
 */
export function discardAppendedEntry(
  manager: NonNullable<PiSessionLike["sessionManager"]>,
  entryId: string,
  previousLeafId: string | null,
): boolean {
  const internals = manager as unknown as { fileEntries?: unknown; byId?: unknown; leafId?: unknown };
  const { fileEntries, byId } = internals;
  if (!Array.isArray(fileEntries) || !(byId instanceof Map)) return false;
  if ((fileEntries.at(-1) as PiSessionEntryLike | undefined)?.id !== entryId || internals.leafId !== entryId) {
    return false;
  }
  fileEntries.pop();
  byId.delete(entryId);
  internals.leafId = previousLeafId;
  return true;
}

/** 現行ブランチの root が境界ならその id。リセットの後は、最新の境界が常に現行ブランチの root になる */
export function latestResetIdOf(session: PiSessionLike): string | undefined {
  const root = branchEntriesOf(session)[0];
  return isContextResetEntry(root) && typeof root?.id === "string" ? root.id : undefined;
}

/** 全履歴の entry 列で、最後の境界の index (無ければ -1) */
export function latestResetIndexOf(entries: readonly PiSessionEntryLike[]): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (isContextResetEntry(entries[index])) return index;
  }
  return -1;
}

export function lastAssistantMessage(session: PiSessionLike): PiSessionLike["messages"][number] | undefined {
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    if (session.messages[index].role === "assistant") return session.messages[index];
  }
  return undefined;
}

/** 契約外の usage (復元した古い履歴・スタブ) は数字として扱わず、キーごと落とす。 */
export function parseUsage(raw: unknown): Usage | undefined {
  const parsed = UsageSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * assistant を生成したモデル (`provider/model`)。assistant 以外は undefined、provider / model が
 * 欠ける旧履歴や未報告は null (不明) にする。
 */
export function assistantModelLabel(
  message: Pick<PiSessionMessageLike, "role" | "provider" | "model">,
): string | null | undefined {
  if (message.role !== "assistant") return undefined;
  const provider = typeof message.provider === "string" ? message.provider.trim() : "";
  const model = typeof message.model === "string" ? message.model.trim() : "";
  if (!provider || !model || (provider === "unknown" && model === "unknown")) return null;
  return `${provider}/${model}`;
}

export function contextUsageOf(session: PiSessionLike): ContextUsage | undefined {
  // SDK の getContextUsage() は compaction entry の usage を無条件に読むため、usage を持たない
  // 旧 / 手作り JSONL では例外になる。context は補助情報なので、失敗はキー省略へ縮退させる
  let raw: unknown;
  try {
    raw = session.getContextUsage?.();
  } catch {
    return undefined;
  }
  const parsed = ContextUsageSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

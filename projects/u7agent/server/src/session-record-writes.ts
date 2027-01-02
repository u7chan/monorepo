/**
 * 会話レコードの保存経路 (meta / JSONL / 送信対応)。書込順と失敗時処理が仕様のため 1 オブジェクトに閉じる。
 * SessionStore から受け取るのは保存先と現役判定のみ。
 */
import { githubToolsOf, keepsGithubPublish } from "./agent-snapshot";
import { workspaceAbs } from "./app-paths";
import { messageFor } from "./errors";
import { modelLabel } from "./model-ref";
import type { PiSessionLike } from "./pi-runtime";
import type { AssistantAgent } from "./schema";
import type { SessionRecord } from "./session-record";
import { historyMessageCount, truncate } from "./session-projection";
import {
  ASSISTANT_AGENT_FIELD,
  ASSISTANT_ID_FIELD,
  RUN_ID_FIELD,
  SEND_ID_FIELD,
  SOURCE_FIELD,
  sessionHeaderOf,
  writeSessionMeta,
  type SessionEntryLike,
  type SessionMeta,
  type SessionSends,
} from "./session-store";
import { TITLE_REQUEST_MAX } from "./session-title";

/** 保存経路が SessionStore へ要求する口。private を公開せずに切り出すための境界 */
export interface SessionRecordWritesPort {
  /** 保存先。null は永続化なし (メモリのみ) */
  storeDir(): string | null;
  /** ワークスペース root。workdir の絶対化に使う */
  rootCwd: string;
  /** 削除済み・別世代に差し替わった record は書かない (store を復活させない) */
  isLive(record: SessionRecord): boolean;
  /** 保存した meta を一覧の射影 (descriptors) へ反映する */
  rememberMeta(meta: SessionMeta): void;
  /** 送信対応記録の書込み (テストは差し替える) */
  writeSendsFile: (storeDir: string, id: string, sends: SessionSends) => void;
}

/**
 * 履歴の変更を保存の直列化の中で適用する。先行の保存が変更を先に書いたり、後続の保存が取り消す前の
 * 変更を書いたりしないよう、entry 列を読む直前に適用し、失敗した保存の直後に取り消す。
 */
export interface PersistChange {
  apply(): void;
  revert(): void;
}

export function entriesOf(session: PiSessionLike): SessionEntryLike[] {
  const manager = session.sessionManager as { getEntries?(): unknown[]; getBranch?(): unknown[] } | undefined;
  const entries = manager?.getEntries?.() ?? manager?.getBranch?.() ?? [];
  return Array.isArray(entries) ? (entries as SessionEntryLike[]) : [];
}

/** meta / JSONL / 送信対応記録の書込み。順序と失敗時の扱いはこの 1 つの実装に閉じる */
export class SessionRecordWrites {
  constructor(private readonly port: SessionRecordWritesPort) {}

  /** 保存する meta を record から組み立てる。交代は agent の 3 項目だけを差し替えて使う */
  private buildMeta(
    record: SessionRecord,
    overrides: Partial<Pick<SessionMeta, "agentId" | "agent" | "promptSnapshot">> = {},
  ): SessionMeta {
    const session = record.session;
    const meta: SessionMeta = {
      ...record.meta,
      id: record.id,
      title: record.title,
      lastUsedAt: record.lastUsedAt,
      messageCount: historyMessageCount(session, workspaceAbs(this.port.rootCwd, record.workdir)),
      agentId: record.agentId,
      agent: record.agent,
      promptSnapshot: record.promptSnapshot,
      ...(modelLabel(session.model) ? { model: modelLabel(session.model) } : {}),
      ...(session.thinkingLevel ? { thinkingLevel: session.thinkingLevel } : {}),
      ...overrides,
    };
    // record.meta の古い値を残さない (Off へ戻した会話が再起動で On に戻らないように)
    if (record.notify) meta.notify = true;
    else delete meta.notify;
    if (record.networkApproval === "auto") meta.networkApproval = "auto";
    else delete meta.networkApproval;
    if (record.githubGrant && keepsGithubPublish(record.agent, meta.agent)) {
      meta.githubPublish = githubToolsOf(meta.agent);
    } else delete meta.githubPublish;
    if (record.pinned) meta.pinned = true;
    else delete meta.pinned;
    meta.titleOrigin = record.titleOrigin;
    if (record.titleAttempt) meta.titleAttempt = record.titleAttempt;
    else delete meta.titleAttempt;
    if (record.titleRequest) meta.titleRequest = truncate(record.titleRequest, TITLE_REQUEST_MAX);
    else delete meta.titleRequest;
    return meta;
  }

  /**
   * meta だけを書く。JSONL は触らず、writer の既存エラーも今回の失敗に混ぜない。確定 (rename) が
   * 成功してから record.meta と一覧の射影を差し替えるので、書き込み中の読み取りは旧 meta を見る。
   */
  writeMeta(
    record: SessionRecord,
    overrides: Partial<Pick<SessionMeta, "agentId" | "agent" | "promptSnapshot">> = {},
  ): Promise<string | undefined> {
    const storeDir = this.port.storeDir();
    if (!record.writer || !storeDir) return Promise.resolve(undefined);
    const run = async (): Promise<string | undefined> => {
      if (!this.port.isLive(record)) return undefined;
      const meta = this.buildMeta(record, overrides);
      let failure: string | undefined;
      try {
        await writeSessionMeta(storeDir, meta);
      } catch (error) {
        failure = messageFor(error);
      }
      if (failure !== undefined) {
        record.persistError = failure;
        if (record.persistErrorLogged !== failure) {
          record.persistErrorLogged = failure;
          console.warn(`[u7agent] セッションの保存に失敗しました (${record.id}): ${failure}`);
        }
        return failure;
      }
      record.meta = meta;
      this.port.rememberMeta(meta);
      return undefined;
    };
    const next = record.persistTail.then(run, run);
    const result = next.catch((error: unknown) => {
      const failure = messageFor(error);
      record.persistError = failure;
      if (record.persistErrorLogged !== failure) {
        record.persistErrorLogged = failure;
        console.warn(`[u7agent] セッションの保存に失敗しました (${record.id}): ${failure}`);
      }
      return failure;
    });
    record.persistTail = result.then(() => {});
    return result;
  }

  /**
   * meta と JSONL の書込みを直列化する。失敗は record.persistError に残す (in-memory の実行は止めない)。
   * `jsonl: false` は履歴が変わっていない呼び出し用 (meta だけを書く)。
   */
  persist(
    record: SessionRecord,
    { jsonl = true, change }: { jsonl?: boolean; change?: PersistChange } = {},
  ): Promise<string | undefined> {
    const storeDir = this.port.storeDir();
    if (!record.writer || !storeDir) return Promise.resolve(undefined);
    const run = async (): Promise<string | undefined> => {
      // 削除済み・別世代に差し替わった record は書かない (store を復活させない)
      if (!this.port.isLive(record)) return undefined;
      change?.apply();
      const session = record.session;
      const meta = this.buildMeta(record);
      record.meta = meta;
      this.port.rememberMeta(meta);
      // 今回の保存だけを評価する (過去の失敗は成功で消す)
      let failure: string | undefined;
      // writer へ渡すのと同じスナップショットを使う。await 中に SDK が追記した entry を
      // 保存済みとして対応表へ入れない (次の保存で書かれる)。run id は entry 自身へ写す
      const entries = this.annotateMessages(record, entriesOf(session));
      try {
        await writeSessionMeta(storeDir, meta);
        if (jsonl) {
          await record.writer?.schedule(
            sessionHeaderOf(meta, workspaceAbs(this.port.rootCwd, record.workdir)),
            entries,
          );
        }
      } catch (error) {
        failure = messageFor(error);
      }
      // meta だけの保存では、以前の JSONL エラーを今回の失敗として扱わない
      failure = failure ?? (jsonl ? record.writer?.error : undefined);
      // 次の保存が変更を書く前に取り消す (この保存の直列化の中なので、他の保存は間に入れない)
      if (failure !== undefined) change?.revert();
      // JSONL に載った user entry だけを保存済みとして扱う (書けていない entry を対応表へ入れない)。
      // meta だけの保存 (jsonl: false) では entry の保存を確かめられないので触らない
      if (jsonl && !failure) this.syncSendMap(record, entries);
      // 送信対応記録は失敗しても dirty を残し、次の persist / flush でやり直す
      this.writeSends(record);
      if (failure !== undefined) {
        record.persistError = failure;
        if (record.persistErrorLogged !== failure) {
          record.persistErrorLogged = failure;
          console.warn(`[u7agent] セッションの保存に失敗しました (${record.id}): ${failure}`);
        }
      } else if (jsonl) {
        // meta だけの成功では、前の JSONL エラーを消さない (writer 側は別途まだ壊れている)
        record.persistError = undefined;
        record.persistErrorLogged = undefined;
      }
      return failure;
    };
    const next = record.persistTail.then(run, run);
    const result = next.catch((error: unknown) => {
      const failure = messageFor(error);
      record.persistError = failure;
      if (record.persistErrorLogged !== failure) {
        record.persistErrorLogged = failure;
        console.warn(`[u7agent] セッションの保存に失敗しました (${record.id}): ${failure}`);
      }
      return failure;
    });
    record.persistTail = result.then(() => {});
    return result;
  }

  async flush(record: SessionRecord): Promise<boolean> {
    await record.persistTail.catch(() => {});
    await record.writer?.flush();
    // 最後の persist で書けなかった送信対応記録をここでも試す (close / sweep の最終保存)
    return this.writeSends(record);
  }

  /** 進行中の保存を待つ (移動で meta を書き換える前に古い値の書込みを終わらせる) */
  async drain(record: SessionRecord): Promise<void> {
    await record.persistTail.catch(() => {});
    await record.writer?.flush().catch(() => {});
  }

  /**
   * 送信対応記録の保存。失敗しても実行・保存は止めず `dirty` を残して次回再試行する
   * (ディスクが古いままだと再起動後に保存済み送信を再実行できてしまうため)。
   */
  writeSends(record: SessionRecord): boolean {
    const storeDir = this.port.storeDir();
    if (!record.writer || !storeDir) return true;
    if (!record.sendsDirty) return true;
    try {
      this.port.writeSendsFile(storeDir, record.id, { unsent: record.unsentSends });
      record.sendsDirty = false;
      record.sendsError = undefined;
      return true;
    } catch (error) {
      record.sendsError = messageFor(error);
      console.warn(`[u7agent] 未送信記録の保存に失敗しました (${record.id}): ${record.sendsError}`);
      return false;
    }
  }

  /**
   * JSONL へ書けた user entry の送信対応を控え「未送信」から外す。
   * await 中の SDK 追記を保存済み扱いしないよう、`persist` が writer へ渡した同じ配列を使う。
   */
  private syncSendMap(record: SessionRecord, entries: SessionEntryLike[]): void {
    if (!record.writer || !this.port.storeDir()) return;
    let changed = false;
    for (const entry of entries) {
      if (entry.type !== "message" || typeof entry.id !== "string" || entry.id === "") continue;
      const message = entry.message as { role?: unknown } | undefined;
      if (!message || message.role !== "user") continue;
      const send = record.userMessageSends.get(message);
      if (send === undefined) continue;
      const known = record.entrySends.get(entry.id);
      if (known?.sendId === send.sendId && known.runId === send.runId) continue;
      record.entrySends.set(entry.id, send);
      const index = record.unsentSends.findIndex((item) => item.sendId === send.sendId);
      if (index !== -1) record.unsentSends.splice(index, 1);
      record.injectedSends.delete(send.sendId);
      changed = true;
    }
    if (changed) {
      record.sendsDirty = true;
      this.writeSends(record);
    }
  }

  /**
   * entry との対応は JSONL に持たせ、sends.json の書込みに失敗しても再起動で失わない。
   * SDK は entry の未知フィールドをそのまま保持する。
   */
  private annotateMessages(record: SessionRecord, entries: SessionEntryLike[]): SessionEntryLike[] {
    return entries.map((entry) => {
      if (entry.type !== "message" || typeof entry.id !== "string" || entry.id === "") return entry;
      const message = entry.message as { role?: unknown } | undefined;
      if (message?.role === "assistant") {
        const assistantId = record.assistantMessageIds.get(message);
        const agent = record.assistantMessageAgents.get(message);
        const savedAgent = entry[ASSISTANT_AGENT_FIELD] as AssistantAgent | undefined;
        const changedId = assistantId !== undefined && entry[ASSISTANT_ID_FIELD] !== assistantId;
        const changedAgent = agent !== undefined && (savedAgent?.id !== agent.id || savedAgent?.name !== agent.name);
        if (!changedId && !changedAgent) return entry;
        return {
          ...entry,
          ...(changedId ? { [ASSISTANT_ID_FIELD]: assistantId } : {}),
          ...(changedAgent ? { [ASSISTANT_AGENT_FIELD]: agent } : {}),
        };
      }
      if (!message || message.role !== "user") return entry;
      const send = record.userMessageSends.get(message) ?? record.entrySends.get(entry.id);
      if (send === undefined) return entry;
      if (entry[SEND_ID_FIELD] === send.sendId && entry[RUN_ID_FIELD] === send.runId) return entry;
      return {
        ...entry,
        [SEND_ID_FIELD]: send.sendId,
        ...(send.runId === undefined ? {} : { [RUN_ID_FIELD]: send.runId }),
        ...(send.source === undefined ? {} : { [SOURCE_FIELD]: send.source }),
      };
    });
  }
}

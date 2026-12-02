/**
 * 設定 → バックアップ → 会話 の状態機械。エクスポートの見積り → 保存と、全削除の確認 → 実行 → 結果をここへ閉じ、
 * 通信・DOM・一覧の同期は注入された deps だけを触る。
 */
import type { ConversationExportOptions, ConversationExportScope } from "../api/conversations";
import { CONVERSATION_EXPORT_STARTED_NOTE, exportFailureNote } from "./conversationData";
import { messageFor } from "./errors";
import type {
  ConversationExportCheck,
  ConversationResetBody,
  ConversationResetCheck,
  ConversationResetResult,
} from "../types";

export const CONVERSATION_EXPORT_EMPTY_NOTE = "エクスポートできる会話がありません。";

/** 全削除の段階。確認ダイアログを開く前に見積りを取り、実行後は結果を残す */
export type ConversationResetFlow =
  | { status: "idle" }
  | { status: "checking"; body: ConversationResetBody }
  /** `error` は直前の実行が拒否された理由 (競合・サンドボックス不通)。何も削除されていない */
  | { status: "confirm"; body: ConversationResetBody; check: ConversationResetCheck; error: string }
  | { status: "applying"; body: ConversationResetBody; check: ConversationResetCheck }
  | { status: "done"; body: ConversationResetBody; check: ConversationResetCheck; result: ConversationResetResult };

export type ConversationDataState = {
  /** 見積りを送っている間だけ true (二重に保存を始めない) */
  exporting: boolean;
  reset: ConversationResetFlow;
};

export type ConversationDataDeps = {
  checkExport: (scope: ConversationExportScope, options: ConversationExportOptions) => Promise<ConversationExportCheck>;
  exportUrl: (scope: ConversationExportScope, options: ConversationExportOptions) => string;
  startDownload: (url: string, name: string) => void;
  checkReset: (body: ConversationResetBody) => Promise<ConversationResetCheck>;
  applyReset: (body: ConversationResetBody) => Promise<ConversationResetResult>;
  /** 結果が届いた直後 (一部失敗を含む)。一覧の取り直しと他タブへの通知。失敗しても結果は残す */
  afterReset: (body: ConversationResetBody, result: ConversationResetResult) => Promise<unknown> | void;
  /** 結果ダイアログを閉じた後。選択中のスペースが消えたときの切替は、ここまで遅らせる */
  settle: () => void;
  note: (text: string, error: boolean) => void;
};

export type ConversationData = {
  subscribe: (listener: () => void) => () => void;
  state: () => ConversationDataState;
  exportConversations: (scope: ConversationExportScope, options: ConversationExportOptions) => Promise<void>;
  openReset: (body: ConversationResetBody) => Promise<void>;
  /** 確認の段階だけ実行する。一部失敗の結果からは同じ範囲を残りだけ再実行できる */
  applyReset: () => Promise<void>;
  /** 実行中は閉じない (結果と一覧の同期を取りこぼさない) */
  closeReset: () => void;
};

/** 画面の再描画で状態機械を作り直さないための束。deps は毎回差し替え、ストアは最初の 1 回だけ作る */
export function createConversationDataStore(create: (deps: () => ConversationDataDeps) => ConversationData): {
  data: ConversationData;
  update: (deps: ConversationDataDeps) => void;
} {
  let latest: ConversationDataDeps | null = null;
  const data = create(() => {
    if (latest === null) throw new Error("会話データの deps が未設定です");
    return latest;
  });
  return {
    data,
    update: (deps) => {
      latest = deps;
    },
  };
}

export function createConversationData(depsOf: () => ConversationDataDeps): ConversationData {
  let current: ConversationDataState = { exporting: false, reset: { status: "idle" } };
  let generation = 0;
  /** 結果が届いた後の同期 (一覧の取り直しなど)。閉じる側が、終わるまで切替を待つために持つ */
  let syncing: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: ConversationDataState) => {
    current = next;
    for (const listener of listeners) listener();
  };
  const setReset = (flow: ConversationResetFlow) => publish({ ...current, reset: flow });

  const exportConversations = async (scope: ConversationExportScope, options: ConversationExportOptions) => {
    if (current.exporting) return;
    const deps = depsOf();
    publish({ ...current, exporting: true });
    try {
      const check = await deps.checkExport(scope, options);
      if (check.conversations === 0) {
        deps.note(CONVERSATION_EXPORT_EMPTY_NOTE, true);
        return;
      }
      deps.startDownload(deps.exportUrl(scope, options), check.fileName);
      deps.note(CONVERSATION_EXPORT_STARTED_NOTE, false);
    } catch (error) {
      deps.note(exportFailureNote(error), true);
    } finally {
      publish({ ...current, exporting: false });
    }
  };

  const openReset = async (body: ConversationResetBody) => {
    if (current.reset.status !== "idle") return;
    const deps = depsOf();
    const request = ++generation;
    setReset({ status: "checking", body });
    try {
      const check = await deps.checkReset(body);
      if (request !== generation) return;
      setReset({ status: "confirm", body, check, error: "" });
    } catch (error) {
      if (request !== generation) return;
      setReset({ status: "idle" });
      deps.note(messageFor(error), true);
    }
  };

  const applyReset = async () => {
    const flow = current.reset;
    if (flow.status !== "confirm" && flow.status !== "done") return;
    if (flow.status === "done" && flow.result.complete) return;
    const deps = depsOf();
    const { body, check } = flow;
    setReset({ status: "applying", body, check });
    try {
      const result = await deps.applyReset(body);
      setReset({ status: "done", body, check, result });
      const sync = (async () => {
        try {
          await deps.afterReset(body, result);
        } catch (error) {
          deps.note(messageFor(error), true);
        }
      })();
      syncing = sync;
      await sync;
      if (syncing === sync) syncing = null;
    } catch (error) {
      setReset({ status: "confirm", body, check, error: messageFor(error) });
    }
  };

  const closeReset = () => {
    const flow = current.reset;
    if (flow.status === "applying") return;
    generation += 1;
    setReset({ status: "idle" });
    if (flow.status !== "done") return;
    // 同期の途中で閉じられても、切替は同期の後 (消えたスペースを控えた後) でないと空振りする
    const pending = syncing;
    if (pending) void pending.then(() => depsOf().settle());
    else depsOf().settle();
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => current,
    exportConversations,
    openReset,
    applyReset,
    closeReset,
  };
}

import type { Dispatch, RefObject } from "react";
import { apiFailureStatus, messageFor } from "../lib/errors";
import type {
  ApproveNetworkAccessResponse,
  AskUserAnswer,
  Health,
  PostMessageResult,
  RunStatus,
  SessionCompactionResult,
  SessionContextResetResponse,
  SessionSummary,
  StopResult,
} from "../types";
import type { ChatAction } from "../lib/chatState";
import { runtimeStatusForError, type RuntimeStatus } from "./runtimeStatus";

/**
 * 利用者の操作の開始。前の操作の結果 (notice) はここで用済みにする。応答の適用時に消すと、先に
 * 始めた要求の後着応答が、その後に出た別の操作の結果を消してしまう。
 */
function beginUserOperation(dispatch: Dispatch<ChatAction>): void {
  dispatch({ type: "clearNotice" });
}

export type SendChatMessageDeps = {
  health: Health | null;
  busy: boolean;
  /** render 時の state は古くなるため、await を挟んだ後の判定に使う */
  sessionIdRef: RefObject<string>;
  /** 同一セッション内の操作世代。要求の後に権威ある状態 (終端 resync / 新しい要求) が入っていれば応答を捨てる */
  opsRef: RefObject<number>;
  /** 現在の実行状態。圧縮中の送信キューは compacting のまま見せる */
  runStatusRef: RefObject<RunStatus>;
  /** run が終わった回数 (ChatState.runEndSeq)。要求の後に run が終わっていれば、その run の値を持つ応答は古い */
  runEndSeqRef: RefObject<number>;
  /** 待機状態を含む権威ある状態の世代 (ChatState.stateSeq)。古い待機スナップショットを適用しない */
  stateSeqRef: RefObject<number>;
  ensureSession: () => Promise<string>;
  /** 一覧を取り直す。取得できなかったときは null (空の成功と区別する) */
  refreshSessions: () => Promise<SessionSummary[] | null>;
  post: (
    sessionId: string,
    text: string,
    attachments: string[],
    titleSource?: string,
    replaceSendId?: string,
  ) => Promise<PostMessageResult>;
  /** 定型プロンプトを結合する前の本文。タイトルの元に使う (省略時はサーバーが text を使う) */
  titleSource?: string;
  /** 送信済みメッセージの送り直し。最後の user メッセージをこの送信IDで置き換える */
  replaceSendId?: string;
  /** 送信できた添付 (root 相対)。成功したときにチップを消すために使う */
  attachments?: string[];
  /** post が成功した直後のフック (チップのクリアなど) */
  onSent?: () => void;
  /** post が失敗したときのフック (編集内容の復元など) */
  onFailed?: () => void;
  dispatch: Dispatch<ChatAction>;
  setSending: (value: boolean) => void;
  setRuntimeStatus: (status: RuntimeStatus) => void;
};

export async function sendChatMessage(text: string, deps: SendChatMessageDeps): Promise<void> {
  const attachments = deps.attachments ?? [];
  // 本文も添付も無い送信は投げない (添付だけの送信は許可されている)
  if ((!text && attachments.length === 0) || deps.busy) return;
  const {
    sessionIdRef,
    opsRef,
    runStatusRef,
    runEndSeqRef,
    stateSeqRef,
    ensureSession,
    refreshSessions,
    post,
    dispatch,
    setSending,
    setRuntimeStatus,
  } = deps;
  beginUserOperation(dispatch);
  setSending(true);
  // 失敗時に戻すエコーの判定。ensureSession 自体の失敗ではまだエコーを出していない
  let echoed = false;
  try {
    if (deps.health && !deps.health.ready) {
      throw new Error(deps.health.error || "APIキーまたは認証設定を確認してください");
    }
    // 送信先は ensureSession の戻り値で受ける。ensureSession は refreshSessions を await するため、
    // その間に選択が切り替わると sessionIdRef を読み直した先が空になり、入力が黙って消える
    const targetId = await ensureSession();
    // 切替後は表示と別セッションになる。入力もセッションも捨てずに送信だけ続け、
    // 現在の表示のバブル / 実行状態は触らない (一覧は post 後の refreshSessions が更新する)
    const sameChat = sessionIdRef.current === targetId;
    // ローカルエコーは素の本文で先に出す (注記込みの本文は run_start が届いたときに差し替える)
    if (sameChat) {
      dispatch({ type: "localUser", text, at: Date.now() });
      echoed = true;
    }

    // 送信を始めた時点の世代と run の終了回数。応答の適用時に一致を確認する (ensureSession は選択と
    // 一覧を進めるため、これより前に読むと自分の送信の応答まで捨てる)
    const ops = opsRef.current;
    const runSeq = runEndSeqRef.current;
    const stateSeq = stateSeqRef.current;
    const result = await post(targetId, text, attachments, deps.titleSource, deps.replaceSendId);
    deps.onSent?.();
    // 自分の送信の送信IDをエコーへ結び付ける。表示の正は SSE だが、この対応付けは応答だけが持つ
    // (圧縮中 / 待機中でも自分の送信IDが返る)。切替後の表示は触らない
    if (sameChat && sessionIdRef.current === targetId) {
      dispatch({
        type: "echoSendId",
        sendId: result.sendId,
        ...(result.runId === undefined ? {} : { runId: result.runId }),
        // 要求時の世代。要求後に新しい状態が届いていれば、reducer が待機スナップショットを捨てる
        stateSeq,
        // 待機の順位は押し込んだ直後の queueDepth = 自分の順位 (実行を始めた送信では載せない)
        ...(result.queued ? { queuePosition: result.queueDepth } : {}),
      });
    }
    /**
     * 応答は状態の正ではない。要求の後に権威ある状態 (終端 resync / run 終了 / 新しい要求) が入った、
     * または表示が別の会話へ移ったら、遅れて届いた queueDepth と runStatus で表示を戻さない。
     */
    if (sameChat && opsRef.current === ops && runEndSeqRef.current === runSeq && sessionIdRef.current === targetId) {
      if (result.queued) {
        // 圧縮中の送信はキューに積まれる。表示は compacting のまま保つ (実際に走っているのは圧縮)
        const compacting = runStatusRef.current === "compacting";
        dispatch({
          type: "setRun",
          runStatus: compacting ? "compacting" : "running",
          queueDepth: result.queueDepth,
          // 件数はコンポーザー直上のブロックが正。状態行は活動の語だけを出す
          activity: compacting ? "圧縮中…" : "実行中…",
        });
      } else {
        dispatch({ type: "setRun", runStatus: "running", queueDepth: 0, activity: "実行を開始しました" });
      }
    }
    void refreshSessions();
  } catch (error) {
    // 送れなかったエコーを戻す。残すと次に同じ本文を送ったとき、その run_start が失敗分を消費する
    if (echoed) dispatch({ type: "dropLocalUser" });
    deps.onFailed?.();
    const status = runtimeStatusForError(error);
    dispatch({ type: "setActivity", text: status.detail || status.text });
    setRuntimeStatus(status);
  } finally {
    setSending(false);
  }
}

export type StopRunDeps = {
  sessionIdRef: RefObject<string>;
  /** 同一セッション内の操作世代。要求後に終端 resync が届いていれば応答を捨てる */
  opsRef: RefObject<number>;
  /** 現在の実行状態。圧縮中は応答の status で表示を戻さない (終端 resync が正) */
  runStatusRef: RefObject<RunStatus>;
  /** 要求時の状態の世代。要求後に終端や次の run が入っていれば、遅れて届いた応答を捨てる */
  stateSeqRef: RefObject<number>;
  stop: (sessionId: string) => Promise<StopResult>;
  dispatch: Dispatch<ChatAction>;
};

export async function stopRun({
  sessionIdRef,
  opsRef,
  runStatusRef,
  stateSeqRef,
  stop,
  dispatch,
}: StopRunDeps): Promise<void> {
  const id = sessionIdRef.current;
  if (!id) return;
  beginUserOperation(dispatch);
  const ops = opsRef.current;
  // 要求の後に run が終わった / 次の run が始まったかを reducer が判定できるよう、要求時の世代を渡す
  const stateSeq = stateSeqRef.current;
  try {
    const result = await stop(id);
    // 選択が変わった / 終端 resync や新しい要求が入った後の応答は、表示を戻すので捨てる
    if (sessionIdRef.current !== id || opsRef.current !== ops) return;
    // 圧縮中は応答の status (圧縮前の run の値) で解除せず、終端 resync / status に任せる
    if (runStatusRef.current === "compacting") return;
    dispatch({
      type: "setRun",
      runStatus: (result.status || "idle") as RunStatus,
      queueDepth: 0,
      activity: "停止要求を送信しました",
      stateSeq,
    });
  } catch (error) {
    console.error(error);
  }
}

export type ResendUnsentDeps = {
  sessionIdRef: RefObject<string>;
  /** 同一セッション内の操作世代。要求の後に権威ある状態 (終端 resync / 新しい要求) が入っていれば応答を捨てる */
  opsRef: RefObject<number>;
  /** 現在の実行状態。圧縮中の送信キューは compacting のまま見せる */
  runStatusRef: RefObject<RunStatus>;
  /** run が終わった回数。要求の後に run が終わっていれば、その run の値を持つ応答は古い */
  runEndSeqRef: RefObject<number>;
  /** 未送信メッセージの再送。本文はサーバーが保存済みの生テキストを使う */
  resend: (sessionId: string, sendId: string) => Promise<PostMessageResult>;
  /**
   * 権威ある payload を取り直す。応答から状態を確定できない失敗 (通信断など) で、未送信 / 実行中 /
   * 保存済みのどれかをサーバーへ確かめるために使う。取得できなければ false
   */
  recover: () => Promise<boolean>;
  refreshSessions: () => Promise<SessionSummary[] | null>;
  dispatch: Dispatch<ChatAction>;
  setRuntimeStatus: (status: RuntimeStatus) => void;
};

/**
 * 未送信メッセージの再送。ローカルエコーは既にあるので新しく足さず、未送信の表示を送信直後へ戻す。
 * 本文を送り直さない (payload の本文は表示用のマスク済み) ため、サーバーへは送信IDだけを渡す。
 */
export async function resendUnsentMessage(sendId: string, deps: ResendUnsentDeps): Promise<void> {
  const id = deps.sessionIdRef.current;
  if (!id) return;
  beginUserOperation(deps.dispatch);
  deps.dispatch({ type: "resendUnsent", sendId });
  const ops = deps.opsRef.current;
  const runSeq = deps.runEndSeqRef.current;
  try {
    const result = await deps.resend(id, sendId);
    // 選択が変わった / 終端 resync や新しい要求が入った後の応答は、表示を戻すので捨てる
    if (deps.sessionIdRef.current !== id) return;
    if (deps.opsRef.current === ops && deps.runEndSeqRef.current === runSeq) {
      const compacting = deps.runStatusRef.current === "compacting";
      deps.dispatch({
        type: "setRun",
        runStatus: compacting ? "compacting" : "running",
        queueDepth: result.queueDepth,
        activity: result.queued ? (compacting ? "圧縮中…" : "実行中…") : "実行を開始しました",
      });
    }
    void deps.refreshSessions();
  } catch (error) {
    if (deps.sessionIdRef.current !== id) return;
    /**
     * 応答が失われただけの失敗と未受理の失敗は区別できない。まず未送信へ戻し (未確認を送信済みに
     * 見せない)、受理済みの run は reducer が保つ。その上で payload を取り直して確定させる。
     */
    if (deps.opsRef.current === ops) deps.dispatch({ type: "resendFailed", sendId });
    await deps.recover();
    if (deps.sessionIdRef.current !== id) return;
    deps.dispatch({ type: "setActivity", text: messageFor(error) });
    // 400 / 409 は操作の結果 (理由は文言が持つ)。接続状態に倒すのは通信自体の失敗だけ
    if (apiFailureStatus(error) === undefined) deps.setRuntimeStatus(runtimeStatusForError(error));
  }
}

export type DiscardUnsentDeps = {
  sessionIdRef: RefObject<string>;
  /** 破棄が済んだらローカルの未送信バブルも消す */
  discard: (sessionId: string, sendId: string) => Promise<unknown>;
  dispatch: Dispatch<ChatAction>;
};

/** 未送信メッセージの破棄。再送を実行中の分はサーバーが 409 で弾き、理由を状態行へ出す */
export async function discardUnsentMessage(sendId: string, deps: DiscardUnsentDeps): Promise<void> {
  const id = deps.sessionIdRef.current;
  if (!id) return;
  beginUserOperation(deps.dispatch);
  try {
    await deps.discard(id, sendId);
    if (deps.sessionIdRef.current !== id) return;
    deps.dispatch({ type: "unsentDiscarded", sendId });
  } catch (error) {
    if (deps.sessionIdRef.current !== id) return;
    deps.dispatch({ type: "setActivity", text: messageFor(error) });
  }
}

export type CancelQueuedDeps = {
  sessionIdRef: RefObject<string>;
  /**
   * 権威ある payload の世代 (useSessions の applySnapshot が進める)。要求より後に payload を
   * 適用済みなら、この成功応答は古いので適用しない
   */
  snapshotSeqRef: RefObject<number>;
  /** 取り消しが済んだらローカルの待機表示も未送信へ切り替える */
  cancel: (sessionId: string, sendId: string) => Promise<unknown>;
  /**
   * 権威ある payload を取り直す。実行開始 (409) / 別タブの先取り (404) は状態が変わっており、
   * バブルの状態をサーバーへ委ねるために使う
   */
  recover: () => Promise<unknown>;
  dispatch: Dispatch<ChatAction>;
};

/**
 * 待機キュー中のメッセージを 1 件だけ取り消す。実行中のターンは止めない。成功応答では状態行を
 * 触らない (件数の正は resync の payload)。409 / 404 は理由を状態行の下の 1 行に残して payload を取り直す。
 */
export async function cancelQueuedMessage(sendId: string, deps: CancelQueuedDeps): Promise<void> {
  const id = deps.sessionIdRef.current;
  if (!id) return;
  beginUserOperation(deps.dispatch);
  const snapshotSeq = deps.snapshotSeqRef.current;
  try {
    await deps.cancel(id, sendId);
    if (deps.sessionIdRef.current !== id) return;
    // 要求の後に payload (取消の resync や、別タブが同じ run を再送した resync) を適用済みなら、
    // 取り消しを未送信へ落とすと待機へ戻った最新の状態を巻き戻す。表示は payload に委ねる
    if (deps.snapshotSeqRef.current !== snapshotSeq) return;
    deps.dispatch({ type: "queueCanceled", sendId });
  } catch (error) {
    if (deps.sessionIdRef.current !== id) return;
    const status = apiFailureStatus(error);
    // 取り直しを先に終わらせる。resync は活動文言を空にするため、後に理由を出す
    if (status === 409 || status === 404) await deps.recover();
    if (deps.sessionIdRef.current !== id) return;
    // 理由は活動文言 (activity) ではなく操作の結果の 1 行に出す。resync / status は activity を
    // 上書きするため、同じ行に置くと押した結果が直後に読めなくなる
    deps.dispatch({ type: "notice", text: messageFor(error) });
  }
}

export type AnswerQuestionDeps = {
  sessionIdRef: RefObject<string>;
  /** 権威ある状態を取り直す (409: 別タブが先に回答 / 404: 停止・再起動で質問が消えた) */
  recover: () => Promise<unknown>;
  answer: (sessionId: string, toolCallId: string, answers: AskUserAnswer[]) => Promise<{ ok: true }>;
};

/**
 * ask_user の回答。成功しても tool_end が届くまではカード側が手元の入力を記録として見せる。
 * 状態が変わっている可能性のある失敗では取り直しを併せて起こす。
 */
export async function answerChatQuestion(
  toolCallId: string,
  answers: AskUserAnswer[],
  deps: AnswerQuestionDeps,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const id = deps.sessionIdRef.current;
  if (!id) return { ok: false, error: "会話がありません" };
  try {
    const result = await deps.answer(id, toolCallId, answers);
    if (deps.sessionIdRef.current !== id) return { ok: false, error: "会話が切り替わりました" };
    return result;
  } catch (error) {
    const status = apiFailureStatus(error);
    if (status === 409 || status === 404) void deps.recover();
    return { ok: false, error: messageFor(error) };
  }
}

export type ApproveNetworkAccessDeps = {
  sessionIdRef: RefObject<string>;
  /** モードが deny に変わった / 会話が消えたときに、カードの表示を権威ある状態へ戻す */
  recover: () => Promise<unknown>;
  approve: (sessionId: string, host: string) => Promise<ApproveNetworkAccessResponse>;
};

/**
 * 拒否済みの承認カードから許可へ変える。モデルを介さないので、カードに出ている接続先だけを送る。
 * すでに失敗したコマンドは再実行されないため、カード側は結果と再実行の要否を出す。
 */
export async function approveDeniedNetworkAccess(
  host: string,
  deps: ApproveNetworkAccessDeps,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const id = deps.sessionIdRef.current;
  if (!id) return { ok: false, error: "会話がありません" };
  try {
    await deps.approve(id, host);
    if (deps.sessionIdRef.current !== id) return { ok: false, error: "会話が切り替わりました" };
    return { ok: true };
  } catch (error) {
    const status = apiFailureStatus(error);
    if (status === 409 || status === 404) void deps.recover();
    return { ok: false, error: messageFor(error) };
  }
}

export type CompactChatDeps = {
  sessionIdRef: RefObject<string>;
  /** 同一セッション内の操作世代。要求とともに進め、応答適用時に一致を確認する */
  opsRef: RefObject<number>;
  compact: (sessionId: string) => Promise<SessionCompactionResult>;
  dispatch: Dispatch<ChatAction>;
  setRuntimeStatus: (status: RuntimeStatus) => void;
};

/**
 * 手動圧縮。状態の正は SSE (開始 / 終端 resync と status) とし、応答は SSE が届かない場合の
 * 補助に留める。要求より後に終端 resync や別の操作が入っていたら、遅れて届いた応答で表示を戻さない。
 */
export async function compactChat({
  sessionIdRef,
  opsRef,
  compact,
  dispatch,
  setRuntimeStatus,
}: CompactChatDeps): Promise<void> {
  const id = sessionIdRef.current;
  if (!id) return;
  beginUserOperation(dispatch);
  const ops = (opsRef.current += 1);
  try {
    await compact(id);
  } catch (error) {
    if (sessionIdRef.current !== id || opsRef.current !== ops) return;
    const status = runtimeStatusForError(error);
    dispatch({ type: "setActivity", text: status.detail || status.text });
    // 400 / 409 / 500 は操作の結果 (理由は終端 status が配る)。接続状態に倒すのは通信自体の失敗だけ
    if (apiFailureStatus(error) === undefined) setRuntimeStatus(status);
  }
}

export type ResetContextChatDeps = {
  sessionIdRef: RefObject<string>;
  reset: (sessionId: string, request: { historyTail: string }) => Promise<SessionContextResetResponse>;
  dispatch: Dispatch<ChatAction>;
};

/**
 * 文脈のリセット。成功の表示は SSE の resync (境界の区切りと件数) が担い、応答では何も書き換えない。
 * 操作した会話が開いたままなら、失敗の理由と、設定を反映できなかったことだけを出す。
 */
export async function resetContextChat(
  { sessionIdRef, reset, dispatch }: ResetContextChatDeps,
  historyTail: string,
): Promise<void> {
  const id = sessionIdRef.current;
  if (!id) return;
  beginUserOperation(dispatch);
  try {
    const { agentRefreshFailed } = await reset(id, { historyTail });
    if (agentRefreshFailed && sessionIdRef.current === id) {
      // activity に出すと、応答より後に届いた resync が消す
      dispatch({
        type: "notice",
        text: "コンテキストをクリアしましたが、エージェントの最新の設定を反映できませんでした。入力欄でエージェントを選び直すと、もう一度反映します",
      });
    }
  } catch (error) {
    if (sessionIdRef.current !== id) return;
    dispatch({ type: "setActivity", text: `コンテキストをクリアできませんでした。${messageFor(error)}` });
  }
}

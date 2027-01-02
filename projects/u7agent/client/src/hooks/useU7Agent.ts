import {
  checkGithubCommentPost,
  checkGithubPublication,
  checkGithubIssuePost,
  checkGithubReviewPost,
  getGithubIssuePost,
  getGithubCommentPost,
  getGithubPublication,
  getGithubReviewPost,
} from "../api/github";
import { useCallback, useEffect, useEffectEvent, useReducer, useRef, useState, useMemo } from "react";
import { getHealth } from "../api/runtime";
import { useSpaceApi } from "../SpaceContext";
import { attachmentRejection, attachmentsForSend, attachmentsForSession, type Attachment } from "../lib/attachments";
import { messageFor } from "../lib/errors";
import { entryResolvedInitially } from "../lib/route";
import { deriveComposerSettings } from "../lib/composerSettings";
import type { AskUserAnswer, RunStatus, SessionSummary } from "../types";
import { initialChatState } from "../lib/chatState";
import { chatReducer } from "./chatReducer";
import { runtimeStatusForError } from "./runtimeStatus";
import {
  answerChatQuestion,
  approveDeniedNetworkAccess,
  cancelQueuedMessage,
  discardUnsentMessage,
  resendUnsentMessage,
  sendChatMessage,
  stopRun,
} from "./sessionActions";
import { useArchiveSettings } from "./useArchiveSettings";
import { useSharedContentExclusions } from "./useSharedContentExclusions";
import { useNotifications } from "./useNotifications";
import { useRuntimeCatalog } from "./useRuntimeCatalog";
import { useServeStatus } from "./useServeStatus";
import { useSessionSkills } from "./useSessionSkills";
import { useSessionDiagnostics } from "./useSessionDiagnostics";
import { useSessions, type PendingEntry } from "./useSessions";

/**
 * 画面 (App) から見た facade。実装は責務ごとに分ける: health / catalog は useRuntimeCatalog、
 * session と SSE は useSessions、送信 / 停止は sessionActions。
 */
export type UseU7AgentOptions = {
  /** `/s/<id>` が指定する会話。一覧のロード後にこの会話だけを選ぶ */
  pendingSessionId?: string;
};

export type SendMessageOptions = {
  /**
   * 添付チップを送り、送れたら消費するか (既定 true)。失敗の再実行は固定文言だけを送るため false にし、
   * 編集中のチップを次のランへ巻き込まない。
   */
  includeAttachments?: boolean;
  /**
   * 定型プロンプトを結合する前の本文。一覧のタイトルを固定文ではなく個別の依頼から作るために送る
   * (省略時はサーバーが送信本文を使う)。
   */
  titleSource?: string;
  /** 送信済みメッセージの送り直し。最後の user メッセージをこの送信IDで置き換える */
  replaceSendId?: string;
  /** POST が成功した直後のフック (編集モードの終了など) */
  onSent?: () => void;
  /** POST が失敗したときのフック (編集内容の復元など) */
  onFailed?: () => void;
};

export function useU7Agent({ pendingSessionId }: UseU7AgentOptions = {}) {
  const {
    answerQuestion: answerQuestionApi,
    approveGithub,
    declineGithub,
    getPullRequestDiff,
    retryPullRequest,
    approveNetworkAccess: approveNetworkAccessApi,
    cancelQueuedMessage: cancelQueuedApi,
    discardUnsentMessage: discardUnsentApi,
    postMessage,
    resendMessage,
    stopSession,
    uploadSessionFile,
  } = useSpaceApi();
  const [chat, dispatch] = useReducer(chatReducer, initialChatState);
  /**
   * URL が指定した会話の解決状態。未解決の間は URL を保ち、解決してから未選択の `/` へ畳ませる
   * (同期は App の Effect。初期値は mount 時の URL だけで決め、同期が URL を書いても巻き戻さない)
   */
  const [entryResolved, setEntryResolved] = useState(() => entryResolvedInitially(pendingSessionId));
  // 履歴の追加取得が読むカーソル。reducer が適用したページの値だけを持ち、gap で保留した
  // ページの nextCursor を持ち込まない
  const historyStateRef = useRef(chat.history);
  historyStateRef.current = chat.history;
  const [sending, setSending] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // 追加 / 削除 / 完了を同期的に読む (同時に選んだファイルの件数検査をすり抜けないため)
  const attachmentsRef = useRef<Attachment[]>(attachments);
  const attachmentSeqRef = useRef(0);

  const commitAttachments = useCallback((update: (prev: Attachment[]) => Attachment[]) => {
    const next = update(attachmentsRef.current);
    attachmentsRef.current = next;
    setAttachments(next);
  }, []);

  const {
    health,
    versionMismatch,
    catalog,
    agents,
    runtimeStatus,
    setRuntimeStatus,
    agentId,
    setAgentId,
    selectedAgent,
    loadCatalog,
    /** 並べ替えの確定順を共有カタログへ即時反映する入口（設定 → エージェント） */
    applyAgentOrder,
    /** 並べ替えの確定順を共有カタログへ即時反映する入口（設定 → 定型プロンプト） */
    applyPromptOrder,
    refreshHealth,
    applyHealth,
  } = useRuntimeCatalog({ dispatch });
  // 通知設定はナビの ⚠ にも使うため、設定ページを開いていなくても facade が読み込む
  const notifications = useNotifications();
  // アーカイブの除外名はツリーの行の出し分けにも使うため、同じく facade が持つ
  const archiveSettings = useArchiveSettings();
  // 共有の除外名は 設定 → 共有「公開の除外」のタブへ App から prop で渡す（他の設定画面と同じく facade が 1 つ持つ）
  const sharedContentExclusions = useSharedContentExclusions();
  const {
    sessions,
    sessionsLoaded,
    sessionsFetch,
    sessionId,
    sessionIdRef,
    /** SSE の受信記録 (診断のスナップショットが読む) */
    eventLog,
    selectionSeqRef,
    sessionOpsRef,
    snapshotSeqRef,
    cwd,
    fileRefRequest,
    requestFileRef,
    ackFileRef,
    fileRefSwitchSeq,
    preselection,
    settingsChanging,
    notify,
    pinnedError,
    refreshSessions,
    refreshSessionsNow,
    reloadSessions,
    selectSession,
    newChat,
    ensureSession,
    deleteSession,
    handoffSession,
    forkSession,
    clearHistory,
    renameSession,
    reselectIfMissing,
    restoreSession,
    changeModel,
    changeThinkingLevel,
    changeNetworkApproval,
    networkApprovalChanging,
    changeGithubPublish,
    githubPublishChanging,
    changeSessionAgent,
    compactSession,
    resetContext,
    loadOlderHistory,
    fillHistoryGap,
    toggleNotify,
    togglePinned,
    resyncSession,
  } = useSessions({
    dispatch,
    agentId,
    agents,
    setAgentId,
    historyStateRef,
    refreshHealth,
    setRuntimeStatus,
  });

  const stopVisible = chat.runStatus === "running" || chat.runStatus === "compacting" || chat.queueDepth > 0; // await を挟む判定 (送信 / 停止の応答) が、最新の状態を ref から読むために使う
  const runStatusRef = useRef<RunStatus>(chat.runStatus);
  runStatusRef.current = chat.runStatus;
  // run の終了回数も同じ用途 (要求の後に run が終わった送信の応答を捨てる)
  const runEndSeqRef = useRef(chat.runEndSeq);
  runEndSeqRef.current = chat.runEndSeq;
  // 待機状態の世代。要求後に届いた resync / 終端 / 待機の変化で古い待機スナップショットを捨てる
  const stateSeqRef = useRef(chat.stateSeq);
  stateSeqRef.current = chat.stateSeq;

  // セッションのスキル一覧 (`/skill:` の入力補助)。新規チャットは選択中のエージェントで
  // プレビューし、カタログ (エージェント定義) の読み込みまでは取得先が確定しない
  const { state: sessionSkills, revalidate: revalidateSessionSkills } = useSessionSkills({
    sessionId,
    sessionAgentKey: chat.sessionAgentSkillsKey ?? "",
    agentId,
    enabled: Boolean(sessionId) || Boolean(selectedAgent),
  });

  // サービスの状態は会話ごとの値なので、選択中の id で取り直す (切替時の古い応答は hook が捨てる)
  const serve = useServeStatus({ sessionId });

  /** 1 ファイル = 1 チップ。作成 (セッション確定) 後にアップロードし、失敗もチップで見せる */
  const uploadOne = useCallback(
    async (file: File): Promise<void> => {
      const id = String((attachmentSeqRef.current += 1));
      let targetId: string;
      try {
        targetId = await ensureSession();
      } catch (error) {
        commitAttachments((prev) => [
          ...prev,
          {
            id,
            sessionId: sessionIdRef.current,
            name: file.name,
            size: file.size,
            status: "error",
            error: messageFor(error),
          },
        ]);
        return;
      }
      const rejection = attachmentRejection(file, attachmentsRef.current.length);
      if (rejection) {
        commitAttachments((prev) => [
          ...prev,
          { id, sessionId: targetId, name: file.name, size: file.size, status: "error", error: rejection },
        ]);
        return;
      }
      commitAttachments((prev) => [
        ...prev,
        { id, sessionId: targetId, name: file.name, size: file.size, status: "uploading" },
      ]);
      try {
        const uploaded = await uploadSessionFile(targetId, file);
        commitAttachments((update) =>
          update.map((item) => (item.id === id ? { ...item, status: "done", path: uploaded.path } : item)),
        );
      } catch (error) {
        commitAttachments((update) =>
          update.map((item) => (item.id === id ? { ...item, status: "error", error: messageFor(error) } : item)),
        );
      }
    },
    [commitAttachments, ensureSession, sessionIdRef],
  );

  /** 選択 / D&D で受け取ったファイルを追加する。検査は 1 ファイルずつ行う */
  const attachFiles = useCallback(
    (files: File[]): void => {
      for (const file of files) void uploadOne(file);
    },
    [uploadOne],
  );

  const removeAttachment = useCallback(
    (id: string): void => {
      commitAttachments((prev) => prev.filter((item) => item.id !== id));
    },
    [commitAttachments],
  );

  // セッション切替でチップを残さない (アップロード済みのファイルは作業フォルダに残す)
  useEffect(() => {
    commitAttachments((prev) => {
      const kept = prev.filter((item) => item.sessionId === sessionIdRef.current);
      return kept.length === prev.length ? prev : kept;
    });
  }, [sessionId, commitAttachments, sessionIdRef]);

  // 最新ページが保持分と繋がらない (別タブで limit 以上追記された / 分岐が変わった) ときは、
  // 欠落区間を取り直してから保留中の最新ページを適用する
  const gapCursor = chat.history.gapCursor;
  useEffect(() => {
    if (!gapCursor) return;
    void fillHistoryGap(gapCursor);
  }, [gapCursor, fillHistoryGap]);

  // 切り分け用のダンプ (このタブの状態 + サーバーの記録)。入口は 設定 → ランタイム の診断タブと
  // window.u7agentDebug (ui を増やさない)。ここで 1 つだけ作って文脈で配る
  const diagnostics = useSessionDiagnostics({ chat, openSessionId: sessionId, recorder: eventLog });

  const sendMessage = useCallback(
    async (text: string, options: SendMessageOptions = {}): Promise<void> => {
      const includeAttachments = options.includeAttachments ?? true;
      // 切替直後は古いセッションのチップが state に残っているため、描画と同じ規則で絞ってから送る。
      // 再実行 (includeAttachments=false) はチップを読まず、送信も消費もしない
      const { pending, paths, sentIds } = attachmentsForSend(
        attachmentsRef.current,
        sessionIdRef.current,
        includeAttachments,
      );
      // アップロード中 / 失敗のチップがある間は送らない (Composer でも止める)
      if (pending.some((item) => item.status !== "done")) return;
      await sendChatMessage(text, {
        health,
        ...(options.titleSource === undefined ? {} : { titleSource: options.titleSource }),
        busy: sending || settingsChanging,
        sessionIdRef,
        opsRef: sessionOpsRef,
        runStatusRef,
        runEndSeqRef,
        stateSeqRef,
        ensureSession,
        // 送信後の取り直しは、送信前の一覧を返した要求に相乗りさせない (タイトルをすぐ反映する)
        refreshSessions: refreshSessionsNow,
        post: postMessage,
        attachments: paths,
        // 送れたときだけチップを消す (失敗したファイルは作業フォルダに残るが、送信前に消さない)。
        // 再実行は編集中のチップを消費しないので onSent を渡さない
        onSent: () => {
          if (includeAttachments) commitAttachments((prev) => prev.filter((item) => !sentIds.includes(item.id)));
          options.onSent?.();
        },
        ...(options.onFailed === undefined ? {} : { onFailed: options.onFailed }),
        ...(options.replaceSendId === undefined ? {} : { replaceSendId: options.replaceSendId }),
        dispatch,
        setSending,
        setRuntimeStatus,
      });
    },
    [
      commitAttachments,
      dispatch,
      ensureSession,
      health,
      refreshSessionsNow,
      sending,
      sessionIdRef,
      sessionOpsRef,
      settingsChanging,
      setRuntimeStatus,
      runEndSeqRef,
    ],
  );

  const stopAgent = useCallback(async (): Promise<void> => {
    await stopRun({
      sessionIdRef,
      opsRef: sessionOpsRef,
      runStatusRef,
      stateSeqRef,
      stop: stopSession,
      dispatch,
    });
  }, [dispatch, sessionIdRef, sessionOpsRef, stateSeqRef]);

  /** 未送信メッセージの再送 (サーバーが保存済みの本文を使う)。送信IDは変わらない */
  const resendUnsent = useCallback(
    async (sendId: string): Promise<void> => {
      await resendUnsentMessage(sendId, {
        sessionIdRef,
        opsRef: sessionOpsRef,
        runStatusRef,
        runEndSeqRef,
        resend: resendMessage,
        recover: resyncSession,
        refreshSessions: refreshSessionsNow,
        dispatch,
        setRuntimeStatus,
      });
    },
    [dispatch, refreshSessionsNow, resyncSession, runEndSeqRef, sessionIdRef, sessionOpsRef, setRuntimeStatus],
  );

  /** 未送信メッセージの破棄。再送が実行中の分はサーバーが 409 で拒否する */
  const discardUnsent = useCallback(
    async (sendId: string): Promise<void> => {
      await discardUnsentMessage(sendId, { sessionIdRef, discard: discardUnsentApi, dispatch });
    },
    [dispatch, sessionIdRef],
  );

  /** 待機キュー中の 1 件の取り消し。実行中のターンは止めず、409 / 404 は取り直しへ収束させる */
  const cancelQueued = useCallback(
    async (sendId: string): Promise<void> => {
      await cancelQueuedMessage(sendId, {
        sessionIdRef,
        snapshotSeqRef,
        cancel: cancelQueuedApi,
        recover: resyncSession,
        dispatch,
      });
    },
    [dispatch, resyncSession, sessionIdRef, snapshotSeqRef],
  );

  /** ask_user の回答。409 / 404 は別タブの回答や停止で状態が変わっているため取り直しへ収束させる */
  const answerQuestion = useCallback(
    (toolCallId: string, answers: AskUserAnswer[]) =>
      answerChatQuestion(toolCallId, answers, {
        sessionIdRef,
        recover: resyncSession,
        answer: answerQuestionApi,
      }),
    [resyncSession, sessionIdRef],
  );

  /** 拒否済みの承認カードから許可へ変える。回答待ちではなく、押したホストだけを送る */
  const approveNetworkAccess = useCallback(
    (host: string) =>
      approveDeniedNetworkAccess(host, {
        sessionIdRef,
        recover: resyncSession,
        approve: approveNetworkAccessApi,
      }),
    [resyncSession, sessionIdRef],
  );

  /** GitHub の承認カードから呼ぶ操作。開いている会話に束縛する */
  const githubCard = useMemo(
    () => ({
      sessionId,
      loadDiff: async (toolCallId: string, publicationId: string) =>
        (await getPullRequestDiff(sessionId, toolCallId, publicationId)).diff,
      approve: (toolCallId: string, publicationId: string, pin: string) =>
        approveGithub(sessionId, toolCallId, { publicationId, pin }),
      decline: (toolCallId: string, publicationId: string) => declineGithub(sessionId, toolCallId, publicationId),
      state: getGithubPublication,
      check: checkGithubPublication,
      commentState: getGithubCommentPost,
      checkComments: checkGithubCommentPost,
      reviewState: getGithubReviewPost,
      checkReview: checkGithubReviewPost,
      issueState: getGithubIssuePost,
      checkIssue: checkGithubIssuePost,
      retry: (publicationId: string, pin: string) => retryPullRequest(sessionId, publicationId, pin),
    }),
    [approveGithub, declineGithub, getPullRequestDiff, retryPullRequest, sessionId],
  );

  /**
   * 会話の全削除の後に、会話の一覧を取り直し、開いていた会話が消えていれば表示を移す。
   * 一覧が取れなければ再選択は次の一覧 (ポーリング / SSE) に任せる。
   */
  const resyncConversations = useCallback(async (): Promise<void> => {
    const list = await refreshSessionsNow();
    if (list) await reselectIfMissing(list);
  }, [refreshSessionsNow, reselectIfMissing]);

  /**
   * まだ解決していない、URL が指定した会話 (`/s/<id>`)。一覧の取得に成功した時点で 1 度だけ解決する。
   * 起動時の取得が失敗しても、次に届いた一覧 (4 秒のポーリング) で解決できるよう URL は保つ。
   */
  const pendingEntryRef = useRef<PendingEntry | null>(null);
  const resolvePendingEntry = useEffectEvent(async (list: SessionSummary[], isCurrent: () => boolean) => {
    const pending = pendingEntryRef.current;
    if (!pending) return;
    // 先に消す (ポーリングと起動処理が同じ一覧で二重に解決しないように)
    pendingEntryRef.current = null;
    await restoreSession(list, isCurrent, pending);
    if (!isCurrent()) return;
    // 見つからない / 取得に失敗した場合も含めて、URL が指定した会話の結果が出た時点で解決済みにする
    setEntryResolved(true);
  });

  const boot = useEffectEvent(async (isCurrent: () => boolean) => {
    try {
      // 保留の入口は、起動処理を始めた時点の選択世代と比べる。ここを最初の await の後ろに置くと、
      // health / catalog の待ちの間の選択を、遅れて届いた URL の会話が奪う
      pendingEntryRef.current = pendingSessionId
        ? { sessionId: pendingSessionId, selection: selectionSeqRef.current }
        : null;
      const h = await getHealth();
      if (!isCurrent()) return;
      applyHealth(h);
      await loadCatalog(isCurrent);
      if (!isCurrent()) return;
      const list = await refreshSessions(isCurrent);
      if (!isCurrent()) return;
      if (pendingSessionId) {
        // 一覧が取れなかったときは入口を解決しない (空の成功として解決せず、届いた一覧で解決する)
        if (list) await resolvePendingEntry(list, isCurrent);
      }
    } catch (error) {
      if (!isCurrent()) return;
      const status = runtimeStatusForError(error);
      setRuntimeStatus({ ...status, text: status.authRequired ? status.text : "サーバー未接続" });
      dispatch({ type: "setActivity", text: status.detail || status.text });
    }
  });

  useEffect(() => {
    let cancelled = false;
    void boot(() => !cancelled);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const isCurrent = () => !cancelled;
    const timer = window.setInterval(() => {
      void refreshSessions(isCurrent).then((list) => {
        // 一覧が届いたら、起動時に取得できなかった入口をここで解決する
        if (list) void resolvePendingEntry(list, isCurrent);
      });
      // サービスの状態も同じリズムで取り直す (起動の期限つきプローブはクライアントで待たない)
      void serve.refresh();
    }, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [refreshSessions, serve.refresh]);

  const composerSettings = deriveComposerSettings({
    health,
    selectedAgent,
    sessionAgent: agents.find((agent) => agent.id === chat.sessionAgentId),
    sessionId,
    preselection,
    chat,
    sending,
    settingsChanging,
    stopVisible,
  });

  return {
    chat,
    dispatch,
    /** 診断情報の操作 (コピー / 生ログ / window.u7agentDebug)。設定 → ランタイムの診断タブが使う */
    diagnostics,
    health,
    catalog,
    agents,
    sessions,
    sessionsLoaded,
    /** 一覧の取得状態 (初回未取得 / 取得中 / 失敗 / 最終成功時刻)。サイドバーと実行状況が共有する */
    sessionsFetch,
    sessionId,
    /** 選択中セッションの最新値 (state より先に進む)。要求の登録と同じ値を見る用途に限る */
    sessionIdRef,
    /** URL が指定した会話の解決状態。未解決の間は同期 Effect が URL を保つ (lib/route.ts の sessionPath) */
    entryResolved,
    agentId,
    setAgentId,
    runtimeStatus,
    /** 版ずれの案内を出すかの唯一の判定結果 (health を 1 か所で比べた結果) */
    versionMismatch,
    cwd,
    fileRefRequest,
    requestFileRef,
    ackFileRef,
    /** 選択の切替世代。await を挿む確認 (ファイル参照) の結果を失効させる判定に使う */
    fileRefSwitchSeq,
    /**
     * 利用者が会話を選び直した世代 (newChat / selectSession)。未作成チャットの添付が会話を暗黙に作ったときは
     * 進まないため、入力欄の下書き (定型プロンプトのチップ) を同じ会話の続きとして残す判定に使える
     */
    selectionSeqRef,
    sending,
    settingsChanging,
    preselection,
    composerSettings,
    selectedAgent,
    stopVisible,
    sessionSkills,
    revalidateSessionSkills,
    notifications,
    archiveSettings,
    sharedContentExclusions,
    notify,
    pinnedError,
    toggleNotify,
    togglePinned,
    serve,
    attachments: attachmentsForSession(attachments, sessionId),
    loadCatalog,
    applyAgentOrder,
    applyPromptOrder,
    refreshHealth,
    refreshSessions,
    reloadSessions,
    selectSession,
    newChat,
    sendMessage,
    attachFiles,
    removeAttachment,
    stopAgent,
    resendUnsent,
    discardUnsent,
    cancelQueued,
    answerQuestion,
    githubCard,
    approveNetworkAccess,
    compactSession,
    resetContext,
    loadOlderHistory,
    deleteSession,
    handoffSession,
    forkSession,
    clearHistory,
    renameSession,
    resyncConversations,
    changeModel,
    changeThinkingLevel,
    changeNetworkApproval,
    networkApprovalChanging,
    changeGithubPublish,
    githubPublishChanging,
    changeSessionAgent,
  };
}

export type U7Agent = ReturnType<typeof useU7Agent>;

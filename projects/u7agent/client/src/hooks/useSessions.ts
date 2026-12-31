import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Dispatch, RefObject } from "react";
import { ApiError } from "../api/http";
import { useSpace } from "../SpaceContext";
import type { ChatHistoryState } from "../lib/chatTypes";
import { anchorWorkingTime } from "../lib/activity";
import { adoptKnownAgentId } from "../lib/agentSelection";
import { messageFor } from "../lib/errors";
import { createFileRefRequests } from "../lib/fileRefRequest";
import type { FileRefTarget } from "../lib/fileRef";
import { missingLinkNote, type SessionOpenResult } from "../lib/notifications";
import type {
  AgentDef,
  EventEntry,
  Health,
  ModelRef,
  SessionMoveResponse,
  SessionPayload,
  SessionSummary,
  NetworkApproval,
  ThinkingLevel,
} from "../types";
import type { ChatAction } from "../lib/chatState";
import { alwaysCurrent } from "./requestGate";
import { createSessionsFetch } from "../lib/sessionsFetch";
import { sessionsInSpace } from "../lib/spaceSessions";
import { createNotifyCarry, createNotifyToggleRunner } from "./notifyToggle";
import { createPinnedToggleRunner } from "./pinnedToggle";
import { createSessionCreation } from "./sessionCreation";
import { applyChangedGithubPublish, applyChangedNetworkApproval, createPreselection } from "./preselection";
import { applySessionEvent, recoverDecision } from "./sessionStream";
import { createSessionHistory } from "./sessionHistory";
import {
  branchSession,
  clearSessionHistory,
  moveSession,
  removeSession,
  renameSessionTitle,
} from "./sessionOperations";
import { createDiagnosticsRecorder, type DiagnosticsRecorder } from "../lib/diagnostics";
import { applyAgentChange, applySettingsChange, isNewerPayload, type SettingsSelection } from "./settingsChange";
import { compactChat, resetContextChat } from "./sessionActions";
import { nextAfterFailure, nextAfterRemoval } from "./sessionFallback";
import { useSessionEvents } from "./useSessionEvents";
import { useConfirm, useConfirmChoice, usePrompt } from "../components/ConfirmProvider";
import { runtimeStatusForError, type RuntimeStatus } from "./runtimeStatus";

/** 開けなかった理由。サーバーの 409 は「どのファイルが壊れているか」を含む */
function sessionOpenFailureText(error: unknown): string {
  return error instanceof ApiError ? error.message : "セッションを開けませんでした";
}

export type UseSessionsParams = {
  dispatch: Dispatch<ChatAction>;
  agentId: string;
  agents: AgentDef[];
  setAgentId: (id: string) => void;
  /** state の反映を待たず読む (ensureSession が送信時に参照) */
  /** chat 状態の history。追加取得のカーソルは reducer が適用したページの値だけを使う */
  historyStateRef: RefObject<ChatHistoryState>;
  refreshHealth: (isCurrent?: () => boolean) => Promise<Health | null>;
  setRuntimeStatus: (status: RuntimeStatus) => void;
};

/**
 * 起動時に開く、URL が指定した会話。sessionId だけでなく、一覧の要求より前の選択世代も持つ
 * (待機中にユーザーが別の会話を選んでいたら、その選択を奪わないため)。
 */
export type PendingEntry = {
  sessionId: string;
  selection: number;
};

export function useSessions({
  dispatch,
  agentId,
  agents,
  setAgentId,
  historyStateRef,
  refreshHealth,
  setRuntimeStatus,
}: UseSessionsParams) {
  const space = useSpace();
  const {
    compactSession: requestCompaction,
    resetSessionContext: requestContextReset,
    createSession,
    deleteSession: apiDeleteSession,
    getSession,
    getSessionHistory,
    listSessions,
    handoffSession: apiHandoffSession,
    forkSession: apiForkSession,
    clearSessionHistory: apiClearSessionHistory,
    updateSessionAgent,
    updateSessionNetworkApproval,
    updateSessionGithubPublish,
    updateSessionNotify,
    updateSessionPinned,
    updateSessionSettings,
    updateSessionTitle,
  } = space.api;
  const confirm = useConfirm();
  const confirmChoice = useConfirmChoice();
  const prompt = usePrompt();
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [pinnedError, setPinnedError] = useState("");
  // 一覧は全スペースで 1 本。初回未取得 / 取得中 / 成功 / 失敗と最終成功時刻は制御 module が持ち、
  // サイドバーと実行状況の両方が同じ値を見る
  const [sessionsFetch] = useState(() => createSessionsFetch<SessionSummary[]>());
  const sessionsFetchState = useSyncExternalStore(sessionsFetch.subscribe, sessionsFetch.snapshot);
  const [sessionId, setSessionId] = useState("");
  const [cwd, setCwd] = useState<string>("");
  const [settingsChanging, setSettingsChanging] = useState(false);
  const [preselectionCarry] = useState(createPreselection);
  const preselection = useSyncExternalStore(preselectionCarry.subscribe, preselectionCarry.snapshot);
  const [epoch, setEpoch] = useState(0);

  const lastSeqRef = useRef(0);
  /** SSE の世代。payload (snapshot / resync) から更新する */
  const generationRef = useRef("");
  /** 診断用の受信記録。このセッションの SSE が唯一の書き手で、セッション切替で捨てる (lib/diagnostics) */
  const diagnosticsRef = useRef<DiagnosticsRecorder | null>(null);
  if (diagnosticsRef.current === null) diagnosticsRef.current = createDiagnosticsRecorder();
  const diagnostics = diagnosticsRef.current;
  /** newChat / selectSession で選択が変わった世代 (作成待ちの応答で選択を奪わないため) */
  const selectionSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const spaceIdRef = useRef(space.selected.id);
  spaceIdRef.current = space.selected.id;
  const pinnedRequestRef = useRef(updateSessionPinned);
  pinnedRequestRef.current = updateSessionPinned;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      selectionSeqRef.current += 1;
      // スペース切替 (App の作り直し) と unmount の後では、飛んでいる応答を一覧へ適用しない
      sessionsFetch.invalidate();
    };
  }, [sessionsFetch]);
  /**
   * 同一セッション内の操作世代。新しい要求と、compacting を抜けた権威ある状態 (終端 resync /
   * 選択し直し) で進み、遅れて届いた stop / compact の応答を適用しない判定に使う
   */
  const sessionOpsRef = useRef(0);
  /**
   * 権威ある payload を適用した世代。sessionOpsRef と違い圧縮中も進める。待機の送信
   * (pendingSends) は圧縮中にも payload で動くため、後着の応答を捨てる基準を分ける
   */
  const snapshotSeqRef = useRef(0);
  const [sessionCreation] = useState(() => createSessionCreation<string>());
  // ファイル参照の要求。seq の単調増加と pending を store が持ち、破棄は選択が変わる各経路で行う
  const [fileRefRequests] = useState(createFileRefRequests);
  const fileRefRequest = useSyncExternalStore(fileRefRequests.subscribe, fileRefRequests.snapshot);
  // sessionIdRef / sessionsRef は選択・一覧の最新値。await を挟む処理と SSE の適用が state を待たずに読む
  const sessionIdRef = useRef(sessionId);
  const sessionsRef = useRef<SessionSummary[]>([]);
  // 選択中エージェントの変更で未作成チャットの手動選択を捨てる。設定での削除はカタログの正規化
  // (newChat を通らない) で id が変わるため、新しいチャットの入口だけでは拾えない
  useEffect(() => {
    preselectionCarry.syncAgent(agentId);
  }, [agentId, preselectionCarry]);
  // 新規チャットの通知の先行選択。セッション未作成の間だけ持ち、作成の要求時に読む
  const [notifyCarry] = useState(createNotifyCarry);
  const notifyPending = useSyncExternalStore(notifyCarry.subscribe, notifyCarry.snapshot);

  /**
   * 履歴ページの要求世代・カーソル・クリアの検知は制御 module が持ち、ここへは取り直す合図だけを置く。
   * カーソル (nextCursor / hasMore) の正は reducer の history なので、その ref を渡す。
   */
  const historyRequestRef = useRef(getSessionHistory);
  historyRequestRef.current = getSessionHistory;
  const [history] = useState(() =>
    createSessionHistory({
      sessionIdRef,
      historyStateRef,
      requestPage: (id, before) => historyRequestRef.current(id, before === undefined ? {} : { before }),
      dispatch,
    }),
  );

  /**
   * 一覧を取り直す。取得できなければ null を返して前回の一覧を保つ (空の成功と区別できないと
   * `/s/<id>` を「会話なし」に解決する)。取得は共有の制御で 1 本のまま、遅い応答でも初回成功を捨てない。
   */
  const refreshSessions = useCallback(
    async (isCurrent = alwaysCurrent, supersede = false): Promise<SessionSummary[] | null> => {
      const list = await sessionsFetch.load(
        {
          fetch: async () => anchorWorkingTime((await listSessions()).sessions, Date.now(), sessionsRef.current),
          apply: (next) => {
            sessionsRef.current = next;
            setSessions(next);
          },
        },
        { supersede },
      );
      // 呼び出し元の lifecycle が終わっていれば、応答を成功として返さない (適用は制御が 1 回だけ行う)
      return list !== null && isCurrent() ? list : null;
    },
    [sessionsFetch],
  );
  /**
   * 作成 / 削除 / 移動 / 送信の直後の取り直し。飛んでいる古い一覧を追い越す
   * (自動のポーリング / SSE は `refreshSessions` で相乗りさせる)。
   */
  const refreshSessionsNow = useCallback(
    (isCurrent = alwaysCurrent) => refreshSessions(isCurrent, true),
    [refreshSessions],
  );
  /** 利用者の「再読み込み」。成否を返し、失敗の通知と成功の通知を分ける (自動更新では呼ばない) */
  const reloadSessions = useCallback(
    async (): Promise<boolean> => (await refreshSessions()) !== null,
    [refreshSessions],
  );
  const applySnapshot = useCallback(
    (incoming: SessionPayload) => {
      // 同じ会話で履歴世代が変わっていたら、旧カーソル・旧バブル・取得中の旧ページを捨て、
      // payload に残る旧メッセージを適用しない (表示はクリア後の履歴を取り直して正とする)
      const payload = history.acceptPayload(incoming);
      lastSeqRef.current = payload.lastSeq || 0;
      generationRef.current = payload.eventGeneration || "";
      // payload の適用はセッションを開いた合図でもある。対象を合わせてカーソルを seed し、
      // SSE が 1 件も届いていない間でも相関キーが埋まるようにする (切替では保持分を捨てる)
      diagnostics.seedCursor(payload.sessionId, generationRef.current, lastSeqRef.current);
      // 表示する cwd は payload.cwd (root 相対) だけを正とする。health.cwd は root の絶対パスで、
      // ファイル画面の tree root (= GET /api/files の path) とは単位が違う
      setCwd(payload.cwd || "");
      // 権威ある状態が届いた。圧縮を抜けたなら、進行中の同期応答は古いので捨てる
      if (payload.status !== "compacting") sessionOpsRef.current += 1;
      snapshotSeqRef.current += 1;
      dispatch({ type: "resync", payload, receivedAt: Date.now() });
      // 表示の正は全履歴ページ。ここでは状態だけを同期し、最新ページを別途取り直す
      void history.refresh(payload.sessionId);
      // 圧縮は run の開始 / 終了を伴わないため、一覧の「圧縮中」がポーリング (4 秒) まで古いままになる。
      // 一覧とずれたときだけ取り直す (毎回叩かない)
      const listed = sessionsRef.current.find((item) => item.sessionId === payload.sessionId);
      const listedCompacting = listed?.status === "compacting";
      // AI 要約でタイトル / 試行が後から変わると一覧の行だけが古いままになるため、ずれたときは取り直す
      const listedAttempt = listed?.titleSummary?.attempt;
      const payloadAttempt = payload.titleSummary.attempt;
      const attemptChanged =
        listed !== undefined &&
        (listedAttempt?.runId !== payloadAttempt?.runId || listedAttempt?.state !== payloadAttempt?.state);
      if (
        (payload.status === "compacting") !== listedCompacting ||
        (listed && listed.title !== payload.title) ||
        attemptChanged
      ) {
        void refreshSessions();
      }
    },
    [dispatch, history, refreshSessions],
  );

  /**
   * 権威ある payload を取り直して適用する。応答から状態を確定できない失敗 (再送の通信断など) の
   * 回復に使う。取得できなければ何もしない (次の resync に任せる)。
   */
  /**
   * 権威ある payload を取り直して適用する (再送の通信断など、応答から状態を確定できない失敗の回復)。
   * 取得中に新しい SSE が届いていたら古い snapshot を適用せず true (世代が変わった / 失敗は false)。
   */
  const resyncSession = useCallback(async (): Promise<boolean> => {
    const id = sessionIdRef.current;
    if (!id) return false;
    const generation = generationRef.current;
    const seq = lastSeqRef.current;
    try {
      const payload = await getSession(id);
      if (sessionIdRef.current !== id) return false;
      const decision = recoverDecision({
        generation,
        seq,
        currentGeneration: generationRef.current,
        currentSeq: lastSeqRef.current,
        payloadGeneration: payload.eventGeneration,
        payloadSeq: payload.lastSeq,
      });
      // 別世代 (再起動) の payload は適用しない。取得中に新しいイベントが入っていた / 応答が既知の
      // 位置より古いときは、すでに新しい状態があるので適用せず回復済みとして返す
      if (decision === "stale") return false;
      if (decision === "superseded") return true;
      applySnapshot(payload);
      return true;
    } catch {
      // 取れなければ次の resync に任せる
      return false;
    }
  }, [applySnapshot, sessionIdRef]);

  const applySelectedSession = useCallback(
    (payload: SessionPayload) => {
      if (!mountedRef.current) return;
      // 切替待機中に旧セッションの本文から作られた要求を、確定時にも落とす (開始時の破棄だけでは残る)
      if (sessionIdRef.current !== payload.sessionId) fileRefRequests.clear();
      // 旧セッションのカーソルを持ち越さない (in-flight の応答も世代で無効化する)
      history.discard();
      sessionIdRef.current = payload.sessionId;
      setSessionId(payload.sessionId);
      // 復元したセッションの agent はカタログに無いことがある (削除済み / ID 変更)。
      // 選択に残すと次のセッション作成が 400 になるので、既知のときだけ採用する
      const snapshotAgentId = adoptKnownAgentId(agents, payload.agent?.id, agentId);
      if (snapshotAgentId !== agentId) setAgentId(snapshotAgentId);
      applySnapshot(payload);
      setEpoch((e) => e + 1); // lastSeq を更新してから SSE を張り直す
    },
    [agentId, agents, applySnapshot, fileRefRequests, history, setAgentId],
  );

  const applyNotify = useCallback((id: string, notify: boolean): void => {
    // await を挟む処理 (連打の 2 回目) が古い値を読まないよう、ref と state を同時に更新する
    sessionsRef.current = sessionsRef.current.map((item) => (item.sessionId === id ? { ...item, notify } : item));
    setSessions((prev) => prev.map((item) => (item.sessionId === id ? { ...item, notify } : item)));
  }, []);

  const applyPinned = useCallback((id: string, pinned: boolean): void => {
    sessionsRef.current = sessionsRef.current.map((item) => (item.sessionId === id ? { ...item, pinned } : item));
    setSessions((prev) => prev.map((item) => (item.sessionId === id ? { ...item, pinned } : item)));
  }, []);

  /** 一覧のタイトルを差し替える。応答の正規化後タイトルを正とし、次のポーリングでも同じ値になる */
  const applyTitle = useCallback((id: string, title: string): void => {
    sessionsRef.current = sessionsRef.current.map((item) => (item.sessionId === id ? { ...item, title } : item));
    setSessions((prev) => prev.map((item) => (item.sessionId === id ? { ...item, title } : item)));
  }, []);

  // 通知トグルの実行は 1 つだけ作る (会話ごとの直列化と「最新の要求だけを反映する」判定を跨いで保つ)
  const [notifyToggles] = useState(() =>
    createNotifyToggleRunner({
      setPending: () => notifyCarry.toggle(),
      apply: applyNotify,
      request: updateSessionNotify,
      onError: (error) => {
        // 実行の成否とは別の操作なので、接続状態 (runtimeStatus) ではなく状態行へ理由を出す
        dispatch({ type: "setActivity", text: `通知を切り替えられませんでした。${messageFor(error)}` });
      },
    }),
  );

  const [pinnedToggles] = useState(() =>
    createPinnedToggleRunner({
      request: (id, pinned) => pinnedRequestRef.current(id, pinned),
      apply: (id, pinned, spaceId) => {
        if (mountedRef.current && spaceIdRef.current === spaceId) applyPinned(id, pinned);
      },
      isCurrentSpace: (spaceId) => mountedRef.current && spaceIdRef.current === spaceId,
      onError: (error, spaceId) => {
        if (mountedRef.current && spaceIdRef.current === spaceId) {
          setPinnedError(`ピン留めを切り替えられませんでした。${messageFor(error)}`);
        }
      },
    }),
  );

  const selectSession = useCallback(
    async (
      id: string,
      isCurrent = alwaysCurrent,
      {
        fallbackOnFailure = true,
        discardHistory = false,
      }: { fallbackOnFailure?: boolean; discardHistory?: boolean } = {},
    ): Promise<SessionOpenResult> => {
      if (!mountedRef.current) return "superseded";
      // getSession の待機中にセッション作成が返っても、この選択を奪わせない
      const selection = (selectionSeqRef.current += 1);
      // 選択が変わったら旧セッションの要求を持ち越さない (同じ ID に戻っても復活させない)
      fileRefRequests.clear();
      /**
       * 引き継ぎ後は同じ id でも履歴が入れ替わる。resync は同じ id を「履歴を保つ会話」と見るため、先に
       * 旧バブルとカーソルを捨てて新しい世代を開き、取得中の旧ページも失効させる。
       */
      if (discardHistory) history.reset();
      // 破損した候補が互いを指して往復するため、フォールバックも一覧 1 周で止める
      const failed = new Set<string>();
      let pending: string | undefined = id;
      while (pending) {
        failed.add(pending);
        try {
          const payload = await getSession(pending);
          if (!isCurrent()) return "superseded";
          // 待機中に別の会話が選ばれたら、古い応答でその選択を奪わない (適用するのは最後の選択だけ)
          if (selectionSeqRef.current !== selection) return "superseded";
          applySelectedSession(payload);
          void refreshHealth(isCurrent);
          // 代わりの候補を開けた場合は、要求した会話を開けなかったことを呼び出し側へ伝える
          return pending === id ? "opened" : "fallback";
        } catch (error) {
          if (!isCurrent()) return "superseded";
          // 待機中に別の会話が選ばれていたら、この失敗でその表示を壊さない
          if (selectionSeqRef.current !== selection) return "superseded";
          if (!fallbackOnFailure) {
            newChatRef.current();
            return "fallback";
          }
          // 移り先は現在のスペースから選ぶ (全スペース一覧から別スペースの会話を掴まない)
          const next = nextAfterFailure(sessionsInSpace(sessionsRef.current, spaceIdRef.current), failed);
          if (next.kind === "newChat") {
            newChatRef.current();
            // 開けなかった理由を状態行へ出す (サーバーの 409 は壊れているファイルを含む)
            dispatch({ type: "setActivity", text: sessionOpenFailureText(error) });
            return "fallback";
          }
          pending = next.sessionId;
        }
      }
      return "fallback";
    },
    [applySelectedSession, dispatch, fileRefRequests, history, refreshHealth],
  );

  const newChat = useCallback(
    (nextAgentId?: string): void => {
      // 未作成チャットで選んだ agent は、最初の送信で作るセッションの初期値になる
      if (nextAgentId) setAgentId(nextAgentId);
      selectionSeqRef.current += 1;
      sessionOpsRef.current += 1;
      fileRefRequests.clear();
      // 進行中の作成を持ち越さない (新しい会話が前のセッションを掴まないようにする)
      sessionCreation.clear();
      // 全履歴のカーソルも持ち越さない (in-flight の応答は世代で無効化する)
      history.forgetChat();
      // 新規チャットの通知の先行選択と Model / Effort の手動選択も持ち越さない
      // (作成中の古い応答でこの選択を消させない)
      notifyCarry.reset();
      preselectionCarry.reset();
      sessionIdRef.current = "";
      lastSeqRef.current = 0;
      setSessionId("");
      // 前のセッションの cwd を持ち越さない (作業フォルダはセッションの作成時に決まる)
      setCwd("");
      dispatch({ type: "newChat" });
    },
    [dispatch, fileRefRequests, history, notifyCarry, preselectionCarry, setAgentId, sessionCreation],
  );

  // selectSession ↔ newChat の相互参照用
  const newChatRef = useRef(newChat);
  newChatRef.current = newChat;

  const requestFileRef = useCallback(
    (target: FileRefTarget) => {
      fileRefRequests.request(sessionIdRef.current, target);
    },
    [fileRefRequests],
  );

  const ackFileRef = useCallback(
    (seq: number) => {
      fileRefRequests.ack(seq);
    },
    [fileRefRequests],
  );

  const ensureSession = useCallback(async (): Promise<string> => {
    const existing = sessionIdRef.current;
    if (existing) return existing;
    // 同時アップロード / 送信でセッションを二重に作らない (作成中の Promise を共有する)
    return sessionCreation.start(async () => {
      const selection = selectionSeqRef.current;
      // 作成前の選択をリクエストへ乗せ、初期値の解決はサーバーに任せる
      // 新規チャットの通知トグルは作成要求の時点で読み切る (応答待ちの切替はこの作成に反映しない)
      const notify = notifyCarry.beginCreate();
      const carry = preselectionCarry.beginCreate();
      let session = await createSession(agentId || undefined, {
        ...carry.selection,
        notify: notify.value,
      });
      // 応答待ちに選び直した通信モードは、最初の送信より前に反映する。失敗したら送信しない
      const networkApproval = await applyChangedNetworkApproval(carry, (value) =>
        updateSessionNetworkApproval(session.sessionId, value),
      );
      if (networkApproval !== undefined) {
        session = { ...session, networkAccess: { ...session.networkAccess, approval: networkApproval } };
      }
      const githubPublish = await applyChangedGithubPublish(carry, (value) =>
        updateSessionGithubPublish(session.sessionId, value),
      );
      if (githubPublish !== undefined) session = { ...session, githubPublish };
      // 先行選択は作成の成否に関わらず消費する。ただし世代が変わっていたら (別のチャットへ切り替えた /
      // この新規チャットで押し直した) いまの選択を消さない
      preselectionCarry.consume(carry.generation);
      notifyCarry.consume(notify.generation);
      // 応答中にユーザーが別のチャットへ切り替えていたら、その選択を奪わず送信先だけを返す
      if (selectionSeqRef.current !== selection) return session.sessionId;
      applySelectedSession(session);
      await refreshSessionsNow();
      void refreshHealth();
      return session.sessionId;
    });
  }, [
    agentId,
    applySelectedSession,
    notifyCarry,
    preselectionCarry,
    refreshHealth,
    refreshSessionsNow,
    sessionCreation,
    updateSessionNetworkApproval,
    updateSessionGithubPublish,
  ]);

  const changeSessionSettings = useCallback(
    async (selection: SettingsSelection): Promise<void> => {
      const id = sessionIdRef.current;
      if (!id) {
        preselectionCarry.update(selection);
        return;
      }
      setSettingsChanging(true);
      try {
        await applySettingsChange(id, selection, {
          // 各 await の後に「まだ同じチャットか」を確認し、切替済みの古い応答は適用しない
          isCurrentSession: () => sessionIdRef.current === id,
          // より新しい payload (別タブの resync など) を適用済みなら、遅れて届いた応答で巻き戻さない
          shouldApplyPayload: (payload) => isNewerPayload(payload, lastSeqRef.current, generationRef.current),
          request: updateSessionSettings,
          recover: getSession,
          applyPayload: applySnapshot,
          onSuccess: () => {
            dispatch({ type: "setActivity", text: "設定を変更しました" });
          },
          onError: (error) => {
            if (error instanceof ApiError && error.status === 409) {
              dispatch({ type: "setActivity", text: error.message });
              return;
            }
            const status = runtimeStatusForError(error);
            setRuntimeStatus(status);
            dispatch({ type: "setActivity", text: status.detail || status.text });
          },
        });
      } finally {
        setSettingsChanging(false);
      }
    },
    [applySnapshot, dispatch, preselectionCarry, setRuntimeStatus],
  );

  const changeModel = useCallback(
    (model: ModelRef): void => {
      void changeSessionSettings({ model });
    },
    [changeSessionSettings],
  );

  const changeThinkingLevel = useCallback(
    (thinkingLevel: ThinkingLevel): void => {
      void changeSessionSettings({ thinkingLevel });
    },
    [changeSessionSettings],
  );

  const [networkApprovalChanging, setNetworkApprovalChanging] = useState(false);
  /** 通信モードの切替。実行中も送れるよう設定変更とは分け、表示は resync の networkAccess に任せる */
  const changeNetworkApproval = useCallback(
    async (networkApproval: NetworkApproval): Promise<void> => {
      const id = sessionIdRef.current;
      if (!id) {
        preselectionCarry.update({ networkApproval });
        return;
      }
      setNetworkApprovalChanging(true);
      try {
        await updateSessionNetworkApproval(id, networkApproval);
      } catch (error) {
        if (sessionIdRef.current === id) dispatch({ type: "setActivity", text: messageFor(error) });
      } finally {
        setNetworkApprovalChanging(false);
      }
    },
    [dispatch, preselectionCarry, updateSessionNetworkApproval],
  );

  const [githubPublishChanging, setGithubPublishChanging] = useState(false);
  /** 「GitHub への PR 作成」の切替。表示は resync の githubPublish に任せる */
  const changeGithubPublish = useCallback(
    async (githubPublish: boolean): Promise<void> => {
      const id = sessionIdRef.current;
      if (!id) {
        preselectionCarry.update({ githubPublish });
        return;
      }
      setGithubPublishChanging(true);
      try {
        await updateSessionGithubPublish(id, githubPublish);
      } catch (error) {
        if (sessionIdRef.current === id) dispatch({ type: "setActivity", text: messageFor(error) });
      } finally {
        setGithubPublishChanging(false);
      }
    },
    [dispatch, preselectionCarry, updateSessionGithubPublish],
  );

  /** エージェントの交代。文脈が空の間だけサーバーが受け付け、履歴とモデル / Effort は変えない */
  const changeSessionAgent = useCallback(
    async (agentId: string): Promise<void> => {
      const id = sessionIdRef.current;
      if (!id) return;
      setSettingsChanging(true);
      try {
        await applyAgentChange(id, agentId, {
          isCurrentSession: () => sessionIdRef.current === id,
          shouldApplyPayload: (payload) => isNewerPayload(payload, lastSeqRef.current, generationRef.current),
          request: updateSessionAgent,
          recover: getSession,
          applyPayload: applySnapshot,
          onSuccess: () => {
            dispatch({ type: "setActivity", text: "エージェントを交代しました" });
          },
          onError: (error) => {
            if (error instanceof ApiError && error.status === 409) {
              dispatch({ type: "setActivity", text: error.message });
              return;
            }
            const status = runtimeStatusForError(error);
            setRuntimeStatus(status);
            dispatch({ type: "setActivity", text: status.detail || status.text });
          },
        });
      } finally {
        setSettingsChanging(false);
      }
    },
    [applySnapshot, dispatch, getSession, setRuntimeStatus, updateSessionAgent],
  );

  /** 手動圧縮。状態の正は SSE (開始 / 終端 resync と status) で、同期応答は補助に留める */
  const compactSession = useCallback(async (): Promise<void> => {
    await compactChat({
      sessionIdRef,
      opsRef: sessionOpsRef,
      compact: requestCompaction,
      dispatch,
      setRuntimeStatus,
    });
  }, [dispatch, setRuntimeStatus]);

  /** 文脈のリセット。確認した時点の履歴末尾を渡し、会話が進んでいればサーバーが 409 にする */
  const resetContext = useCallback(
    async (historyTail: string): Promise<void> => {
      await resetContextChat({ sessionIdRef, reset: requestContextReset, dispatch }, historyTail);
    },
    [dispatch, requestContextReset],
  );

  /** 上方向の追加取得。判定は履歴の制御 module が持ち、ここは reducer と結線する */
  const loadOlderHistory = useCallback(async (): Promise<void> => {
    await history.loadOlder();
  }, [history]);

  /** 欠落区間の取得。適用可否は reducer が保留中の cursor と突き合わせて判定する */
  const fillHistoryGap = useCallback(
    async (cursor: string): Promise<void> => {
      await history.fillGap(cursor);
    },
    [history],
  );

  /** 選択中の会話の通知の値。一覧 (4 秒のポーリングと変更直後の反映) を正とし、新規チャットは先行選択を使う */
  const notify = sessionId ? sessions.find((item) => item.sessionId === sessionId)?.notify === true : notifyPending;

  /**
   * 選択中の会話の通知を切り替える。同じ会話の連打は runner が直列化し、最後の操作を最終値にする
   * (新規チャットは作成時に引き継ぐ先行選択だけを変える)。
   */
  const toggleNotify = useCallback((): void => {
    const id = sessionIdRef.current;
    const current = id
      ? sessionsRef.current.find((item) => item.sessionId === id)?.notify === true
      : notifyCarry.snapshot();
    notifyToggles.toggle(id, current);
  }, [notifyCarry, notifyToggles]);

  const togglePinned = useCallback(
    (id: string): void => {
      const current = sessionsRef.current.find((item) => item.sessionId === id)?.pinned === true;
      setPinnedError("");
      pinnedToggles.toggle(id, current, spaceIdRef.current);
    },
    [pinnedToggles],
  );

  const onEvent = useCallback(
    (entry: EventEntry, sourceSessionId: string) => {
      applySessionEvent(entry, {
        lastSeqRef,
        dispatch,
        applySnapshot,
        refreshSessions,
        setRuntimeStatus,
        diagnostics,
        // 接続元を渡し、切替直後の旧接続のイベントを新しい会話の記録へ混ぜない
        diagnosticsSession: sourceSessionId,
      });
    },
    [applySnapshot, diagnostics, dispatch, refreshSessions, setRuntimeStatus],
  );

  const onClosed = useCallback(() => {
    void refreshHealth();
    void refreshSessionsNow().then((list) => {
      // 取得できなかったときは前回の一覧で再接続を判定する (再選択の判断は次の機会に任せる)
      const known = sessionsInSpace(list ?? sessionsRef.current, spaceIdRef.current);
      const current = sessionIdRef.current;
      if (known.some((item) => item.sessionId === current)) {
        setEpoch((e) => e + 1);
        return;
      }
      // セッションが消えている (サーバー再起動・別経路の削除・引っ越し)。再接続せず表示を移す
      const next = nextAfterRemoval(known);
      if (next.kind === "select") void selectSession(next.sessionId);
      else newChatRef.current();
    });
  }, [refreshHealth, refreshSessionsNow, selectSession]);

  useSessionEvents({
    sessionId,
    epoch,
    lastSeqRef,
    generationRef,
    onEvent,
    onClosed,
    onSessionOpen: (id) => diagnostics.beginSession(id),
    onReconnect: () => diagnostics.recordReconnect(),
    // 切断を検知した時点で tail だけを消す (領域の高さは変えず、次の delta で戻す)
    onDisconnect: () => dispatch({ type: "thinkingCleared" }),
  });

  const deleteSession = useCallback(
    async (id: string): Promise<void> => {
      await removeSession(id, {
        sessionIdRef,
        sessionsRef,
        spaceIdRef,
        refreshSessionsNow,
        selectSession,
        newChat: () => newChatRef.current(),
        confirm: confirmChoice,
        remove: apiDeleteSession,
        dispatch,
      });
    },
    [apiDeleteSession, confirmChoice, dispatch, refreshSessionsNow, selectSession],
  );

  const forkSession = useCallback(
    async (id: string, request: { agentId?: string }): Promise<SessionPayload> =>
      branchSession(id, request, { fork: apiForkSession, refreshSessionsNow }),
    [apiForkSession, refreshSessionsNow],
  );

  const handoffSession = useCallback(
    async (id: string, request: { spaceId: string; agentId?: string; memo: boolean }): Promise<SessionMoveResponse> =>
      moveSession(id, request, { handoff: apiHandoffSession, refreshSessionsNow }),
    [apiHandoffSession, refreshSessionsNow],
  );

  const clearHistory = useCallback(
    async (id: string): Promise<void> => {
      await clearSessionHistory(id, {
        sessionIdRef,
        sessionsRef,
        refreshSessionsNow,
        selectSession,
        confirm,
        getSession,
        clear: apiClearSessionHistory,
        history,
        dispatch,
      });
    },
    [apiClearSessionHistory, confirm, dispatch, getSession, history, refreshSessionsNow, selectSession],
  );

  const renameSession = useCallback(
    async (id: string): Promise<void> => {
      await renameSessionTitle(id, {
        sessionsRef,
        prompt,
        applyTitle,
        rename: updateSessionTitle,
        dispatch,
      });
    },
    [applyTitle, dispatch, prompt, updateSessionTitle],
  );

  const reselectIfMissing = useCallback(
    async (list: SessionSummary[]): Promise<void> => {
      const current = sessionIdRef.current;
      const candidates = sessionsInSpace(list, spaceIdRef.current);
      if (!current || candidates.some((item) => item.sessionId === current)) return;
      const next = nextAfterRemoval(candidates);
      if (next.kind === "select") await selectSession(next.sessionId);
      else newChatRef.current();
    },
    [selectSession],
  );

  const restoreSession = useCallback(
    async (list: SessionSummary[], isCurrent = alwaysCurrent, pending?: PendingEntry): Promise<void> => {
      if (!pending) return;
      // URL の会話はこのスペースのものだけを探す (別スペースの id を指定されたリンクで開かない)
      const requested = sessionsInSpace(list, spaceIdRef.current).find((item) => item.sessionId === pending.sessionId);
      if (!isCurrent()) return;
      // 一覧のロード待ちの間にユーザーが会話を選んでいたら、その選択を奪わない
      if (selectionSeqRef.current !== pending.selection) return;
      // 一覧に無い場合だけでなく、リンク先が一覧の取得後に削除されていた (GET が失敗した) 場合も理由を出す
      let opened: SessionOpenResult = "fallback";
      if (requested) opened = await selectSession(requested.sessionId, isCurrent, { fallbackOnFailure: false });
      else newChatRef.current();
      // 理由は選択の後に出す (resync が活動表示を消すため)
      const note = missingLinkNote(requested !== undefined, opened);
      if (note) dispatch({ type: "setActivity", text: note });
    },
    [dispatch, selectSession],
  );

  return {
    sessions,
    /** 一覧の取得状態 (初回未取得 / 取得中 / 失敗 / 最終成功時刻)。表示は「0 件」と混同しない */
    sessionsFetch: sessionsFetchState,
    /** 一覧の初回取得に成功するまで false。派生値 (最終使用など) を「0 件」と混同しないために使う */
    sessionsLoaded: sessionsFetchState.loaded,
    sessionId,
    sessionIdRef,
    /** 診断用の受信記録 (このタブの SSE の観測)。スナップショットの組み立てだけが読む */
    eventLog: diagnostics,
    /** 選択の世代。await を挟む処理 (起動時の復元) が「待機中の選択」を判定する */
    selectionSeqRef,
    /** 同一セッション内の操作世代 (stop / compact の応答適用ガード) */
    sessionOpsRef,
    /** 権威ある payload の世代。後着の応答を捨てる判定に使う (圧縮中も進む) */
    snapshotSeqRef,
    cwd,
    fileRefRequest,
    requestFileRef,
    ackFileRef,
    /** 選択の切替世代。await を挿む確認 (ファイル参照) が、切替をまたいだ結果を失効させる判定に使う */
    fileRefSwitchSeq: fileRefRequests.switchSeq,
    preselection,
    settingsChanging,
    notify,
    pinnedError,
    refreshSessions,
    /** 変更後の取り直し (飛んでいる古い一覧を追い越す)。作成 / 削除 / 移動 / 送信の直後に使う */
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
    changeSessionSettings,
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
  };
}

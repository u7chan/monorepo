import { useCallback, useEffect, useRef, useState } from "react";
import {
  createSharedContent,
  getSharedContent,
  getSharedContentPreview,
  getSharedContents,
  publishSharedContent,
} from "../api/shared";
import { messageFor } from "../lib/errors";
import { shareReleasedPaths, type ShareDetection, type ShareReleasedDraft } from "../lib/sharedContentDangerous";
import { shareExtraExcludeNames, type ShareExtraDraft } from "../lib/sharedContentExtraExcludes";
import {
  settleAcceptedDetail,
  settleAcceptedSharedContent,
  SHARE_POLL_MS,
  shareExtraTarget,
  sharePollDetailId,
  sharedContentCreateBody,
  sharedContentsPolling,
  trackAcceptedSharedContent,
  withSharedContent,
} from "../lib/sharedContents";
import type { SharedContentPreviewResponse, SharedContentResponse } from "../types";

/**
 * 公開前のプレビューの状態。取得中 / 失敗 / 成功を分け、失敗しても公開は塞がない (補助情報として扱う)。
 */
export type SharePreviewState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; preview: SharedContentPreviewResponse };

/** 公開する範囲の指定。プレビューと公開で同じ値を使う */
export type ShareScope = { extraExcludeNames: readonly string[]; releasedPaths: readonly string[] };

/**
 * 共有ダイアログの state。この会話の共有物だけを扱い、公開中だけ状態を読み直して終端は
 * `status` と `lastError` の組で読む。閉じると unmount し、開き直しは一覧の GET から復元する。
 */
export interface SharedContentsState {
  items: SharedContentResponse[];
  /** 一覧の初回取得中。空の一覧と区別する */
  loading: boolean;
  /** 一覧の取得に失敗した。空の一覧と区別する */
  failed: boolean;
  /** 直前に受付した共有物。結果の表示とポーリングの対象 */
  activeId: string | null;
  /** 受付（POST）の失敗理由。資格情報の未登録などは BFF の固定文言をそのまま出す */
  error: string | undefined;
  submitting: boolean;
}

const INITIAL: SharedContentsState = {
  items: [],
  loading: true,
  failed: false,
  activeId: null,
  error: undefined,
  submitting: false,
};

export function useSharedContents({
  sessionId,
  directory,
  shareId,
}: {
  sessionId: string;
  directory: string;
  /** 更新先を 1 件に固定する。同じ公開元の別の共有物の除外や解除を読まない */
  shareId?: string | undefined;
}) {
  const [state, setState] = useState<SharedContentsState>(INITIAL);
  /**
   * 202 を受けたが終端をまだ確認できていない id。受付直後の一覧取得が失敗すると `items` は
   * 操作前のままなので、これが空だと詳細のポーリングが始まらない（更新前の結果で止まる）。
   */
  const [acceptedPublishing, setAcceptedPublishing] = useState<string[]>([]);
  // プレビューはダイアログを開いた時点の見え方。公開の成否とは別に持つ (画面は状態を持ち越さない)
  const [preview, setPreview] = useState<SharePreviewState>({ status: "loading" });
  // 追加除外を変えるたびにプレビューを取り直すので、その間も更新先を見失わないよう公開元だけを残す
  const [resolved, setResolved] = useState<{ directory: string; sourcePath: string } | null>(null);
  const [draft, setDraft] = useState<ShareExtraDraft | null>(null);
  const [releasedDraft, setReleasedDraft] = useState<ShareReleasedDraft | null>(null);
  // 解除のたびにプレビューを取り直すので、その間も一覧が消えて押す場所が動かないよう直前の検出を残す
  const [lastDetection, setLastDetection] = useState<{ directory: string; value: ShareDetection } | null>(null);
  /** 発行した取得の通し番号。遅れて届いた古い応答を適用しない */
  const requestSeq = useRef(0);
  const appliedSeq = useRef(0);
  /**
   * ポーリングの要求を重ねない（応答が間隔より遅いときに要求が積み上がらない）。詳細と一覧は互いの完了を
   * 待たないので、フラグも別にする（一覧の保留で詳細の次の tick を止めない）。
   */
  const detailInFlight = useRef(false);
  const listInFlight = useRef(false);
  /**
   * 応答を適用してよい会話。同じ作業フォルダの別会話へ移っても `activeId` を持ち越すと、
   * 新しい会話の一覧に前の会話の結果が混ざるため、切替で状態ごと捨てる。
   */
  const sessionRef = useRef(sessionId);
  const [activeSession, setActiveSession] = useState(sessionId);
  if (activeSession !== sessionId) {
    setActiveSession(sessionId);
    setState(INITIAL);
    setAcceptedPublishing([]);
    setResolved(null);
    setDraft(null);
    setReleasedDraft(null);
    setLastDetection(null);
    requestSeq.current = 0;
    appliedSeq.current = 0;
    detailInFlight.current = false;
    listInFlight.current = false;
  }
  sessionRef.current = sessionId;

  const loadList = useCallback(async (): Promise<void> => {
    const session = sessionId;
    const seq = (requestSeq.current += 1);
    try {
      const { items } = await getSharedContents(session);
      if (sessionRef.current !== session) return;
      if (seq < appliedSeq.current) return;
      appliedSeq.current = seq;
      // 終端を確認できた id は追跡をやめる。一覧が古い応答で上書きされても追跡は次の成功で揃う
      setAcceptedPublishing((prev) => settleAcceptedSharedContent(prev, items));
      setState((prev) => ({ ...prev, items, loading: false, failed: false }));
    } catch {
      if (sessionRef.current !== session) return;
      if (seq < appliedSeq.current) return;
      appliedSeq.current = seq;
      // 一覧は残したまま失敗だけを示す（一瞬の失敗で読めた URL を捨てない）
      setState((prev) => ({ ...prev, loading: false, failed: true }));
    }
  }, [sessionId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const sourcePath = resolved?.directory === directory ? resolved.sourcePath : null;
  const extraTarget = shareExtraTarget(sourcePath, state.items, shareId);
  const extraExcludeNames = shareExtraExcludeNames(draft, extraTarget);
  const releasedPaths = shareReleasedPaths(releasedDraft, extraTarget);
  const scopeKey =
    extraExcludeNames === null || releasedPaths === null ? null : JSON.stringify({ extraExcludeNames, releasedPaths });
  const detection = lastDetection?.directory === directory ? lastDetection.value : null;
  const previewPaused = state.submitting || state.activeId !== null;

  // 開いた時点と、追加除外・解除を変えた時点の見え方を取る (受付した後は取り直さず、公開中に古い一覧を混ぜない)
  useEffect(() => {
    if (previewPaused || scopeKey === null) return;
    const session = sessionId;
    let cancelled = false;
    setPreview({ status: "loading" });
    const scope = JSON.parse(scopeKey) as { extraExcludeNames: string[]; releasedPaths: string[] };
    getSharedContentPreview({ sessionId: session, directory, ...scope })
      .then((value) => {
        if (cancelled || sessionRef.current !== session) return;
        setResolved({ directory, sourcePath: value.sourcePath });
        setLastDetection({ directory, value: value.dangerous });
        setPreview({ status: "ready", preview: value });
      })
      .catch((error: unknown) => {
        if (!cancelled && sessionRef.current === session) setPreview({ status: "failed", message: messageFor(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, directory, scopeKey, previewPaused]);

  const extraTargetId = extraTarget?.id ?? null;
  const setExtraExcludeNames = useCallback(
    (names: readonly string[]): void => setDraft({ targetId: extraTargetId, names }),
    [extraTargetId],
  );
  const setReleasedPaths = useCallback(
    (paths: readonly string[]): void => setReleasedDraft({ targetId: extraTargetId, paths }),
    [extraTargetId],
  );

  /**
   * 受付（202）を状態へ反映する。操作より前に発行した一覧取得は操作前の状態を返すので、
   * 成功応答のあとに適用させない（`appliedSeq` を前進させる）。以降は追跡 id で詳細を読む。
   */
  const accept = useCallback((id: string): void => {
    appliedSeq.current = ++requestSeq.current;
    setState((prev) => ({ ...prev, submitting: false, activeId: id }));
    setAcceptedPublishing((prev) => trackAcceptedSharedContent(prev, id));
  }, []);

  /** 受付して公開を開始する。202 の後に一覧を取り直し、以降は状態をポーリングする */
  const share = useCallback(
    async (directory: string, name: string, scope: ShareScope): Promise<void> => {
      const session = sessionId;
      setState((prev) => ({ ...prev, submitting: true, error: undefined }));
      try {
        const accepted = await createSharedContent(
          sharedContentCreateBody({ sessionId: session, directory, name, ...scope }),
        );
        if (sessionRef.current !== session) return;
        accept(accepted.id);
        await loadList();
      } catch (error) {
        if (sessionRef.current !== session) return;
        setState((prev) => ({ ...prev, submitting: false, error: messageFor(error) }));
      }
    },
    [sessionId, accept, loadList],
  );

  /** 同じ URL への更新。画面に出ている追加除外と解除を必ず送り、プレビューと公開で違う一覧を使わない */
  const update = useCallback(
    async (id: string, scope: ShareScope): Promise<void> => {
      const session = sessionId;
      setState((prev) => ({ ...prev, submitting: true, error: undefined }));
      try {
        const accepted = await publishSharedContent(id, scope);
        if (sessionRef.current !== session) return;
        accept(accepted.id);
        await loadList();
      } catch (error) {
        if (sessionRef.current !== session) return;
        setState((prev) => ({ ...prev, submitting: false, error: messageFor(error) }));
      }
    },
    [sessionId, accept, loadList],
  );

  // 一覧も取り直すのは、一覧に載る他の進行中を止めないためと、追跡 id を取得できた一覧で精算するため。
  // 追跡は詳細が終端を返した時点でも終わる（一覧が失敗し続けても要求を続けない）。
  const pollDetailId = sharePollDetailId(state.activeId, state.items, acceptedPublishing) ?? "";
  const pollList = sharedContentsPolling(state.items, acceptedPublishing);

  useEffect(() => {
    if (pollDetailId === "" && !pollList) return;
    const session = sessionId;
    let cancelled = false;

    const pollDetail = async (): Promise<void> => {
      if (detailInFlight.current) return;
      detailInFlight.current = true;
      try {
        const item = await getSharedContent(pollDetailId);
        if (cancelled || sessionRef.current !== session) return;
        // 詳細で終端を確認できたら、一覧が失敗し続けても追跡をやめる（要求を続けない）
        setAcceptedPublishing((prev) => settleAcceptedDetail(prev, item));
        setState((prev) => ({ ...prev, items: withSharedContent(prev.items, item) }));
      } catch {
        // 次のティックで再試行する。失敗は一覧側の表示（failed）に閉じる
      } finally {
        detailInFlight.current = false;
      }
    };

    const pollListOnce = async (): Promise<void> => {
      if (listInFlight.current) return;
      listInFlight.current = true;
      try {
        await loadList();
      } finally {
        listInFlight.current = false;
      }
    };

    const timer = setInterval(() => {
      // 一覧の保留が詳細の次の tick を止めないよう、同じ tick で両方を投げて互いを待たない
      if (pollDetailId !== "") void pollDetail();
      if (pollList) void pollListOnce();
    }, SHARE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [pollDetailId, pollList, sessionId, loadList]);

  return {
    ...state,
    preview,
    sourcePath,
    extraExcludeNames,
    setExtraExcludeNames,
    detection,
    releasedPaths,
    setReleasedPaths,
    share,
    update,
    reload: loadList,
  };
}

export type SharedContentsController = ReturnType<typeof useSharedContents>;

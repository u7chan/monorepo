import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSharedContents, type SharePreviewState, type SharedContentsController } from "../hooks/useSharedContents";
import { useMessageCopy } from "../hooks/useMessageCopy";
import { cn } from "../lib/cn";
import { isImeComposingEnter } from "../lib/composerKeys";
import {
  SHARE_CLOSE_HINT,
  SHARE_CONFIRM_NOTES,
  SHARE_CONFIRM_SUMMARY,
  SHARE_CREATE_SECONDARY_NOTE,
  SHARE_NAME_LOCKED_NOTE,
  SHARE_NAME_MAX_LENGTH,
  SHARE_PREVIEW_FAILED_UPDATE_HINT,
  SHARE_PUBLISHING_NOTE,
  SHARE_TARGET_MISSING_NOTE,
  SHARE_UPDATE_CONFIRM_NOTES,
  isSharedContentUndeployed,
  sharePrimaryAction,
  shareStatusView,
  shareUpdateNote,
  sharedContentQrTarget,
  type ShareStatusView,
} from "../lib/sharedContents";
import {
  addShareExtraExcludeName,
  SHARE_EXTRA_BROKEN_NOTE,
  SHARE_EXTRA_MAX_NAMES,
  SHARE_EXTRA_NOTE,
  SHARE_EXTRA_RESOLVING_NOTE,
  SHARE_EXTRA_SAVED_NOTE,
  shareExtraBlockedReason,
  shareExtraResolving,
} from "../lib/sharedContentExtraExcludes";
import { sharedContentMayHoldDangerous, SHARE_RELEASED_RESET_NOTE } from "../lib/sharedContentDangerous";
import { sharePreviewSummary } from "../lib/sharedContentPreview";
import type { SharedContentResponse } from "../types";
import {
  CloseIcon,
  ExternalLinkIcon,
  GearIcon,
  PlusIcon,
  QrCodeIcon,
  RunSpinnerIcon,
  ShareIcon,
  TrashIcon,
  WarningIcon,
} from "./icons";
import { AutoExcludedFiles } from "./AutoExcludedFiles";
import { CollapsibleNotice } from "./CollapsibleNotice";
import { LoadingMark } from "./LoadingMark";
import { ModalDialog, type ModalDialogHandle } from "./ModalDialog";
import { QrCodeDialog } from "./QrCodeDialog";
import { ShareDangerousFiles } from "./ShareDangerousFiles";

/** 行の ⋯ から渡す公開対象 */
export type ShareContentTarget = {
  /** 作業フォルダ面の root 相対 (= セッションの作業ディレクトリ相対) のパス。`.` は作業フォルダ自身 */
  directory: string;
  /** 表示名の入力欄の初期値。空なら未入力で始め、送信時に API がディレクトリ名へ落とす */
  defaultName: string;
  /** 更新先を決めて開くときの共有物。省略は同じ公開元の最新の 1 件 */
  shareId?: string;
};

export type ShareContentDialogProps = {
  sessionId: string;
  target: ShareContentTarget;
  /**
   * 実行中のために公開を押せない理由。ダイアログを開いた後に run が始まるケースをここで塞ぐ
   * (run が終われば undefined に戻り、押せるようになる)
   */
  runBlockedReason?: string;
  singleColumn?: boolean;
  onClose: () => void;
  /** 結果から 設定 → 共有（`/settings/sharing`）へ移る。押す前にこのダイアログを閉じる */
  onOpenSharingSettings: () => void;
};

/**
 * 行の ⋯ から 1 ディレクトリを公開するダイアログ。停止・削除をここへ足さないのは、取り消しにくい操作の確認と結果だけを 1 画面に閉じるため
 * （一覧の管理は 設定 → 共有）。振る舞いは `docs/static-sharing.md#gui共有ダイアログ` を正とする。
 */
export function ShareContentDialog({ sessionId, target, ...props }: ShareContentDialogProps) {
  return (
    <ShareContentDialogView
      {...props}
      target={target}
      share={useSharedContents({ sessionId, directory: target.directory, shareId: target.shareId })}
    />
  );
}

export type ShareContentDialogViewProps = {
  target: ShareContentTarget;
  share: SharedContentsController;
  /** 実行中のために公開を押せない理由 (undefined なら押せる) */
  runBlockedReason?: string;
  singleColumn?: boolean;
  onClose: () => void;
  /** 結果から 設定 → 共有（`/settings/sharing`）へ移る。押す前にこのダイアログを閉じる */
  onOpenSharingSettings: () => void;
};

/** ダイアログの 2 タブ。開閉で捨てるローカル状態で、URL には載せない */
type ShareTab = "publish" | "items";

export function ShareContentDialogView({
  target,
  share,
  runBlockedReason,
  singleColumn = false,
  onClose,
  onOpenSharingSettings,
}: ShareContentDialogViewProps) {
  const shellRef = useRef<ModalDialogHandle | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  /** 閉じた後に設定面へ移る。移る操作が先に走ると退場が見えないので、閉じ切ってから実行する */
  const openSettingsRef = useRef(false);
  // 表示名は作成時にだけ決める (既存の共有物の名前は 設定 → 共有 でも変えない)
  const [name, setName] = useState(target.defaultName);
  const [tab, setTab] = useState<ShareTab>("publish");
  const [qrId, setQrId] = useState<string | null>(null);
  const [extraInput, setExtraInput] = useState("");
  const active = share.activeId === null ? undefined : share.items.find((item) => item.id === share.activeId);
  // 受付した 1 件は上の結果に出す (同じ URL とボタンを一覧にも並べない)。閉じて開き直すと一覧だけになる
  const listed = share.activeId === null ? share.items : share.items.filter((item) => item.id !== share.activeId);
  // 受付した後は同じディレクトリをもう一度公開しない (Worker の枠と URL を無駄に増やさない)
  const started = share.activeId !== null || share.submitting;
  // 受付直後は一覧に active がまだ現れない (一覧の GET が遅延・失敗する)。その間も公開中として扱う
  // (公開が終わったと確認できるまで、閉じても続く案内を消さない)
  const busy =
    share.submitting || (share.activeId !== null && (active === undefined || active.status === "publishing"));
  // 受付後はタブ行を隠すため、本文は「公開」側に固定する (一覧は 設定 → 共有 で管理する)
  const activeTab: ShareTab = started ? "publish" : tab;

  // 初期焦点は取り消し側に置く (公開は取り消しにくいので、Enter で確定させない)
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  // 同じ公開元の共有物があれば、主操作を「更新する」にして新しい URL を増やさない。
  // 公開中だけは、閉じて開き直して `started` が失われても再送させない (Worker と URL を二重に作らない)
  const primary = sharePrimaryAction(share.sourcePath, share.items, target.shareId);
  const pinnedLoading = target.shareId !== undefined && share.loading;
  /** 公開・更新の操作を出せない。理由は本文に出す */
  const unavailable = primary.kind === "publishing" || primary.kind === "missing";
  const { extraExcludeNames: extraNames, releasedPaths } = share;
  const scope = extraNames === null || releasedPaths === null ? null : { extraExcludeNames: extraNames, releasedPaths };
  const extraResolving =
    pinnedLoading ||
    shareExtraResolving({
      listLoading: share.loading,
      previewLoading: share.preview.status === "loading",
      sourcePath: share.sourcePath,
      items: share.items,
    });
  const blockedReason =
    runBlockedReason ??
    shareExtraBlockedReason({
      names: extraNames,
      input: extraInput,
      resolving: extraResolving,
      primary: primary.kind,
    }) ??
    (releasedPaths === null && !unavailable ? SHARE_RELEASED_RESET_NOTE : undefined);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || started || unavailable || blockedReason !== undefined || scope === null) return;
    // フッターは両タブに出すので、一覧側から確定しても結果は「公開」タブに出す
    setTab("publish");
    if (primary.kind === "update") void share.update(primary.item.id, scope);
    else void share.share(target.directory, name, scope);
  };

  // 副次の新規作成は、押したときだけ実行する (同じ公開元の更新がある間の既定は更新)
  const createNew = () => {
    if (busy || started || unavailable || blockedReason !== undefined || scope === null) return;
    setTab("publish");
    void share.share(target.directory, name, scope);
  };

  // 設定面へ移る前にモーダルを閉じる (設定面の上にダイアログを残さない)
  const openSharingSettings = () => {
    openSettingsRef.current = true;
    shellRef.current?.requestClose();
  };

  return (
    <ModalDialog
      label="共有"
      frame={singleColumn ? "fullscreen" : "wide"}
      className="flex flex-col"
      handleRef={shellRef}
      onClosed={() => {
        const openSettings = openSettingsRef.current;
        openSettingsRef.current = false;
        onClose();
        if (openSettings) onOpenSharingSettings();
      }}
    >
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-4 py-3.5">
        <div className="min-w-0">
          <div className="text-2xs font-semibold tracking-label text-ink-ghost uppercase">SHARE</div>
          <h2 className="text-md font-semibold text-ink-strong">共有</h2>
        </div>
        <button
          type="button"
          onClick={() => shellRef.current?.requestClose()}
          aria-label="閉じる"
          title="閉じる"
          className="btn-quiet size-9 shrink-0 p-0 singleColumn:size-11"
        >
          <CloseIcon />
        </button>
      </header>

      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        {/* 受付後は切り替えられないため、タブ行ごと隠す (結果と一覧の導線を混ぜない) */}
        {started ? null : (
          <div role="tablist" aria-label="共有の表示" className="flex min-w-0 shrink-0 gap-1 border-b border-line px-4">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "publish"}
              onClick={() => setTab("publish")}
              className={cn("tab-item", activeTab === "publish" && "tab-item-active")}
            >
              公開
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "items"}
              onClick={() => setTab("items")}
              className={cn("tab-item", activeTab === "items" && "tab-item-active")}
            >
              共有物（{share.items.length}）
            </button>
          </div>
        )}

        {/* スクロールは本文にだけ残す。切り替えない面も描いたまま hidden で隠し、開閉で入力欄を作り直さない */}
        <div className="min-h-0 flex-1 scrollbar-thin overflow-y-auto px-4 py-3.5 text-xs leading-relaxed">
          <div hidden={activeTab !== "publish"} className="grid content-start gap-3.5">
            <div className="grid gap-0.5">
              <span className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
                公開するディレクトリ
              </span>
              {/* 長いパスでも横に溢れないよう、折り返しは code の break-all に任せる */}
              <code className="block min-w-0 rounded-md border border-line bg-soft px-2 py-1.5 text-2xs break-all text-ink-soft">
                {target.directory}
              </code>
              <span className="text-1xs text-ink-muted">この会話の作業フォルダからの相対パスです。</span>
            </div>

            {started ? null : (
              <>
                {primary.kind === "update" ? <ShareUpdateTarget item={primary.item} /> : null}
                {primary.kind === "publishing" ? (
                  <p className="break-words text-warn">{SHARE_PUBLISHING_NOTE}</p>
                ) : null}
                {primary.kind === "missing" ? (
                  <p role={pinnedLoading ? undefined : "alert"} className="break-words text-warn">
                    {pinnedLoading ? SHARE_EXTRA_RESOLVING_NOTE : SHARE_TARGET_MISSING_NOTE}
                  </p>
                ) : null}
                {primary.kind === "create" ? (
                  <label className="grid gap-1">
                    <span className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">表示名</span>
                    <input
                      type="text"
                      value={name}
                      maxLength={SHARE_NAME_MAX_LENGTH}
                      // 空欄で送ると API がディレクトリ名へ落とす (root はセッション ID になる)
                      placeholder="未入力ならディレクトリ名"
                      onChange={(event) => setName(event.currentTarget.value)}
                      className="field text-xs"
                    />
                    {/* URL は共有物の id から作る script 名で決まり、表示名では変わらない */}
                    <span className="text-1xs text-ink-muted">表示名です。公開 URL は変わりません</span>
                  </label>
                ) : null}
                {unavailable ? null : (
                  <ShareExtraExcludes
                    names={extraNames}
                    input={extraInput}
                    disabled={extraResolving}
                    onInputChange={setExtraInput}
                    onChange={share.setExtraExcludeNames}
                  />
                )}
                {/* 追加除外が決まらないと検出できない。先にそちらを設定し直してもらう */}
                {unavailable || (extraNames === null && releasedPaths !== null) ? null : (
                  <ShareDangerousFiles
                    detection={share.detection}
                    settled={share.preview.status === "ready"}
                    loading={share.preview.status === "loading"}
                    releasedPaths={releasedPaths}
                    liveMayHold={primary.kind === "update" && sharedContentMayHoldDangerous(primary.item)}
                    disabled={extraResolving}
                    onChange={share.setReleasedPaths}
                  />
                )}
                {/* 除外を読み取れない間は、効かない一覧を「公開される内容」として見せない */}
                {scope === null || primary.kind === "missing" ? null : <SharePreview state={share.preview} />}
                {/* プレビューが失敗すると公開元が分からない。存在を断定せず、更新する逃げ道だけを案内する */}
                {share.preview.status === "failed" && share.sourcePath === null && target.shareId === undefined ? (
                  <p className="text-1xs break-words text-ink-muted">{SHARE_PREVIEW_FAILED_UPDATE_HINT}</p>
                ) : null}
                {/* 4 行は毎回読ませたい量ではないので畳み、summary だけで要点が読めるようにする */}
                <CollapsibleNotice summary={SHARE_CONFIRM_SUMMARY}>
                  {(primary.kind === "update" ? SHARE_UPDATE_CONFIRM_NOTES : SHARE_CONFIRM_NOTES).map((note) => (
                    <p key={note}>{note}</p>
                  ))}
                </CollapsibleNotice>
              </>
            )}

            {share.error === undefined ? null : (
              <p role="alert" className="break-words text-warn">
                {share.error}
              </p>
            )}

            {started ? <ShareOutcome active={active} submitting={share.submitting} onQr={setQrId} /> : null}

            {/* 停止・削除・改名はこのダイアログに置かないため、管理面への出口をここに 1 本だけ作る */}
            {started && !share.submitting ? (
              <button type="button" onClick={openSharingSettings} className="btn-quiet w-fit singleColumn:min-h-11">
                <GearIcon />
                共有物を管理
              </button>
            ) : null}

            {/* 閉じると受付済みの表示は失われるが、公開はサーバー側で続く。閉じるは塞がない */}
            {busy ? <p className="text-1xs break-words text-ink-muted">{SHARE_CLOSE_HINT}</p> : null}
          </div>

          <div hidden={activeTab !== "items"} className="grid content-start gap-3.5">
            {/* 受付した 1 件は「公開」タブの結果に出す。他に何も無いときは空の見出しを残さない */}
            {listed.length === 0 && active !== undefined && !share.failed ? null : (
              <section className="grid gap-2">
                <h3 className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">この会話の共有物</h3>
                {share.loading ? (
                  <p className="text-ink-muted">
                    <LoadingMark />
                  </p>
                ) : null}
                {share.failed ? (
                  <p role="alert" className="break-words text-warn">
                    共有物の一覧を取得できませんでした。
                  </p>
                ) : null}
                {!share.loading && !share.failed && listed.length === 0 ? (
                  <p className="text-ink-muted">この会話の共有物はまだありません。</p>
                ) : null}
                <ul className="grid gap-2">
                  {listed.map((item) => (
                    <ShareListItem key={item.id} item={item} onQr={setQrId} />
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>

        {/* 受付した後はフッターを出さず、ヘッダーの X だけを閉じる導線にする */}
        {started ? null : (
          <footer className="grid shrink-0 gap-1.5 border-t border-line px-4 py-3">
            {/* 副次の新規作成は Worker を 1 つ増やすので、押す前に行を添える */}
            {primary.kind === "update" ? (
              <p className="text-right text-1xs break-words text-ink-muted">{SHARE_CREATE_SECONDARY_NOTE}</p>
            ) : null}
            {/* 実行中は公開しない (受付時の ZIP が書き換え途中の成果物になり得る)。理由は BFF の 409 と同じ条件 */}
            {blockedReason === undefined ? null : (
              <p className="text-right text-1xs break-words text-warn">{blockedReason}</p>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                ref={cancelRef}
                type="button"
                className="btn-quiet singleColumn:min-h-11"
                onClick={() => shellRef.current?.requestClose()}
              >
                キャンセル
              </button>
              {primary.kind === "update" ? (
                <button
                  type="button"
                  className="btn-quiet singleColumn:min-h-11"
                  disabled={busy || blockedReason !== undefined}
                  onClick={createNew}
                >
                  新しく共有
                </button>
              ) : null}
              {/* 公開中は主操作を出さず、理由だけを本文に出す */}
              {unavailable ? null : (
                <button
                  type="submit"
                  className="btn-primary singleColumn:min-h-11"
                  disabled={busy || blockedReason !== undefined}
                >
                  <ShareIcon />
                  {primary.kind === "update" ? "更新する" : "共有する"}
                </button>
              )}
            </div>
          </footer>
        )}
      </form>
      {qrId === null ? null : (
        <QrCodeDialog item={sharedContentQrTarget(share.items, qrId)} onClose={() => setQrId(null)} />
      )}
    </ModalDialog>
  );
}

/** 更新の対象。更新先の URL は既に決まっているので、開く / コピーを添えずに表示だけする */
function ShareUpdateTarget({ item }: { item: SharedContentResponse }) {
  return (
    <section aria-label="更新する共有物" className="grid gap-1.5 rounded-lg border border-line bg-soft px-3 py-2.5">
      <h3 className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">更新する共有物</h3>
      <p className="break-words text-ink-soft">{item.name}</p>
      <p className="break-words text-ink-soft">{shareUpdateNote(item)}</p>
      {/* 受付時に確定した URL。未デプロイ / failed でも、記録がある限り更新先として見せる */}
      {item.publicUrl === null ? null : (
        <code className="block min-w-0 text-2xs break-all text-ink-soft select-all">{item.publicUrl}</code>
      )}
      <p className="text-1xs break-words text-ink-muted">{SHARE_NAME_LOCKED_NOTE}</p>
    </section>
  );
}

/** この公開物だけの除外名。共通の除外は 設定 → 共有 が持ち、ここからは足すことだけができる */
function ShareExtraExcludes({
  names,
  input,
  disabled,
  onInputChange,
  onChange,
}: {
  /** null は保存値の破損。空の一覧と見分けられるよう、設定し直すまで入力欄を出さない */
  names: readonly string[] | null;
  input: string;
  disabled: boolean;
  onInputChange: (value: string) => void;
  onChange: (names: readonly string[]) => void;
}) {
  const [error, setError] = useState<string>();
  const add = () => {
    if (names === null || disabled) return;
    const next = addShareExtraExcludeName(names, input);
    setError(next.error);
    if (next.error !== undefined) return;
    onInputChange("");
    if (next.names !== names) onChange(next.names);
  };
  return (
    <section aria-label="この公開物の除外" className="grid gap-1.5 rounded-lg border border-line bg-soft px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">この公開物の除外</h3>
        {names === null ? null : (
          <span className="shrink-0 text-1xs text-ink-muted tabular-nums">
            {names.length} / {SHARE_EXTRA_MAX_NAMES}
          </span>
        )}
      </div>
      <p className="text-1xs break-words text-ink-muted">{SHARE_EXTRA_NOTE}</p>
      {names === null ? (
        <>
          <p role="alert" className="break-words text-warn">
            {SHARE_EXTRA_BROKEN_NOTE}
          </p>
          <button type="button" className="btn-quiet w-fit singleColumn:min-h-11" onClick={() => onChange([])}>
            除外を設定し直す
          </button>
        </>
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-2">
            <input
              type="text"
              value={input}
              disabled={disabled}
              placeholder="例: notes.md"
              aria-label="この公開物で除外する名前"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setError(undefined);
                onInputChange(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                // 外側の form は公開を確定するので、Enter を送信へ渡さない
                event.preventDefault();
                const { isComposing, keyCode } = event.nativeEvent;
                if (!isImeComposingEnter({ isComposing, keyCode })) add();
              }}
              className="field min-w-0 flex-1 text-xs"
            />
            <button type="button" className="btn-quiet singleColumn:min-h-11" disabled={disabled} onClick={add}>
              <PlusIcon />
              追加
            </button>
          </div>
          {error === undefined ? null : (
            <p role="alert" className="text-1xs break-words text-danger-text">
              {error}
            </p>
          )}
          {names.length === 0 ? null : (
            <ul className="grid min-w-0 gap-0.5">
              {names.map((name) => (
                <li key={name} className="flex min-w-0 items-center gap-2">
                  <code className="min-w-0 flex-1 text-1xs break-all text-ink-soft">{name}</code>
                  <button
                    type="button"
                    className="grid size-6 shrink-0 place-items-center rounded-md text-ink-soft transition-colors hover:bg-raised hover:text-danger singleColumn:size-11"
                    aria-label={`${name} をこの公開物の除外から外す`}
                    title="除外から外す"
                    onClick={() => onChange(names.filter((entry) => entry !== name))}
                  >
                    <TrashIcon />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-1xs break-words text-ink-muted">{SHARE_EXTRA_SAVED_NOTE}</p>
        </>
      )}
    </section>
  );
}

/**
 * 公開前のプレビュー。取得中 / 失敗 / 成功を分けて出し、失敗しても公開の操作は塞がない
 * （プレビューは補助で、公開されるものの確定は公開ジョブの検証）。
 */
function SharePreview({ state }: { state: SharePreviewState }) {
  const preview = state.status === "ready" ? state.preview : null;
  const summary = preview === null ? null : sharePreviewSummary(preview);
  return (
    <section aria-label="公開される内容" className="grid gap-1.5 rounded-lg border border-line bg-soft px-3 py-2.5">
      <h3 className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">公開される内容</h3>
      {state.status === "loading" ? (
        <p className="flex items-center gap-1.5 text-ink-muted">
          <RunSpinnerIcon />
          確認しています…
        </p>
      ) : null}
      {state.status === "failed" ? (
        <>
          <p role="alert" className="break-words text-warn">
            {state.message}
          </p>
          <p className="text-1xs break-words text-ink-muted">プレビューは取得できませんでしたが、共有はできます。</p>
        </>
      ) : null}
      {preview === null || summary === null ? null : (
        <>
          {summary.totals === null ? null : <p className="break-words text-ink-soft">{summary.totals}</p>}
          {summary.rows.length === 0 ? null : (
            <ul className="grid gap-0.5">
              {summary.rows.map((row) => (
                <li key={row.name} className="flex min-w-0 items-baseline justify-between gap-2 text-1xs">
                  <span className="min-w-0 break-all text-ink-soft">{row.name}</span>
                  <span className="shrink-0 text-ink-muted">{row.size}</span>
                </li>
              ))}
            </ul>
          )}
          {summary.notes.map((note) => (
            <p key={note} className="text-1xs break-words text-ink-muted">
              {note}
            </p>
          ))}
          {preview.problems.length === 0 ? null : (
            <ul className="grid gap-0.5">
              {preview.problems.map((problem) => (
                <li key={problem} className="flex min-w-0 gap-1.5 break-words text-warn">
                  <span className="shrink-0">
                    <WarningIcon />
                  </span>
                  <span className="min-w-0">{problem}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <p className="text-1xs break-words text-ink-muted">
        この時点の見え方です。公開されるものは公開時に検証し直します。
      </p>
    </section>
  );
}

/** 受付した 1 件の状態。公開中は操作を出さず、完了で URL・共有 ID・開く / QR / コピーを出す */
function ShareOutcome({
  active,
  submitting,
  onQr,
}: {
  active: SharedContentResponse | undefined;
  submitting: boolean;
  onQr: (id: string) => void;
}) {
  if (submitting) {
    return (
      <p aria-live="polite" className="flex items-center gap-1.5 text-ink-soft">
        <RunSpinnerIcon />
        公開を受け付けています…
      </p>
    );
  }
  if (active === undefined) return null;
  const view = shareStatusView(active);
  return (
    <div className="grid gap-1.5 rounded-lg border border-line bg-soft px-3 py-2.5">
      <ShareStatusLine view={view} />
      {view.openUrl === null ? null : <ShareUrl url={view.openUrl} id={active.id} onQr={() => onQr(active.id)} />}
      <ShareId id={active.id} />
      <ShareNote view={view} />
      <AutoExcludedFiles item={active} />
    </div>
  );
}

/** この会話の共有物 1 件。公開済みなら URL と開く / QR / コピーを出す */
function ShareListItem({ item, onQr }: { item: SharedContentResponse; onQr: (id: string) => void }) {
  const view = shareStatusView(item);
  return (
    <li className="grid min-w-0 gap-1 border-b border-line pb-2 last:border-b-0 last:pb-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 truncate font-semibold text-ink-strong">{item.name}</span>
        <ShareStatusLine view={view} />
      </div>
      {view.openUrl === null ? null : <ShareUrl url={view.openUrl} id={item.id} onQr={() => onQr(item.id)} />}
      <ShareId id={item.id} />
      <ShareNote view={view} />
      {/* 未デプロイの固定文言とは別に、BFF が分類した理由を表示だけに使う */}
      {isSharedContentUndeployed(item) && item.lastError !== null ? (
        <p className="text-1xs break-words text-ink-muted">{item.lastError}</p>
      ) : null}
      <AutoExcludedFiles item={item} />
    </li>
  );
}

/**
 * 共有 ID。`failed` は URL が無く、同じディレクトリの再公開は名前が重なるため、一覧でも出さないと識別できない
 */
function ShareId({ id }: { id: string }) {
  return (
    <p className="text-1xs break-all text-ink-muted">
      共有 ID: <span className="text-ink-soft select-all">{id}</span>
    </p>
  );
}

/** 状態の 1 行。色だけに頼らず、公開中はスピナーを添える */
function ShareStatusLine({ view }: { view: ShareStatusView }) {
  const tone =
    view.tone === "ok"
      ? "text-ok"
      : view.tone === "warn"
        ? "text-warn"
        : view.tone === "danger"
          ? "text-danger-text"
          : "text-ink-soft";
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-2xs", tone)}>
      {view.tone === "busy" ? <RunSpinnerIcon /> : null}
      {view.label}
    </span>
  );
}

/** 失敗・結果不明の理由。BFF の固定文言をそのまま出し、生の応答は画面へ出さない */
function ShareNote({ view }: { view: ShareStatusView }) {
  if (view.note === null) return null;
  return (
    <p className={cn("text-1xs break-words", view.tone === "danger" ? "text-danger-text" : "text-warn")}>{view.note}</p>
  );
}

/** 公開 URL と、外部タブで開く / QR / クリップボードへコピーの 3 操作。長い URL は折り返す */
function ShareUrl({ url, id, onQr }: { url: string; id: string; onQr: () => void }) {
  const { copiedId, copyMessage, copyFailure } = useMessageCopy();
  const failure = copyFailure(id);
  return (
    <div className="grid min-w-0 gap-1">
      <code className="block min-w-0 text-2xs break-all text-ink-soft select-all">{url}</code>
      <div className="flex flex-wrap items-center gap-2">
        <a href={url} target="_blank" rel="noreferrer noopener" className="btn-quiet">
          <ExternalLinkIcon />
          開く
        </a>
        <button type="button" className="btn-quiet" onClick={onQr}>
          <QrCodeIcon />
          QR コード
        </button>
        <button type="button" className="btn-quiet" onClick={() => void copyMessage(url, id)}>
          {copiedId === id ? "コピーしました" : "URL をコピー"}
        </button>
      </div>
      {failure === undefined ? null : (
        <p role="alert" className="text-1xs break-words text-danger-text">
          コピーできませんでした。URL を選択してコピーしてください。
        </p>
      )}
    </div>
  );
}

import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { ApiError } from "../api/http";
import {
  applyBackupRestore,
  backupExportUrl,
  getBackupExportCheck,
  planBackupRestore,
  resetDefinitions,
} from "../api/settings";
import {
  BACKUP_EXPORT_HEADING,
  BACKUP_PAGE_TITLE,
  BACKUP_PLAINTEXT_NOTE,
  BACKUP_RESET_HEADING,
  BACKUP_RESTORE_HEADING,
  BACKUP_WILL_REPLACE_NOTE,
  BACKUP_KEPT_NOTE,
  BACKUP_SKILL_LIMITS_NOTE,
} from "../lib/backup";
import {
  ALL_BACKUP_TARGETS,
  createBackup,
  createBackupStore,
  type BackupRestoreFlow,
  type BackupState,
} from "../lib/backupFlow";
import { messageFor } from "../lib/errors";
import { BACKUP_SUBSECTIONS, DEFAULT_BACKUP_SUBSECTION, type BackupSubsection } from "../lib/settingsNav";
import type { BackupExportCheck, BackupRestorePlan, BackupTarget } from "../types";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsPageLayout";
import { BackupExportTargets } from "./backup/BackupExportTargets";
import { BackupResetDialog } from "./backup/BackupResetDialog";
import { ConversationDataTab } from "./backup/ConversationDataTab";
import { BackupRestoreDialog } from "./backup/BackupRestoreDialog";
import type { ModalDialogHandle } from "./ModalDialog";
import { SettingsTabs } from "./SettingsTabs";

/** 復元ダイアログが描く段階 (done は確認内容を持たないため、退場の間は前の段階を渡す) */
type RestorableFlow = Exclude<BackupRestoreFlow, { status: "idle" } | { status: "done" }>;

export type BackupSettingsPageProps = SettingsPageProps & {
  /** 復元 / 全削除の後のカタログ取り直し */
  refreshCatalog: () => Promise<unknown> | void;
  /** URL が決めるタブ。既定は定義 (lib/settingsNav.ts) */
  backupSubsection?: BackupSubsection;
  onSelectBackupSubsection?: (subsection: BackupSubsection) => void;
  /** 会話の全削除の直後の取り直し */
  onConversationsReset?: () => Promise<void>;
  /** 会話の全削除の結果を閉じた後 (消えたスペースを選択中だったときの切替) */
  onConversationsSettled?: () => void;
};

/** 復元の 409 `blocked` が添える再 plan を ApiError から取り出す */
function blockedPlanOf(error: unknown): BackupRestorePlan | null {
  return error instanceof ApiError ? (error.plan ?? null) : null;
}

/** 設定 → バックアップ。書き出し / 復元 / 全削除の 3 つだけを置く (docs/backup.md) */
export function BackupSettingsPage({
  singleColumn = false,
  onBack,
  onOpenNav,
  refreshCatalog,
  backupSubsection = DEFAULT_BACKUP_SUBSECTION,
  onSelectBackupSubsection,
  onConversationsReset,
  onConversationsSettled,
}: BackupSettingsPageProps) {
  const [note, setNote] = useState<{ text: string; error: boolean }>({ text: BACKUP_PLAINTEXT_NOTE, error: false });
  const [conversationNote, setConversationNote] = useState<{ text: string; error: boolean } | undefined>(undefined);
  const [targets, setTargets] = useState<BackupTarget[]>([...ALL_BACKUP_TARGETS]);
  const [resetCheck, setResetCheck] = useState<BackupExportCheck | null>(null);
  const [exportCheck, setExportCheck] = useState<BackupExportCheck | null>(null);
  // App の再描画のたびに `refreshCatalog` の identity は変わる。ストアの deps に直接入れると
  // 画面が再描画されるたびに作り直され、開いているダイアログが idle に戻る
  const refreshRef = useRef(refreshCatalog);
  useEffect(() => {
    refreshRef.current = refreshCatalog;
  }, [refreshCatalog]);
  const [store] = useState(() =>
    createBackupStore((reload) =>
      createBackup({
        checkExport: getBackupExportCheck,
        exportUrl: backupExportUrl,
        startDownload: (url, name) => {
          const link = document.createElement("a");
          link.href = url;
          link.download = name;
          link.rel = "noopener";
          link.click();
        },
        planRestore: planBackupRestore,
        applyRestore: applyBackupRestore,
        resetDefinitions,
        blockedPlan: blockedPlanOf,
        reload,
        note: (text, error) => setNote({ text, error }),
      }),
    ),
  );
  store.update({ reload: () => void refreshRef.current() });
  const backup = store.backup;
  const state = useSyncExternalStore(backup.subscribe, backup.state) as BackupState;
  const restoreHandleRef = useRef<ModalDialogHandle | null>(null);
  // 復元の成功 (done) は確認内容を持たない。退場の間は最後の review / applying を描き、
  // 閉じ切ってから closeRestore で idle へ戻す
  const restoreShownRef = useRef<RestorableFlow | null>(null);
  if (state.restore.status !== "idle" && state.restore.status !== "done") {
    restoreShownRef.current = state.restore;
  }
  const restoreDialogFlow =
    state.restore.status === "done" ? restoreShownRef.current : state.restore.status === "idle" ? null : state.restore;
  const restoreStatus = state.restore.status;

  useEffect(() => {
    if (restoreStatus !== "done") return;
    const handle = restoreHandleRef.current;
    // 殻がまだ居ない (初回の done) ときはアニメを諦めて即座に閉じる
    if (handle === null) backup.closeRestore();
    else handle.requestClose();
  }, [restoreStatus, backup]);

  // 選んだ対象の件数と書き出し可否を押す前に出す (取得できなくても操作は止めない)
  useEffect(() => {
    let stale = false;
    void getBackupExportCheck(targets).then(
      (check) => {
        if (!stale) setExportCheck(check);
      },
      () => {
        if (!stale) setExportCheck(null);
      },
    );
    return () => {
      stale = true;
    };
  }, [targets]);

  const toggleExportTarget = (target: BackupTarget) => {
    const next = targets.includes(target) ? targets.filter((item) => item !== target) : [...targets, target];
    // 1 つも選ぶと空の ZIP になるため、書き出しの対象は最後の 1 つを外せない
    if (next.length === 0) return;
    setTargets(next);
  };

  const onSelectFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    // 同じファイルを選び直せるよう、input は毎回空にする
    event.currentTarget.value = "";
    if (file) void backup.selectRestoreFile(file);
  };

  const openReset = async () => {
    try {
      setResetCheck(await getBackupExportCheck(ALL_BACKUP_TARGETS));
    } catch (error) {
      // 件数が取れなくても確認ダイアログは開く (件数だけを出さない)
      setResetCheck(null);
      setNote({ text: messageFor(error), error: true });
    }
    backup.openReset();
  };

  const exporting = state.exporting;
  const conversations = backupSubsection === "conversations";

  return (
    <>
      <SettingsPageLayout
        eyebrow="BACKUP"
        title={BACKUP_PAGE_TITLE}
        caption={
          conversations
            ? "会話・作業フォルダ・添付を一方向に持ち出す (復元はできません)か、まとめて削除します。"
            : "エージェント・定型プロンプト・共通スキルだけを 1 つの ZIP にまとめて持ち出し、別の環境へ復元します。"
        }
        singleColumn={singleColumn}
        onBack={onBack}
        onOpenNav={onOpenNav}
        note={conversations ? conversationNote : note}
        tabs={
          <SettingsTabs
            items={BACKUP_SUBSECTIONS}
            active={backupSubsection}
            onSelect={onSelectBackupSubsection}
            ariaLabel="バックアップ"
            singleColumn={singleColumn}
          />
        }
      >
        <div className="grid min-h-0 min-w-0 scrollbar-thin content-start gap-4 overflow-y-auto px-4 py-3.5 text-xs leading-relaxed wide:px-5">
          {conversations ? (
            <ConversationDataTab
              singleColumn={singleColumn}
              onNote={(text, error) => setConversationNote({ text, error })}
              onConversationsReset={async () => onConversationsReset?.()}
              onConversationsSettled={() => onConversationsSettled?.()}
            />
          ) : (
            <>
              <section className="grid gap-2 rounded-lg border border-line bg-soft p-3">
                <h3 className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
                  {BACKUP_EXPORT_HEADING}
                </h3>
                <p className="text-2xs leading-relaxed break-words text-ink-muted">
                  選んだ対象を 1 つの ZIP にまとめます。会話・プロジェクト・設定・API
                  キー・プロジェクト側スキルは含まれません。
                </p>
                <BackupExportTargets
                  targets={targets}
                  all={ALL_BACKUP_TARGETS}
                  check={exportCheck}
                  disabled={exporting}
                  onToggle={toggleExportTarget}
                />
                <button
                  type="button"
                  className="btn-primary w-fit singleColumn:min-h-11"
                  disabled={exporting}
                  onClick={() => void backup.exportBackup(targets)}
                >
                  {exporting ? "確認しています…" : "書き出す"}
                </button>
              </section>

              <section className="grid gap-2 rounded-lg border border-line bg-soft p-3">
                <h3 className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
                  {BACKUP_RESTORE_HEADING}
                </h3>
                <p className="text-2xs leading-relaxed break-words text-ink-muted">{BACKUP_WILL_REPLACE_NOTE}</p>
                <label className="btn-quiet w-fit cursor-pointer singleColumn:min-h-11">
                  バックアップを選ぶ
                  <input type="file" accept=".zip,application/zip" className="sr-only" onChange={onSelectFile} />
                </label>
                <p className="text-2xs leading-relaxed break-words text-ink-ghost">{BACKUP_KEPT_NOTE}</p>
                <p className="text-2xs leading-relaxed break-words text-ink-ghost">{BACKUP_SKILL_LIMITS_NOTE}</p>
              </section>

              <section className="grid gap-2 rounded-lg border border-danger/40 bg-danger/5 p-3">
                <h3 className="text-2xs font-semibold tracking-widest text-danger-text uppercase">
                  {BACKUP_RESET_HEADING}
                </h3>
                <p className="text-2xs leading-relaxed break-words text-ink-muted">
                  ユーザー定義のエージェント、自作の定型プロンプト、共通スキルを削除します。元に戻せません。
                </p>
                <button
                  type="button"
                  className="btn-danger w-fit singleColumn:min-h-11"
                  onClick={() => void openReset()}
                >
                  {BACKUP_RESET_HEADING}
                </button>
              </section>
            </>
          )}
        </div>
      </SettingsPageLayout>

      {restoreDialogFlow === null ? null : (
        <BackupRestoreDialog
          flow={restoreDialogFlow}
          singleColumn={singleColumn}
          onToggleTarget={(target) => void backup.toggleTarget(target)}
          onConfirmed={backup.setConfirmed}
          onApply={() => void backup.apply()}
          onClose={backup.closeRestore}
          handleRef={restoreHandleRef}
        />
      )}
      {state.reset.status === "idle" ? null : (
        <BackupResetDialog
          flow={state.reset}
          check={resetCheck}
          singleColumn={singleColumn}
          onApply={() => void backup.applyReset()}
          onClose={backup.closeReset}
        />
      )}
    </>
  );
}

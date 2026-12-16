import { useEffect, useRef, useState } from "react";
import type { ArchiveSettings } from "../hooks/useArchiveSettings";
import { useWorkspaceUploads } from "../hooks/useWorkspaceUploads";
import { cn } from "../lib/cn";
import { normalizeFileTreeRoot } from "../lib/fileTree";
import { DEFAULT_FILES_SUBSECTION, FILES_SUBSECTIONS, type FilesSubsection } from "../lib/settingsNav";
import { UNSAVED_RELOAD_NOTE } from "../lib/settingsNotes";
import { ArchiveExcludeSettings } from "./ArchiveExcludeSettings";
import { ExcludeNamesToolbar } from "./ExcludeNamesToolbar";
import { FileBrowser } from "./FileBrowser";
import { FileBrowserScrollArea } from "./FileBrowserScrollArea";
import { FileDropZone } from "./file-tree/FileDropZone";
import { FileUploadStatus } from "./file-tree/FileUploadStatus";
import { ReloadButton } from "./ReloadButton";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsPageLayout";
import { TabToolbar } from "./TabToolbar";

export type FileTreePageProps = SettingsPageProps & {
  /** ワークスペース root 相対 ("" や絶対パスは root へ畳まれる) */
  cwd: string;
  /** ワークスペース root の絶対パス (health.cwd)。行の絶対パスのコピーに使う (未取得の "" では出さない) */
  rootCwd?: string;
  /** アーカイブの除外名の実効値（app 状態）。行のダウンロードの出し分けに使う */
  excludeNames: readonly string[];
  /** プレビュー オリジンのブラウザから見たポート (health)。未取得は undefined */
  filePreviewPort?: number;
  /** プレビュー オリジン (health の filePreviewOrigin)。設定済みならポートより優先する */
  filePreviewOrigin?: string;
  /** 会話の作業フォルダから移ったときに、ツリーで位置を示すフォルダ (root 相対) */
  revealRequest?: { seq: number; path: string } | null;
  /** 適用した reveal 要求を App へ返す */
  onRevealHandled?: (seq: number) => void;
  /** 「ダウンロードの除外」タブの中身。下書き / 保存の状態は facade が持つ */
  archiveSettings: ArchiveSettings;
  /** URL が決めるタブ。既定はファイルツリー (lib/settingsNav.ts) */
  filesSubsection?: FilesSubsection;
  onSelectFilesSubsection: (subsection: FilesSubsection) => void;
  /** 設定 → 共有「公開の除外」へ移る（ダウンロードの除外との違いを示す導線） */
  onOpenSharingExclusions: () => void;
};

/**
 * 設定 → ファイル。root は選択に追随させず常にワークスペース root に固定する (同じ画面が別の場所を
 * 指すと分からなくなる)。ダウンロードの除外は行の導線と対になるので、同じ画面のタブに置く。
 */
export function FileTreePage({
  cwd,
  rootCwd,
  excludeNames,
  filePreviewPort,
  filePreviewOrigin,
  revealRequest,
  onRevealHandled,
  archiveSettings,
  filesSubsection = DEFAULT_FILES_SUBSECTION,
  onSelectFilesSubsection,
  onOpenSharingExclusions,
  singleColumn = false,
  onBack,
  onOpenNav,
}: FileTreePageProps) {
  // root が固定なので key は不要 (root が変わる画面は呼び出し側で FileBrowser を張り替える)
  const rootPath = normalizeFileTreeRoot(cwd);
  const [reloadToken, setReloadToken] = useState(0);
  // ドロップされたファイルはこの面の root (常にワークスペース root) の直下へ保存し、全件の決着後に 1 回だけ
  // 一覧を取り直す。失敗や拒否は tasks に残し、成功した分だけを黙って反映しない
  const uploads = useWorkspaceUploads({
    dir: rootPath,
    onUploaded: () => setReloadToken((token) => token + 1),
  });
  // 追加前の入力はタブの親が持つ。本文はタブ切替で unmount されるため、子に置くと入力中の名前が消える
  const [excludeInput, setExcludeInput] = useState("");
  const archive = filesSubsection === "archive";
  const { dirty, note } = archiveSettings;
  const submitExcludeInput = () => {
    // 追加できなかったときは入力を残す（上限や重複の理由をその場で直せるように）
    if (archiveSettings.add(excludeInput)) setExcludeInput("");
  };
  const activeTabRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (singleColumn) activeTabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [singleColumn, filesSubsection]);
  /** 下書きを捨てる再読み込みが押せない理由。変更が無い間は出さない */
  const unsavedReloadNote = archive && dirty ? UNSAVED_RELOAD_NOTE : null;
  // 操作はタブごとに変える (ツリーは今の一覧の取り直し、除外は下書きの保存)
  const actions = archive ? (
    <ExcludeNamesToolbar settings={archiveSettings} />
  ) : (
    <ReloadButton onClick={() => setReloadToken((token) => token + 1)}>再読み込み</ReloadButton>
  );

  return (
    <SettingsPageLayout
      eyebrow="FILES"
      title="ファイル"
      // ツリーの root は常にワークスペース root ("/") で、面を選ぶ情報にならないため caption を出さない
      caption={
        archive ? (
          <>
            ダウンロードから除外する名前を決めます。
            {/* singleColumn の帯は操作だけで埋まり、理由が 1 文字幅まで潰れる。ヘッダ側で折り返して読ませる */}
            {singleColumn && unsavedReloadNote ? (
              <div className="pt-0.5 text-2xs text-ink-muted">{unsavedReloadNote}</div>
            ) : null}
          </>
        ) : undefined
      }
      toolbar={
        <TabToolbar
          context={
            !singleColumn && unsavedReloadNote ? (
              <span className="text-2xs text-ink-muted">{unsavedReloadNote}</span>
            ) : undefined
          }
          actions={actions}
        />
      }
      tabs={
        <div
          role="tablist"
          aria-label="ファイルの設定"
          className={cn(
            "flex min-w-0 shrink-0 gap-1 overflow-x-auto border-b border-line",
            singleColumn ? "px-2" : "px-4",
          )}
        >
          {FILES_SUBSECTIONS.map((item) => (
            <button
              key={item.subsection}
              ref={filesSubsection === item.subsection ? activeTabRef : undefined}
              type="button"
              role="tab"
              aria-selected={filesSubsection === item.subsection}
              onClick={() => onSelectFilesSubsection(item.subsection)}
              className={cn(
                "tab-item shrink-0 whitespace-nowrap",
                singleColumn && "px-1.5",
                filesSubsection === item.subsection && "tab-item-active",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      }
      // 除外タブの読み込み / 保存の注記。ツリーは行にエラーを出すため note を持たない
      note={archive ? note : undefined}
      singleColumn={singleColumn}
      onOpenNav={onOpenNav}
      onBack={onBack}
    >
      {archive ? (
        <ArchiveExcludeSettings
          archiveSettings={archiveSettings}
          input={excludeInput}
          onInputChange={setExcludeInput}
          onSubmit={submitExcludeInput}
          onOpenSharingExclusions={onOpenSharingExclusions}
        />
      ) : (
        <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)]">
          <FileUploadStatus tasks={uploads.tasks} busy={uploads.busy} onDismiss={uploads.dismiss} />
          <FileDropZone
            onFiles={uploads.start}
            hint="ワークスペース直下に保存します"
            className="col-start-1 row-start-2 grid min-h-0 grid-rows-1"
          >
            <FileBrowserScrollArea>
              <FileBrowser
                root={rootPath}
                rootCwd={rootCwd}
                reloadToken={reloadToken}
                searchable
                canRename
                excludeNames={excludeNames}
                filePreviewPort={filePreviewPort}
                filePreviewOrigin={filePreviewOrigin}
                revealRequest={revealRequest}
                onRevealHandled={onRevealHandled}
              />
            </FileBrowserScrollArea>
          </FileDropZone>
        </div>
      )}
    </SettingsPageLayout>
  );
}

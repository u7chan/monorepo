import { useRef, useState, type CSSProperties, type FormEvent } from "react";
import { useFileSkills, type FileSkillsState } from "../hooks/useFileSkills";
import { useFileSkillArchive } from "../hooks/useFileSkillArchive";
import { useSkillSources } from "../hooks/useSkillSources";
import { useWideLayout } from "../hooks/useLayoutMode";
import { useListDetailPane } from "../hooks/useListDetailPane";
import { useSettingsListWidth } from "../hooks/useSettingsListWidth";
import {
  FILE_SKILL_ADD_LABEL,
  FILE_SKILL_CREATE_HEADING,
  FILE_SKILL_EDIT_LABEL,
  FILE_SKILL_PANE_ERROR_NOTE,
  FILE_SKILL_PANE_LOADING_NOTE,
  FILE_SKILL_PANE_NOTE,
  FILE_SKILL_RELOAD_ARIA_LABEL,
  FILE_SKILL_RELOAD_LABEL,
  FILE_SKILL_SCOPE_LABEL,
  FILE_SKILL_SCOPE_TABS,
  SKILL_EXPORT_LABEL,
  SKILL_IMPORT_LABEL,
  type FileSkillScopeTab,
  fileSkillScopeCounts,
  isExportableFileSkill,
  skillExportAllLabel,
  skillExportAriaLabel,
} from "../lib/fileSkills";
import { cn } from "../lib/cn";
import { messageFor } from "../lib/errors";
import { MEMORY_NOTE, RELOAD_ABOVE_NOTE } from "../lib/settingsNotes";
import {
  fileSkillDeleteConfirmRequest,
  skillDiscardConfirmRequest,
  skillUnsyncConfirmRequest,
} from "../lib/settingsConfirm";
import { skillSourceName } from "../lib/skillSources";
import { skillListWidthStore } from "../lib/settingsListWidth";
import { skillUsageByPath, type SkillUsage } from "../lib/skillUsage";
import type { CatalogResponse, FileSkillInfo, SkillSource } from "../types";
import { useConfirm } from "./ConfirmProvider";
import { DefinitionList } from "./DefinitionList";
import { SettingsDetailHeader } from "./SettingsDetailHeader";
import { SettingsListResizeHandle } from "./SettingsListResizeHandle";
import { SettingsNoteRow } from "./SettingsNoteRow";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsPageLayout";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import { SettingsSearchField } from "./SettingsSearchField";
import { SettingsTabs } from "./SettingsTabs";
import { LoadingMark } from "./LoadingMark";
import { TabToolbar } from "./TabToolbar";
import { ReloadButton } from "./ReloadButton";
import { FileSkillEditorForm } from "./skill-settings/FileSkillEditorForm";
import { FileSkillList } from "./skill-settings/FileSkillList";
import { FileSkillPanel } from "./skill-settings/FileSkillPanel";
import { SkillImportDialog } from "./skill-settings/SkillImportDialog";
import { SkillSourceDialog } from "./skill-settings/SkillSourceDialog";
import { DownloadIcon, PencilIcon, PlusIcon, SparkleIcon, SkillListIcon, UploadIcon } from "./icons";

export type SkillSettingsPageProps = SettingsPageProps & {
  /**
   * 使用中エージェント数の導出に使う共有カタログ。未取得 (ビルトインもユーザー定義も空) のときは
   * 0 と断定せず、件数を出さない
   */
  catalog?: CatalogResponse;
  /** プレビュー オリジンのブラウザから見たポート (health)。未取得は undefined */
  filePreviewPort?: number;
  /** プレビュー オリジン (health の filePreviewOrigin)。設定済みならポートより優先する */
  filePreviewOrigin?: string;
  /** ワークスペース root の絶対パス (health.cwd)。ファイルタブの行の絶対パスをコピーする導線に使う */
  rootCwd?: string;
};

/** GUI で編集・削除できるのは手動の共通スキルだけ (GitHub 同期は同期元の単位で扱う) */
function isEditableOrigin(skill: FileSkillInfo): boolean {
  return skill.scope === "user" && skill.source === undefined;
}

/**
 * 一覧の先頭に置く「新しいスキル」の追加行。取得できていない間は保存先も一覧も無く、入力のあとに
 * 失敗するだけなので出さない (取得中 / 失敗の理由は一覧側の注記と再読み込みが示す)。
 */
export function fileSkillAddRow(
  state: FileSkillsState,
  startCreate: () => void,
): { label: string; onAdd: () => void } | undefined {
  return state.status === "ready" ? { label: FILE_SKILL_ADD_LABEL, onAdd: startCreate } : undefined;
}

/**
 * 選択が無いときの案内。一覧を取得できていない間は「新しいスキル」からの作成を案内しない
 * (追加行も出ないため、案内だけが残るとできない操作を促すことになる)。
 */
export function fileSkillPaneNote(state: FileSkillsState): string {
  if (state.status === "ready") return FILE_SKILL_PANE_NOTE;
  return state.status === "loading" ? FILE_SKILL_PANE_LOADING_NOTE : FILE_SKILL_PANE_ERROR_NOTE;
}

/**
 * 面の案内を文ごとに行へ分ける。日本語は文節の途中でも折り返されるので、そのまま流すと
 * 「…「新しいスキル」か / ら作成できます。」のように語の途中で切れる。文の切れ目で行を分けて置く
 */
export function fileSkillPaneNoteLines(state: FileSkillsState): string[] {
  return fileSkillPaneNote(state)
    .split(/(?<=。)/)
    .filter((line) => line !== "");
}

/**
 * スキルの管理ページ。900px 以上の desktop では一覧と詳細を並べ、それ以外では同じページの中で
 * 一覧 ⇄ 詳細を切り替える (docs/ui-layout.md の「設定の一覧と編集の境界」)。
 */
export function SkillSettingsPage({
  catalog,
  filePreviewPort,
  filePreviewOrigin,
  rootCwd,
  singleColumn = false,
  onBack,
  onOpenNav,
}: SkillSettingsPageProps) {
  const wide = useWideLayout();
  const split = !singleColumn && wide;
  const listWidth = useSettingsListWidth(skillListWidthStore, split);
  const confirm = useConfirm();
  const [note, setNote] = useState<{ text: string; error: boolean }>({ text: MEMORY_NOTE, error: false });
  // スコープタブと検索は表示だけを絞る (個別の選択と詳細の対象は変えない)
  const [scope, setScope] = useState<FileSkillScopeTab>("all");
  const [query, setQuery] = useState("");
  // ファイルスキルの選択は一覧の root 相対 relativePath で持つ (変更要求のキーと同じ。上書きされた
  // 組み込みは同名の共通行と並ぶため、名前では 1 件に定まらない)
  const [selectedFileSkillRel, setSelectedFileSkillRel] = useState<string | null>(null);
  // 同じ行を押し直したときも本文を取り直すための世代 (パネルの key に混ぜる)
  const [selectedFileSkillSeq, setSelectedFileSkillSeq] = useState(0);
  const pane = useListDetailPane({
    split,
    selectedId: selectedFileSkillRel,
    rowAttribute: "data-skill-row",
  });
  const fileSkills = useFileSkills();
  const selectedFileSkill =
    selectedFileSkillRel && fileSkills.state.status === "ready"
      ? fileSkills.state.skills.find((skill) => skill.relativePath === selectedFileSkillRel)
      : undefined;
  const fileSkillEditor = fileSkills.editor;
  // 共通スキルの本文と保存可否は編集内容 (detail) から出す。編集中はその下書きが正になる
  const selectedFileSkillDetail =
    selectedFileSkill &&
    isEditableOrigin(selectedFileSkill) &&
    (fileSkillEditor.status === "view" || fileSkillEditor.status === "edit") &&
    fileSkillEditor.relativePath === selectedFileSkill.relativePath
      ? fileSkillEditor.detail
      : undefined;
  const editingFileSkill =
    selectedFileSkill &&
    fileSkillEditor.status === "edit" &&
    fileSkillEditor.relativePath === selectedFileSkill.relativePath
      ? fileSkillEditor
      : null;
  const creatingFileSkill = fileSkillEditor.status === "create" ? fileSkillEditor : null;
  const setNoteText = (text: string, error = false) => setNote({ text, error });

  // 使用中エージェント数。カタログ未取得のときは渡さず、0 と断定しない
  const catalogReady = catalog !== undefined && (catalog.builtinAgent !== null || catalog.agents.length > 0);
  const usage: SkillUsage | undefined =
    catalogReady && fileSkills.state.status === "ready"
      ? skillUsageByPath({
          agents: catalog.agents,
          skills: fileSkills.state.skills,
          builtinAgentId: catalog.builtinAgent?.id,
        })
      : undefined;

  /** インポートした共通スキルを選択して開く。一覧は適用後に取り直しているので、応答が届けば選択は戻る */
  const selectImportedFileSkill = (relativePath: string) => {
    setSelectedFileSkillRel(relativePath);
    setSelectedFileSkillSeq((seq) => seq + 1);
    fileSkills.openDetail(relativePath);
    pane.openDetail();
  };

  const selectFileSkill = (skill: FileSkillInfo) => {
    setSelectedFileSkillRel(skill.relativePath);
    // 同じ行の押し直しでも本文を取り直す (ファイルは選択の外で書き換わる)
    setSelectedFileSkillSeq((seq) => seq + 1);
    if (isEditableOrigin(skill)) fileSkills.openDetail(skill.relativePath);
    pane.openDetail();
  };

  /** 共通スキルの新規作成。名前と説明はサーバー側でも検証され、同名は 409 で止まる */
  const startNewFileSkill = () => {
    setSelectedFileSkillRel(null);
    fileSkills.startCreate();
    pane.openDetail();
  };

  const saveFileSkill = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void (async () => {
      const created = creatingFileSkill !== null;
      const result = await fileSkills.save();
      if (!result.ok) {
        setNoteText(result.message, true);
        return;
      }
      setSelectedFileSkillRel(result.relativePath);
      setNoteText(created ? "共通スキルを作成しました。" : "共通スキルを保存しました。");
      // 新規は保存後に一覧へ戻る (作成した行が選択された状態で見える)
      if (created) pane.backToList();
    })();
  };

  const cancelFileSkillEdit = () => {
    void (async () => {
      // 未保存の入力があるときだけ確認する (取消は何も書き換えない)。新規の空フォームは確認しない
      const dirty = editingFileSkill
        ? fileSkills.dirty(editingFileSkill)
        : creatingFileSkill
          ? fileSkills.dirty(creatingFileSkill)
          : false;
      if (dirty && !(await confirm(skillDiscardConfirmRequest()))) return;
      if (creatingFileSkill) {
        setSelectedFileSkillRel(null);
        pane.backToList();
      }
      fileSkills.cancelEdit();
    })();
  };

  /** 共通スキルの削除。確認はその時点の一覧 (delete-preview) を取り直してから出す */
  const removeFileSkill = () => {
    void (async () => {
      const relativePath = selectedFileSkillRel;
      if (!relativePath) return;
      try {
        const preview = await fileSkills.previewDelete(relativePath);
        if (!(await confirm(fileSkillDeleteConfirmRequest(preview)))) return;
        const result = await fileSkills.remove(preview.relativePath, preview.treeVersion);
        if (!result.ok) {
          setNoteText(result.message, true);
          return;
        }
        setSelectedFileSkillRel(null);
        pane.backToList();
        setNoteText("共通スキルを削除しました。");
      } catch (error) {
        setNoteText(messageFor(error), true);
      }
    })();
  };

  const archive = useFileSkillArchive({
    reloadSkills: fileSkills.reload,
    selectSkill: selectImportedFileSkill,
    note: setNoteText,
  });
  const archiveImportRef = useRef<HTMLInputElement>(null);
  const sources = useSkillSources({
    reloadSkills: () => {
      fileSkills.reload();
      // 開いている同期スキルの本文も取り直す (ファイルは同じ場所のまま中身が変わる)
      setSelectedFileSkillSeq((seq) => seq + 1);
    },
    note: setNoteText,
  });

  const unsyncSource = (source: SkillSource) => {
    void (async () => {
      const name = skillSourceName(source);
      if (!(await confirm(skillUnsyncConfirmRequest({ name, count: source.skillNames.length })))) return;
      if (!(await sources.unsync(source))) return;
      if (selectedFileSkill?.source?.repoId === source.repoId) {
        setSelectedFileSkillRel(null);
        pane.backToList();
      }
    })();
  };

  const counts = fileSkills.state.status === "ready" ? fileSkillScopeCounts(fileSkills.state.skills) : undefined;
  // 一覧の件数は一覧が取れたときだけ。ZIP のエントリ数ではなく、直下の共通スキル (全体のエクスポートの対象) を数える
  const exportableSkillCount =
    fileSkills.state.status === "ready" ? fileSkills.state.skills.filter(isExportableFileSkill).length : undefined;
  const add = fileSkillAddRow(fileSkills.state, startNewFileSkill);
  const listErrorNote = fileSkills.state.status === "error" ? RELOAD_ABOVE_NOTE : null;

  // 一覧に属するファイル操作は、一覧を見ている間だけヘッダ直下の帯の右端に出す (設定 → モデルと同じ形)。
  // 詳細を開いている間と、隠れた一覧の上には出さない
  const fileOps =
    split || pane.view === "list" ? (
      <>
        <button
          type="button"
          onClick={() => void archive.exportSkills()}
          disabled={archive.exporting}
          className="btn-quiet"
        >
          <DownloadIcon small />
          {skillExportAllLabel(exportableSkillCount)}
        </button>
        <button
          type="button"
          onClick={sources.controller.openImport}
          disabled={archive.import.status === "planning" || archive.import.status === "applying"}
          className="btn-quiet"
        >
          <UploadIcon small />
          {SKILL_IMPORT_LABEL}
        </button>
        <ReloadButton
          onClick={() => {
            fileSkills.reload();
            void sources.reload();
          }}
          aria-label={FILE_SKILL_RELOAD_ARIA_LABEL}
        >
          {FILE_SKILL_RELOAD_LABEL}
        </ReloadButton>
        <input
          ref={archiveImportRef}
          type="file"
          accept=".zip,application/zip"
          tabIndex={-1}
          aria-hidden="true"
          className="hidden"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            // 選択の取消 (files が空) では何もしない
            if (file) void archive.selectImportFile(file);
          }}
        />
      </>
    ) : undefined;

  const list = (
    <DefinitionList
      flush
      tabs={
        <SettingsTabs
          items={FILE_SKILL_SCOPE_TABS.map((tab) => ({
            subsection: tab.value,
            // 並列の一覧列 (248px) には 4 つのタブと件数が入らないので、狭い面では件数を落とす
            label: counts && !split ? `${tab.label} ${counts[tab.value]}` : tab.label,
            ariaLabel: counts ? `${tab.label}（${counts[tab.value]} 件）` : tab.label,
          }))}
          active={scope}
          onSelect={setScope}
          ariaLabel="スキルの種類"
          singleColumn={singleColumn}
          // 並列表示の一覧列は 248px なので、詰めた余白で置く
          dense={split}
        />
      }
      search={
        <SettingsSearchField
          value={query}
          onChange={setQuery}
          placeholder="名前や説明で絞り込む"
          ariaLabel="スキルを絞り込む"
        />
      }
      footer={
        add || listErrorNote ? (
          <div className="grid gap-1.5">
            {add ? (
              <button
                type="button"
                onClick={add.onAdd}
                className="flex min-h-11 w-full min-w-0 items-center justify-center gap-1.5 rounded-lg border border-dashed border-line px-3 text-1xs text-ink-soft transition-colors hover:border-accent/50 hover:bg-hover hover:text-accent-text"
              >
                <PlusIcon />
                {add.label}
              </button>
            ) : null}
            {listErrorNote ? <p className="text-2xs leading-4 text-ink-muted">{listErrorNote}</p> : null}
          </div>
        ) : undefined
      }
    >
      <FileSkillList
        state={fileSkills.state}
        scope={scope}
        query={query}
        usage={usage}
        sources={sources.sources}
        sourcesError={sources.error}
        onSync={(source) => void sources.controller.sync(source)}
        onUnsync={unsyncSource}
        selectedRelativePath={selectedFileSkillRel}
        onSelect={selectFileSkill}
      />
    </DefinitionList>
  );

  // 編集中はフォームが保存 / 削除を持つので、ヘッダの編集操作は出さない (startEdit は edit 中に何もしない)
  const canEditSelected = !editingFileSkill && selectedFileSkillDetail?.editable === true;
  // 編集中の下書きは ZIP に入らないので、閲覧のあいだだけ出す。編集できない (読み込めない) スキルも持ち出せる
  const exportable = selectedFileSkill && !editingFileSkill && isExportableFileSkill(selectedFileSkill);
  // 44px は同じ行の戻る・ピッカーに合わせた高さで、並列では両方出ない。`singleColumn:` にしないのは、
  // 900px 未満の desktop 窓でも出るため
  const actionClass = cn("btn-quiet", !split && "min-h-11");
  // 削除は編集フォームの操作行に 1 箇所だけ置く。狭い幅では編集と持ち出しもアイコンだけにして、
  // 現在名 (ピッカー) の幅を残す
  const actions =
    exportable || canEditSelected ? (
      <>
        {exportable ? (
          <button
            type="button"
            onClick={() => void archive.exportSkill(selectedFileSkill.relativePath)}
            disabled={archive.exporting}
            aria-label={skillExportAriaLabel(selectedFileSkill.name)}
            title={skillExportAriaLabel(selectedFileSkill.name)}
            className={actionClass}
          >
            <DownloadIcon />
            {singleColumn ? null : SKILL_EXPORT_LABEL}
          </button>
        ) : null}
        {canEditSelected ? (
          <button
            type="button"
            onClick={fileSkills.startEdit}
            aria-label={FILE_SKILL_EDIT_LABEL}
            title={FILE_SKILL_EDIT_LABEL}
            className={actionClass}
          >
            <PencilIcon />
            {singleColumn ? null : FILE_SKILL_EDIT_LABEL}
          </button>
        ) : null}
      </>
    ) : undefined;

  // ピッカーはスコープ / 検索で絞り込んだ一覧ではなく全件を使う (検索中でも切り替え先を探せる)。
  // 選択中の行が一覧に無くても現在名は出す
  const pickerSkills = fileSkills.state.status === "ready" ? fileSkills.state.skills : [];
  const orderedPickerSkills = [
    ...pickerSkills.filter((skill) => skill.scope === "builtin"),
    ...pickerSkills.filter((skill) => skill.scope !== "builtin"),
  ];
  const pickerOptions: SelectMenuOption[] = orderedPickerSkills.map((skill): SelectMenuOption => ({
    value: skill.relativePath,
    label: skill.name,
    detail: skill.version ? `v${skill.version}` : undefined,
    description: skill.description || undefined,
    leading:
      skill.scope === "builtin" ? (
        <span className="text-ink-muted">
          <SparkleIcon />
        </span>
      ) : (
        <span className="text-accent-text">
          <SkillListIcon />
        </span>
      ),
  }));
  if (selectedFileSkill && !pickerOptions.some((option) => option.value === selectedFileSkill.relativePath)) {
    pickerOptions.unshift({
      value: selectedFileSkill.relativePath,
      label: selectedFileSkill.name,
      detail: selectedFileSkill.version ? `v${selectedFileSkill.version}` : undefined,
    });
  }

  const heading = creatingFileSkill
    ? FILE_SKILL_CREATE_HEADING
    : editingFileSkill && selectedFileSkill
      ? `${selectedFileSkill.name} を編集`
      : undefined;
  /**
   * ピッカーは一覧が隠れているときだけ出す (並べて見えている間は行の選択で切り替えられる)。選択が無い
   * 間も空のピッカーを出さず、見出しも選択も無いときは行ごと落とす。
   */
  const showPicker = !split && heading === undefined && selectedFileSkill !== undefined;
  // 見出し移動と読み上げのための名前。ページのヘッダを畳む面では画面から h2 が消えるので、
  // 詳細のヘッダに sr-only の h2 として同じ文字列を残す
  const detailHeading = heading ?? selectedFileSkill?.name;
  const showDetailHeader = heading !== undefined || selectedFileSkill !== undefined;

  const detailContent = creatingFileSkill ? (
    <FileSkillEditorForm
      mode="create"
      draft={creatingFileSkill.draft}
      setDraft={fileSkills.setDraft}
      conflict={false}
      notice={creatingFileSkill.notice}
      onSave={saveFileSkill}
      onCancel={cancelFileSkillEdit}
    />
  ) : editingFileSkill ? (
    <FileSkillEditorForm
      mode="edit"
      draft={editingFileSkill.draft}
      setDraft={fileSkills.setDraft}
      conflict={editingFileSkill.conflict}
      notice={null}
      onSave={saveFileSkill}
      onCancel={cancelFileSkillEdit}
      onReload={() => fileSkills.openDetail(editingFileSkill.relativePath)}
      onDelete={removeFileSkill}
    />
  ) : selectedFileSkill ? (
    // 本文は選択のたびに取り直す。行が同じでも再選択で作り直せるよう、選択の世代も key に含める
    <FileSkillPanel
      key={`${selectedFileSkill.relativePath}:${selectedFileSkillSeq}`}
      skill={selectedFileSkill}
      detail={selectedFileSkillDetail}
      usage={usage}
      filePreviewPort={filePreviewPort}
      filePreviewOrigin={filePreviewOrigin}
      rootCwd={rootCwd}
      singleColumn={singleColumn}
    />
  ) : (
    // 選択が無いときの面。並列表示では右半分が丸ごと空くので、上端に文を置かず面の中央に寄せ、
    // 印と文を横に並べる (狭い面は一覧と詳細を切り替えるので、この面は出ない)
    <div className="grid min-h-0 min-w-0 flex-1 place-items-center px-6 py-8">
      <div className="flex max-w-md items-start gap-2 text-xs leading-relaxed text-ink-muted">
        {/* 行の先頭にそろえる (中央に置くと 2 行の間を指す) */}
        <span className="mt-0.5 flex shrink-0">
          {fileSkills.state.status === "loading" ? <LoadingMark /> : <SkillListIcon />}
        </span>
        <p className="grid gap-0.5">
          {fileSkillPaneNoteLines(fileSkills.state).map((line) => (
            <span key={line}>{line}</span>
          ))}
        </p>
      </div>
    </div>
  );

  const detail = (
    <div
      className={
        showDetailHeader
          ? "grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)_auto]"
          : "grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)_auto]"
      }
    >
      {showDetailHeader ? (
        <SettingsDetailHeader
          ref={pane.detailRef}
          back={split ? undefined : { label: "スキル一覧へ", onClick: pane.backToList }}
          // ピッカーは選択肢と同じ印をトリガーにも出すので、その左に重ねない (狭い幅で名前の幅を削る)
          leading={
            heading && selectedFileSkill ? (
              selectedFileSkill.scope === "builtin" ? (
                <SparkleIcon />
              ) : (
                <SkillListIcon />
              )
            ) : undefined
          }
          heading={detailHeading}
          title={
            heading ? (
              <span className="truncate text-sm font-semibold text-ink-strong">{heading}</span>
            ) : selectedFileSkill && !showPicker ? (
              <span className="block truncate text-sm font-semibold text-ink-strong">{selectedFileSkill.name}</span>
            ) : showPicker && selectedFileSkill ? (
              <SelectMenu
                options={pickerOptions}
                value={selectedFileSkill.relativePath}
                label="スキルを切り替える"
                triggerClassName="min-h-11"
                onChange={(value) => {
                  const next = pickerSkills.find((skill) => skill.relativePath === value);
                  if (next) selectFileSkill(next);
                }}
              />
            ) : undefined
          }
          badge={
            // 版はピッカーの detail に 1 箇所だけ出す (ヘッダの badge と二重にしない)
            selectedFileSkill ? (
              <span className="rounded border border-accent/50 bg-accent-wash px-1.5 text-2xs leading-4 text-accent-text">
                {FILE_SKILL_SCOPE_LABEL[selectedFileSkill.scope]}
              </span>
            ) : undefined
          }
          actions={actions}
        />
      ) : null}
      {detailContent}
      {split ? null : <SettingsNoteRow note={note} />}
    </div>
  );

  return (
    <>
      <SettingsPageLayout
        title="スキル"
        caption="会話で使う手順書のライブラリ。共通スキルはファイル、組み込みはアプリ同梱です。"
        singleColumn={singleColumn}
        onOpenNav={onOpenNav}
        onBack={onBack}
        // 詳細を開いている間はページの説明を落とし、戻る / ☰ の操作行だけにする
        collapseHeader={singleColumn && pane.view === "detail"}
        toolbar={fileOps ? <TabToolbar actions={fileOps} /> : undefined}
        note={split || pane.view === "list" ? note : undefined}
      >
        {split ? (
          <div
            ref={listWidth.containerRef}
            style={{ "--settings-list-width": `${listWidth.width}px` } as CSSProperties}
            className="relative grid min-h-0 min-w-0 wide:grid-cols-[var(--settings-list-width)_minmax(0,1fr)]"
          >
            {list}
            {detail}
            {listWidth.resizable ? (
              <SettingsListResizeHandle
                ariaLabel="スキル一覧の幅"
                width={listWidth.width}
                min={listWidth.min}
                max={listWidth.max}
                preview={listWidth.preview}
                commit={listWidth.commit}
                reset={listWidth.reset}
              />
            ) : null}
          </div>
        ) : (
          <div className="grid min-h-0 min-w-0 grid-rows-1">
            {/* 一覧は隠れている間も mount したままにする (検索語とスクロールを詳細との往復で失わない) */}
            <div
              ref={pane.listRef}
              hidden={pane.view === "detail"}
              inert={pane.view === "detail"}
              className="grid min-h-0 grid-rows-1"
            >
              {list}
            </div>
            {pane.view === "detail" ? detail : null}
          </div>
        )}
      </SettingsPageLayout>
      {/* インポートの面は一覧の下に重ねる (背面の一覧は inert になり、二重のモーダルにしない) */}
      {sources.flow.status === "idle" ? null : (
        <SkillSourceDialog
          flow={sources.flow}
          singleColumn={singleColumn}
          onUrlChange={sources.controller.setUrl}
          onCheck={() => void sources.controller.checkUrl()}
          onRetry={() => void sources.controller.retry()}
          onApply={() => void sources.controller.apply()}
          onPickZip={() => archiveImportRef.current?.click()}
          onClose={sources.controller.close}
        />
      )}
      {archive.import.status === "idle" ? null : (
        <SkillImportDialog
          flow={archive.import}
          singleColumn={singleColumn}
          onToggleReplace={archive.toggleReplace}
          onSetReplaceAll={archive.setReplaceAll}
          onApply={() => void archive.applyImport()}
          onClose={archive.closeImport}
        />
      )}
    </>
  );
}

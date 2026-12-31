import type { ReactElement } from "react";
import type { Space } from "server";
import type { CatalogResponse, SessionSummary } from "../types";
import type { U7Agent } from "../hooks/useU7Agent";
import { settingsTabOf, type Route } from "../lib/route";
import type { SettingsSection, SettingsSubsection, SettingsTabSection } from "../lib/settingsNav";
import { AgentSettingsPage } from "./AgentSettingsPage";
import { AppearancePage } from "./AppearancePage";
import { BackupSettingsPage } from "./BackupSettingsPage";
import { ContentSettingsPage } from "./ContentSettingsPage";
import { FileTreePage } from "./FileTreePage";
import { GithubSettingsPage } from "./GithubSettingsPage";
import { GitSettingsPage } from "./GitSettingsPage";
import { ModelSettingsPage } from "./ModelSettingsPage";
import { NotificationSettingsPage } from "./NotificationSettingsPage";
import { PromptSettingsPage } from "./PromptSettingsPage";
import { RuntimePage } from "./RuntimePage";
import { SessionTitleSettingsPage } from "./SessionTitleSettingsPage";
import type { SettingsPageProps } from "./SettingsPageLayout";
import { SharingSettingsPage } from "./SharingSettingsPage";
import { SkillSettingsPage } from "./SkillSettingsPage";
import { SpaceSettingsPage } from "./SpaceSettingsPage";
import { VoiceInputSettingsPage } from "./VoiceInputSettingsPage";
import { WebSearchSettingsPage } from "./WebSearchSettingsPage";

export type SettingsScreenProps = {
  /** 表示するセクション。URL が正で、チャットのときは最後に開いていた値 (App が決める) */
  section: SettingsSection;
  /** タブの現在地 (settingsTabOf) を引く元。URL がただ 1 つの正 */
  route: Route;
  /** ページ共通の骨格 (singleColumn / 戻る / ドロワー) */
  page: SettingsPageProps;
  /** facade (useU7Agent)。各画面はここから自分の値だけを読む */
  app: U7Agent;
  /** 現在のスペースの会話一覧。最終使用の導出元として設定 → モデルへ渡す */
  sessions: SessionSummary[];
  /** 会話スペースの一覧。設定 → ランタイムの診断が対象の所属と絞り込みに使う */
  spaces: Space[];
  /** アプリが今開いているスペース。診断のクライアント状態の有無の判定に使う */
  currentSpaceId: string;
  /** カタログ (定義・マスタ・ツール) を取り直す。保存後の解決済みの値を追随させる */
  refreshCatalog: () => Promise<CatalogResponse>;
  /** ダウンロードの除外名 (設定 → ファイル) */
  excludeNames: readonly string[];
  /** 会話の作業フォルダから設定 → ファイルへ移ったときの reveal 要求 */
  filesRevealRequest: { seq: number; path: string } | null;
  /** 適用した reveal 要求を App へ返す */
  onFilesRevealHandled: (seq: number) => void;
  /** 設定のタブ切替。URL へ集約するので App から受け取る */
  onOpenTab: <S extends SettingsTabSection>(section: S, subsection: SettingsSubsection<S>) => void;
  /** 設定面のリンクから会話へ移る (共有物の公開元 / ランタイムの起動元) */
  onOpenSession: (sessionId: string, spaceId?: string) => void;
  /** 会話スペースの切替 (確認と URL の扱いは App が持つ) */
  onSelectSpace: (spaceId: string) => void;
  /** 選択中の会話スペースを消した。会話を持たないチャットへ移る */
  onSpaceRemoved: () => void;
  /** 会話の全削除が済んだ直後の取り直し (スペースと会話の一覧と、開いていた会話) */
  onConversationsReset: () => Promise<void>;
  /** 全削除の結果ダイアログを閉じた後。選択中のスペースが消えていたら既定スペースへ切り替える */
  onConversationsSettled: () => void;
  /** 音声入力のキーの保存 / 削除。入力欄のマイクの可用性を取り直す */
  onVoiceInputKeyChanged: () => void;
};

/**
 * 設定のセクション → 画面。case の書き忘れは default の `satisfies never` が型エラーにする
 * (noImplicitReturns が無いため、union を足しただけでは気付けない)。値の取得はここで facade から。
 */
export function SettingsScreen({
  section,
  route,
  page,
  app,
  sessions,
  spaces,
  currentSpaceId,
  refreshCatalog,
  excludeNames,
  filesRevealRequest,
  onFilesRevealHandled,
  onOpenTab,
  onOpenSession,
  onSelectSpace,
  onSpaceRemoved,
  onConversationsReset,
  onConversationsSettled,
  onVoiceInputKeyChanged,
}: SettingsScreenProps): ReactElement {
  switch (section) {
    case "spaces":
      return <SpaceSettingsPage {...page} onSelectSpace={onSelectSpace} onSpaceRemoved={onSpaceRemoved} />;
    case "agents":
      return (
        <AgentSettingsPage
          {...page}
          catalog={app.catalog}
          agentId={app.agentId}
          refreshCatalog={refreshCatalog}
          applyAgentOrder={app.applyAgentOrder}
          modelOptions={app.health?.modelOptions ?? []}
          defaultModel={app.health?.model}
          defaultThinkingLevel={app.health?.defaultThinkingLevel}
          networkPolicy={app.health?.networkPolicy}
        />
      );
    case "prompts":
      // マスタの変更はエージェントへ解決済みの値として載るため、保存後にカタログを取り直す
      return <PromptSettingsPage {...page} refreshCatalog={refreshCatalog} applyPromptOrder={app.applyPromptOrder} />;
    case "skills":
      return (
        <SkillSettingsPage
          {...page}
          catalog={app.catalog}
          filePreviewPort={app.health?.filePreviewPort}
          filePreviewOrigin={app.health?.filePreviewOrigin}
          rootCwd={app.health?.cwd}
        />
      );
    case "files":
      // root は選択中の session / project に追随させずワークスペース全体に固定する。会話側の導線は
      // revealRequest で位置だけを示し、同じ画面が別の場所を指すのを避ける
      return (
        <FileTreePage
          {...page}
          cwd=""
          rootCwd={app.health?.cwd}
          excludeNames={excludeNames}
          filePreviewPort={app.health?.filePreviewPort}
          filePreviewOrigin={app.health?.filePreviewOrigin}
          revealRequest={filesRevealRequest}
          onRevealHandled={onFilesRevealHandled}
          archiveSettings={app.archiveSettings}
          filesSubsection={settingsTabOf(route, "files")}
          onSelectFilesSubsection={(subsection) => onOpenTab("files", subsection)}
          onOpenSharingExclusions={() => onOpenTab("sharing", "exclusions")}
        />
      );
    case "git":
      return <GitSettingsPage {...page} />;
    case "github":
      return <GithubSettingsPage {...page} onRefreshHealth={app.refreshHealth} />;
    case "backup":
      // 復元 / 全削除はカタログ (定義とマスタ) を変えるため、成功後に取り直す
      return (
        <BackupSettingsPage
          {...page}
          refreshCatalog={refreshCatalog}
          backupSubsection={settingsTabOf(route, "backup")}
          onSelectBackupSubsection={(subsection) => onOpenTab("backup", subsection)}
          onConversationsReset={onConversationsReset}
          onConversationsSettled={onConversationsSettled}
        />
      );
    case "appearance":
      return (
        <AppearancePage
          {...page}
          appearanceSubsection={settingsTabOf(route, "appearance")}
          onSelectAppearanceSubsection={(subsection) => onOpenTab("appearance", subsection)}
        />
      );
    case "models":
      // 最終使用の導出元は facade が持つ一覧。この画面だけに渡す (再取得はしない)
      return (
        <ModelSettingsPage
          {...page}
          onRefreshHealth={app.refreshHealth}
          sessions={sessions}
          sessionsLoaded={app.sessionsLoaded}
          modelsSubsection={settingsTabOf(route, "models")}
          onSelectModelsSubsection={(subsection) => onOpenTab("models", subsection)}
        />
      );
    case "content":
      return (
        <ContentSettingsPage
          {...page}
          contentSubsection={settingsTabOf(route, "content")}
          onSelectContentSubsection={(subsection) => onOpenTab("content", subsection)}
          refreshToolCatalog={refreshCatalog}
        />
      );
    case "web-search":
      return <WebSearchSettingsPage {...page} refreshCatalog={refreshCatalog} />;
    case "voice-input":
      // 録音の入口は入力欄のマイク。キーの保存 / 削除で入力欄の可用性を取り直す
      return <VoiceInputSettingsPage {...page} onVoiceInputKeyChanged={onVoiceInputKeyChanged} />;
    case "session-title":
      // 本会話のモデルとは独立した設定なので、モデル画面の共有 state は渡さない (開いたときだけ取得する)
      return <SessionTitleSettingsPage {...page} />;
    case "runtime":
      return (
        <RuntimePage
          {...page}
          runtimeSubsection={settingsTabOf(route, "runtime")}
          onSelectRuntimeSubsection={(subsection) => onOpenTab("runtime", subsection)}
          health={app.health}
          onRefreshHealth={app.refreshHealth}
          // 診断は現在のスペースを切り替えずに他のスペースの会話も選べる。一覧は全スペースで 1 本
          sessions={app.sessions}
          spaces={spaces}
          currentSpaceId={currentSpaceId}
          openSessionId={app.sessionId}
          onOpenSession={onOpenSession}
        />
      );
    case "sharing":
      return (
        <SharingSettingsPage
          {...page}
          sessions={app.sessions}
          sessionsLoaded={app.sessionsLoaded && !app.sessionsFetch.failed}
          onOpenSession={onOpenSession}
          sharedContentExclusions={app.sharedContentExclusions}
          onOpenArchiveExclusions={() => onOpenTab("files", "archive")}
          sharingSubsection={settingsTabOf(route, "sharing")}
          onSelectSharingSubsection={(subsection) => onOpenTab("sharing", subsection)}
        />
      );
    case "notifications":
      return <NotificationSettingsPage {...page} notifications={app.notifications} />;
    default: {
      // 保存値も URL も SETTINGS_SECTIONS の既知の値だけを渡すため到達しない。
      // 空の設定画面を出すより、気付ける形で落とす
      section satisfies never;
      throw new Error(`未知の設定セクション: ${section}`);
    }
  }
}

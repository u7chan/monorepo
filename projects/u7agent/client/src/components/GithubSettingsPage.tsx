import { useEffect } from "react";
import { useGithubSettings } from "../hooks/useGithubSettings";
import { ReloadButton } from "./ReloadButton";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsPageLayout";
import { SettingsPlaceholder } from "./SettingsPlaceholder";
import { TabToolbar } from "./TabToolbar";
import { GithubSettingsTab } from "./github-settings/GithubSettingsTab";

/** 設定 → GitHub */
export function GithubSettingsPage({
  singleColumn,
  onBack,
  onOpenNav,
  onRefreshHealth,
}: SettingsPageProps & { onRefreshHealth: () => void }) {
  const github = useGithubSettings();
  const { settings, note, reloading, reload } = github;
  // 会話の切替を出すかは health が持つ。設定が変わったら取り直し、画面の再読み込みを求めない
  const usable = settings === null ? undefined : `${settings.publishEnabled}:${settings.app?.appId}:${settings.pinSet}`;
  useEffect(() => {
    if (usable !== undefined) onRefreshHealth();
  }, [onRefreshHealth, usable]);
  return (
    <SettingsPageLayout
      title="GitHub"
      caption="会話から PR を作るための GitHub App と、承認用の PIN を設定します。"
      toolbar={
        <TabToolbar
          actions={
            <ReloadButton onClick={() => void reload()} disabled={reloading}>
              再読み込み
            </ReloadButton>
          }
        />
      }
      note={note}
      singleColumn={singleColumn}
      onOpenNav={onOpenNav}
      onBack={onBack}
    >
      {settings ? (
        <GithubSettingsTab settings={settings} github={github} />
      ) : (
        <SettingsPlaceholder label="GitHub の設定" note={note} />
      )}
    </SettingsPageLayout>
  );
}

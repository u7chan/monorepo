import { useGithubSettings } from "../hooks/useGithubSettings";
import { ReloadButton } from "./ReloadButton";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsPageLayout";
import { SettingsPlaceholder } from "./SettingsPlaceholder";
import { TabToolbar } from "./TabToolbar";
import { GithubSettingsTab } from "./github-settings/GithubSettingsTab";

/** 設定 → GitHub */
export function GithubSettingsPage({ singleColumn, onBack, onOpenNav }: SettingsPageProps) {
  const github = useGithubSettings();
  const { settings, note, reloading, reload } = github;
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

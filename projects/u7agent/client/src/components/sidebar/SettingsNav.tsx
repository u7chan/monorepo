import { Fragment, type ReactNode } from "react";
import {
  SETTINGS_GROUP_HEADINGS,
  SETTINGS_SECTIONS,
  type SettingsSection,
  type SidebarMode,
} from "../../lib/settingsNav";
import { MenuItem } from "../MenuItem";
import {
  ArrowLeftIcon,
  BellIcon,
  BoltIcon,
  DownloadIcon,
  FileIcon,
  FolderIcon,
  GaugeIcon,
  GitBranchIcon,
  GitHubIcon,
  ImageIcon,
  KeyIcon,
  MicrophoneIcon,
  SearchIcon,
  ShareIcon,
  SkillListIcon,
  SparkleIcon,
  ThemeIcon,
  WarningIcon,
} from "../icons";

/** セクションの印。文字だけでは並びの違いが読み取りにくいので行の左に置く */
const SECTION_ICONS: Record<SettingsSection, ReactNode> = {
  spaces: <FolderIcon />,
  agents: <SparkleIcon />,
  prompts: <SkillListIcon />,
  skills: <BoltIcon />,
  models: <KeyIcon />,
  content: <ImageIcon />,
  "web-search": <SearchIcon />,
  "voice-input": <MicrophoneIcon />,
  "session-title": <SkillListIcon />,
  sharing: <ShareIcon />,
  notifications: <BellIcon />,
  appearance: <ThemeIcon />,
  files: <FileIcon />,
  git: <GitBranchIcon />,
  github: <GitHubIcon />,
  backup: <DownloadIcon />,
  runtime: <GaugeIcon />,
};

export function SettingsNav({
  activeSettingsSection,
  notificationsFailed,
  onSelectMode,
  onOpenSettingsSection,
}: {
  activeSettingsSection: SettingsSection;
  notificationsFailed: boolean;
  onSelectMode: (mode: SidebarMode) => void;
  onOpenSettingsSection: (section: SettingsSection) => void;
}) {
  return (
    // 行は詰めて並べ、群の見出しの上だけを空けてまとまりを示す
    // pr-2 は overlay scrollbar のサム避け (一覧と同じ理由。docs/ui-layout.md#サイドバー)
    <div className="scrollbar-stable grid min-h-0 flex-1 scrollbar-thin content-start overflow-y-auto pr-2">
      <MenuItem variant="nav" icon={<ArrowLeftIcon />} label="アプリに戻る" onClick={() => onSelectMode("nav")} />
      {SETTINGS_SECTIONS.map((item) => (
        <Fragment key={item.section}>
          {SETTINGS_GROUP_HEADINGS[item.section] ? (
            <div className="px-2.5 pt-3 pb-1 text-3xs font-semibold text-ink-muted">
              {SETTINGS_GROUP_HEADINGS[item.section]}
            </div>
          ) : null}
          <MenuItem
            variant="nav"
            icon={SECTION_ICONS[item.section]}
            label={item.label}
            selected={item.section === activeSettingsSection}
            current="page"
            trailing={
              // 直近の送信が失敗しているときだけ ⚠ を出す (押すと設定 → 通知で理由が読める)
              item.section === "notifications" && notificationsFailed ? (
                <span role="img" aria-label="直近の通知の送信に失敗しています">
                  <WarningIcon />
                </span>
              ) : undefined
            }
            onClick={() => onOpenSettingsSection(item.section)}
          />
        </Fragment>
      ))}
    </div>
  );
}

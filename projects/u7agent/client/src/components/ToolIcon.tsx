import type { ReactNode } from "react";
import { SpeechKindIcon } from "./generationKindIcons";
import {
  FileIcon,
  FolderIcon,
  GitHubIcon,
  GlobeIcon,
  ImageIcon,
  LockIcon,
  MusicIcon,
  PencilIcon,
  SearchIcon,
} from "./icons";

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** 無い名前は共通の印へ落ちる。GitHub のツールは操作ごとに描き分けず、違いは名前に任せる */
const TOOL_ICONS: ReadonlyMap<string, ReactNode> = new Map<string, ReactNode>([
  ["read", <FileIcon />],
  [
    "bash",
    <Glyph>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.75" />
      <path d="M4.5 6 6.5 8l-2 2M8.25 10.25h3" />
    </Glyph>,
  ],
  ["edit", <PencilIcon />],
  [
    "write",
    <Glyph>
      <path d="M4.25 2.25h4.9l2.6 2.6v8.9h-7.5z" />
      <path d="M8 6.75v4M6 8.75h4" />
    </Glyph>,
  ],
  ["grep", <SearchIcon />],
  [
    "find",
    <Glyph>
      <path d="M6.25 13.25H3.5V2.25h5.25l2.75 2.75v1" />
      <circle cx="10" cy="10" r="2.25" />
      <path d="m11.75 11.75 1.75 1.75" />
    </Glyph>,
  ],
  ["ls", <FolderIcon />],
  ["web_search", <GlobeIcon />],
  ["request_network_access", <LockIcon />],
  ["generate_image", <ImageIcon />],
  ["generate_speech", <SpeechKindIcon />],
  ["generate_bgm", <MusicIcon />],
  [
    "serve",
    <Glyph>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.75" />
      <path d="M1.75 5.5h12.5" />
      <path d="m6.75 7.5 3 1.9-3 1.9z" />
    </Glyph>,
  ],
  [
    "ask_user",
    <Glyph>
      <path d="M3.5 2.5h9A1.5 1.5 0 0 1 14 4v6a1.5 1.5 0 0 1-1.5 1.5H7.75L4.75 14v-2.5H3.5A1.5 1.5 0 0 1 2 10V4a1.5 1.5 0 0 1 1.5-1.5z" />
      <path d="M6.6 5.7a1.45 1.45 0 1 1 2 1.35c-.4.17-.6.4-.6.8M8 9.5h.01" />
    </Glyph>,
  ],
  [
    "update_plan",
    <Glyph>
      <path d="m2.25 4 1.25 1.25L5.75 3M2.25 8.5 3.5 9.75 5.75 7.5" />
      <path d="M8.25 4.25h5.5M8.25 8.75h5.5M8.25 13h5.5M3 13h1.5" />
    </Glyph>,
  ],
  [
    "publish_static_content",
    <Glyph>
      <path d="M5 12H4.25a2.75 2.75 0 0 1-.4-5.47 4.25 4.25 0 0 1 8.2-.53A3 3 0 0 1 11.75 12H11" />
      <path d="M8 13.75v-5.5M6 10l2-2 2 2" />
    </Glyph>,
  ],
  ["github_pull_request", <GitHubIcon />],
  ["github_read", <GitHubIcon />],
  ["github_comment", <GitHubIcon />],
  ["github_review", <GitHubIcon />],
  ["github_issue", <GitHubIcon />],
  [
    "investigate",
    <Glyph>
      <circle cx="8" cy="3.75" r="1.75" />
      <circle cx="3.75" cy="12.25" r="1.75" />
      <circle cx="12.25" cy="12.25" r="1.75" />
      <path d="M8 5.5V8M3.75 10.5V8h8.5v2.5" />
    </Glyph>,
  ],
]);

const FALLBACK_ICON = (
  <Glyph>
    <path d="M9.6 4.2a.7.7 0 0 0 0 1l1.2 1.2a.7.7 0 0 0 1 0l2-2a3.9 3.9 0 0 1-5.1 5.1l-4 4a1.45 1.45 0 0 1-2.1-2.1l4-4a3.9 3.9 0 0 1 5.1-5.1z" />
  </Glyph>
);

export const hasToolIcon = (name: string) => TOOL_ICONS.has(name);

export function ToolIcon({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      data-tool-icon={name}
      className="size-3.5 shrink-0 text-ink-soft [&>svg]:size-full [&>svg]:text-inherit"
    >
      {TOOL_ICONS.get(name) ?? FALLBACK_ICON}
    </span>
  );
}

import { githubRepositoryUrl } from "server/skill-source";
import type { ReactNode } from "react";
import { fileTimeLabel, messageFullTimeLabel } from "../../lib/messageTime";
import type { RowMenuAction } from "../../lib/rowMenu";
import {
  shortCommit,
  SKILL_SOURCE_SYNC_LABEL,
  SKILL_SOURCE_UNSYNC_LABEL,
  type SkillRepoGroup,
} from "../../lib/skillSources";
import type { SkillSource } from "../../types";
import { GitHubIcon } from "../icons";
import { RowMenu } from "../RowMenu";

export type SkillSourceSectionProps = {
  group: SkillRepoGroup;
  onSync?: (source: SkillSource) => void;
  onUnsync?: (source: SkillSource) => void;
  children: ReactNode;
};

/** 同期元ごとの sticky 見出しとスキル行。見出しのリポジトリ名だけを GitHub へのリンクにする */
export function SkillSourceSection({ group, onSync, onUnsync, children }: SkillSourceSectionProps) {
  const { source, name, owner, repo, count } = group;
  const actions: RowMenuAction<"sync" | "unsync">[] | undefined =
    source && onSync && onUnsync
      ? [
          {
            kind: "sync",
            label: SKILL_SOURCE_SYNC_LABEL,
            description: `最終同期 ${fileTimeLabel(source.syncedAt)} · ${shortCommit(source.commit)}`,
          },
          {
            kind: "unsync",
            label: SKILL_SOURCE_UNSYNC_LABEL,
            description: `取り込んだスキル ${source.skillNames.length} 件を削除`,
            danger: true,
          },
        ]
      : undefined;

  return (
    <section data-skill-source={name} className="min-w-0">
      <div className="sticky top-0 z-10 flex min-w-0 items-center gap-2 border-y border-line bg-panel px-3 py-1.5">
        <div className="grid min-w-0 flex-1 gap-0">
          <h4 className="min-w-0">
            <a
              href={githubRepositoryUrl(owner, repo)}
              target="_blank"
              rel="noreferrer noopener"
              title={`${name} を GitHub で開く`}
              aria-label={`${name} を GitHub で開く`}
              className="flex min-w-0 items-center gap-1 text-xs font-semibold text-ink-strong hover:text-accent-text hover:underline"
            >
              <span aria-hidden="true" className="grid size-3 shrink-0 place-items-center text-ink-muted">
                <GitHubIcon />
              </span>
              <span className="shrink-0 text-ink-muted">{owner}/</span>
              <span className="min-w-0 truncate">{repo}</span>
            </a>
          </h4>
          <p className="flex min-w-0 items-center gap-1.5 pl-4 text-2xs leading-4 text-ink-muted">
            <span className="shrink-0 font-semibold text-ink-soft">{count} 件</span>
            {source ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="min-w-0 truncate" title={`最終同期: ${messageFullTimeLabel(source.syncedAt)}`}>
                  最終同期 {fileTimeLabel(source.syncedAt)}
                </span>
              </>
            ) : null}
          </p>
        </div>
        {actions ? (
          <RowMenu
            name={name}
            actions={actions}
            onSelect={(kind) => {
              if (!source || !onSync || !onUnsync) return;
              if (kind === "sync") onSync(source);
              else onUnsync(source);
            }}
          />
        ) : null}
      </div>
      <div className="grid min-w-0 gap-0.5 px-1 py-0.5">{children}</div>
    </section>
  );
}

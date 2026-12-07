import { fileTimeLabel, messageFullTimeLabel } from "../../lib/messageTime";
import {
  shortCommit,
  SKILL_SOURCE_ERROR_PREFIX,
  SKILL_SOURCE_SECTION_LABEL,
  SKILL_SOURCE_SYNC_LABEL,
  SKILL_SOURCE_UNSYNC_LABEL,
  skillSourceName,
} from "../../lib/skillSources";
import type { SkillSource } from "../../types";

export type SkillSourceListProps = {
  sources: readonly SkillSource[];
  error: string | null;
  onSync: (source: SkillSource) => void;
  onUnsync: (source: SkillSource) => void;
};

/** 同期元ごとの操作。スキルは個別に消せないので、更新と削除の入口はここに集める */
export function SkillSourceList({ sources, error, onSync, onUnsync }: SkillSourceListProps) {
  if (error) {
    return (
      <p className="px-2 text-2xs leading-4 break-words text-warn">
        {SKILL_SOURCE_ERROR_PREFIX}: {error}
      </p>
    );
  }
  if (sources.length === 0) return null;
  return (
    <section className="mb-1 grid min-w-0 content-start gap-1 border-b border-line pb-2">
      <h4 className="px-2 text-2xs font-semibold tracking-label text-ink-faint uppercase">
        {SKILL_SOURCE_SECTION_LABEL} {sources.length}
      </h4>
      {sources.map((source) => {
        const name = skillSourceName(source);
        return (
          <div key={source.repoId} data-skill-source={name} className="grid min-w-0 gap-1 rounded-lg px-2 py-1">
            <span className="min-w-0 truncate text-xs leading-4 text-ink-strong" title={source.url}>
              {name}
            </span>
            <span
              className="text-2xs leading-4 break-words text-ink-muted"
              title={`最終同期: ${messageFullTimeLabel(source.syncedAt)}`}
            >
              {source.skillNames.length} 件 · {shortCommit(source.commit)} · {fileTimeLabel(source.syncedAt)}
            </span>
            <span className="flex gap-1.5">
              <button
                type="button"
                className="btn-quiet singleColumn:min-h-11"
                aria-label={`${name} を ${SKILL_SOURCE_SYNC_LABEL}`}
                onClick={() => onSync(source)}
              >
                {SKILL_SOURCE_SYNC_LABEL}
              </button>
              <button
                type="button"
                className="btn-quiet singleColumn:min-h-11"
                aria-label={`${name} を ${SKILL_SOURCE_UNSYNC_LABEL}`}
                onClick={() => onUnsync(source)}
              >
                {SKILL_SOURCE_UNSYNC_LABEL}
              </button>
            </span>
          </div>
        );
      })}
    </section>
  );
}

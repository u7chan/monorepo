import type { ReactNode } from "react";
import {
  dangerousReasonLabel,
  SHARE_DANGEROUS_FIRST_UPDATE_NOTE,
  SHARE_DANGEROUS_NONE_NOTE,
  SHARE_DANGEROUS_NOTE,
  SHARE_DANGEROUS_TRUNCATED_NOTE,
  SHARE_DANGEROUS_UNCHECKED_NOTE,
  SHARE_RELEASED_ABSENT_LABEL,
  SHARE_RELEASED_BROKEN_NOTE,
  SHARE_EXCLUDED_LABEL,
  SHARE_RELEASED_LABEL,
  SHARE_RELEASED_MAX_PATHS,
  SHARE_RELEASED_PRESENT_LABEL,
  SHARE_RELEASED_SAVED_NOTE,
  shareDangerousRows,
  type ShareDangerousRow,
  type ShareDetection,
} from "../lib/sharedContentDangerous";
import { WarningIcon } from "./icons";

export type ShareDangerousFilesProps = {
  /** 直前の検出。まだ 1 度も取れていなければ null */
  detection: ShareDetection | null;
  /** `detection` がいまの解除を反映しているか（取り直し中・失敗は false） */
  settled: boolean;
  loading: boolean;
  /** null は保存値の破損。空の一覧と見分けられるよう、設定し直すまで一覧を出さない */
  releasedPaths: readonly string[] | null;
  /** 検出を通していない前回の公開を更新する */
  firstUpdate: boolean;
  disabled: boolean;
  onChange: (paths: readonly string[]) => void;
};

/** 自動で除く危険ファイルと、1 件ずつの解除。解除はパス単位で、同じ名前の別のファイルには効かない */
export function ShareDangerousFiles({
  detection,
  settled,
  loading,
  releasedPaths,
  firstUpdate,
  disabled,
  onChange,
}: ShareDangerousFilesProps) {
  if (releasedPaths === null) {
    return (
      <Section>
        <p role="alert" className="break-words text-warn">
          {SHARE_RELEASED_BROKEN_NOTE}
        </p>
        <button type="button" className="btn-quiet w-fit singleColumn:min-h-11" onClick={() => onChange([])}>
          解除をやめて設定し直す
        </button>
      </Section>
    );
  }
  const rows = shareDangerousRows(detection, releasedPaths, settled);
  const excludedCount = rows.filter((row) => !row.released).length;
  const full = releasedPaths.length >= SHARE_RELEASED_MAX_PATHS;
  const toggle = (row: ShareDangerousRow) =>
    onChange(row.released ? releasedPaths.filter((path) => path !== row.path) : [...releasedPaths, row.path]);
  return (
    <Section>
      {rows.length === 0 ? null : (
        <>
          <p className="flex min-w-0 gap-1.5 text-warn">
            <span className="shrink-0">
              <WarningIcon />
            </span>
            <span className="min-w-0 break-words">
              公開しない {excludedCount} 件{detection?.truncated === true ? "以上" : ""}
              {releasedPaths.length === 0 ? "" : `・解除済み ${releasedPaths.length} 件`}
            </span>
          </p>
          <ul className="grid min-w-0 gap-1">
            {rows.map((row) => (
              <li key={row.path} className="flex min-w-0 items-center gap-2">
                <span className="grid min-w-0 flex-1">
                  <code className="text-1xs break-all text-ink-soft">{row.path}</code>
                  <span
                    className={row.released && row.present !== false ? "text-1xs text-warn" : "text-1xs text-ink-muted"}
                  >
                    {row.reason === null ? "" : `${dangerousReasonLabel(row.reason)}・`}
                    {rowStateLabel(row)}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn-quiet shrink-0 singleColumn:min-h-11"
                  disabled={disabled || (!row.released && full)}
                  title={!row.released && full ? `解除できるのは ${SHARE_RELEASED_MAX_PATHS} 件までです` : undefined}
                  aria-label={
                    row.released ? `${row.path} の解除をやめて公開から除く` : `${row.path} の除外を解除して公開に含める`
                  }
                  onClick={() => toggle(row)}
                >
                  {row.released ? "除外に戻す" : "解除する"}
                </button>
              </li>
            ))}
          </ul>
          {detection?.truncated === true ? (
            <p className="text-1xs break-words text-ink-muted">{SHARE_DANGEROUS_TRUNCATED_NOTE}</p>
          ) : null}
          {releasedPaths.length === 0 ? null : (
            <p className="text-1xs break-words text-ink-muted">{SHARE_RELEASED_SAVED_NOTE}</p>
          )}
        </>
      )}
      {settled && detection?.checked === true && rows.length === 0 ? (
        <p className="break-words text-ink-soft">{SHARE_DANGEROUS_NONE_NOTE}</p>
      ) : null}
      {!loading && (!settled || detection?.checked !== true) ? (
        <p className="break-words text-warn">{SHARE_DANGEROUS_UNCHECKED_NOTE}</p>
      ) : null}
      {firstUpdate && (excludedCount > 0 || detection?.checked === false) ? (
        <p className="text-1xs break-words text-warn">{SHARE_DANGEROUS_FIRST_UPDATE_NOTE}</p>
      ) : null}
    </Section>
  );
}

function rowStateLabel(row: ShareDangerousRow): string {
  if (!row.released) return SHARE_EXCLUDED_LABEL;
  if (row.present === null) return SHARE_RELEASED_LABEL;
  return row.present ? SHARE_RELEASED_PRESENT_LABEL : SHARE_RELEASED_ABSENT_LABEL;
}

function Section({ children }: { children: ReactNode }) {
  return (
    <section aria-label="危険なファイル" className="grid gap-1.5 rounded-lg border border-line bg-soft px-3 py-2.5">
      <h3 className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">危険なファイル</h3>
      <p className="text-1xs break-words text-ink-muted">{SHARE_DANGEROUS_NOTE}</p>
      {children}
    </section>
  );
}

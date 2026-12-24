import {
  dangerousReasonLabel,
  sharedContentAutoExcludedStale,
  sharedContentAutoExcludedSummary,
  SHARED_CONTENT_AUTO_EXCLUDED_STALE_NOTE,
} from "../lib/sharedContentDangerous";
import type { SharedContentResponse } from "../types";
import { DisclosureChevronIcon } from "./icons";

/** 直近の公開処理で自動除外したファイル。確認画面に出ていなかったものも、完了後にここで読める */
export function AutoExcludedFiles({ item }: { item: SharedContentResponse }) {
  const summary = sharedContentAutoExcludedSummary(item);
  if (summary === null) return null;
  return (
    <details className="min-w-0 text-2xs text-warn-text">
      <summary className="disclosure-summary flex w-fit cursor-pointer items-center gap-1 rounded-md transition-colors outline-none hover:text-ink focus-visible:ring-1 focus-visible:ring-focus singleColumn:min-h-11">
        <DisclosureChevronIcon />
        {summary}
      </summary>
      <ul className="grid min-w-0 gap-1 pt-1">
        {(item.autoExcluded?.files ?? []).map((file) => (
          <li key={file.path} className="min-w-0 text-ink-muted">
            <code className="break-all text-ink-soft">{file.path}</code>（{dangerousReasonLabel(file.reason)}）
          </li>
        ))}
      </ul>
      {sharedContentAutoExcludedStale(item) ? (
        <p className="pt-1 break-words">{SHARED_CONTENT_AUTO_EXCLUDED_STALE_NOTE}</p>
      ) : null}
    </details>
  );
}

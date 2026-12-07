/**
 * 設定 → ランタイムのセッション診断カード。会話を 1 つ選び、サーバーのダンプとクライアント状態を
 * 1 つの JSON としてコピー / ダウンロードする (state は DiagnosticsTab。壊れた UI でもここから取れる)。
 */
import { useState } from "react";
import type { Space } from "server";
import {
  DIAGNOSTICS_CLIENT_MISSING,
  DIAGNOSTICS_CLIENT_OPEN_BADGE,
  DIAGNOSTICS_COPY_LABEL,
  DIAGNOSTICS_DESCRIPTION,
  DIAGNOSTICS_FETCH_FAILED,
  DIAGNOSTICS_RECENT_PER_SPACE,
  DIAGNOSTICS_TITLE,
  DIAGNOSTICS_UNKNOWN_SPACE,
  RAW_LOG_LABEL,
  RAW_LOG_MISSING,
  RAW_LOG_NOTICE,
  diagnosticsCompareRows,
  diagnosticsResultLine,
  diagnosticsSpaceFilters,
  diagnosticsTargetOptions,
  diagnosticsTargetSpaceId,
  type DiagnosticsReport,
} from "../lib/diagnostics";
import { cn } from "../lib/cn";
import { filterSelectMenuOptions, limitSelectMenuGroups } from "../lib/selectMenu";
import type { SessionSummary } from "../types";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";

/** コピー / 生ログの失敗表示。`save` はコピーできなかった本文をファイルへ回す導線 */
export type SessionDiagnosticsFailure = {
  message: string;
  detail?: string;
  save?: { text: string; fileName: string };
};

export type SessionDiagnosticsCardProps = {
  /** 全スペースの対象候補 (最終使用の新しい順) */
  sessions: SessionSummary[];
  /** 会話スペースの一覧 (並びは設定 → 会話スペースと同じ) */
  spaces: Space[];
  /** アプリが今開いているスペース。クライアント状態を付けられるかの判定に使う */
  currentSpaceId: string;
  /** このタブで開いている会話 (未選択は空文字) */
  openSessionId: string;
  /** 診断の対象 (未選択は空文字) */
  target: string;
  onSelectTarget: (sessionId: string) => void;
  report: DiagnosticsReport | null;
  /** 対象の取得中。対象が未選択のときは false */
  loading: boolean;
  /** コピー / 生ログの実行中 */
  busy: boolean;
  result: string;
  failure: SessionDiagnosticsFailure | null;
  onCopy: () => void;
  onDownloadRaw: () => void;
  onSaveText: (text: string, fileName: string) => void;
};

export function SessionDiagnosticsCard({
  sessions,
  spaces,
  currentSpaceId,
  openSessionId,
  target,
  onSelectTarget,
  report,
  loading,
  busy,
  result,
  failure,
  onCopy,
  onDownloadRaw,
  onSaveText,
}: SessionDiagnosticsCardProps) {
  const [spaceFilter, setSpaceFilter] = useState<string>("all");
  const summary = sessions.find((item) => item.sessionId === target);
  const targetSpaceId = diagnosticsTargetSpaceId({ sessions, sessionId: target, currentSpaceId });
  const selectedTitle = target ? summary?.title || "無題のセッション" : "";
  const spaceFilters = diagnosticsSpaceFilters({ sessions, spaces, currentSpaceId });
  const options: SelectMenuOption[] = diagnosticsTargetOptions({
    sessions,
    openSessionId,
    spaces,
    currentSpaceId,
    filterSpaceId: spaceFilter === "all" ? null : spaceFilter,
  });
  // 全スペースの一覧だけ直近 N 件に畳む。検索中とスペース絞り込み中は全件を見せる
  const filterOptions = (items: readonly SelectMenuOption[], query: string): readonly SelectMenuOption[] => {
    const matched = filterSelectMenuOptions(items, query);
    if (query.trim() !== "" || spaceFilter !== "all") return matched;
    return limitSelectMenuGroups(matched, DIAGNOSTICS_RECENT_PER_SPACE, target);
  };
  const spaceControls = (
    <div
      className="flex max-w-full min-w-0 scrollbar-thin flex-nowrap items-center gap-1 overflow-x-auto pb-0.5"
      role="group"
      aria-label="スペースで絞り込む"
    >
      {[{ id: "all", name: "すべて", count: sessions.length, current: false }, ...spaceFilters].map((space) => {
        const active = spaceFilter === space.id;
        return (
          <button
            key={space.id}
            type="button"
            aria-pressed={active}
            onClick={() => setSpaceFilter(space.id)}
            className={cn(
              "inline-flex min-h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-2xs transition-colors singleColumn:min-h-8 singleColumn:text-1xs",
              active
                ? "border-accent/40 bg-accent-wash text-accent-text"
                : "border-line text-ink-muted hover:border-accent/40 hover:text-ink-soft",
            )}
          >
            {space.name}
            {space.current ? "（現在）" : ""}
            <span className={active ? "text-accent-text/75" : "text-ink-faint"}>{space.count}</span>
          </button>
        );
      })}
    </div>
  );

  const targetSpaceName = spaces.find((space) => space.id === targetSpaceId)?.name ?? DIAGNOSTICS_UNKNOWN_SPACE;
  // サーバーのダンプが取れていればそちらを正にし、取れていないときは一覧の値で出し分ける
  const hasRawLog = report?.server?.raw.available ?? summary?.hasRawLog === true;
  const serverError = report?.serverError ?? null;
  const compareRows = report ? diagnosticsCompareRows(report.server, report.client) : [];
  const save = failure?.save;

  return (
    <section className="grid gap-2 rounded-lg border border-line bg-soft p-3">
      <h3 className="text-2xs font-semibold tracking-label text-ink-faint uppercase">{DIAGNOSTICS_TITLE}</h3>
      <p className="text-xs leading-relaxed text-ink-muted">{DIAGNOSTICS_DESCRIPTION}</p>

      <div className="grid gap-2 sm:grid-cols-2">
        <SelectMenu
          label="対象の会話"
          options={options}
          value={target}
          fallbackLabel={selectedTitle}
          searchable
          searchPlaceholder="タイトル・スペース名で絞り込む"
          controls={spaceControls}
          filterOptions={filterOptions}
          note={
            spaceFilter === "all"
              ? `通常は各スペースの直近 ${DIAGNOSTICS_RECENT_PER_SPACE} 件。全件はスペースで絞り込むか、検索してください。`
              : undefined
          }
          onChange={onSelectTarget}
        />
        <div className="flex items-end gap-2 pb-1">
          {target && target === openSessionId ? (
            <span className="rounded-full border border-accent/40 bg-accent-wash px-2 py-0.5 text-2xs text-accent-text">
              {DIAGNOSTICS_CLIENT_OPEN_BADGE}
            </span>
          ) : target && targetSpaceId !== currentSpaceId ? (
            <span className="text-2xs text-ink-faint">
              <span className="mr-1 inline-flex items-center rounded-full border border-line-strong bg-raised px-1.5 py-0.5 text-2xs text-ink-soft">
                {targetSpaceName}
              </span>
              の会話です。クライアント状態は付きません
            </span>
          ) : (
            <span className="text-2xs text-ink-faint">
              リロードで消える状態は、このタブで開いている会話だけ取れます
            </span>
          )}
        </div>
      </div>

      {!target ? (
        // ツールバーの [再読み込み] を押せない理由をここに出す
        <p className="text-2xs text-ink-muted">対象の会話を選ぶまで取得しません。</p>
      ) : loading ? (
        <p role="status" className="text-xs text-ink-muted">
          診断情報を取得中…
        </p>
      ) : (
        <>
          {serverError ? (
            <p role="alert" className="text-xs text-danger-text">
              {DIAGNOSTICS_FETCH_FAILED}（{serverError}）
            </p>
          ) : null}
          {report?.client === null ? (
            <p className="text-2xs text-ink-muted">
              {report.clientUnavailable === "not-open"
                ? DIAGNOSTICS_CLIENT_MISSING
                : "クライアントの状態を取得できません"}
            </p>
          ) : null}
          {compareRows.length > 0 ? (
            <table className="w-full table-fixed border-collapse text-2xs">
              <caption className="sr-only">サーバーとクライアントの値の並記</caption>
              <thead>
                <tr className="text-3xs text-ink-muted">
                  <th scope="col" className="w-1/3 pr-2 pb-1 text-left font-medium">
                    項目
                  </th>
                  <th scope="col" className="w-1/3 pr-2 pb-1 text-left font-medium">
                    サーバー
                  </th>
                  <th scope="col" className="w-1/3 pb-1 text-left font-medium">
                    クライアント
                  </th>
                </tr>
              </thead>
              <tbody>
                {compareRows.map((row) => (
                  <tr key={row.label} className="border-t border-line/60 align-top">
                    <th scope="row" className="py-1 pr-2 text-left font-normal text-ink-faint">
                      {row.label}
                    </th>
                    <td className="py-1 pr-2 break-all text-ink-soft">{row.server}</td>
                    <td className="py-1 break-all text-ink-soft">{row.client}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {report ? <p className="text-2xs break-words text-ink-faint">{diagnosticsResultLine(report)}</p> : null}

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-quiet" disabled={busy} onClick={onCopy}>
              {DIAGNOSTICS_COPY_LABEL}
            </button>
            <button type="button" className="btn-quiet" disabled={busy || !hasRawLog} onClick={onDownloadRaw}>
              {RAW_LOG_LABEL}
            </button>
          </div>
          {!hasRawLog ? <p className="text-2xs text-ink-muted">{RAW_LOG_MISSING}</p> : null}
        </>
      )}

      <details className="text-2xs leading-relaxed text-ink-muted">
        <summary className="cursor-pointer">生ログについて</summary>
        <p className="pt-1">{RAW_LOG_NOTICE}</p>
      </details>

      {result ? (
        <p role="status" className="text-2xs break-words text-ink-muted">
          {result}
        </p>
      ) : null}
      {failure ? (
        <p role="alert" className="grid gap-0.5 text-2xs text-danger-text">
          <span>{failure.message}</span>
          {failure.detail ? <span className="break-words text-ink-faint">{failure.detail}</span> : null}
          {save ? (
            <button
              type="button"
              className="justify-self-start underline"
              onClick={() => onSaveText(save.text, save.fileName)}
            >
              ファイルとして保存
            </button>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

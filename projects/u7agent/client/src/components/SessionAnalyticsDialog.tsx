import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { formatElapsed } from "../lib/elapsed";
import { messageFor } from "../lib/errors";
import { messageTimeLabel } from "../lib/messageTime";
import {
  analyticsTotals,
  CONTEXT_MARK_LABEL,
  contextRows,
  TOKEN_KINDS,
  TURN_STATE_LABEL,
  turnTitle,
  type AnalyticsTurn,
} from "../lib/sessionAnalytics";
import { formatCost, formatTokens } from "../lib/usageFormat";
import type { SessionAnalytics } from "../types";
import { TokenSwatch, TurnCharts } from "./analytics/TurnCharts";
import { ChevronLeftIcon, CloseIcon, DisclosureChevronIcon } from "./icons";
import { ModalDialog, type ModalDialogHandle } from "./ModalDialog";
import { ReloadButton } from "./ReloadButton";

function Stat({ label, value, note, lead = false }: { label: string; value: string; note?: string; lead?: boolean }) {
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-1 content-start gap-0.5 rounded-lg border border-line bg-soft px-3 py-2",
        lead && "max-sm:col-span-2",
      )}
    >
      <dt className="text-2xs text-ink-soft">{label}</dt>
      <dd className="text-md font-semibold text-ink-strong">{value}</dd>
      {note ? <dd className="text-2xs text-ink-soft">{note}</dd> : null}
    </div>
  );
}

function turnTime(turn: AnalyticsTurn): string {
  return turn.timing ? formatElapsed(turn.timing.durationMs) : TURN_STATE_LABEL[turn.state];
}

function costText(costUsd: number): string {
  return costUsd > 0 ? formatCost(costUsd) : "—";
}

function TurnDetail({
  turn,
  index,
  count,
  onMove,
  onJump,
}: {
  turn: AnalyticsTurn;
  index: number;
  count: number;
  onMove: (index: number) => void;
  onJump: () => void;
}) {
  const facts: { label: string; value: string }[] = [
    { label: "作業時間", value: turnTime(turn) },
    ...(turn.timing && turn.timing.waitMs > 0 ? [{ label: "回答待ち", value: formatElapsed(turn.timing.waitMs) }] : []),
    ...(turn.timing && turn.timing.queueMs >= 1000
      ? [{ label: "キュー待ち", value: formatElapsed(turn.timing.queueMs) }]
      : []),
    { label: "応答", value: `${turn.responses} 件` },
    { label: "費用", value: costText(turn.costUsd) },
  ];
  return (
    <section
      aria-label="選択中のターン"
      className="grid min-w-0 grid-cols-1 gap-2 rounded-lg border border-line bg-soft p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            aria-label="前のターン"
            disabled={index === 0}
            onClick={() => onMove(index - 1)}
            className="btn-quiet size-8 shrink-0 p-0 singleColumn:size-11"
          >
            <ChevronLeftIcon />
          </button>
          <button
            type="button"
            aria-label="次のターン"
            disabled={index === count - 1}
            onClick={() => onMove(index + 1)}
            className="btn-quiet size-8 shrink-0 p-0 singleColumn:size-11"
          >
            <span className="rotate-180">
              <ChevronLeftIcon />
            </span>
          </button>
        </div>
        <div className="order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
          <p className="text-2xs text-ink-soft">
            ターン {index + 1} / {count}・{TURN_STATE_LABEL[turn.state]}
            {turn.at === undefined ? "" : `・${messageTimeLabel(turn.at)}`}
          </p>
          <p className="truncate text-xs text-ink-strong" title={turn.label}>
            {turnTitle(turn)}
          </p>
        </div>
        <button type="button" onClick={onJump} className="btn-quiet ml-auto shrink-0 sm:ml-0 singleColumn:min-h-11">
          発言へ移動
        </button>
      </div>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-1xs">
        {facts.map((fact) => (
          <div key={fact.label} className="flex gap-1">
            <dt className="text-ink-soft">{fact.label}</dt>
            <dd className="font-semibold text-ink-strong">{fact.value}</dd>
          </div>
        ))}
      </dl>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-1xs">
        {TOKEN_KINDS.map(({ kind, label }) => (
          <div key={kind} className="flex items-center gap-1">
            <TokenSwatch kind={kind} />
            <dt className="text-ink-soft">{label}</dt>
            <dd className="font-semibold text-ink-strong">{formatTokens(turn.tokens[kind])}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function TurnTable({
  turns,
  selected,
  onJump,
}: {
  turns: readonly AnalyticsTurn[];
  selected: number;
  onJump: (index: number) => void;
}) {
  return (
    <div className="min-w-0 scrollbar-thin overflow-x-auto">
      <table className="w-full min-w-140 border-collapse text-1xs tabular-nums">
        <caption className="pb-1 text-left text-xs font-semibold text-ink-strong">ターン一覧</caption>
        <thead>
          <tr className="text-2xs text-ink-soft">
            <th scope="col" className="py-1 pr-2 text-left font-medium">
              ターン
            </th>
            <th scope="col" className="px-2 py-1 text-right font-medium whitespace-nowrap">
              作業時間
            </th>
            {TOKEN_KINDS.map(({ kind, label }) => (
              <th key={kind} scope="col" className="px-2 py-1 text-right font-medium whitespace-nowrap">
                {label}
              </th>
            ))}
            <th scope="col" className="py-1 pl-2 text-right font-medium">
              費用
            </th>
          </tr>
        </thead>
        <tbody>
          {turns.map((turn, index) => (
            <tr
              key={turn.entryId}
              className={index === selected ? "border-t border-line bg-hover" : "border-t border-line"}
            >
              <th scope="row" className="max-w-52 py-1 pr-2 text-left font-normal">
                <button
                  type="button"
                  onClick={() => onJump(index)}
                  title={`${turnTitle(turn)}（発言へ移動）`}
                  className="flex min-h-6 w-full min-w-0 items-center gap-1.5 text-left text-accent-text hover:underline singleColumn:min-h-11"
                >
                  <span className="shrink-0 text-ink-soft">{index + 1}</span>
                  <span className="truncate">{turnTitle(turn)}</span>
                </button>
              </th>
              <td className="px-2 py-1 text-right whitespace-nowrap text-ink">
                {turnTime(turn)}
                {turn.timing && turn.state !== "completed" ? `（${TURN_STATE_LABEL[turn.state]}）` : ""}
              </td>
              {TOKEN_KINDS.map(({ kind }) => (
                <td key={kind} className="px-2 py-1 text-right text-ink">
                  {formatTokens(turn.tokens[kind])}
                </td>
              ))}
              <td className="py-1 pl-2 text-right text-ink">{costText(turn.costUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 折れ線の値と境界の文字版。応答が多いと長くなるため、既定で畳む */
function ContextDetails({ data }: { data: SessionAnalytics }) {
  const rows = contextRows(data);
  if (rows.length === 0) return null;
  return (
    <details className="overflow-hidden rounded-lg border border-line text-1xs">
      <summary className="disclosure-summary flex cursor-pointer items-center gap-1.5 px-3 py-2 font-semibold text-ink-strong transition-colors outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-focus focus-visible:ring-inset singleColumn:min-h-11">
        <DisclosureChevronIcon />
        応答ごとのコンテキストの大きさ
      </summary>
      <table className="w-full border-collapse tabular-nums">
        <thead>
          <tr className="text-2xs text-ink-soft">
            <th scope="col" className="w-14 px-3 py-1 text-left font-medium">
              ターン
            </th>
            <th scope="col" className="py-1 pr-3 text-left font-medium">
              応答順の値
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ turn, steps }, row) => (
            <tr key={row} className="border-t border-line align-top">
              <th scope="row" className="px-3 py-1.5 text-left font-normal text-ink-soft">
                {turn === undefined ? "—" : turn + 1}
              </th>
              <td className="py-1.5 pr-3">
                <ol className="flex flex-wrap gap-x-3 gap-y-0.5 text-ink">
                  {steps.map((step, index) => (
                    <li key={index} className={typeof step === "string" ? "font-semibold text-ink-strong" : undefined}>
                      {typeof step === "string" ? CONTEXT_MARK_LABEL[step] : formatTokens(step.tokens)}
                    </li>
                  ))}
                </ol>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export function SessionAnalyticsView({
  data,
  onJump,
}: {
  data: SessionAnalytics;
  onJump: (turn: AnalyticsTurn) => void;
}) {
  const { turns, omittedRuns } = data;
  const [selected, setSelected] = useState(turns.length - 1);
  const [hovered, setHovered] = useState<number | null>(null);
  // 取り直しで件数が減っても、範囲の外を指さない
  const current = Math.max(0, Math.min(selected, turns.length - 1));
  const active = hovered !== null && hovered < turns.length ? hovered : current;
  if (turns.length === 0) return <p className="text-xs text-ink-soft">まだターンがありません。</p>;

  const totals = analyticsTotals(turns);
  const partial = totals.timedTurns < turns.length;
  return (
    <>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Stat
          lead
          label="作業時間の合計"
          value={totals.timedTurns > 0 ? formatElapsed(totals.durationMs) : "—"}
          note={partial ? `${turns.length} ターン中 ${totals.timedTurns} ターンを計測` : undefined}
        />
        <Stat label="ターン数" value={String(turns.length)} />
        <Stat
          label="回答待ちの合計"
          value={totals.timedTurns > 0 ? formatElapsed(totals.waitMs) : "—"}
          note={totals.queueMs >= 1000 ? `ほかにキュー待ち ${formatElapsed(totals.queueMs)}` : undefined}
        />
        <Stat
          label="トークン"
          value={formatTokens(totals.tokens)}
          note={`出力 ${formatTokens(totals.output)}・キャッシュ読み ${formatTokens(totals.cacheRead)}`}
        />
        <Stat label="費用" value={costText(totals.costUsd)} note="料金が分かる応答だけ" />
      </dl>
      <TurnDetail
        turn={turns[active]}
        index={active}
        count={turns.length}
        onMove={(index) => {
          setHovered(null);
          setSelected(index);
        }}
        onJump={() => onJump(turns[active])}
      />
      <TurnCharts data={data} active={active} onHover={setHovered} onSelect={setSelected} />
      <TurnTable turns={turns} selected={current} onJump={(index) => onJump(turns[index])} />
      <ContextDetails data={data} />
      <ul className="grid list-disc grid-cols-1 gap-0.5 pl-4 text-2xs leading-relaxed text-ink-soft">
        <li>作業時間は、実行の開始から終了までです。回答待ちとキュー待ちは含みません。</li>
        <li>
          トークンと費用は、会話の応答だけの合計です。圧縮の要約・調査の子エージェント・タイトルの生成・画像や音声の生成は含みません。
        </li>
        {partial ? <li>記録を始める前のターンと、実行中・中断のターンは、作業時間の合計に入りません。</li> : null}
        {omittedRuns > 0 ? <li>送り直しなどで履歴に残っていない実行 {omittedRuns} 回は含みません。</li> : null}
      </ul>
    </>
  );
}

/** 会話 1 件の分析。開いたときと再読み込みで取得し、実行中でも自動では更新しない */
export function SessionAnalyticsDialog({
  title,
  load,
  singleColumn = false,
  onJump,
  onClose,
}: {
  title: string;
  load: () => Promise<SessionAnalytics>;
  singleColumn?: boolean;
  /** 発言への移動。ダイアログが閉じ切った後の `onClose` で画面を動かす */
  onJump: (turn: AnalyticsTurn) => void;
  onClose: () => void;
}) {
  const handleRef = useRef<ModalDialogHandle | null>(null);
  const [data, setData] = useState<SessionAnalytics | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const requestRef = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    try {
      const next = await loadRef.current();
      if (request !== requestRef.current) return;
      setData(next);
      setError("");
    } catch (cause) {
      if (request === requestRef.current) setError(messageFor(cause));
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
    return () => {
      requestRef.current += 1;
    };
  }, [reload]);

  let content: ReactNode = null;
  if (data) {
    content = (
      <SessionAnalyticsView
        data={data}
        onJump={(turn) => {
          onJump(turn);
          handleRef.current?.requestClose();
        }}
      />
    );
  } else if (!error) {
    content = (
      <p role="status" className="text-xs text-ink-soft">
        集計しています…
      </p>
    );
  }

  return (
    <ModalDialog
      label="会話の分析"
      frame={singleColumn ? "fullscreen" : "analysis"}
      className="flex flex-col"
      handleRef={handleRef}
      onClosed={onClose}
    >
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-4 py-3.5">
        <div className="min-w-0">
          <h2 className="text-md font-semibold text-ink-strong">会話の分析</h2>
          <p className="truncate text-1xs text-ink-soft">{title || "無題の会話"}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ReloadButton onClick={() => void reload()} disabled={loading} className="singleColumn:min-h-11">
            再読み込み
          </ReloadButton>
          <button
            type="button"
            onClick={() => handleRef.current?.requestClose()}
            aria-label="閉じる"
            title="閉じる"
            className="btn-quiet size-9 shrink-0 p-0 singleColumn:size-11"
          >
            <CloseIcon />
          </button>
        </div>
      </header>
      {/* スクロールする枠と並びの grid を分ける。同じ要素だと、横スクロールを持つ行の高さが潰れる */}
      <div className="min-h-0 flex-1 scrollbar-thin overflow-x-hidden overflow-y-auto">
        <div className="grid grid-cols-1 gap-4 px-4 py-3.5">
          {error ? (
            <p role="alert" className="text-xs break-words text-danger-text">
              分析を取得できませんでした（{error}）
            </p>
          ) : null}
          {content}
        </div>
      </div>
    </ModalDialog>
  );
}

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import {
  CONTEXT_MARK_LABEL,
  contextPointXs,
  durationTickLabel,
  durationTicks,
  markX,
  plotWidth,
  TOKEN_KINDS,
  tokenTicks,
  TURN_STATE_LABEL,
  turnLabelStep,
  visibleLimit,
  type AnalyticsTokenKind,
  type AnalyticsTurn,
} from "../../lib/sessionAnalytics";
import { formatTokens } from "../../lib/usageFormat";
import type { SessionAnalytics } from "../../types";
import { SegmentedControl } from "../SegmentedControl";

const AXIS_WIDTH = 40;
const PLOT_HEIGHT = 104;
/** 棒の先の記号と、上限・圧縮のラベルが入る余白 */
const TOP = 16;
/** 0 の目盛りの文字が欠けない余白を下に足す */
const HEIGHT = TOP + PLOT_HEIGHT + 6;
const SEGMENT_GAP = 2;

type TokenScope = "all" | "without-cache-read";
const TOKEN_SCOPES: readonly { value: TokenScope; label: string }[] = [
  { value: "all", label: "すべて" },
  { value: "without-cache-read", label: "キャッシュ読みを除く" },
];

const TOKEN_FILL: Record<AnalyticsTokenKind, string> = {
  cacheRead: cn("fill-viz-1"),
  input: cn("fill-viz-2"),
  cacheWrite: cn("fill-viz-3"),
  output: cn("fill-viz-4"),
};
const TOKEN_SWATCH: Record<AnalyticsTokenKind, string> = {
  cacheRead: cn("bg-viz-1"),
  input: cn("bg-viz-2"),
  cacheWrite: cn("bg-viz-3"),
  output: cn("bg-viz-4"),
};

/** 完了以外の結末。色だけに頼らないよう記号で示し、意味は凡例と選択中のターンの表示で読める */
const STATE_MARK: Partial<Record<AnalyticsTurn["state"], { glyph: string; tone: string }>> = {
  error: { glyph: "!", tone: cn("fill-danger-text") },
  stopped: { glyph: "■", tone: cn("fill-warn-text") },
  interrupted: { glyph: "×", tone: cn("fill-warn-text") },
  running: { glyph: "…", tone: cn("fill-accent-text") },
  unrecorded: { glyph: "–", tone: cn("fill-ink-faint") },
};

export function TokenSwatch({ kind }: { kind: AnalyticsTokenKind }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-xs", TOKEN_SWATCH[kind])} />;
}

/** 上端だけを丸めた棒。基線側は角のまま残す */
function columnPath(x: number, y: number, width: number, height: number): string {
  const r = Math.min(4, width / 2, height);
  return `M${x} ${y + height}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + width - r}Q${x + width} ${y} ${x + width} ${y + r}V${y + height}Z`;
}

type Frame = {
  width: number;
  band: number;
  turns: number;
  active: number;
  onHover: (turn: number | null) => void;
  onSelect: (turn: number) => void;
};

/** 横スクロールしても残る見出しと目盛り、ターンの帯の当たり判定を 3 つのグラフで共有する */
function ChartRow({
  frame,
  viewport,
  title,
  note,
  legend,
  label,
  ticks,
  tickLabel,
  y,
  children,
}: {
  frame: Frame;
  viewport: number;
  title: string;
  note?: ReactNode;
  legend?: ReactNode;
  label: string;
  ticks: readonly number[];
  tickLabel: (value: number) => string;
  y: (value: number) => number;
  children: ReactNode;
}) {
  const { width, band, turns, active, onHover, onSelect } = frame;
  return (
    <div>
      <div
        className="sticky left-0 grid w-(--analytics-viewport) grid-cols-1 gap-1 pb-1"
        style={{ "--analytics-viewport": `${viewport}px` } as CSSProperties}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="text-xs font-semibold text-ink-strong">{title}</h3>
          {note ? <div className="text-2xs text-ink-soft">{note}</div> : null}
        </div>
        {legend}
      </div>
      <div className="flex">
        <svg aria-hidden width={AXIS_WIDTH} height={HEIGHT} className="sticky left-0 z-10 shrink-0 bg-panel">
          {ticks.map((tick) => (
            <text key={tick} x={AXIS_WIDTH - 6} y={y(tick) + 3} textAnchor="end" className="fill-ink-soft text-2xs">
              {tickLabel(tick)}
            </text>
          ))}
        </svg>
        <svg
          role="img"
          aria-label={label}
          width={width}
          height={HEIGHT}
          className="shrink-0"
          onPointerLeave={() => onHover(null)}
        >
          <rect x={active * band} y={0} width={band} height={HEIGHT} className="fill-hover" />
          {ticks.map((tick) => (
            <line
              key={tick}
              x1={0}
              x2={width}
              y1={y(tick)}
              y2={y(tick)}
              className={tick === 0 ? "stroke-line-strong" : "stroke-line"}
            />
          ))}
          {children}
          {Array.from({ length: turns }, (_, index) => (
            <rect
              key={index}
              x={index * band}
              y={0}
              width={band}
              height={HEIGHT}
              className="cursor-pointer fill-transparent"
              // タッチでは hover が残り続けるため、選択だけで動かす
              onPointerMove={(event) => event.pointerType === "mouse" && onHover(index)}
              onClick={() => onSelect(index)}
            />
          ))}
        </svg>
      </div>
    </div>
  );
}

export function TurnCharts({
  data,
  active,
  onHover,
  onSelect,
}: {
  data: SessionAnalytics;
  /** 強調するターン (hover 中、無ければ選択中) */
  active: number;
  onHover: (turn: number | null) => void;
  onSelect: (turn: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState(0);
  const [tokenScope, setTokenScope] = useState<TokenScope>("all");
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewport(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { turns, context, marks, contextWindow } = data;
  const width = plotWidth(turns.length, Math.max(0, viewport - AXIS_WIDTH));
  const measured = viewport > 0;
  // 最新のターンを選んで開くので、あふれる長さの会話では右端から見せる
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (measured && el) el.scrollLeft = el.scrollWidth;
  }, [measured, turns.length]);

  const band = width / Math.max(1, turns.length);
  const barWidth = Math.max(2, Math.min(24, band - Math.max(2, band * 0.3)));
  const barX = (index: number) => index * band + (band - barWidth) / 2;
  // 会話が長いほどキャッシュ読みが他の区分を圧倒するため、除いた表示へ切り替えられるようにする
  const tokenKinds = TOKEN_KINDS.filter(({ kind }) => tokenScope === "all" || kind !== "cacheRead");
  const frame: Frame = { width, band, turns: turns.length, active, onHover, onSelect };
  const scale = (ticks: readonly number[], limit = 0) => {
    const top = Math.max(1, ticks.at(-1) ?? 0, limit);
    return (value: number) => TOP + PLOT_HEIGHT * (1 - value / top);
  };

  const timeTicks = durationTicks(Math.max(0, ...turns.map((turn) => turn.timing?.durationMs ?? 0)));
  const timeY = scale(timeTicks);
  const usageTicks = tokenTicks(
    Math.max(0, ...turns.map((turn) => tokenKinds.reduce((total, { kind }) => total + turn.tokens[kind], 0))),
  );
  const usageY = scale(usageTicks);
  const maxContext = Math.max(0, ...context.map((point) => point.tokens));
  const limit = visibleLimit(maxContext, contextWindow);
  // 上限の小さいモデルへ切り替えた会話では、過去の点が上限を超える
  const contextMax = Math.max(maxContext, limit ?? 0);
  const contextTicks = tokenTicks(contextMax).filter((tick) => limit === undefined || tick <= contextMax);
  const contextY = scale(contextTicks, contextMax);
  const xs = contextPointXs(context, band);
  const labelStep = turnLabelStep(band);
  const states = [...new Set(turns.map((turn) => turn.state))].flatMap((state) => {
    const mark = STATE_MARK[state];
    return mark ? [{ state, glyph: mark.glyph }] : [];
  });

  return (
    <div ref={scrollRef} className="min-w-0 scrollbar-thin overflow-x-auto overflow-y-hidden pb-1">
      {measured ? (
        <div className="grid w-max gap-4">
          <ChartRow
            frame={frame}
            viewport={viewport}
            title="作業時間"
            label="ターンごとの作業時間の棒グラフ。値はターン一覧で読めます"
            ticks={timeTicks}
            tickLabel={durationTickLabel}
            y={timeY}
            legend={
              states.length > 0 ? (
                <ul className="flex flex-wrap gap-x-3 text-2xs text-ink-soft">
                  {states.map(({ state, glyph }) => (
                    <li key={state}>
                      {glyph} {TURN_STATE_LABEL[state]}
                    </li>
                  ))}
                </ul>
              ) : undefined
            }
          >
            {turns.map((turn, index) => {
              const top = timeY(turn.timing?.durationMs ?? 0);
              const mark = STATE_MARK[turn.state];
              return (
                <g key={turn.entryId}>
                  {turn.timing ? (
                    <path d={columnPath(barX(index), top, barWidth, TOP + PLOT_HEIGHT - top)} className="fill-viz-1" />
                  ) : null}
                  {mark ? (
                    <text
                      x={(index + 0.5) * band}
                      y={top - 4}
                      textAnchor="middle"
                      className={cn("text-2xs font-semibold", mark.tone)}
                    >
                      {mark.glyph}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </ChartRow>

          <ChartRow
            frame={frame}
            viewport={viewport}
            title="トークン消費量"
            note={
              <SegmentedControl
                ariaLabel="トークンの表示範囲"
                items={TOKEN_SCOPES}
                value={tokenScope}
                onChange={setTokenScope}
              />
            }
            label="ターンごとのトークン消費量の積み上げ棒グラフ。値はターン一覧で読めます"
            ticks={usageTicks}
            tickLabel={formatTokens}
            y={usageY}
            legend={
              <ul className="flex flex-wrap gap-x-3 text-2xs text-ink-soft">
                {tokenKinds.map(({ kind, label }) => (
                  <li key={kind} className="flex items-center gap-1">
                    <TokenSwatch kind={kind} />
                    {label}
                  </li>
                ))}
              </ul>
            }
          >
            {/* 切り替えのたびに作り直して、入れ替わったことを動きで示す */}
            <g key={tokenScope} className="motion-safe:animate-rise">
              {turns.map((turn, index) => {
                const parts = tokenKinds.filter(({ kind }) => turn.tokens[kind] > 0);
                let base = 0;
                return parts.map(({ kind }, order) => {
                  const bottom = usageY(base);
                  base += turn.tokens[kind];
                  const full = bottom - usageY(base);
                  // 薄い区分は隙間を取ると消えるので、隙間なしで残す
                  const height = order === 0 || full <= SEGMENT_GAP * 2 ? full : full - SEGMENT_GAP;
                  const top = usageY(base);
                  return order === parts.length - 1 ? (
                    <path
                      key={`${turn.entryId}:${kind}`}
                      d={columnPath(barX(index), top, barWidth, height)}
                      className={TOKEN_FILL[kind]}
                    />
                  ) : (
                    <rect
                      key={`${turn.entryId}:${kind}`}
                      x={barX(index)}
                      y={top}
                      width={barWidth}
                      height={height}
                      className={TOKEN_FILL[kind]}
                    />
                  );
                });
              })}
            </g>
          </ChartRow>

          <ChartRow
            frame={frame}
            viewport={viewport}
            title="コンテキストの大きさ"
            note={
              contextWindow
                ? `最大 ${formatTokens(maxContext)} / 現在のモデルの上限 ${formatTokens(contextWindow)}（${Math.round((maxContext / contextWindow) * 100)}%）`
                : `最大 ${formatTokens(maxContext)}`
            }
            label="応答ごとにモデルへ渡したトークン数の折れ線グラフ"
            ticks={contextTicks}
            tickLabel={formatTokens}
            y={contextY}
          >
            {limit !== undefined ? (
              <>
                <line
                  x1={0}
                  x2={width}
                  y1={contextY(limit)}
                  y2={contextY(limit)}
                  strokeDasharray="6 4"
                  strokeWidth={1.5}
                  className="stroke-ink-soft"
                />
              </>
            ) : null}
            {marks.map((mark, index) => {
              const x = markX(mark.beforePoint, xs, width);
              const nearEnd = x > width - 48;
              return (
                <g key={index}>
                  <line x1={x} x2={x} y1={TOP} y2={TOP + PLOT_HEIGHT} className="stroke-ink-faint" />
                  <text
                    x={nearEnd ? x - 3 : x + 3}
                    y={TOP + 10}
                    textAnchor={nearEnd ? "end" : "start"}
                    className="fill-ink-soft text-2xs"
                  >
                    {CONTEXT_MARK_LABEL[mark.kind]}
                  </text>
                </g>
              );
            })}
            <polyline
              points={context.map((point, index) => `${xs[index]},${contextY(point.tokens)}`).join(" ")}
              strokeLinejoin="round"
              strokeLinecap="round"
              className="fill-none stroke-viz-1 stroke-2"
            />
            {/* 点は選択中のターンと、線にならない 1 件だけに出す (応答が多いと線が埋もれる) */}
            {context.map((point, index) =>
              point.turn === active || context.length === 1 ? (
                <circle
                  key={index}
                  cx={xs[index]}
                  cy={contextY(point.tokens)}
                  r={4}
                  className="fill-viz-1 stroke-panel stroke-2"
                />
              ) : null,
            )}
            {/* 折れ線が上限を超えても読めるよう、面の色で縁取って最後に重ねる */}
            {limit !== undefined ? (
              <text
                x={width - 4}
                y={contextY(limit) - 4}
                textAnchor="end"
                paintOrder="stroke"
                strokeWidth={4}
                strokeLinejoin="round"
                className="fill-ink-soft stroke-panel text-2xs"
              >
                上限 {formatTokens(limit)}
              </text>
            ) : null}
          </ChartRow>

          <div className="-mt-3 flex" aria-hidden>
            <div className="sticky left-0 z-10 w-10 shrink-0 bg-panel pr-1.5 text-right text-2xs text-ink-soft">
              ターン
            </div>
            <svg width={width} height={16} className="shrink-0">
              {turns.map((turn, index) =>
                (index + 1) % labelStep === 0 || index === 0 ? (
                  <text
                    key={turn.entryId}
                    x={(index + 0.5) * band}
                    y={11}
                    textAnchor="middle"
                    className={cn("text-2xs", index === active ? "fill-ink-strong font-semibold" : "fill-ink-soft")}
                  >
                    {index + 1}
                  </text>
                ) : null,
              )}
            </svg>
          </div>
        </div>
      ) : null}
    </div>
  );
}

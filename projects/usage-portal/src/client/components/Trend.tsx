import type { Trend, UsageWindow } from "../api";
import { type TrendRange, buildTimeTicks, buildValueAxis, trendRangeOptions } from "../lib/chart";
import { DAY_TREND_SPAN_MS, trendSpanMs } from "../../shared/trend-span";
import { describeCoverage, formatDateTime, remainingPercent } from "../lib/format";

/** 線が枠に貼り付かないよう、上下に少し余白を残す（viewBox の %）。 */
const PLOT_PADDING = 4;

export function TrendChart(props: {
  windows: readonly UsageWindow[];
  activeWindowId: string;
  /** 窓の期間の推移。 */
  trend: Trend | null;
  /** 直近 24 時間の推移。 */
  dayTrend: Trend | null;
  range: TrendRange;
  generatedAt: number | null;
  /** まだ点が無いときの説明。記録の契機は provider ごとに違う。 */
  emptyMessage: string;
  onSelect: (windowId: string) => void;
  onSelectRange: (range: TrendRange) => void;
}) {
  const active = props.windows.find((window) => window.id === props.activeWindowId) ?? null;
  // 点が足りず trend が無い窓でも、もう一方の期間は選べるように、期間は窓から求める。
  const spanMs = active ? trendSpanMs(active) : DAY_TREND_SPAN_MS;
  const ranges = trendRangeOptions(spanMs);
  const day = props.range === "day" && ranges.length > 0;
  const shown = day ? props.dayTrend : props.trend;

  return (
    <div class="up-trend">
      <div class="up-trend-head">
        {ranges.length > 0 ? (
          <Segments
            label="推移の期間"
            items={ranges.map((option) => ({ value: option.range, label: option.label }))}
            value={day ? "day" : "window"}
            onSelect={(value) => props.onSelectRange(value as TrendRange)}
          />
        ) : (
          <p class="up-caption">24時間の推移</p>
        )}
        {props.windows.length > 1 ? (
          <Segments
            label="推移を表示する枠"
            items={props.windows.map((window) => ({ value: window.id, label: window.label }))}
            value={props.activeWindowId}
            onSelect={props.onSelect}
          />
        ) : null}
      </div>
      {shown ? (
        <Chart trend={shown} generatedAt={props.generatedAt} emptyMessage={props.emptyMessage} />
      ) : (
        <ChartEmpty message={day ? "直近 24 時間の記録が足りません。" : props.emptyMessage} />
      )}
    </div>
  );
}

function Segments(props: {
  label: string;
  items: readonly { value: string; label: string }[];
  value: string;
  onSelect: (value: string) => void;
}) {
  return (
    <div class="up-segmented" role="group" aria-label={props.label}>
      {props.items.map((item) => (
        <button
          key={item.value}
          class="up-segment"
          type="button"
          aria-pressed={item.value === props.value ? "true" : "false"}
          onClick={() => props.onSelect(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function ChartEmpty(props: { message: string }) {
  return <p class="up-caption">{props.message}</p>;
}

function Chart(props: { trend: Trend; generatedAt: number | null; emptyMessage: string }) {
  const points = props.trend.points;
  const remaining = points.map((point) => ({ at: point.at, value: remainingPercent(point.usedPercent) }));
  const axis = buildValueAxis(remaining.map((point) => point.value));
  const first = remaining[0];
  const last = remaining.at(-1);

  if (!axis || !first || !last) {
    return <ChartEmpty message={props.emptyMessage} />;
  }

  const endAt = Math.max(props.generatedAt ?? last.at, last.at);
  const startAt = endAt - props.trend.spanMs;
  const xOf = (at: number) => clamp(((at - startAt) / props.trend.spanMs) * 100);
  const yOf = (value: number) => PLOT_PADDING + ((axis.max - value) / (axis.max - axis.min)) * (100 - PLOT_PADDING * 2);
  const coordinates = remaining.map((point) => [xOf(point.at), yOf(point.value)] as const);
  const firstX = xOf(first.at);
  const lastX = xOf(last.at);
  const line = `M${coordinates.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" L")}`;
  const area = `${line} L${lastX.toFixed(2)},100 L${firstX.toFixed(2)},100 Z`;
  const timeTicks = buildTimeTicks(startAt, endAt);
  const resets = props.trend.resets;
  const notes: string[] = [];

  if (endAt - first.at < props.trend.spanMs * 0.8) {
    notes.push(`履歴はまだ ${describeCoverage(endAt - first.at)}です`);
  }

  return (
    <>
      {/* 座標だけを style で渡す。CSP の style-src 'unsafe-inline' は meter と trend の描画に限る。 */}
      <div class="up-trend-chart">
        <div class="up-trend-y" aria-hidden="true">
          {axis.ticks.map((tick) => (
            <span key={tick} style={{ top: `${yOf(tick)}%` }}>
              {tick}%
            </span>
          ))}
        </div>
        <div class="up-trend-body">
          <div class="up-trend-plot">
            {axis.ticks.map((tick) => (
              <div key={tick} class="up-trend-grid" style={{ top: `${yOf(tick)}%` }} />
            ))}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
              <path class="up-trend-area" d={area} />
              <path class="up-trend-line" d={line} />
            </svg>
            {resets.map((at) => {
              const left = xOf(at);

              // 点線の意味は常設の注記ではなく、触れたときだけ出す。端の線は吹き出しを内側へ寄せる。
              return (
                <div
                  key={at}
                  class="up-trend-reset"
                  style={{ left: `${left}%` }}
                  data-label={`リセット ${formatDateTime(at)}`}
                  data-edge={left < 20 ? "start" : left > 80 ? "end" : undefined}
                />
              );
            })}
            <div class="up-trend-dot" style={{ left: `${lastX}%`, top: `${yOf(last.value)}%` }} />
          </div>
          <div class="up-trend-x" aria-hidden="true">
            {timeTicks.map((tick) => (
              <span key={tick.at} class={xClass(tick.at, xOf)} style={{ left: `${xOf(tick.at)}%` }}>
                {tick.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      {notes.length > 0 ? <p class="up-caption">{notes.join(" · ")}</p> : null}
    </>
  );
}

function xClass(at: number, xOf: (at: number) => number): string {
  const left = xOf(at);
  const classes = ["up-trend-x-label"];

  if (left < 6) {
    classes.push("up-trend-x-first");
  } else if (left > 94) {
    classes.push("up-trend-x-last");
  }

  return classes.join(" ");
}

function clamp(percent: number): number {
  return Math.min(100, Math.max(0, percent));
}

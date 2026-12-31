/**
 * 会話の分析画面の計算 (合計・目盛り・座標・文言)。DOM を使わない純関数だけを置く。
 * 集計の範囲と時間の定義は docs/session-analytics.md。
 */
import type { SessionAnalytics } from "../types";

export type AnalyticsTurn = SessionAnalytics["turns"][number];
export type AnalyticsTokenKind = keyof AnalyticsTurn["tokens"];

/** 積み上げの下から順。隣り合う色の組はこの順でだけ色覚の検証を通している */
export const TOKEN_KINDS: readonly { kind: AnalyticsTokenKind; label: string }[] = [
  { kind: "cacheRead", label: "キャッシュ読み" },
  { kind: "input", label: "新規入力" },
  { kind: "cacheWrite", label: "キャッシュ書き" },
  { kind: "output", label: "出力" },
];

export const TURN_STATE_LABEL: Record<AnalyticsTurn["state"], string> = {
  completed: "完了",
  stopped: "停止",
  error: "失敗",
  running: "実行中",
  interrupted: "中断",
  unrecorded: "時間の記録なし",
};

export function turnTokens(turn: AnalyticsTurn): number {
  return TOKEN_KINDS.reduce((total, { kind }) => total + turn.tokens[kind], 0);
}

export type AnalyticsTotals = {
  durationMs: number;
  waitMs: number;
  queueMs: number;
  /** 時間を計測できたターン数。全ターンより少ないときは合計の範囲として添える */
  timedTurns: number;
  tokens: number;
  cacheRead: number;
  output: number;
  costUsd: number;
};

export function analyticsTotals(turns: readonly AnalyticsTurn[]): AnalyticsTotals {
  const totals: AnalyticsTotals = {
    durationMs: 0,
    waitMs: 0,
    queueMs: 0,
    timedTurns: 0,
    tokens: 0,
    cacheRead: 0,
    output: 0,
    costUsd: 0,
  };
  for (const turn of turns) {
    totals.tokens += turnTokens(turn);
    totals.cacheRead += turn.tokens.cacheRead;
    totals.output += turn.tokens.output;
    totals.costUsd += turn.costUsd;
    if (turn.timing === undefined) continue;
    totals.timedTurns += 1;
    totals.durationMs += turn.timing.durationMs;
    totals.waitMs += turn.timing.waitMs;
    totals.queueMs += turn.timing.queueMs;
  }
  return totals;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DURATION_STEPS = [
  ...[1, 2, 5, 10, 15, 30].map((value) => value * SECOND),
  ...[1, 2, 5, 10, 15, 30].map((value) => value * MINUTE),
  ...[1, 2, 5, 10, 24].map((value) => value * HOUR),
];
/** 目盛りの間隔の数の上限。低いグラフでも文字が重ならない数にする */
const MAX_INTERVALS = 3;

/** 0 から、データの最大値を覆う最初の目盛りまで */
function ticksOf(max: number, step: number): number[] {
  const count = Math.max(1, Math.ceil(max / step));
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}

export function durationTicks(maxMs: number): number[] {
  const step = DURATION_STEPS.find((value) => maxMs / value <= MAX_INTERVALS);
  return ticksOf(maxMs, step ?? Math.ceil(maxMs / MAX_INTERVALS / (24 * HOUR)) * 24 * HOUR);
}

export function tokenTicks(max: number): number[] {
  if (max <= MAX_INTERVALS) return ticksOf(max, 1);
  const base = 10 ** Math.floor(Math.log10(max / MAX_INTERVALS));
  const step = [1, 2, 5, 10].map((value) => value * base).find((value) => max / value <= MAX_INTERVALS);
  return ticksOf(max, step ?? 10 * base);
}

export function durationTickLabel(ms: number): string {
  if (ms === 0) return "0";
  if (ms % HOUR === 0) return `${ms / HOUR}h`;
  if (ms % MINUTE === 0) return `${ms / MINUTE}m`;
  return `${ms / SECOND}s`;
}

/** 使用量が上限のこの割合に届くまで、上限の線を描かない (描くと折れ線が底に張り付いて読めない) */
const LIMIT_VISIBLE_RATIO = 0.3;

/** 折れ線に重ねる上限。割合が小さい間は undefined で、上限は見出しの文字だけで示す */
export function visibleLimit(maxTokens: number, contextWindow: number | undefined): number | undefined {
  if (contextWindow === undefined || contextWindow <= 0) return undefined;
  return maxTokens >= contextWindow * LIMIT_VISIBLE_RATIO ? contextWindow : undefined;
}

/** 1 ターンの帯の下限 (px)。これより狭くなる数のターンは横スクロールで見せる */
export const MIN_BAND_WIDTH = 16;

export function plotWidth(turns: number, available: number): number {
  return Math.max(available, turns * MIN_BAND_WIDTH);
}

/** 応答ごとの点の x。ターンの帯の中へ等間隔に置き、棒グラフと横軸をそろえる */
export function contextPointXs(context: SessionAnalytics["context"], band: number): number[] {
  const counts = new Map<number, number>();
  for (const point of context) counts.set(point.turn, (counts.get(point.turn) ?? 0) + 1);
  const placed = new Map<number, number>();
  return context.map(({ turn }) => {
    const order = (placed.get(turn) ?? 0) + 1;
    placed.set(turn, order);
    return band * (turn + order / ((counts.get(turn) ?? 0) + 1));
  });
}

/** 圧縮・リセットの線の x。前後の点の中間に置き、端では点から少し離す */
export function markX(beforePoint: number, xs: readonly number[], width: number): number {
  const before = xs[beforePoint - 1];
  const after = xs[beforePoint];
  if (before !== undefined && after !== undefined) return (before + after) / 2;
  if (before !== undefined) return Math.min(width - 1, before + 6);
  return after === undefined ? 1 : Math.max(1, after - 6);
}

export const CONTEXT_MARK_LABEL: Record<SessionAnalytics["marks"][number]["kind"], string> = {
  compaction: "圧縮",
  reset: "リセット",
};

export type ContextStep = { kind: "response"; tokens: number } | SessionAnalytics["marks"][number]["kind"];
/** `turn` は 0 始まり。応答が 1 件も無い会話の境界だけは属するターンが無い */
export type ContextRow = { turn: number | undefined; steps: ContextStep[] };

/** グラフの点と境界の線を、ターンごとに時系列で並べ直す。境界は次の応答の行に、最後の境界は最後の行に入る */
export function contextRows({ context, marks }: Pick<SessionAnalytics, "context" | "marks">): ContextRow[] {
  const rows: ContextRow[] = [];
  const push = (turn: number | undefined, step: ContextStep) => {
    const last = rows.at(-1);
    if (last && last.turn === turn) last.steps.push(step);
    else rows.push({ turn, steps: [step] });
  };
  for (let index = 0; index <= context.length; index += 1) {
    const turn = (context[index] ?? context.at(-1))?.turn;
    for (const mark of marks) if (mark.beforePoint === index) push(turn, mark.kind);
    if (index < context.length) push(turn, { kind: "response", tokens: context[index].tokens });
  }
  return rows;
}

/** x 軸に番号を出す間隔。番号どうしが重ならない 1 / 5 / 10 … の刻みにする */
export function turnLabelStep(band: number): number {
  const needed = 26 / band;
  return [1, 5, 10, 20, 50, 100].find((step) => step >= needed) ?? 100;
}

export function turnTitle(turn: AnalyticsTurn): string {
  return turn.label || "本文のないターン";
}

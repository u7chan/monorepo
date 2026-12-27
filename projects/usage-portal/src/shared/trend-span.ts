const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** 窓の期間とは別に、どの窓でも選べる横軸。 */
export const DAY_TREND_SPAN_MS = DAY_MS;
/** sample の保持期間（30 日）より長くさかのぼっても描くものは無い。 */
export const MAX_TREND_SPAN_MS = 30 * DAY_MS;

/**
 * OpenCode Go は期間を返さないので、窓の id から横軸の長さを決める。
 * 5 時間 / 7 日 / 30 日は OpenCode Go の利用枠の定義（月次に対して 20% / 50% / 100%）に合わせる。
 */
const ID_SPANS_MS: Record<string, number> = {
  rolling: 5 * HOUR_MS,
  weekly: 7 * DAY_MS,
  monthly: 30 * DAY_MS,
};

/**
 * 推移の横軸に使う期間。Codex は上流の `limit_window_seconds` をそのまま使い、
 * OpenCode Go は返らないので窓の id から引く。id が既知でない場合は 24 時間にする。
 * ラベルは期間欠損を rolling に寄せた結果でもあるため、期間の根拠にしない。
 */
export function trendSpanMs(window: { id: string; durationSeconds: number | null }): number {
  const seconds = window.durationSeconds;
  const span =
    seconds !== null && Number.isFinite(seconds) && seconds > 0
      ? seconds * 1000
      : (ID_SPANS_MS[window.id] ?? DAY_TREND_SPAN_MS);

  return Math.min(span, MAX_TREND_SPAN_MS);
}

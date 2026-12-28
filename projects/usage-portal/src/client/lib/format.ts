const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** 「あと」の文言。1 時間未満は分、24 時間未満は時間、それ以上は日で出す。 */
export function describeRemaining(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < MINUTE_MS) {
    return "まもなく";
  }

  if (milliseconds < HOUR_MS) {
    return `${Math.ceil(milliseconds / MINUTE_MS)} 分`;
  }

  if (milliseconds < DAY_MS) {
    return `${Math.ceil(milliseconds / HOUR_MS)} 時間`;
  }

  return `${Math.ceil(milliseconds / DAY_MS)} 日`;
}

/** 表示は整数 % に丸める。小数の 0.5% は 1% と出し、0.4% を 0% と潰さない。 */
export function formatPercent(percent: number): string {
  return `${Math.round(Math.min(100, Math.max(0, percent)))}%`;
}

export function remainingPercent(usedPercent: number): number {
  return Math.min(100, Math.max(0, 100 - usedPercent));
}

/** 推移の横軸や見出しに出す期間。5 時間 / 7 日のように、丸めた単位 1 つで出す。 */
export function formatSpan(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
    return "0分";
  }

  if (milliseconds >= DAY_MS) {
    return `${Math.round(milliseconds / DAY_MS)}日`;
  }

  if (milliseconds >= HOUR_MS) {
    return `${Math.round(milliseconds / HOUR_MS)}時間`;
  }

  return `${Math.max(1, Math.round(milliseconds / MINUTE_MS))}分`;
}

/** 取得間隔。分単位の整数で出す（300000 → `5 分`）。 */
export function formatFetchInterval(milliseconds: number): string {
  return `${Math.max(1, Math.round(milliseconds / MINUTE_MS))} 分`;
}

/** 取得からの経過。稼働中の画面で「いまの値か」を判断するために使う。 */
export function describeAge(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < MINUTE_MS) {
    return "たった今";
  }

  if (milliseconds < HOUR_MS) {
    return `${Math.floor(milliseconds / MINUTE_MS)} 分前`;
  }

  if (milliseconds < DAY_MS) {
    return `${Math.floor(milliseconds / HOUR_MS)} 時間前`;
  }

  return `${Math.floor(milliseconds / DAY_MS)} 日前`;
}

/** 保存されている履歴の長さ。分だけは「分分」にならないよう単位を付けない。 */
export function describeCoverage(milliseconds: number): string {
  if (milliseconds >= DAY_MS) {
    return `${Math.round(milliseconds / DAY_MS)} 日分`;
  }

  if (milliseconds >= HOUR_MS) {
    return `${Math.round(milliseconds / HOUR_MS)} 時間分`;
  }

  return `${Math.max(1, Math.round(milliseconds / MINUTE_MS))} 分`;
}

/** ブラウザのローカル時刻で `MM/DD`。 */
export function formatMonthDay(at: number): string {
  const date = new Date(at);

  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/** ブラウザのローカル時刻で `MM/DD(曜) HH:MM`。 */
export function formatDateTime(at: number): string {
  return `${formatMonthDay(at)}(${WEEKDAYS[new Date(at).getDay()]}) ${formatClock(at)}`;
}

export function formatClock(at: number): string {
  const date = new Date(at);

  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** ローカル時刻の暦日。夏時間で 24 時間にならない日があっても日付だけで数える。 */
export function dayIndex(at: number): number {
  const date = new Date(at);

  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

function resetCountdown(milliseconds: number): string {
  if (milliseconds <= 0) {
    return "まもなく";
  }

  const minutes = Math.ceil(milliseconds / MINUTE_MS);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    return `あと ${days}日${hours % 24 ? `${hours % 24}時間` : ""}`;
  }

  if (hours > 0) {
    return `あと ${hours}時間${minutes % 60 ? `${minutes % 60}分` : ""}`;
  }

  return `あと ${minutes}分`;
}

export function describeReset(
  resetsAt: number | null,
  now: number,
  options: { rolling?: boolean } = {},
): { at: string; remaining: string } | null {
  if (resetsAt === null || !Number.isFinite(resetsAt)) {
    return null;
  }

  const at = options.rolling ? rollingResetAt(resetsAt, now) : formatDateTime(resetsAt);

  return { at, remaining: resetCountdown(resetsAt - now) };
}

/**
 * カードに出すリセット枠。詳細で確認できた枠だけを並べ、
 * 期限なしと期限不明を混同しない（確認できていない枠を「期限なし」と書かない）。
 */
export type ResetCreditRow = {
  remaining: string;
  /** 「期限」は付けない。セクションの見出しが何の日時かを説明している。 */
  date: string;
  expired: boolean;
};

export type ResetCreditsView = {
  /** 使える枠の数。0 のときは null（「0 回」と「なし」を重ねない）。 */
  count: number | null;
  rows: ResetCreditRow[];
  /** 期限の無い枠と、確認できなかった枠の注記。 */
  notes: string[];
  /** 手動取得の時刻。周期取得の provider では null。 */
  captured: string | null;
};

function resetCreditRows(expiries: readonly number[], now: number): ResetCreditRow[] {
  return expiries
    .filter((at) => Number.isFinite(at))
    .sort((a, b) => a - b)
    .map((at) => ({
      remaining: at <= now ? "期限切れ" : resetCountdown(at - now),
      date: formatDateTime(at),
      expired: at <= now,
    }));
}

export function describeResetCredits(
  credits: { available: number; details: { expiresAt: number | null }[] | null },
  now: number,
): ResetCreditsView | null {
  if (credits.available <= 0) {
    return null;
  }

  const count = credits.available;

  if (credits.details === null) {
    return { count, rows: [], notes: [], captured: null };
  }

  const expiries = credits.details
    .filter((detail): detail is { expiresAt: number } => detail.expiresAt !== null && Number.isFinite(detail.expiresAt))
    .map((detail) => detail.expiresAt);
  const rows = resetCreditRows(expiries, now);
  const noExpiry = credits.details.filter((detail) => detail.expiresAt === null).length;
  const unknown = Math.max(0, credits.available - credits.details.length);
  const notes: string[] = [];

  if (noExpiry > 0) {
    notes.push(`期限なし ${noExpiry}件`);
  }

  if (unknown > 0) {
    notes.push(rows.length + noExpiry > 0 ? `他 ${unknown}件は期限不明` : `期限不明 ${unknown}件`);
  }

  return { count, rows, notes, captured: null };
}

/**
 * Claude のリセット枠（手動取得）。取得済みなら回数と全期限を出し、
 * 未取得は行を出さない。失敗と「0 件」は別の文言にする。
 */
export function describeClaudeResetCredits(
  value: {
    credits: { available: number; expiries: number[] } | null;
    capturedAt: number | null;
    error: { code: string; at: number } | null;
  } | null,
  now: number,
): ResetCreditsView | null {
  if (value === null) {
    return null;
  }

  if (value.credits === null) {
    // 一度も取得できていない。失敗の記録が無ければ、まだ押されていないだけ。
    if (value.error === null) {
      return null;
    }

    return {
      count: null,
      rows: [],
      notes: ["リセット枠を取得できませんでした"],
      captured: `試行 ${formatDateTime(value.error.at)}`,
    };
  }

  const rows = resetCreditRows(value.credits.expiries, now);
  const notes: string[] = [];

  if (rows.length === 0) {
    notes.push("リセット枠なし");
  }

  if (value.error !== null) {
    notes.push("最新の取得に失敗しました");
  }

  return {
    // 0 回のときは「0回」と「なし」を重ねない。
    count: value.credits.available > 0 ? value.credits.available : null,
    rows,
    notes,
    captured: value.capturedAt === null ? null : `取得 ${formatDateTime(value.capturedAt)}`,
  };
}

/**
 * ローリングは 5 時間以内に終わる。日付は残り時間から分かるので時計だけを出し、日をまたぐときだけ「翌」を付ける。
 * 期間が読めず 2 日以上先になったときは、いつ戻るかを読み違えないよう日付ごと出す。
 */
function rollingResetAt(at: number, now: number): string {
  const days = dayIndex(at) - dayIndex(now);

  if (days <= 0) {
    return formatClock(at);
  }

  return days === 1 ? `翌 ${formatClock(at)}` : formatDateTime(at);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

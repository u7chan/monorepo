// イメージタグの作成日時表示。GHCR の version は UTC で返るが、portal の利用者は
// JST で運用しているため、日付境界も JST に揃える。

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * ISO 8601 の日時を JST の YYYY-MM-DD HH:mm:ss にする。
 * 実行環境のタイムゾーンやロケールに依存させないため、固定オフセットで計算する。
 */
export function formatTagDateTime(createdAt: string | undefined): string | undefined {
  if (!createdAt) {
    return undefined;
  }

  const time = Date.parse(createdAt);
  if (Number.isNaN(time)) {
    return undefined;
  }

  return new Date(time + JST_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * ビルドからの経過。sha のタグは見分けがつかず、日時だけでは「さっきのビルド」を
 * 探すのに引き算が要るため、日時に添える。
 */
export function formatTagAge(createdAt: string | undefined, now: number): string | undefined {
  const time = createdAt ? Date.parse(createdAt) : Number.NaN;
  if (Number.isNaN(time)) {
    return undefined;
  }

  const elapsed = now - time;
  if (elapsed < MINUTE_MS) {
    return "just now";
  }
  if (elapsed < HOUR_MS) {
    return `${Math.floor(elapsed / MINUTE_MS)}m ago`;
  }
  if (elapsed < DAY_MS) {
    return `${Math.floor(elapsed / HOUR_MS)}h ago`;
  }
  return `${Math.floor(elapsed / DAY_MS)}d ago`;
}

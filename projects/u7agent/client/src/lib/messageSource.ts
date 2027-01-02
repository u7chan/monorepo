/** リレー経由の投稿の送信元 (docs/source-icons.md)。値は自己申告なので、表示と照合の絞り込みにだけ使う。 */
import type { MessageSource } from "../types";

const SOURCE_ID_PATTERN = /^[a-z0-9]{1,32}$/;

/** 本文の一致へ縮退する照合で、別の送信元の同じ文面を取り違えないために使う */
export function sameMessageSource(a: MessageSource | undefined, b: MessageSource | undefined): boolean {
  return a?.kind === b?.kind && a?.id === b?.id && a?.label === b?.label;
}

export function messageSourceName(source: MessageSource): string {
  return source.label ?? "外部クライアント";
}

export function sourceIconUrl(source: MessageSource | undefined): string | undefined {
  return source?.id !== undefined && SOURCE_ID_PATTERN.test(source.id) ? `/api/source-icons/${source.id}` : undefined;
}

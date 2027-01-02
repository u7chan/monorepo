/** 投稿の送信元の正規化。自己申告で偽装できるため表示にだけ使い、認可の根拠にしない (docs/source-icons.md)。 */
import type { SecretMasker } from "./redact";
import type { MessageSource } from "./schema";

export const SOURCE_ID_PATTERN = /^[a-z0-9]{1,32}$/;
const SOURCE_LABEL_MAX = 64;
/** 改行と、後続の文字の並びを入れ替える bidi 制御文字。ZWJ / ZWNJ は絵文字の連結に使うので含めない */
const LABEL_UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

export function normalizeSourceLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const label = [...value.replace(LABEL_UNSAFE, " ").trim()].slice(0, SOURCE_LABEL_MAX).join("").trim();
  return label === "" ? undefined : label;
}

/** 表示専用の値で投稿や復元を失敗させないよう、不正な項目は例外にせず落とす */
export function normalizeMessageSource(value: unknown): MessageSource | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { kind, id, label } = value as { kind?: unknown; id?: unknown; label?: unknown };
  if (kind !== "relay") return undefined;
  const name = normalizeSourceLabel(label);
  return {
    kind,
    ...(typeof id === "string" && SOURCE_ID_PATTERN.test(id) ? { id } : {}),
    ...(name === undefined ? {} : { label: name }),
  };
}

/** DTO / SSE へ載せる形。保存側は生の値を持つ */
export function maskedSource(
  source: MessageSource | undefined,
  masker: SecretMasker,
): { source: MessageSource } | undefined {
  if (source === undefined) return undefined;
  return { source: source.label === undefined ? source : { ...source, label: masker.mask(source.label) } };
}

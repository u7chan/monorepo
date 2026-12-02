/**
 * エクスポート ZIP のパス名の規則。人が展開して読む前提なので、制御文字・禁止文字・Windows の予約名・
 * 255 バイトのセグメント長を避け、衝突しないよう末尾へ ID を付ける。Markdown のリンクは `posix.relative` で
 * 1 箇所から解決し、URL としてパーセントエンコードする。
 */
import { posix } from "node:path";
import { formatJstDateTime } from "../jst";

/** 1 セグメントの上限 (ファイルシステムの多くが 255 バイト) */
export const MAX_SEGMENT_BYTES = 255;

const RESERVED_WINDOWS_NAMES = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;

/** UTF-8 のバイト数で切る。コードポイントの途中では切らない */
export function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let result = "";
  let bytes = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char, "utf8");
    if (bytes + size > maxBytes) break;
    result += char;
    bytes += size;
  }
  return result;
}

/**
 * 1 セグメント用の名前へ寄せる。空・`.` / `..`・予約名になるときは `_` を補う。
 * 衝突の回避は呼び出し側が末尾の ID で行う (ここは同じ入力から同じ出力を返すだけ)。
 */
export function sanitizePathSegment(value: string, maxBytes = MAX_SEGMENT_BYTES): string {
  // oxlint-disable-next-line no-control-regex -- ファイル名に使えない制御文字を落とすため
  const cleaned = value.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_").replace(/\s+/g, " ");
  const trimmed = cleaned
    .trim()
    .replace(/^\.+/, "_")
    .replace(/[. ]+$/, "");
  const safe = trimmed === "" ? "_" : RESERVED_WINDOWS_NAMES.test(trimmed) ? `_${trimmed}` : trimmed;
  return truncateUtf8(safe, maxBytes);
}

/** `YYYYMMDD-HHmm` (JST)。会話フォルダ名の先頭に付けて時系列に並べる */
export function stampOf(at: number): string {
  const [date = "", time = ""] = formatJstDateTime(at).split(" ");
  return `${date.replaceAll("-", "")}-${time.slice(0, 5).replace(":", "")}`;
}

/** `<prefix>_<sanitizedTitle>_<id>`。ID を末尾に残すため、長いタイトルを切って 255 バイトに収める */
export function composeSegment(prefix: string, title: string, id: string): string {
  const fixed = `${prefix}_`.length + `_${id}`.length;
  const budget = Math.max(1, MAX_SEGMENT_BYTES - fixed);
  const safeTitle = sanitizePathSegment(title, budget);
  return `${prefix}_${safeTitle}_${id}`;
}

/** URL のパス部分として安全にする。`encodeURIComponent` が残す `!'()*` も Markdown / URL で紛らわしいので符号化する */
export function encodeHref(path: string): string {
  return path
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`),
    )
    .join("/");
}

/** `from` のファイルから見た `to` への相対リンク (どちらも ZIP 内の `/` 区切りのパス) */
export function relativeHref(fromFile: string, toPath: string): string {
  return encodeHref(posix.relative(posix.dirname(fromFile), toPath));
}

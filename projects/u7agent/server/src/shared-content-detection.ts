/**
 * 共有 (Cloudflare への静的公開) で自動除外する危険ファイルの検出と、ユーザーによるパス単位の解除。
 * サンドボックスの走査と BFF の確定判定が同じ関数を使う。契約は docs/static-sharing-design.md#危険ファイルの検出 を正とする。
 */
import { ARCHIVE_EXCLUDE_MAX_NAMES, parseTrueOnlyQuery, SANDBOX_MAX_PLAN_PATHS } from "./sandbox/protocol";

export const DANGEROUS_FILE_REASONS = ["env", "private-key", "credentials"] as const;
export type DangerousFileReason = (typeof DANGEROUS_FILE_REASONS)[number];

export interface DangerousFile {
  /** 公開元からの相対パス (ZIP のエントリ名と同じ形) */
  path: string;
  reason: DangerousFileReason;
}

/** 1 回の公開処理で自動除外したファイルの記録 */
export interface AutoExcludedFiles {
  files: DangerousFile[];
  /** 上限を超えた分は、除外だけをして記録しない */
  truncated: boolean;
}

/** 共有物の行に残す記録。送信の直前に `confirmed: false` で書き、公開の成功と一緒に `true` にする */
export interface AutoExcludedRecord extends AutoExcludedFiles {
  /** false の間は、この記録と公開中の版が一致するか分からない (送信の失敗・結果不明・中断) */
  confirmed: boolean;
}

export const AUTO_EXCLUDED_MAX_FILES = SANDBOX_MAX_PLAN_PATHS;
export const SHARED_CONTENT_RELEASED_MAX_PATHS = ARCHIVE_EXCLUDE_MAX_NAMES;
export const SHARED_CONTENT_RELEASED_COUNT_ERROR = `除外を解除できるファイルは ${SHARED_CONTENT_RELEASED_MAX_PATHS} 件までです`;
export const SHARED_CONTENT_RELEASED_PATH_ERROR = "除外を解除するパスが不正です";

/** 公開するパスと解除するパスの長さ上限 */
export const SHARED_CONTENT_MAX_PATH_LENGTH = 1024;

const ENV_SAMPLES = new Set([".env.example", ".env.sample", ".env.template"]);
const KEY_EXTENSIONS = [".pem", ".key", ".p12", ".pfx"];
const KEY_NAMES = new Set(["id_rsa", "id_dsa", "id_ecdsa", "id_ecdsa_sk", "id_ed25519", "id_ed25519_sk"]);
const CREDENTIAL_NAMES = new Set([".netrc", ".git-credentials"]);

/**
 * 通常ファイルの名前だけで判定する (大文字小文字は区別しない)。
 * ルールを変えたら `SANDBOX_DANGEROUS_FILES_CAPABILITY` の版も上げる (版の違うサンドボックスと混ぜると、片方だけが検出する)。
 */
export function detectDangerousFile(path: string): DangerousFileReason | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (name === ".env" || (name.startsWith(".env.") && !ENV_SAMPLES.has(name))) return "env";
  if (KEY_NAMES.has(name) || KEY_EXTENSIONS.some((extension) => name.endsWith(extension))) return "private-key";
  return CREDENTIAL_NAMES.has(name) ? "credentials" : undefined;
}

export function isValidAssetPath(name: string): boolean {
  if (!name || name.length > SHARED_CONTENT_MAX_PATH_LENGTH || name.startsWith("/") || name.includes("\\")) {
    return false;
  }
  if (hasControlChars(name)) return false;
  const segments = name.split("/");
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 解除するパスの検証。パスは字面の完全一致で効くため、空白や大文字小文字を整えない */
export function validateReleasedPaths(paths: readonly string[]): string | undefined {
  if (paths.length > SHARED_CONTENT_RELEASED_MAX_PATHS) return SHARED_CONTENT_RELEASED_COUNT_ERROR;
  const invalid = paths.find((path) => !isValidAssetPath(path));
  return invalid === undefined ? undefined : `${SHARED_CONTENT_RELEASED_PATH_ERROR}: ${invalid}`;
}

/** 解除の保存値を読む。列が NULL なら解除なし、読めない値は null (ユーザーが決めた内容が分からない) */
export function parseStoredReleasedPaths(value: unknown): string[] | null {
  if (value === null || value === undefined) return [];
  const parsed = parseJson(value);
  if (!Array.isArray(parsed) || !parsed.every((path): path is string => typeof path === "string")) return null;
  if (new Set(parsed).size !== parsed.length) return null;
  return validateReleasedPaths(parsed) === undefined ? parsed : null;
}

/** 自動除外の記録を読む。表示だけに使う値なので、読めなければ記録なし (null) として扱う */
export function parseStoredAutoExcluded(value: unknown): AutoExcludedRecord | null {
  const parsed = parseJson(value);
  if (typeof parsed !== "object" || parsed === null) return null;
  const { files, truncated, confirmed } = parsed as { files?: unknown; truncated?: unknown; confirmed?: unknown };
  if (typeof confirmed !== "boolean") return null;
  if (!Array.isArray(files) || typeof truncated !== "boolean" || !files.every(isDangerousFile)) return null;
  return { files: files.map(({ path, reason }) => ({ path, reason })), truncated, confirmed };
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function isDangerousFile(value: unknown): value is DangerousFile {
  if (typeof value !== "object" || value === null) return false;
  const { path, reason } = value as { path?: unknown; reason?: unknown };
  return typeof path === "string" && (DANGEROUS_FILE_REASONS as readonly unknown[]).includes(reason);
}

export type DetectionQuery = { ok: true; releasedPaths?: string[] } | { ok: false; message: string };

/** サンドボックスの `detectDangerous` / `release`。検出を頼まれていない要求では `releasedPaths` を返さない */
export function parseDetectionQuery(detect: string[] | undefined, release: string[] | undefined): DetectionQuery {
  const enabled = parseTrueOnlyQuery(detect);
  if (!enabled.ok) return { ok: false, message: 'detectDangerous must be exactly "true" when present' };
  if (!enabled.value) return { ok: true };
  const releasedPaths = [...new Set(release ?? [])];
  const message = validateReleasedPaths(releasedPaths);
  return message === undefined ? { ok: true, releasedPaths } : { ok: false, message };
}

import { httpError } from "./http";

/** svg はスクリプトを持ち込めるため受理せず、クライアントが再エンコードする webp と png だけにする */
const ICON_DATA_URL = /^data:image\/(webp|png);base64,([A-Za-z0-9+/]+={0,2})$/;
/** 同梱プリセットの ID。実体はクライアントが持ち、サーバーは形だけを見る (未知の id は表示側が星へ落とす) */
const ICON_PRESET = /^preset:[a-z0-9-]{1,32}$/;
/** 単体の作成 / 更新の body 上限 (64 KiB) で systemPrompt と同居できる大きさ。client は 256×256 へ縮小してから送る */
export const ICON_MAX_BYTES = 16 * 1024;

const ICON_SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  png: (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  webp: (bytes) =>
    bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP",
};

/** アップロード画像の data URL だけを受理する。text() の trim / slice は base64 を壊すため通さない */
export function decodeIconDataUrl(value: unknown, maxBytes: number): { mime: string; bytes: Buffer } {
  const match = typeof value === "string" ? ICON_DATA_URL.exec(value) : null;
  if (!match) {
    throw httpError(400, "Icon must be a webp or png data URL");
  }
  const bytes = Buffer.from(match[2], "base64");
  // 再エンコードと一致しない base64 は壊れた画像になる (余分な文字・誤った padding) ので弾く
  if (bytes.length === 0 || bytes.toString("base64") !== match[2]) {
    throw httpError(400, "Icon must be valid base64");
  }
  if (bytes.length > maxBytes) {
    throw httpError(400, `Icon must be at most ${maxBytes / 1024} KiB`);
  }
  if (!ICON_SIGNATURES[match[1]](bytes)) {
    throw httpError(400, `Icon must contain a ${match[1]} image`);
  }
  return { mime: `image/${match[1]}`, bytes };
}

export function validateUploadedIconDataUrl(value: unknown): string {
  decodeIconDataUrl(value, ICON_MAX_BYTES);
  return value as string;
}

/** 移行などで例外にせず有効なアップロード画像か判定する */
export function isValidUploadedIconDataUrl(value: unknown): value is string {
  try {
    validateUploadedIconDataUrl(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * エージェント定義の icon を検証する。undefined / null は未指定、プリセットは形だけを見る。
 */
export function parseAgentIcon(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && ICON_PRESET.test(value)) return value;
  const match = typeof value === "string" ? ICON_DATA_URL.exec(value) : null;
  if (typeof value !== "string" || !match) {
    throw httpError(400, "Icon must be a preset id or a webp or png data URL");
  }
  return validateUploadedIconDataUrl(value);
}

import type { ConnectionRecord, Store } from "./db";
import { AdminError, UpstreamError } from "./errors";
import type { UpstreamClient } from "./upstream";

/** u7agent 側の上限と同じ値（projects/u7agent/docs/source-icons.md）。超えた画像は送っても断られる。 */
const MAX_ICON_BYTES = 8 * 1024;
/** SVG はスクリプトを持ち込めるため受け付けない。 */
const ICON_DATA_URL = /^data:image\/(webp|png);base64,([A-Za-z0-9+/]+={0,2})$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const ICON_ERRORS = [
  "upstream_timeout",
  "upstream_unavailable",
  "upstream_rejected",
  "upstream_invalid",
  "unknown",
] as const;

/** 保存と応答に使う閉じた code。例外の message は接続先を含みうるため使わない。 */
export type IconError = (typeof ICON_ERRORS)[number];

export type KeyIconService = ReturnType<typeof createKeyIconService>;

export function decodeIcon(value: unknown): { mime: string; bytes: Buffer } {
  const match = typeof value === "string" ? ICON_DATA_URL.exec(value) : null;
  const type = match?.[1];
  const base64 = match?.[2];

  if (!type || !base64) {
    throw new AdminError(400, "invalid_icon");
  }

  const bytes = Buffer.from(base64, "base64");

  // 余分な文字や誤った padding は Buffer が黙って読み飛ばす。u7agent は断るので、ここでそろえる。
  if (bytes.toString("base64") !== base64 || !hasSignature(type, bytes)) {
    throw new AdminError(400, "invalid_icon");
  }

  if (bytes.length > MAX_ICON_BYTES) {
    throw new AdminError(413, "icon_too_large");
  }

  return { mime: `image/${type}`, bytes };
}

export function parseIcon(value: unknown): string {
  decodeIcon(value);

  return value as string;
}

/** キーのアイコンの保存と、u7agent への反映。反映の失敗でキーの操作を失敗させない。 */
export function createKeyIconService(options: { store: Store; upstream: UpstreamClient; now: () => number }) {
  const { store, upstream, now } = options;
  /** キーごとに直列化する。並行させると、古い画像の PUT が後から届いて u7agent 側に残りうる。 */
  const pending = new Map<string, Promise<unknown>>();

  /** 順番が来た時点の保存値へ u7agent をそろえる。アイコンが無ければ解除を送る。 */
  async function push(keyId: string, connection: ConnectionRecord): Promise<IconError | null> {
    const icon = store.getKeyIcon(keyId);
    const key = store.getKey(keyId);
    let error: IconError | null = null;

    try {
      if (icon && key) {
        await upstream.putSourceIcon(connection, keyId, { icon, label: key.name });
      } else {
        await upstream.deleteSourceIcon(connection, keyId);
      }
    } catch (cause) {
      error = iconError(cause);
      console.error(`アイコンを u7agent へ反映できませんでした: ${error}`);
    }

    if (icon) {
      store.recordKeyIconAttempt(keyId, icon, error);
    }

    return error;
  }

  function sync(keyId: string, connection: ConnectionRecord): Promise<IconError | null> {
    const task = (pending.get(keyId) ?? Promise.resolve()).then(() => push(keyId, connection));

    pending.set(keyId, task);

    return task.finally(() => {
      if (pending.get(keyId) === task) {
        pending.delete(keyId);
      }
    });
  }

  function connectionOf(keyId: string): ConnectionRecord {
    const key = store.getKey(keyId);
    const connection = key ? store.getConnection(key.connectionId) : null;

    if (!connection) {
      throw new AdminError(404, "key_not_found");
    }

    return connection;
  }

  return {
    sync,

    read(keyId: string): { mime: string; bytes: Buffer } | null {
      const icon = store.getKeyIcon(keyId);

      return icon ? decodeIcon(icon) : null;
    },

    async set(keyId: string, icon: string): Promise<IconError | null> {
      const connection = connectionOf(keyId);

      store.setKeyIcon(keyId, parseIcon(icon), now());

      return sync(keyId, connection);
    },

    async clear(keyId: string): Promise<IconError | null> {
      const connection = connectionOf(keyId);

      store.deleteKeyIcon(keyId);

      return sync(keyId, connection);
    },

    async reupload(keyId: string): Promise<IconError | null> {
      const connection = connectionOf(keyId);

      if (!store.getKeyIcon(keyId)) {
        throw new AdminError(404, "icon_not_found");
      }

      return sync(keyId, connection);
    },
  };
}

function iconError(cause: unknown): IconError {
  return (cause instanceof UpstreamError && ICON_ERRORS.find((code) => code === cause.code)) || "unknown";
}

function hasSignature(type: string, bytes: Buffer): boolean {
  return type === "png"
    ? bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    : bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
}

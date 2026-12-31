/**
 * GitHub の設定と公開の承認に使う PIN。BFF の API にはログインが無いため、画面を操作している人だけが
 * 通れるようにする。考え方は docs/github-relay.md を正とする。
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { httpError, type HttpError } from "./errors";

const HASH_BYTES = 32;
const SALT_BYTES = 16;
const FREE_ATTEMPTS = 5;
const FIRST_LOCK_MS = 60_000;
const MAX_LOCK_MS = 60 * 60_000;

export interface StoredPin {
  hash: Uint8Array;
  salt: Uint8Array;
}

export type PinErrorCode = "pin_unset" | "pin_invalid" | "pin_locked";

const derive = promisify<string, Uint8Array, number, Buffer>(scrypt);

function pinError(status: number, code: PinErrorCode, message: string): HttpError & { code: PinErrorCode } {
  return Object.assign(httpError(status, message), { code });
}

export async function hashPin(pin: string): Promise<StoredPin> {
  const salt = randomBytes(SALT_BYTES);
  return { hash: await derive(pin.normalize("NFKC"), salt, HASH_BYTES), salt };
}

/** 失敗の回数はメモリにだけ持つ。呼び出し側は並行に呼ばない */
export function createPinVerifier(options: { read: () => StoredPin | null; now?: () => number }) {
  const now = options.now ?? Date.now;
  let failures = 0;
  let lockedUntil = 0;

  return async (pin: string): Promise<void> => {
    const stored = options.read();
    if (!stored) throw pinError(409, "pin_unset", "先に承認用の PIN を設定してください");
    const waitMs = lockedUntil - now();
    if (waitMs > 0) {
      const minutes = Math.ceil(waitMs / 60_000);
      throw pinError(429, "pin_locked", `PIN を続けて間違えたため、あと約 ${minutes} 分は受け付けません`);
    }
    const actual = await derive(pin.normalize("NFKC"), stored.salt, HASH_BYTES);
    if (stored.hash.length === HASH_BYTES && timingSafeEqual(actual, stored.hash)) {
      failures = 0;
      return;
    }
    failures += 1;
    if (failures >= FREE_ATTEMPTS) {
      lockedUntil = now() + Math.min(FIRST_LOCK_MS * 2 ** (failures - FREE_ATTEMPTS), MAX_LOCK_MS);
    }
    throw pinError(403, "pin_invalid", "PIN が違います");
  };
}

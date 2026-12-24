/**
 * Web Push の送信先 (端末 = ブラウザの購読)。署名鍵と購読の保存・宛先検証・送信・表示中の端末の抑止をここへ閉じる。
 * 何をいつ送るかは NotificationService が決め、文面はマスク済みのものを受け取る (docs/notifications.md)。
 */
import { createHash } from "node:crypto";
import { generateRequestDetails, generateVAPIDKeys } from "web-push";
import type { AppDb, PushSubscriptionRow } from "./app-db";
import { APP_SECRET_MASTER_KEY_MESSAGE } from "./app-secrets";
import { messageFor } from "./errors";
import { httpError } from "./http";
import type { NotificationResult, PushStatus, PushSubscriptionBody } from "./schema";
import type { AppSecretCipher } from "./secret-crypto";

/** AAD の所有者。変更すると保存済みの値を復号できなくなる */
export const PUSH_VAPID_OWNER = "vapid";
export const pushSubscriptionOwner = (id: string): string => `subscription:${id}`;

export const PUSH_ENDPOINT_ERROR = "対応していないブラウザの通知サービスです";
export const PUSH_KEYS_ERROR = "通知の購読の鍵が不正です";
export const PUSH_RUNTIME_UNAVAILABLE_MESSAGE = "ランタイムが利用できないため、Web 通知を使えません";
export const PUSH_KEY_UNAVAILABLE_MESSAGE =
  "保存済みの署名鍵を復号できないため、Web 通知を送信できません。有効にし直すと鍵を作り直します（ほかの端末も有効にし直してください）";
export const PUSH_EXPIRED_MESSAGE = "この端末の購読は無効になっています。Web 通知を有効にし直してください";
export const PUSH_NOT_FOUND_MESSAGE = "この端末は Web 通知に登録されていません";

/** 認証が無いため、登録できる端末の数を限る。超えた分は最後に開いた時刻が古い端末から外す */
export const PUSH_DEVICES_MAX = 20;
/** client は 10 秒ごとに表示中を知らせ直す。1 回の遅れまでは表示中とみなす */
export const PUSH_VIEWING_EXPIRY_MS = 15_000;
const UNDELIVERED_EXPIRY_SECONDS = 24 * 60 * 60;
// Apple は localhost などの連絡先を拒否する。利用者のメールやホスト名を外へ出さないため予約ドメインを使う
const VAPID_SUBJECT = "https://example.com";

const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
const PUSH_HOST_SUFFIXES = [".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"];

export interface PushMessage {
  title: string;
  body: string;
  /** 同じ会話の通知を端末上で置き換えるためのキー */
  tag: string;
  /** 押したときに開く会話。テスト通知は持たない */
  sessionId?: string;
  spaceId?: string;
}

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/** 認証が無いアプリから任意の宛先へ POST させないため、主要ブラウザの配信サーバーだけを許可する */
export function normalizePushEndpoint(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw httpError(400, PUSH_ENDPOINT_ERROR);
  }
  const allowed =
    PUSH_HOSTS.includes(url.hostname) || PUSH_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password || url.hash || !allowed) {
    throw httpError(400, PUSH_ENDPOINT_ERROR);
  }
  return url.href;
}

function assertKey(value: string, bytes: number): void {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || Buffer.from(value, "base64url").length !== bytes) {
    throw httpError(400, PUSH_KEYS_ERROR);
  }
}

export interface WebPushChannelOptions {
  db: AppDb;
  cipher: AppSecretCipher | null;
  runtimeAvailable: boolean;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  retainSecret: (value: string) => void;
}

export class WebPushChannel {
  #db: AppDb;
  #cipher: AppSecretCipher | null;
  #runtimeAvailable: boolean;
  #fetch: typeof fetch;
  #timeoutMs: number;
  #retainSecret: (value: string) => void;
  /** 復号済みの署名鍵。GET では復号しないため、起動時と作成時の結果だけを持つ */
  #vapid: VapidKeys | null = null;
  #keyUnavailable = false;
  /** 端末 + 会話 → 表示中とみなす期限 */
  #viewingUntil = new Map<string, number>();
  /** 端末ごとの送信の世代。古い完了で新しい直近結果を上書きしない */
  #generations = new Map<string, number>();
  #closed = false;

  constructor(options: WebPushChannelOptions) {
    this.#db = options.db;
    this.#cipher = options.cipher;
    this.#runtimeAvailable = options.runtimeAvailable;
    this.#fetch = options.fetchImpl;
    this.#timeoutMs = options.timeoutMs;
    this.#retainSecret = options.retainSecret;
    if (!this.#cipher || !this.#runtimeAvailable) return;
    try {
      const stored = this.#db.getPushKey();
      if (!stored) return;
      const privateKey = this.#cipher.decrypt("push_keys", PUSH_VAPID_OWNER, stored);
      this.#retainSecret(privateKey);
      this.#vapid = { publicKey: stored.publicKey, privateKey };
    } catch {
      // 通知のために起動を止めない。有効にし直すと鍵を作り直せる
      this.#keyUnavailable = true;
    }
  }

  status(): PushStatus {
    return {
      supported: this.#runtimeAvailable && this.#cipher !== null,
      errorMessage: this.#errorMessage(),
      publicKey: this.#vapid?.publicKey ?? null,
      devices: this.#vapid
        ? this.#db.listPushSubscriptions().map(({ id, lastResult }) => ({ id, ...(lastResult ? { lastResult } : {}) }))
        : [],
    };
  }

  /** 端末を有効にするときに呼ぶ。鍵が無ければ作り、復号できない鍵は購読ごと捨てて作り直す */
  ensureKey(): { publicKey: string } {
    const cipher = this.#requireCipher();
    if (this.#vapid) return { publicKey: this.#vapid.publicKey };
    const created = generateVAPIDKeys();
    this.#retainSecret(created.privateKey);
    const encrypted = cipher.encrypt("push_keys", PUSH_VAPID_OWNER, created.privateKey);
    this.#db.replacePushKey({ publicKey: created.publicKey, ...encrypted });
    this.#vapid = created;
    this.#keyUnavailable = false;
    return { publicKey: created.publicKey };
  }

  /** 購読の登録。画面を開くたびに同じ購読で呼ばれるため、直近結果は保つ */
  subscribe({ endpoint, keys }: PushSubscriptionBody): { id: string } {
    const cipher = this.#requireCipher();
    const normalized = normalizePushEndpoint(endpoint);
    assertKey(keys.p256dh, 65);
    assertKey(keys.auth, 16);
    if (!this.#vapid) throw httpError(409, PUSH_KEY_UNAVAILABLE_MESSAGE);
    const id = createHash("sha256").update(normalized).digest("hex");
    this.#retainSecret(normalized);
    const plaintext = JSON.stringify({ endpoint: normalized, keys: { p256dh: keys.p256dh, auth: keys.auth } });
    const encrypted = cipher.encrypt("push_subscriptions", pushSubscriptionOwner(id), plaintext);
    this.#db.savePushSubscription({ id, ...encrypted, updatedAt: Date.now() }, PUSH_DEVICES_MAX);
    return { id };
  }

  unsubscribe(id: string): void {
    this.#db.deletePushSubscription(id);
  }

  setViewing(id: string, sessionId: string, viewing: boolean): void {
    const now = Date.now();
    for (const [key, until] of this.#viewingUntil) if (until <= now) this.#viewingUntil.delete(key);
    const key = `${id}/${sessionId}`;
    // 登録の無い端末の値は溜めない
    if (viewing && this.#db.listPushSubscriptions().some((device) => device.id === id)) {
      this.#viewingUntil.set(key, now + PUSH_VIEWING_EXPIRY_MS);
    } else {
      this.#viewingUntil.delete(key);
    }
  }

  async test(id: string): Promise<NotificationResult> {
    this.#requireCipher();
    const device = this.#db.listPushSubscriptions().find((item) => item.id === id);
    if (!device) throw httpError(404, PUSH_NOT_FOUND_MESSAGE);
    if (!this.#vapid) throw httpError(503, PUSH_KEY_UNAVAILABLE_MESSAGE);
    return this.#send(device, {
      title: "🧪 テスト通知  u7agent",
      body: "この端末で Web 通知を受け取れます。",
      tag: "u7agent-test",
    });
  }

  /** 全端末へ送る。会話を表示中の端末は除く (届いた通知を捨てると iOS が購読を取り消すため、送る前に止める) */
  async broadcast(sessionId: string, message: PushMessage): Promise<void> {
    if (!this.#vapid) return;
    const now = Date.now();
    const devices = this.#db
      .listPushSubscriptions()
      .filter(({ id }) => (this.#viewingUntil.get(`${id}/${sessionId}`) ?? 0) <= now);
    await Promise.all(devices.map((device) => this.#send(device, message)));
  }

  close(): void {
    this.#closed = true;
  }

  async #send(device: PushSubscriptionRow, message: PushMessage): Promise<NotificationResult> {
    const generation = (this.#generations.get(device.id) ?? 0) + 1;
    this.#generations.set(device.id, generation);
    const result = await this.#post(device, message);
    if (this.#closed) return result;
    try {
      if (result.status === 404 || result.status === 410) {
        this.#db.deletePushSubscription(device.id);
        this.#generations.delete(device.id);
      } else if (this.#generations.get(device.id) === generation) {
        this.#db.savePushResult(device.id, result);
      }
    } catch (error) {
      console.warn(`[u7agent] Web 通知の結果を保存できません: ${messageFor(error)}`);
    }
    return result;
  }

  async #post(device: PushSubscriptionRow, message: PushMessage): Promise<NotificationResult> {
    const startedAt = Date.now();
    const finish = (result: Pick<NotificationResult, "ok" | "status" | "message">): NotificationResult => ({
      ...result,
      latencyMs: Date.now() - startedAt,
      at: Date.now(),
    });
    let request: { endpoint: string; headers: Record<string, string>; body: Uint8Array<ArrayBuffer> };
    try {
      request = this.#encrypt(device, message);
    } catch {
      return finish({ ok: false, message: PUSH_KEY_UNAVAILABLE_MESSAGE });
    }
    const signal = AbortSignal.timeout(this.#timeoutMs);
    try {
      const response = await this.#fetch(request.endpoint, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        redirect: "error",
        signal,
      });
      await response.body?.cancel().catch(() => {});
      if (response.ok) return finish({ ok: true, status: response.status });
      const expired = response.status === 404 || response.status === 410;
      return finish({ ok: false, status: response.status, ...(expired ? { message: PUSH_EXPIRED_MESSAGE } : {}) });
    } catch {
      // endpoint は知っていれば送信先として使える値なので、例外の文言は返さない
      const seconds = Math.max(1, Math.round(this.#timeoutMs / 1000));
      return finish({
        ok: false,
        message: signal.aborted
          ? `通知の配信サーバーへ接続できません（${seconds} 秒でタイムアウト）`
          : "通知の配信サーバーへ接続できません",
      });
    }
  }

  #encrypt(device: PushSubscriptionRow, message: PushMessage) {
    if (!this.#vapid) throw new Error("no vapid key");
    const plaintext = this.#requireCipher().decrypt("push_subscriptions", pushSubscriptionOwner(device.id), device);
    const target = JSON.parse(plaintext) as PushSubscriptionBody;
    this.#retainSecret(target.endpoint);
    const details = generateRequestDetails(target, JSON.stringify(message), {
      vapidDetails: { subject: VAPID_SUBJECT, ...this.#vapid },
      TTL: UNDELIVERED_EXPIRY_SECONDS,
      urgency: "high",
    });
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(details.headers)) {
      // 長さは fetch が本文から決める
      if (name.toLowerCase() !== "content-length") headers[name] = String(value);
    }
    return { endpoint: details.endpoint, headers, body: new Uint8Array(details.body) };
  }

  #errorMessage(): string | null {
    if (!this.#runtimeAvailable) return PUSH_RUNTIME_UNAVAILABLE_MESSAGE;
    if (!this.#cipher) return APP_SECRET_MASTER_KEY_MESSAGE;
    return this.#keyUnavailable ? PUSH_KEY_UNAVAILABLE_MESSAGE : null;
  }

  #requireCipher(): AppSecretCipher {
    if (!this.#runtimeAvailable) throw httpError(503, PUSH_RUNTIME_UNAVAILABLE_MESSAGE);
    if (!this.#cipher) throw httpError(503, APP_SECRET_MASTER_KEY_MESSAGE);
    return this.#cipher;
  }
}

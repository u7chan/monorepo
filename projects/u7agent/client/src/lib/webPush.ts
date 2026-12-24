/**
 * Web 通知の判定と文言。DOM に触る購読の操作は hooks/usePushDevice.ts が担い、ここは値だけで決まるものを置く。
 */
import type { NotificationResult, NotificationsResponse } from "../types";
import { httpStatusLabel, type NotificationResultView } from "./notifications";

/** この端末で Web 通知を使えない理由。使えるときは null */
export type PushBlocker = "insecure" | "install" | "unsupported";

export interface PushEnvironment {
  secureContext: boolean;
  /** Service Worker・PushManager・Notification がそろっている */
  apis: boolean;
  ios: boolean;
}

export function pushBlocker({ secureContext, apis, ios }: PushEnvironment): PushBlocker | null {
  if (!secureContext) return "insecure";
  if (apis) return null;
  return ios ? "install" : "unsupported";
}

const BLOCKER_NOTES: Record<PushBlocker, string> = {
  insecure: "Web 通知には HTTPS が必要です（この端末の localhost を除く）。",
  install: "iPhone / iPad では、共有メニューの「ホーム画面に追加」で追加したアプリから有効にできます。",
  unsupported: "このブラウザは Web 通知に対応していません。",
};

export function pushBlockerNote(blocker: PushBlocker): string {
  return BLOCKER_NOTES[blocker];
}

/** この端末の登録。サーバーが購読の失効で外したら無くなる */
export function currentPushDevice(settings: NotificationsResponse | null, deviceId: string | null) {
  return deviceId === null ? undefined : settings?.push.devices.find(({ id }) => id === deviceId);
}

export function pushResultView(result: NotificationResult | undefined): NotificationResultView | null {
  if (!result) return null;
  if (result.ok) return { ok: true, headline: "送信できました。この端末に通知が出たか確認してください。" };
  if (result.message) return { ok: false, headline: result.message };
  const status = result.status === undefined ? "" : `（${httpStatusLabel(result.status)}）`;
  return { ok: false, headline: `通知の配信サーバーが受け付けませんでした${status}` };
}

/** サーバーが端末の id に使う、endpoint の SHA-256。登録し直さずに、この端末の登録を一覧から見つける */
export async function pushDeviceId(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(new URL(endpoint).href));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 購読がサーバーの今の公開鍵で作られているか。違う購読へは送れない */
export function subscribedWithKey(applicationServerKey: ArrayBuffer | null, publicKey: string): boolean {
  if (!applicationServerKey) return false;
  const binary = String.fromCharCode(...new Uint8Array(applicationServerKey));
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") === publicKey;
}

export type OpenSessionRequest = { sessionId: string; spaceId?: string };

/** Service Worker からの「会話を開く」依頼。形の違う値は null */
export function openSessionRequest(data: unknown): OpenSessionRequest | null {
  if (!data || typeof data !== "object") return null;
  const { type, sessionId, spaceId } = data as Record<string, unknown>;
  if (type !== "u7agent:open-session" || typeof sessionId !== "string" || !sessionId) return null;
  return { sessionId, ...(typeof spaceId === "string" ? { spaceId } : {}) };
}

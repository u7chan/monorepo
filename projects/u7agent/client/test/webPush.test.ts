// Web 通知の純ロジック。使えない端末の理由・この端末の結果・ベルを On にできる条件・会話を開く依頼の検査を固定する。

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { notificationHasFailure, notifyCannotEnable, notifyDeliverable } from "../src/lib/notifications";
import {
  currentPushDevice,
  openSessionRequest,
  pushBlocker,
  pushDeviceId,
  pushResultView,
  subscribedWithKey,
} from "../src/lib/webPush";
import type { NotificationsResponse } from "../src/types";

const settings = (devices: NotificationsResponse["push"]["devices"]): NotificationsResponse => ({
  enabled: false,
  askUser: true,
  provider: "discord",
  configured: false,
  webhookAvailable: false,
  webhookEvaluated: true,
  webhookErrorMessage: null,
  push: { supported: true, errorMessage: null, publicKey: "key", devices },
});

test("使えない理由は HTTPS、iOS のホーム画面、未対応の順に見分ける", () => {
  assert.equal(pushBlocker({ secureContext: false, apis: false, ios: true }), "insecure");
  assert.equal(pushBlocker({ secureContext: true, apis: false, ios: true }), "install");
  assert.equal(pushBlocker({ secureContext: true, apis: false, ios: false }), "unsupported");
  assert.equal(pushBlocker({ secureContext: true, apis: true, ios: true }), null);
});

test("Discord が無効でも、Web 通知の端末があれば会話の通知を On にできる", () => {
  assert.equal(notifyCannotEnable(false, settings([])), true);
  assert.equal(notifyCannotEnable(false, settings([{ id: "a" }])), false);
  assert.equal(notifyDeliverable(settings([{ id: "a" }])), true);
});

test("サーバーから外れた端末は無効として扱う", () => {
  assert.equal(currentPushDevice(settings([{ id: "a" }]), "a")?.id, "a");
  assert.equal(currentPushDevice(settings([{ id: "a" }]), "b"), undefined);
  assert.equal(currentPushDevice(settings([{ id: "a" }]), null), undefined);
});

test("ナビの ⚠ は、この端末の Web 通知の失敗でも出す", () => {
  const failed = { ok: false, status: 503, latencyMs: 1, at: 1 };
  assert.equal(notificationHasFailure(settings([{ id: "other", lastResult: failed }])), false);
  assert.equal(notificationHasFailure(settings([]), failed), true);
});

test("送信の失敗は、サーバーの文言か HTTP の status を出す", () => {
  const base = { ok: false, latencyMs: 1, at: 1 };
  assert.equal(pushResultView({ ...base, message: "期限切れ", status: 410 })?.headline, "期限切れ");
  assert.match(pushResultView({ ...base, status: 503 })?.headline ?? "", /503 Service Unavailable/);
  assert.equal(pushResultView(undefined), null);
});

test("購読の鍵がサーバーの公開鍵と同じかを見分ける", () => {
  const bytes = new Uint8Array([251, 255, 254, 1]);
  assert.equal(subscribedWithKey(bytes.buffer, Buffer.from(bytes).toString("base64url")), true);
  assert.equal(subscribedWithKey(bytes.buffer, "AAAA"), false);
  assert.equal(subscribedWithKey(null, "AAAA"), false);
});

test("会話を開く依頼は、形の合うものだけ受け付ける", () => {
  assert.deepEqual(openSessionRequest({ type: "u7agent:open-session", sessionId: "s1", spaceId: "default" }), {
    sessionId: "s1",
    spaceId: "default",
  });
  assert.deepEqual(openSessionRequest({ type: "u7agent:open-session", sessionId: "s1" }), { sessionId: "s1" });
  for (const bad of [null, "s1", { type: "other", sessionId: "s1" }, { type: "u7agent:open-session" }]) {
    assert.equal(openSessionRequest(bad), null);
  }
});

test("端末の id は、サーバーと同じ endpoint の SHA-256 になる", async () => {
  const endpoint = "https://fcm.googleapis.com/fcm/send/a:b";
  assert.equal(await pushDeviceId(endpoint), createHash("sha256").update(endpoint).digest("hex"));
});

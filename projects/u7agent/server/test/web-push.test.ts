// Web 通知 (server/src/web-push.ts) の宛先検証・Discord との独立・表示中の抑止・失効した端末の扱いと、
// 秘密値を出さない HTTP 契約・再起動後の復元を検証する。

import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import { createBffApp } from "../src/app";
import { AppDb } from "../src/app-db";
import { APP_SECRET_MASTER_KEY_MESSAGE } from "../src/app-secrets";
import { NotificationService } from "../src/notifications";
import { retainStoredSecrets } from "../src/stored-secrets";
import { createSecretMasker } from "../src/redact";
import { SECRET_MASTER_KEY_ENV, type AppSecretCipher } from "../src/secret-crypto";
import {
  normalizePushEndpoint,
  PUSH_DEVICES_MAX,
  PUSH_EXPIRED_MESSAGE,
  PUSH_KEY_UNAVAILABLE_MESSAGE,
  PUSH_VIEWING_EXPIRY_MS,
} from "../src/web-push";
import { TEST_MASTER_KEY, TEST_WEBHOOK_URL, testAppCipher } from "./app-secret-fixture";
import { jsonBody, jsonPost, jsonPut } from "./http-helpers";
import { asPiBff, createStubPi } from "./stub-pi";

const statusOf = (error: unknown): number | undefined => (error as { statusCode?: number }).statusCode;

function subscription(name: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
    keys: { p256dh: ecdh.getPublicKey("base64url"), auth: randomBytes(16).toString("base64url") },
  };
}

function setup(
  respond: (url: string) => Response | Promise<Response> = () => new Response(null, { status: 201 }),
  {
    cipher = testAppCipher(),
    db = AppDb.open({ storeDir: null }),
  }: { cipher?: AppSecretCipher | null; db?: AppDb } = {},
) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const service = new NotificationService({
    db,
    cipher,
    masker: createSecretMasker(["sk-secret-value-123"]),
    timeoutMs: 50,
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), init });
      return respond(String(input));
    },
  });
  const register = (name: string): string => {
    service.push.ensureKey();
    return service.push.subscribe(subscription(name)).id;
  };
  return { db, service, calls, register, urls: () => calls.map(({ url }) => url).sort() };
}

const RUN = { sessionId: "s1", title: "会話", agentName: "担当", body: "できました", durationMs: 1_000, toolCalls: 1 };
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const FCM = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`;

test("主要ブラウザの配信サーバーだけを宛先にできる", () => {
  for (const good of [
    FCM("a"),
    "https://updates.push.services.mozilla.com/wpush/v2/a",
    "https://web.push.apple.com/a",
    "https://wns2-par02p.notify.windows.com/w/?token=a",
  ]) {
    assert.equal(normalizePushEndpoint(good), good);
  }
  for (const bad of [
    "http://fcm.googleapis.com/fcm/send/a",
    "https://fcm.googleapis.com:8443/fcm/send/a",
    "https://user@fcm.googleapis.com/fcm/send/a",
    "https://fcm.googleapis.com.evil.example/a",
    "https://evilnotify.windows.com/a",
    "https://127.0.0.1/a",
    "not a url",
  ]) {
    assert.throws(
      () => normalizePushEndpoint(bad),
      (error) => statusOf(error) === 400,
      bad,
    );
  }
});

test("鍵の長さが合わない購読は登録しない", () => {
  const { service } = setup();
  service.push.ensureKey();
  const valid = subscription("a");
  for (const keys of [
    { ...valid.keys, p256dh: "AAAA" },
    { ...valid.keys, auth: "AAAA" },
    { ...valid.keys, auth: "!".repeat(22) },
  ]) {
    assert.throws(
      () => service.push.subscribe({ ...valid, keys }),
      (error) => statusOf(error) === 400,
    );
  }
  assert.deepEqual(service.push.status().devices, []);
});

test("Discord と Web 通知は、片方だけでも両方でも送れる", async () => {
  const { service, calls, register, urls } = setup();
  service.notifySession(RUN);
  await settle();
  assert.deepEqual(urls(), [], "どちらも無効");

  register("a");
  service.notifySession(RUN);
  await settle();
  assert.deepEqual(urls(), [FCM("a")], "Web 通知だけ");

  calls.length = 0;
  service.save({ enabled: true, webhookUrl: TEST_WEBHOOK_URL });
  service.notifySession(RUN);
  await settle();
  assert.deepEqual(urls(), [TEST_WEBHOOK_URL, FCM("a")].sort(), "両方");
});

test("片方の送信先が失敗しても、もう片方へ届き結果も混ざらない", async () => {
  const { service, register } = setup((url) => {
    if (url === TEST_WEBHOOK_URL) throw new Error("down");
    return new Response(null, { status: 201 });
  });
  register("a");
  service.save({ enabled: true, webhookUrl: TEST_WEBHOOK_URL });
  service.notifySession(RUN);
  await settle();
  const settings = service.settings();
  assert.equal(settings.lastResult?.ok, false);
  assert.equal(settings.push.devices[0]?.lastResult?.ok, true);
});

test("質問の通知を Off にすると、Web 通知でも質問は送らない", async () => {
  const { service, calls, register } = setup();
  register("a");
  const question = { sessionId: "s1", title: "会話", agentName: "担当", kind: "ask_user" as const, questionCount: 1 };
  service.save({ askUser: false });
  service.notifyQuestion(question);
  await settle();
  assert.equal(calls.length, 0);
  service.save({ askUser: true });
  service.notifyQuestion(question);
  await settle();
  assert.equal(calls.length, 1);
});

test("長い見出しでも、配信サーバーの上限 (4096 バイト) に収める", async () => {
  const { service, calls, register } = setup();
  register("a");
  const long = "あ".repeat(5_000);
  service.notifySession({ ...RUN, title: long, agentName: long, body: long });
  await settle();
  assert.equal(calls.length, 1);
  const body = calls[0]?.init?.body;
  assert.ok(body instanceof Uint8Array && body.byteLength <= 4_096);
});

test("会話を表示中の端末だけ止め、知らせが途切れたら再び送る", async () => {
  const { service, calls, register, urls } = setup();
  const viewing = register("viewing");
  register("away");
  service.push.setViewing(viewing, "s1", true);
  service.notifySession(RUN);
  await settle();
  assert.deepEqual(urls(), [FCM("away")]);

  calls.length = 0;
  service.notifySession({ ...RUN, sessionId: "s2" });
  await settle();
  assert.equal(calls.length, 2, "別の会話は届く");

  calls.length = 0;
  const later = Date.now() + PUSH_VIEWING_EXPIRY_MS + 1;
  const now = mock.method(Date, "now", () => later);
  try {
    service.notifySession(RUN);
    await settle();
  } finally {
    now.mock.restore();
  }
  assert.equal(calls.length, 2, "期限が切れたら表示中とみなさない");
});

test("失効した端末は外し、一時的な失敗では残す", async () => {
  const { service, register } = setup((url) => new Response(null, { status: url.endsWith("gone") ? 410 : 503 }));
  const gone = register("gone");
  const busy = register("busy");
  assert.equal((await service.push.test(gone)).message, PUSH_EXPIRED_MESSAGE);
  assert.equal((await service.push.test(busy)).status, 503);
  assert.deepEqual(
    service.push.status().devices.map(({ id, lastResult }) => [id, lastResult?.status]),
    [[busy, 503]],
  );
  await assert.rejects(service.push.test(gone), (error) => statusOf(error) === 404);
});

test("同じ端末の登録し直しは 1 台のまま直近結果を保ち、上限を超えたら古い端末から外す", async () => {
  const { service } = setup();
  service.push.ensureKey();
  let clock = 1_000;
  const now = mock.method(Date, "now", () => (clock += 1));
  try {
    const first = subscription("first");
    const { id } = service.push.subscribe(first);
    await service.push.test(id);
    assert.equal(service.push.subscribe(first).id, id);
    assert.equal(service.push.status().devices.length, 1);
    assert.equal(service.push.status().devices[0]?.lastResult?.ok, true);
    for (let index = 0; index < PUSH_DEVICES_MAX; index += 1) service.push.subscribe(subscription(`d${index}`));
    const { devices } = service.push.status();
    assert.equal(devices.length, PUSH_DEVICES_MAX);
    assert.equal(
      devices.some((device) => device.id === id),
      false,
    );
  } finally {
    now.mock.restore();
  }
});

test("master key が無いと有効にできず、理由を返す", () => {
  const { service } = setup(undefined, { cipher: null });
  assert.equal(service.push.status().supported, false);
  assert.equal(service.push.status().errorMessage, APP_SECRET_MASTER_KEY_MESSAGE);
  assert.throws(
    () => service.push.ensureKey(),
    (error) => statusOf(error) === 503,
  );
});

test("master key が変わったら送らず、有効にし直すと鍵を作り直す", async () => {
  const { db, service, register } = setup();
  register("a");
  const previousKey = service.push.status().publicKey;
  const otherCipher = testAppCipher(`1:${Buffer.alloc(32, 9).toString("base64")}`);
  const changed = setup(undefined, { db, cipher: otherCipher });
  assert.equal(changed.service.push.status().errorMessage, PUSH_KEY_UNAVAILABLE_MESSAGE);
  changed.service.notifySession(RUN);
  await settle();
  assert.equal(changed.calls.length, 0);

  changed.register("b");
  assert.notEqual(changed.service.push.status().publicKey, previousKey);
  assert.equal(changed.service.push.status().devices.length, 1, "古い鍵の端末は残さない");
  assert.equal(changed.service.push.status().errorMessage, null);
});

test("端末の宛先と鍵は、登録した時点と、再起動後の最初の送信より前に伏せる対象になる", () => {
  const retained: string[] = [];
  const db = AppDb.open({ storeDir: null });
  const service = new NotificationService({
    db,
    cipher: testAppCipher(),
    retainSecret: (value) => retained.push(value),
  });
  const target = subscription("masked");
  service.push.ensureKey();
  service.push.subscribe(target);
  assert.ok(retained.includes(target.endpoint) && retained.includes(target.keys.auth));

  const restored: string[] = [];
  const result = retainStoredSecrets(db, { app: testAppCipher(), secret: null }, (value) => restored.push(value));
  assert.deepEqual(result, { retained: 2, undecryptable: 0 });
  assert.deepEqual(restored, [target.endpoint, target.keys.auth]);
});

test("API は宛先と鍵を返さず、再起動後も同じ端末へ送れる", async () => {
  const previous = process.env[SECRET_MASTER_KEY_ENV];
  process.env[SECRET_MASTER_KEY_ENV] = TEST_MASTER_KEY;
  const dir = await mkdtemp(join(tmpdir(), "u7agent-web-push-"));
  const sent: string[] = [];
  const start = () =>
    createBffApp({
      cwd: "/tmp/project",
      sessionStoreDir: dir,
      pi: asPiBff(createStubPi()),
      notificationFetch: async (input) => {
        sent.push(String(input));
        return new Response(null, { status: 201 });
      },
    });
  try {
    const target = subscription("restart");
    const first = await start();
    const { publicKey } = await jsonBody(first.app.request("/api/notifications/push/key", { method: "POST" }));
    const path = "/api/notifications/push/subscription";
    const rejected = await first.app.request(
      path,
      jsonPut({ ...target, endpoint: "https://evil.example/secret-path" }),
    );
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.text()).includes("secret-path"), false);
    const { id } = await jsonBody(first.app.request(path, jsonPut(target)));
    await first.close();

    const second = await start();
    try {
      const text = await (await second.app.request("/api/notifications")).text();
      assert.equal(text.includes("fcm.googleapis.com"), false);
      assert.equal(text.includes(target.keys.auth), false);
      assert.deepEqual(JSON.parse(text).push, {
        supported: true,
        errorMessage: null,
        publicKey,
        devices: [{ id }],
      });
      const viewing = { id, sessionId: "s1", viewing: true };
      assert.equal((await second.app.request("/api/notifications/push/viewing", jsonPost(viewing))).status, 200);
      const tested = await jsonBody(second.app.request("/api/notifications/push/test", jsonPost({ id })));
      assert.equal(tested.ok, true);
      assert.deepEqual(sent, [target.endpoint]);

      await second.app.request(path, { ...jsonPost({ id }), method: "DELETE" });
      assert.deepEqual((await jsonBody(second.app.request("/api/notifications"))).push.devices, []);
    } finally {
      await second.close();
    }
  } finally {
    if (previous === undefined) delete process.env[SECRET_MASTER_KEY_ENV];
    else process.env[SECRET_MASTER_KEY_ENV] = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

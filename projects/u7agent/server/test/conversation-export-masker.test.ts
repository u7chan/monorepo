// エクスポート用マスカー。SDK (pi) が無くても、環境変数・稼働中のマスカー・暗号化ストアの値をすべて集め、
// 復号できない秘密が 1 つでもあれば未マスクの出力を防ぐために 503 で断る。

import assert from "node:assert/strict";
import test from "node:test";
import { buildExportSecretMasker, EXPORT_SECRETS_UNAVAILABLE_ERROR } from "../src/conversations/export-masker";
import { createAppSecretCipher, createSecretCipher, parseMasterKeys } from "../src/secret-crypto";
import { retainStoredSecrets, type StoredSecretReader } from "../src/stored-secrets";

const ring = parseMasterKeys(`1:${Buffer.alloc(32, 7).toString("base64")}`);
const appCipher = createAppSecretCipher(ring);
const secretCipher = createSecretCipher(ring);

const PROVIDER_KEY = "provider-key-0123456789";
const WEBHOOK = "https://hooks.example.test/webhook-0123456789";
const CLOUDFLARE = "cloudflare-token-0123456789";
const ENV_SECRET = "env-secret-0123456789";
const SERVICE_SECRET = "service-secret-0123456789";
const SHORT_SECRET = "short";

function emptyReader(overrides: Partial<StoredSecretReader> = {}): StoredSecretReader {
  return {
    listProviderCredentials: () => [],
    listCustomProviders: () => [],
    readContentSettings: () => undefined,
    listWebSearchProviderKeys: () => [],
    readVoiceInputSettings: () => undefined,
    readGithubSettings: () => ({ pin: null, app: null, publishEnabled: false }),
    getNotificationSettings: () => undefined,
    getPushKey: () => undefined,
    listPushSubscriptions: () => [],
    readCloudflareSettings: () => undefined,
    listAllSecretValueRows: () => [],
    ...overrides,
  };
}

function populatedReader(): StoredSecretReader {
  const credential = appCipher.encrypt("provider_credentials", "openai", PROVIDER_KEY);
  const webhook = appCipher.encrypt("notification_settings", "webhookUrl", WEBHOOK);
  const cloudflare = secretCipher.encrypt("secret", "cloudflare-api-token", CLOUDFLARE);
  const service = secretCipher.encrypt("secret", "API_TOKEN", SERVICE_SECRET);
  const short = secretCipher.encrypt("secret", "SHORT", SHORT_SECRET);
  return emptyReader({
    listProviderCredentials: () => [{ provider: "openai", updatedAt: 1, ...credential }],
    getNotificationSettings: () => ({
      enabled: true,
      askUser: true,
      baseUrl: null,
      lastResult: null,
      webhook,
    }),
    readCloudflareSettings: () => ({ accountId: "a".repeat(32), updatedAt: 1, ...cloudflare }),
    listAllSecretValueRows: () => [
      {
        secretId: "1",
        cwd: "proj-a",
        name: "API_TOKEN",
        kind: "secret",
        plaintext: null,
        sortOrder: 1,
        createdAt: 1,
        updatedAt: 1,
        ...service,
      },
      {
        secretId: "2",
        cwd: "proj-b",
        name: "SHORT",
        kind: "secret",
        plaintext: null,
        sortOrder: 1,
        createdAt: 1,
        updatedAt: 1,
        ...short,
      },
    ],
  });
}

test("pi が無くても、環境変数・稼働中のマスカー・暗号化ストアの値を集めて伏せる", () => {
  const masker = buildExportSecretMasker({
    env: { MY_SERVICE_TOKEN: ENV_SECRET, UNRELATED: "not-a-secret-value", PI_SECRET_ENV_VARS: "CUSTOM", CUSTOM: "abc" },
    runtimeSecrets: ["runtime-secret-0123456789"],
    reader: populatedReader(),
    ciphers: { app: appCipher, secret: secretCipher },
  });
  const text = [ENV_SECRET, "runtime-secret-0123456789", PROVIDER_KEY, WEBHOOK, CLOUDFLARE, SERVICE_SECRET, "abc"].join(
    " ",
  );
  assert.equal(masker.mask(text), Array(7).fill("[REDACTED]").join(" "));
  assert.equal(masker.mask("not-a-secret-value"), "not-a-secret-value");
});

test("Web 通知の署名鍵と端末の宛先も伏せる", () => {
  const endpoint = "https://fcm.googleapis.com/fcm/send/device-0123456789";
  const subscription = { endpoint, keys: { p256dh: "public-0123456789", auth: "auth-secret-0123456789" } };
  const masker = buildExportSecretMasker({
    env: {},
    runtimeSecrets: [],
    reader: emptyReader({
      getPushKey: () => ({ publicKey: "public", ...appCipher.encrypt("push_keys", "vapid", "vapid-private-0123") }),
      listPushSubscriptions: () => [
        {
          id: "device",
          updatedAt: 1,
          lastResult: null,
          ...appCipher.encrypt("push_subscriptions", "subscription:device", JSON.stringify(subscription)),
        },
      ],
    }),
    ciphers: { app: appCipher, secret: secretCipher },
  });
  assert.equal(
    masker.mask(`vapid-private-0123 ${endpoint} auth-secret-0123456789`),
    "[REDACTED] [REDACTED] [REDACTED]",
  );
});

test("8 文字未満の保存値は登録しない (通常の語を巻き込まないため)", () => {
  const masker = buildExportSecretMasker({
    env: {},
    runtimeSecrets: [],
    reader: populatedReader(),
    ciphers: { app: appCipher, secret: secretCipher },
  });
  assert.equal(masker.mask(`a ${SHORT_SECRET} b`), `a ${SHORT_SECRET} b`);
});

test("master key が無いのに暗号文があれば 503 で断る", () => {
  assert.throws(
    () =>
      buildExportSecretMasker({
        env: {},
        runtimeSecrets: [],
        reader: populatedReader(),
        ciphers: { app: null, secret: null },
      }),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 503);
      assert.equal((error as Error).message, EXPORT_SECRETS_UNAVAILABLE_ERROR);
      return true;
    },
  );
});

test("別の鍵で暗号化された行 (復号不能) が 1 件でもあれば 503 で断る", () => {
  const other = createSecretCipher(parseMasterKeys(`1:${Buffer.alloc(32, 9).toString("base64")}`));
  const foreign = other.encrypt("secret", "API_TOKEN", "foreign-secret-0123456789");
  const reader = emptyReader({
    listAllSecretValueRows: () => [
      {
        secretId: "1",
        cwd: "p",
        name: "API_TOKEN",
        kind: "secret",
        plaintext: null,
        sortOrder: 1,
        createdAt: 1,
        updatedAt: 1,
        ...foreign,
      },
    ],
  });
  assert.throws(
    () =>
      buildExportSecretMasker({
        env: {},
        runtimeSecrets: [],
        reader,
        ciphers: { app: appCipher, secret: secretCipher },
      }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 503,
  );
});

test("暗号文が 1 件も無ければ master key が無くても作れる (秘密なしの環境)", () => {
  const masker = buildExportSecretMasker({
    env: {},
    runtimeSecrets: [],
    reader: emptyReader(),
    ciphers: { app: null, secret: null },
  });
  assert.equal(masker.mask("plain"), "plain");
});

test("起動時の登録は、使われる前の環境変数シークレットと Cloudflare のトークンも稼働中のマスカーへ渡す", () => {
  const retained: string[] = [];
  const result = retainStoredSecrets(populatedReader(), { app: appCipher, secret: secretCipher }, (value) =>
    retained.push(value),
  );
  assert.deepEqual(result, { retained: 2, undecryptable: 0 });
  assert.deepEqual(retained.toSorted(), [CLOUDFLARE, SERVICE_SECRET].toSorted());
  assert.equal(retained.includes(PROVIDER_KEY), false, "各サービスが起動時に登録済みの値は、登録し直さない");
  assert.equal(retained.includes(SHORT_SECRET), false, "8 文字未満は本文を軒並み伏せるため登録しない");
});

test("起動時の登録は、復号できない値を登録せず件数で知らせる", () => {
  const retained: string[] = [];
  const result = retainStoredSecrets(populatedReader(), { app: null, secret: null }, (value) => retained.push(value));
  assert.deepEqual(retained, []);
  assert.equal(result.retained, 0);
  assert.equal(result.undecryptable, 5);
});

// Discord 通知 (server/src/notifications.ts) の宛先検証 / マスク / 失敗 / 直近結果の順序と、
// HTTP 契約 (write-only / テスト送信 / 再起動後の復元) を検証する。

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBffApp } from "../src/app";
import { AppDb } from "../src/app-db";
import {
  BASE_URL_ERROR,
  deepLink,
  maskWebhook,
  normalizeBaseUrl,
  normalizeWebhookUrl,
  NotificationService,
  WEBHOOK_URL_ERROR,
} from "../src/notifications";
import { createSecretMasker } from "../src/redact";
import { SECRET_KEY_BYTES, SECRET_MASTER_KEY_ENV } from "../src/secret-crypto";
import type { NotificationResult } from "../src/schema";
import { testAppCipher } from "./app-secret-fixture";
import { jsonBody, jsonPut } from "./http-helpers";
import { asPiBff, createStubPi } from "./stub-pi";
import { APP_SECRET_DECRYPT_FAILED_MESSAGE, APP_SECRET_MASTER_KEY_MESSAGE } from "../src/app-secrets";

const WEBHOOK = "https://discord.com/api/webhooks/1234567890/abcdefghijklmnopqrstuvwxyz";
const TEST_KEY = Buffer.alloc(SECRET_KEY_BYTES, 5).toString("base64");

/** IPC をまたぐ API テスト用に master key を立て、終わったら元へ戻す */
async function withMasterKey<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env[SECRET_MASTER_KEY_ENV];
  process.env[SECRET_MASTER_KEY_ENV] = `1:${TEST_KEY}`;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[SECRET_MASTER_KEY_ENV];
    else process.env[SECRET_MASTER_KEY_ENV] = previous;
  }
}
const OTHER_WEBHOOK = "https://discord.com/api/webhooks/999/zyxwvutsrqponmlkjihgfedcba";

const statusOf = (error: unknown): number | undefined => (error as { statusCode?: number }).statusCode;

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function withStoreDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "u7agent-notifications-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

/** 送信を差し替える。呼び出しは記録し、応答は handler が決める */
function fakeFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const impl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  };
  return { impl, calls };
}

function createService(
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    masker?: ReturnType<typeof createSecretMasker>;
    runtimeAvailable?: boolean;
  } = {},
) {
  const db = AppDb.open({ storeDir: null });
  const retained: string[] = [];
  const service = new NotificationService({
    db,
    masker: options.masker,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    cipher: testAppCipher(),
    runtimeAvailable: options.runtimeAvailable ?? true,
    retainSecret: (value) => retained.push(value),
  });
  return { db, service, retained };
}

const payloadOf = (call: FetchCall | undefined): any => JSON.parse(String(call?.init?.body));

test("accepts only the canonical discord.com webhook URL", () => {
  assert.equal(normalizeWebhookUrl(WEBHOOK), WEBHOOK);
  // 大文字ホストは正規化した値で保存する
  assert.equal(
    normalizeWebhookUrl("https://DISCORD.COM/api/webhooks/1/token"),
    "https://discord.com/api/webhooks/1/token",
  );
  for (const bad of [
    "http://discord.com/api/webhooks/1/token",
    "https://discordapp.com/api/webhooks/1/token",
    "https://cdn.discord.com/api/webhooks/1/token",
    "https://discord.com.evil.example/api/webhooks/1/token",
    "https://user:pass@discord.com/api/webhooks/1/token",
    "https://discord.com:8443/api/webhooks/1/token",
    "https://discord.com/api/webhooks/1/token?wait=true",
    "https://discord.com/api/webhooks/1/token#fragment",
    "https://discord.com/api/webhooks/1",
    "https://discord.com/api/webhooks/1/token/",
    "https://discord.com/api/webhooks//token",
    "https://discord.com/api/hooks/1/token",
    "https://discord.com/api/webhooks/a%20b/token",
    "not a url",
    "",
  ]) {
    assert.throws(
      () => normalizeWebhookUrl(bad),
      (error) => statusOf(error) === 400,
      bad,
    );
  }
});

test("webhook validation errors never echo the URL", () => {
  const url = "https://evil.example/api/webhooks/1/secret-token";
  try {
    normalizeWebhookUrl(url);
    assert.fail("must throw");
  } catch (error) {
    assert.equal((error as Error).message, WEBHOOK_URL_ERROR);
    assert.equal((error as Error).message.includes(url), false);
    assert.equal((error as Error).message.includes("secret-token"), false);
  }
});

test("the base URL accepts an http(s) origin only", () => {
  assert.equal(normalizeBaseUrl("http://127.0.0.1:5173"), "http://127.0.0.1:5173");
  assert.equal(normalizeBaseUrl("  https://u7.example.com  "), "https://u7.example.com");
  // 空は「リンクを載せない」を表す
  assert.equal(normalizeBaseUrl(""), undefined);
  assert.equal(normalizeBaseUrl("   "), undefined);
  for (const bad of [
    "ftp://u7.example.com",
    "https://u7.example.com/path",
    "https://u7.example.com/?q=1",
    "https://u7.example.com/#frag",
    "https://user@u7.example.com",
    "https://u7.example.com\n.example",
    "u7.example.com",
  ]) {
    assert.throws(
      () => normalizeBaseUrl(bad),
      (error) => statusOf(error) === 400,
      bad,
    );
  }
  try {
    normalizeBaseUrl("ftp://u7.example.com");
    assert.fail("must throw");
  } catch (error) {
    assert.equal((error as Error).message, BASE_URL_ERROR);
  }
});

test("maskWebhook hides the whole URL and any /api/webhooks path", () => {
  assert.equal(maskWebhook(`POST ${WEBHOOK} failed`, [WEBHOOK]), "POST [REDACTED] failed");
  // 既知の URL に無くても、パス部分は潰す (トークンを残さない)
  const unknown = maskWebhook(`POST ${WEBHOOK} failed`);
  assert.equal(unknown.includes("abcdefghijklmnopqrstuvwxyz"), false);
  assert.match(unknown, /\[REDACTED\]/);
  // 末尾の区切り記号は残す (応答やログの括弧を壊さない)
  assert.equal(maskWebhook("see /api/webhooks/1/token)", []), "see [REDACTED])");
  assert.equal(maskWebhook("no url here", [WEBHOOK]), "no url here");
});

test("deepLink builds /s/<id> from the base URL and skips an unset base", () => {
  assert.equal(deepLink("http://127.0.0.1:5173", "a1b2c3d4e5"), "http://127.0.0.1:5173/s/a1b2c3d4e5");
  assert.equal(deepLink("http://127.0.0.1:5173", "a b"), "http://127.0.0.1:5173/s/a%20b");
  // 開くスペースは保存値に依存させない (既定スペースも default として載せる)
  assert.equal(
    deepLink("http://127.0.0.1:5173", "a1b2c3d4e5", "space-1111111111111111"),
    "http://127.0.0.1:5173/s/a1b2c3d4e5?space=space-1111111111111111",
  );
  assert.equal(
    deepLink("http://127.0.0.1:5173", "a1b2c3d4e5", "default"),
    "http://127.0.0.1:5173/s/a1b2c3d4e5?space=default",
  );
  assert.equal(deepLink(undefined, "a1b2c3d4e5"), undefined);
  assert.equal(deepLink("", "a1b2c3d4e5", "default"), undefined);
});

test("a test send posts an embed and stores the shared last result", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl });
  try {
    assert.deepEqual(service.settings(), {
      enabled: false,
      askUser: true,
      provider: "discord",
      configured: false,
      webhookAvailable: false,
      webhookEvaluated: true,
      webhookErrorMessage: null,
      push: { supported: true, errorMessage: null, publicKey: null, devices: [] },
    });
    // 設定の保存では送信しない
    assert.equal(calls.length, 0);

    const saved = service.save({
      webhookUrl: WEBHOOK,
      enabled: true,
      baseUrl: "http://127.0.0.1:5173",
    });
    assert.equal(saved.configured, true);
    assert.equal(saved.webhookAvailable, true, "保存した URL はすぐ使える");
    assert.equal(saved.webhookErrorMessage, null);
    assert.equal(saved.baseUrl, "http://127.0.0.1:5173");
    assert.equal(calls.length, 0);

    const result = await service.test();
    assert.equal(result.ok, true);
    assert.equal(result.status, 204);
    assert.ok(result.latencyMs >= 0);
    assert.equal(typeof result.at, "number");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, WEBHOOK);
    assert.equal(calls[0].init?.method, "POST");
    // リダイレクトは追わない (3xx でもトークンを転送しない)
    assert.equal(calls[0].init?.redirect, "error");
    const payload = payloadOf(calls[0]);
    assert.equal("allowed_mentions" in payload, false);
    assert.match(payload.embeds[0].title, /テスト通知/);
    assert.deepEqual(service.settings().lastResult, result);
  } finally {
    db.close();
  }
});

test("a Discord error keeps only status / code / message", async () => {
  const { impl } = fakeFetch(
    () => new Response(JSON.stringify({ message: "Unknown Webhook", code: 10015 }), { status: 404 }),
  );
  const { db, service } = createService({ fetchImpl: impl });
  try {
    service.save({ webhookUrl: WEBHOOK });
    const result = await service.test();
    assert.deepEqual(result, {
      ok: false,
      status: 404,
      latencyMs: result.latencyMs,
      message: "Unknown Webhook",
      code: 10015,
      at: result.at,
    });
    assert.equal(JSON.stringify(result).includes("/api/webhooks/"), false);
  } finally {
    db.close();
  }
});

test("a 429 keeps the Retry-After seconds (rounded up) and other statuses ignore retry_after", async () => {
  const rateLimited = async (body: unknown, status = 429) => {
    const { impl } = fakeFetch(() => new Response(JSON.stringify(body), { status }));
    const { db, service } = createService({ fetchImpl: impl });
    try {
      service.save({ webhookUrl: WEBHOOK });
      return await service.test();
    } finally {
      db.close();
    }
  };

  // Discord の retry_after は秒 (小数)。表示用に切り上げる
  const limited = await rateLimited({ message: "You are being rate limited.", retry_after: 1.234 });
  assert.equal(limited.status, 429);
  assert.equal(limited.retryAfter, 2);
  // 待機秒数が無い 429 はフィールドごと省略する (画面は固定文言へフォールバックする)
  assert.equal("retryAfter" in (await rateLimited({ message: "You are being rate limited." })), false);
  // 429 以外では本文に retry_after があっても載せない
  assert.equal(
    "retryAfter" in (await rateLimited({ message: "Unknown Webhook", code: 10015, retry_after: 5 }, 404)),
    false,
  );
  // 読めない値 (文字列 / 負 / 非数値) は載せない
  for (const value of ["1.5", -3, Number.NaN, null, {}]) {
    assert.equal(
      "retryAfter" in (await rateLimited({ message: "slow down", retry_after: value })),
      false,
      String(value),
    );
  }
});

test("a response body cannot leak the webhook URL", async () => {
  const { impl } = fakeFetch(() => new Response(JSON.stringify({ message: `rejected ${WEBHOOK}` }), { status: 500 }));
  const { db, service } = createService({ fetchImpl: impl });
  try {
    service.save({ webhookUrl: WEBHOOK });
    const result = await service.test();
    assert.equal(result.message, "rejected [REDACTED]");
  } finally {
    db.close();
  }
});

test("a fetch failure is reported without the URL", async () => {
  const { impl } = fakeFetch(() => {
    throw new TypeError(`fetch failed: ${WEBHOOK}`);
  });
  const { db, service } = createService({ fetchImpl: impl });
  try {
    service.save({ webhookUrl: WEBHOOK });
    const result = await service.test();
    assert.equal(result.ok, false);
    assert.equal(result.status, undefined);
    assert.equal(result.message, "Discord へ接続できません");
  } finally {
    db.close();
  }
});

test("a send that never resolves times out", async () => {
  const { impl } = fakeFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
  );
  const { db, service } = createService({ fetchImpl: impl, timeoutMs: 10 });
  try {
    service.save({ webhookUrl: WEBHOOK });
    const result = await service.test();
    assert.equal(result.ok, false);
    assert.match(result.message ?? "", /タイムアウト/);
  } finally {
    db.close();
  }
});

test("a newer send wins and an older completion does not overwrite it", async () => {
  const pending: Array<(response: Response) => void> = [];
  const { impl } = fakeFetch(() => new Promise<Response>((resolve) => pending.push(resolve)));
  const { db, service } = createService({ fetchImpl: impl });
  try {
    service.save({ webhookUrl: WEBHOOK });
    const older = service.test();
    const newer = service.test();
    assert.equal(pending.length, 2);

    // 新しい方を先に完了させ、そのあと古い方を完了させる
    pending[1](new Response(null, { status: 204 }));
    assert.equal((await newer).status, 204);
    pending[0](new Response(null, { status: 500 }));
    assert.equal((await older).status, 500);
    assert.equal(service.settings().lastResult?.status, 204);
  } finally {
    db.close();
  }
});

test("changing the webhook URL clears the last result and keeps masking the old URL", async () => {
  const { impl } = fakeFetch(() => new Response(JSON.stringify({ message: `boom ${WEBHOOK}` }), { status: 500 }));
  const { db, service } = createService({ fetchImpl: impl });
  try {
    service.save({ webhookUrl: WEBHOOK });
    await service.test();
    assert.ok(service.settings().lastResult);

    const saved = service.save({ webhookUrl: OTHER_WEBHOOK });
    assert.equal(saved.lastResult, undefined);
    assert.equal(saved.webhookAvailable, true);

    // 変更後も旧 URL をマスクできる (直前に保存した値をメモリに持つ)
    const result = await service.test();
    assert.equal(result.message, "boom [REDACTED]");
  } finally {
    db.close();
  }
});

test("a session notification masks first and truncates after", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl, masker: createSecretMasker(["SECRET-TOKEN"]) });
  try {
    service.save({ webhookUrl: WEBHOOK, enabled: true, baseUrl: "http://127.0.0.1:5173" });
    service.notifySession({
      sessionId: "a1b2c3d4e5",
      spaceId: "space-1111111111111111",
      title: "パンくずの折り返しを直す",
      agentName: "実装担当",
      body: `${"a".repeat(190)}SECRET-TOKEN${"b".repeat(50)}`,
      durationMs: 252_000,
      toolCalls: 12,
    });
    await waitFor(() => service.settings().lastResult !== undefined);
    const payload = payloadOf(calls[0]);
    assert.equal(payload.embeds[0].title, "✅ 完了  パンくずの折り返しを直す");
    assert.equal("allowed_mentions" in payload, false);
    const [summary, body, link] = String(payload.embeds[0].description).split("\n");
    assert.equal(summary, "実装担当\u20034分12秒\u2003ツール 12件");
    // マスクしてから切り詰める (切り詰めてからでは秘密値の先頭が残る)
    assert.equal(body.includes("SECRET-TOK"), false);
    assert.match(body, /\[REDACTED\]/);
    assert.ok(body.endsWith("…"), "200 文字を超える本文は切り詰める");
    assert.equal(link, "http://127.0.0.1:5173/s/a1b2c3d4e5?space=space-1111111111111111");
  } finally {
    db.close();
  }
});

test("通知のスペースは通知層で正規化し、不正値でもリンクを落とさず ?space= を外す", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl });
  const input = { sessionId: "a1b2c3d4e5", title: "t", agentName: "a", body: "b", durationMs: 1, toolCalls: 0 };
  const linkOf = (index: number): string =>
    String(payloadOf(calls[index]).embeds[0].description).split("\n").at(-1) ?? "";
  try {
    service.save({ webhookUrl: WEBHOOK, enabled: true, baseUrl: "http://127.0.0.1:5173" });
    // 不正値でも通知そのものは失わない (notifyCompleted の fire-and-forget の外へ例外を出さない)
    service.notifySession({ ...input, spaceId: "../bad" });
    await waitFor(() => calls.length === 1);
    assert.equal(linkOf(0), "http://127.0.0.1:5173/s/a1b2c3d4e5");
    // 未指定は既定スペース (保存値に依存させない)
    service.notifySession(input);
    await waitFor(() => calls.length === 2);
    assert.equal(linkOf(1), "http://127.0.0.1:5173/s/a1b2c3d4e5?space=default");
  } finally {
    db.close();
  }
});

test("質問通知は本文なしなら見出しと件数だけ、本文ありならタイトルと第 1 問を載せる", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl });
  const input = {
    sessionId: "a1b2c3d4e5",
    spaceId: "space-1111111111111111",
    title: "パンくずの折り返しを直す",
    agentName: "実装担当",
    kind: "ask_user" as const,
    questionCount: 2,
  };
  try {
    service.save({ webhookUrl: WEBHOOK, enabled: true, baseUrl: "http://127.0.0.1:5173" });
    // 会話の通知が Off の会話 (タイトルも質問文も載せない)
    service.notifyQuestion(input);
    await waitFor(() => calls.length === 1);
    const meta = payloadOf(calls[0]);
    assert.equal(meta.embeds[0].title, "❓ 質問があります");
    assert.equal("allowed_mentions" in meta, false);
    assert.deepEqual(String(meta.embeds[0].description).split("\n"), [
      "実装担当\u2003質問 2件",
      "http://127.0.0.1:5173/s/a1b2c3d4e5?space=space-1111111111111111",
    ]);
    // 会話の通知が On の会話 (タイトルと第 1 問の本文)
    service.notifyQuestion({ ...input, question: "どちらの方式で進めますか" });
    await waitFor(() => calls.length === 2);
    const withBody = payloadOf(calls[1]);
    assert.equal(withBody.embeds[0].title, "❓ 回答待ち  パンくずの折り返しを直す");
    assert.deepEqual(String(withBody.embeds[0].description).split("\n"), [
      "実装担当\u2003質問 2件",
      "どちらの方式で進めますか",
      "http://127.0.0.1:5173/s/a1b2c3d4e5?space=space-1111111111111111",
    ]);
    // 所属が未指定でもリンクは既定スペースで開ける (保存値に依存させない)
    service.notifyQuestion({ ...input, spaceId: undefined });
    await waitFor(() => calls.length === 3);
    assert.equal(
      String(payloadOf(calls[2]).embeds[0].description).split("\n").at(-1),
      "http://127.0.0.1:5173/s/a1b2c3d4e5?space=default",
    );
    // 直近結果は通常通知とテスト送信で共通の 1 件
    await waitFor(() => service.settings().lastResult?.ok === true);
  } finally {
    db.close();
  }
});

test("承認の通知は種別を見出しで伝え、質問の件数を載せない", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl });
  const input = { sessionId: "a1b2c3d4e5", title: "会話名", agentName: "実装担当", questionCount: 1 };
  const cases = [
    ["network_access", "🔐 外部通信の許可が必要です", "🔐 通信の許可待ち  会話名"],
    ["publish_content", "🔐 公開の承認が必要です", "🔐 公開の承認待ち  会話名"],
    ["github_pull_request", "🔐 GitHub への公開の承認が必要です", "🔐 GitHub への公開の承認待ち  会話名"],
    ["github_comment", "🔐 GitHub への投稿の承認が必要です", "🔐 GitHub への投稿の承認待ち  会話名"],
    ["github_review", "🔐 GitHub へのレビューの承認が必要です", "🔐 GitHub へのレビューの承認待ち  会話名"],
    ["github_issue", "🔐 GitHub の Issue に書き込む承認が必要です", "🔐 GitHub の Issue に書き込む承認待ち  会話名"],
  ] as const;
  try {
    service.save({ webhookUrl: WEBHOOK, enabled: true });
    for (const [kind, withoutTitle, withTitle] of cases) {
      calls.length = 0;
      service.notifyQuestion({ ...input, kind });
      await waitFor(() => calls.length === 1);
      assert.deepEqual(payloadOf(calls[0]).embeds[0], { title: withoutTitle, description: "実装担当" });
      service.notifyQuestion({ ...input, kind, question: "確認文" });
      await waitFor(() => calls.length === 2);
      assert.deepEqual(payloadOf(calls[1]).embeds[0], { title: withTitle, description: "実装担当\n確認文" });
    }
  } finally {
    db.close();
  }
});

test("質問通知も mask してから切り詰める", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl, masker: createSecretMasker(["SECRET-TOKEN"]) });
  try {
    service.save({ webhookUrl: WEBHOOK, enabled: true });
    service.notifyQuestion({
      sessionId: "a1b2c3d4e5",
      title: `題名 ${WEBHOOK}`,
      agentName: "実装担当",
      kind: "ask_user" as const,
      questionCount: 1,
      question: `${WEBHOOK} ${"a".repeat(190)}SECRET-TOKEN${"b".repeat(50)}`,
    });
    await waitFor(() => calls.length === 1);
    const payload = payloadOf(calls[0]);
    assert.equal(payload.embeds[0].title, "❓ 回答待ち  題名 [REDACTED]");
    const [, body] = String(payload.embeds[0].description).split("\n");
    assert.equal(body.includes("SECRET-TOK"), false);
    assert.equal(body.includes("/api/webhooks/"), false);
    assert.match(body, /\[REDACTED\]/);
    assert.ok(body.endsWith("…"), "200 文字を超える本文は切り詰める");
  } finally {
    db.close();
  }
});

test("質問通知は全体 OFF / askUser OFF / Webhook 未設定のどれでも送らない", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl });
  const input = {
    sessionId: "a1",
    title: "t",
    agentName: "a",
    kind: "ask_user" as const,
    questionCount: 1,
    question: "q",
  };
  try {
    service.notifyQuestion(input);
    service.save({ webhookUrl: WEBHOOK, enabled: false });
    service.notifyQuestion(input);
    service.save({ enabled: true, askUser: false });
    service.notifyQuestion(input);
    // 全体 ON に戻しても Webhook が無ければ送らない
    service.save({ askUser: true, webhookUrl: null });
    service.notifyQuestion(input);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(calls.length, 0);
  } finally {
    db.close();
  }
});

test("テスト送信は enabled / askUser が OFF でも Webhook があれば送れる", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl });
  try {
    service.save({ webhookUrl: WEBHOOK, enabled: false, askUser: false });
    const result = await service.test();
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
  } finally {
    db.close();
  }
});

test("a session notification is skipped when disabled or without a webhook", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl });
  try {
    const input = { sessionId: "a1", title: "t", agentName: "a", body: "b", durationMs: 1, toolCalls: 0 };
    service.notifySession(input);
    service.save({ webhookUrl: WEBHOOK, enabled: false });
    service.notifySession(input);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(calls.length, 0);
  } finally {
    db.close();
  }
});

test("the notifications API keeps the webhook URL write-only", async () => {
  await withMasterKey(() =>
    withStoreDir(async (dir) => {
      const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
      // URL の保存・置換は runtime を要求するため、stub の runtime で起動する
      const bff = await createBffApp({
        cwd: "/tmp/project",
        sessionStoreDir: dir,
        pi: asPiBff(createStubPi()),
        notificationFetch: impl,
      });
      try {
        assert.deepEqual(await jsonBody(bff.app.request("/api/notifications")), {
          enabled: false,
          askUser: true,
          provider: "discord",
          configured: false,
          webhookAvailable: false,
          webhookEvaluated: true,
          webhookErrorMessage: null,
          push: { supported: true, errorMessage: null, publicKey: null, devices: [] },
        });

        const rejected = await bff.app.request(
          "/api/notifications",
          jsonPut({ webhookUrl: "https://evil.example/api/webhooks/1/secret-token" }),
        );
        assert.equal(rejected.status, 400);
        const rejectedText = await rejected.text();
        assert.equal(rejectedText.includes("evil.example"), false);
        assert.equal(rejectedText.includes("secret-token"), false);

        const saved = await jsonBody(
          bff.app.request(
            "/api/notifications",
            jsonPut({ webhookUrl: WEBHOOK, enabled: true, baseUrl: "http://127.0.0.1:5173", mention: "here" }),
          ),
        );
        assert.equal(saved.configured, true);
        assert.equal("mention" in saved, false);
        assert.equal(saved.webhookAvailable, true);
        assert.equal("webhookHint" in saved, false);
        assert.equal(JSON.stringify(saved).includes("discord.com/api/webhooks"), false);
        assert.equal(JSON.stringify(saved).includes("abcdefghijklmnopqrstuv"), false);

        const listed = await jsonBody(bff.app.request("/api/notifications"));
        assert.equal(JSON.stringify(listed).includes("discord.com/api/webhooks"), false);
        assert.equal(listed.baseUrl, "http://127.0.0.1:5173");

        const tested = await jsonBody(bff.app.request("/api/notifications/test", { method: "POST" }));
        assert.equal(tested.ok, true);
        assert.equal(tested.status, 204);
        assert.equal(calls.length, 1);
        assert.deepEqual((await jsonBody(bff.app.request("/api/notifications"))).lastResult, tested);

        // URL を解除すると configured が落ち、テスト送信は 400 になる
        const cleared = await jsonBody(bff.app.request("/api/notifications", jsonPut({ webhookUrl: null })));
        assert.deepEqual(cleared, {
          enabled: true,
          askUser: true,
          provider: "discord",
          configured: false,
          webhookAvailable: false,
          webhookEvaluated: true,
          webhookErrorMessage: null,
          baseUrl: "http://127.0.0.1:5173",
          push: { supported: true, errorMessage: null, publicKey: null, devices: [] },
        });
        assert.equal((await bff.app.request("/api/notifications/test", { method: "POST" })).status, 400);
      } finally {
        await bff.close();
      }
    }),
  );
});

test("DB と API をまたいで askUser を保存し、省略した PUT では現在値を維持する", async () => {
  await withMasterKey(() =>
    withStoreDir(async (dir) => {
      const first = await createBffApp({
        cwd: "/tmp/project",
        sessionStoreDir: dir,
        pi: asPiBff(createStubPi()),
      });
      try {
        // 既定は ON
        assert.equal((await jsonBody(first.app.request("/api/notifications"))).askUser, true);
        const saved = await jsonBody(
          first.app.request("/api/notifications", jsonPut({ askUser: false, enabled: true, webhookUrl: WEBHOOK })),
        );
        assert.equal(saved.askUser, false);
        assert.equal((await jsonBody(first.app.request("/api/notifications"))).askUser, false);
        // 旧クライアントと同じく askUser を省略した PUT では保存値を維持する
        const unrelated = await jsonBody(
          first.app.request("/api/notifications", jsonPut({ baseUrl: "http://127.0.0.1:5173" })),
        );
        assert.equal(unrelated.askUser, false);
      } finally {
        await first.close();
      }

      // 再起動後も false のまま
      const second = await createBffApp({
        cwd: "/tmp/project",
        sessionStoreDir: dir,
        pi: asPiBff(createStubPi()),
      });
      try {
        assert.equal((await jsonBody(second.app.request("/api/notifications"))).askUser, false);
      } finally {
        await second.close();
      }
    }),
  );
});

test("notification settings and the last result survive a restart", async () => {
  await withMasterKey(() =>
    withStoreDir(async (dir) => {
      const { impl } = fakeFetch(
        () => new Response(JSON.stringify({ message: "Unknown Webhook", code: 10015 }), { status: 404 }),
      );
      const first = await createBffApp({
        cwd: "/tmp/project",
        sessionStoreDir: dir,
        pi: asPiBff(createStubPi()),
        notificationFetch: impl,
      });
      const tested = await (async () => {
        await first.app.request("/api/notifications", jsonPut({ webhookUrl: WEBHOOK, enabled: true }));
        const result = await jsonBody(first.app.request("/api/notifications/test", { method: "POST" }));
        await first.close();
        return result as NotificationResult;
      })();

      const second = await createBffApp({
        cwd: "/tmp/project",
        sessionStoreDir: dir,
        pi: asPiBff(createStubPi()),
      });
      try {
        const restored = await jsonBody(second.app.request("/api/notifications"));
        assert.equal(restored.enabled, true);
        assert.equal(restored.configured, true);
        // 起動時に復号できた URL は利用可として返す
        assert.equal(restored.webhookEvaluated, true);
        assert.equal(restored.webhookAvailable, true);
        assert.equal(restored.webhookErrorMessage, null);
        assert.equal("mention" in restored, false);
        assert.equal("webhookHint" in restored, false, "末尾 4 文字は返さない");
        assert.deepEqual(restored.lastResult, tested);
      } finally {
        await second.close();
      }
    }),
  );
});

test("復号できない Webhook URL では送信せず、固定文言を直近結果に残す", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const db = AppDb.open({ storeDir: null });
  // 未知の鍵版の暗号文を直接置く (誤鍵・破損と同じ分類)
  db.saveNotificationSettings({
    enabled: true,
    askUser: true,
    webhook: { ciphertext: new Uint8Array([1, 2, 3, 4]), nonce: new Uint8Array(12), keyVersion: 42 },
    baseUrl: null,
    lastResult: null,
  });
  const service = new NotificationService({ db, fetchImpl: impl, cipher: testAppCipher() });
  try {
    const settings = service.settings();
    assert.equal(settings.configured, true);
    assert.equal(settings.webhookAvailable, false);
    assert.equal(settings.webhookEvaluated, true);
    assert.equal(settings.webhookErrorMessage, APP_SECRET_DECRYPT_FAILED_MESSAGE);

    // テスト送信は 503 で止め、URL を送らない
    await assert.rejects(
      () => service.test(),
      (error: unknown) => statusOf(error) === 503,
    );
    assert.equal(calls.length, 0);

    // 通常通知は送らず、固定文言を直近結果に残す
    service.notifySession({ sessionId: "s1", title: "t", agentName: "a", body: "b", durationMs: 1, toolCalls: 0 });
    await waitFor(() => service.settings().lastResult !== undefined);
    const lastResult = service.settings().lastResult;
    assert.equal(lastResult?.ok, false);
    assert.equal(lastResult?.message, APP_SECRET_DECRYPT_FAILED_MESSAGE);
    assert.equal(calls.length, 0);
  } finally {
    db.close();
  }
});

test("master key が無い起動では Webhook URL を保存・利用できず、クリアはできる", () => {
  const db = AppDb.open({ storeDir: null });
  const saved = new NotificationService({ db, cipher: testAppCipher() }).save({ webhookUrl: WEBHOOK });
  assert.equal(saved.webhookAvailable, true);

  const service = new NotificationService({ db, cipher: null });
  const settings = service.settings();
  assert.equal(settings.configured, true);
  assert.equal(settings.webhookAvailable, false);
  assert.equal(settings.webhookEvaluated, true);
  assert.equal(settings.webhookErrorMessage, APP_SECRET_MASTER_KEY_MESSAGE);
  assert.throws(
    () => service.save({ webhookUrl: OTHER_WEBHOOK }),
    (error: unknown) => statusOf(error) === 503,
    "master key 無しで新しい URL は保存しない",
  );

  // クリアは復号が要らない
  const cleared = service.save({ webhookUrl: null });
  assert.equal(cleared.configured, false);
  assert.equal(cleared.webhookAvailable, false);
  db.close();
});

test("拒否された PUT は保存済みの送信先を変えない", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service } = createService({ fetchImpl: impl });
  try {
    service.save({ webhookUrl: WEBHOOK });

    // baseUrl が不正な要求は 400。DB は A のままなので、テスト送信も A へ送る
    assert.throws(
      () => service.save({ webhookUrl: OTHER_WEBHOOK, baseUrl: "https://example.com/invalid-path" }),
      (error: unknown) => statusOf(error) === 400,
    );
    const stored = db.getNotificationSettings()?.webhook;
    assert.ok(stored);
    assert.equal(testAppCipher().decrypt("notification_settings", "webhookUrl", stored), WEBHOOK);

    await service.test();
    assert.equal(calls.at(-1)?.url, WEBHOOK, "保存していない宛先へ送らない");
  } finally {
    db.close();
  }
});

test("runtime が無い起動では Webhook URL を保存・置換できず、送信もしない", async () => {
  const { impl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  const { db, service, retained } = createService({ fetchImpl: impl, runtimeAvailable: false });
  try {
    assert.throws(
      () => service.save({ webhookUrl: WEBHOOK }),
      (error: unknown) => statusOf(error) === 503,
      "復号した値を使う経路が無い構成では新しい URL を保持しない",
    );
    assert.equal(db.getNotificationSettings(), undefined, "DB にも書かない");
    assert.deepEqual(retained, [], "マスカーにも登録しない");
    await assert.rejects(
      () => service.test(),
      (error: unknown) => statusOf(error) === 400,
    );
    assert.equal(calls.length, 0);
  } finally {
    db.close();
  }
});

test("復号・暗号化した Webhook URL は共通のマスカーへ登録する", async () => {
  const { db, service, retained } = createService();
  try {
    service.save({ webhookUrl: WEBHOOK });
    assert.ok(retained.includes(WEBHOOK), "保存した URL を登録する");

    // 再起動相当: 別インスタンスの起動時復号でも登録する
    const restarted: string[] = [];
    new NotificationService({
      db,
      cipher: testAppCipher(),
      retainSecret: (value) => restarted.push(value),
      fetchImpl: async () => new Response(null, { status: 204 }),
    });
    assert.deepEqual(restarted, [WEBHOOK], "起動時に復号した URL を登録する");
  } finally {
    db.close();
  }
});

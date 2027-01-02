// 設定 → GitHub の API（App の登録、Manifest、承認用の PIN）。GitHub へも中継へも接続しない。
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createBffApp } from "../src/app";
import { APP_DB_FILENAME } from "../src/app-db";
import { createPinVerifier, hashPin } from "../src/approval-pin";
import { githubAppFingerprint } from "../src/github-app-key";
import type { GithubSettingsResponse } from "../src/schema";
import { createSecretMasker } from "../src/redact";
import { createAppSecretCipher, parseMasterKeys, SECRET_MASTER_KEY_ENV } from "../src/secret-crypto";
import { decryptStoredSecrets } from "../src/stored-secrets";
import { TEST_MASTER_KEY } from "./app-secret-fixture";
import { asPiBff, createStubPi } from "./stub-pi";

process.env[SECRET_MASTER_KEY_ENV] = TEST_MASTER_KEY;

const PIN = "246810";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString().trim();
const PEM_LINE = PEM.split("\n")[3]!;

/** 中継の代役。受け取った App と、要求の一覧だけを持つ */
function fakeRelay() {
  const relay = {
    app: null as { appId: string; privateKey: string } | null,
    problem: null as string | null,
    down: false,
    fetch: (async (url, init) => {
      if (relay.down) throw new Error("connection refused");
      const { pathname } = new URL(String(url));
      const method = init?.method ?? "GET";
      if (pathname === "/v1/app" && method === "PUT") relay.app = JSON.parse(String(init!.body));
      if (pathname === "/v1/app" && method === "DELETE") {
        relay.app = null;
        return new Response(null, { status: 204 });
      }
      if (pathname === "/v1/app") {
        const { app } = relay;
        return Response.json({ fingerprint: app && githubAppFingerprint(app.appId, app.privateKey) });
      }
      assert.equal(pathname, "/v1/app/check");
      const repositories = relay.problem ? [] : [{ id: 1, owner: "owner", repo: "repo", defaultBranch: "main" }];
      return Response.json({ slug: "my-app", repositories, problem: relay.problem, issues: false });
    }) as typeof fetch,
  };
  return relay;
}

async function openSettings(t: TestContext, options: { relay?: boolean; dir?: string } = {}) {
  const dir = options.dir ?? (await mkdtemp(join(tmpdir(), "u7agent-github-settings-")));
  if (!options.dir) t.after(() => rm(dir, { recursive: true, force: true }));
  if (options.relay !== false) {
    process.env.PI_GITHUB_RELAY_URL = "http://relay.test";
    process.env.PI_GITHUB_RELAY_TOKEN = "relay-token-0123456789";
  }
  const relay = fakeRelay();
  const conversions: string[] = [];
  let conversion = () => Response.json({ id: 99, slug: "my-app", pem: `${PEM}\n`, client_secret: "unused-secret" });
  const pi = createStubPi();
  const bff = await createBffApp({
    cwd: "/tmp/project",
    sessionStoreDir: dir,
    pi: asPiBff(pi),
    workspace: null,
    imageCatalogFetch: async () => Response.json({ data: [] }),
    speechCatalogFetch: async () => Response.json({ data: [] }),
    githubRelayFetch: relay.fetch,
    githubFetch: async (url) => {
      conversions.push(String(url));
      return conversion();
    },
  });
  delete process.env.PI_GITHUB_RELAY_URL;
  delete process.env.PI_GITHUB_RELAY_TOKEN;
  t.after(() => bff.close());

  const call = async (method: string, path: string, body?: unknown, headers = { Origin: "http://localhost" }) => {
    const response = await bff.app.request(`/api/settings/github${path}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    assert.ok(!text.includes(PEM_LINE) && !text.includes("unused-secret"), "秘密鍵を応答に載せない");
    return { status: response.status, body: JSON.parse(text) as Record<string, unknown> };
  };
  return {
    dir,
    pi,
    appDb: bff.appDb,
    relay,
    conversions,
    call,
    settings: async () => (await call("GET", "")).body as unknown as GithubSettingsResponse,
    setConversion: (next: () => Response) => {
      conversion = next;
    },
  };
}

type Settings = Awaited<ReturnType<typeof openSettings>>;
const app = { appId: "12345", privateKey: PEM };

async function withApp(t: TestContext): Promise<Settings> {
  const f = await openSettings(t);
  await f.call("PUT", "/pin", { newPin: PIN });
  assert.equal((await f.call("PUT", "/app", { ...app, pin: PIN })).status, 200);
  return f;
}

test("creates an App through GitHub and registers it without anyone copying the key", async (t) => {
  const f = await openSettings(t);
  assert.deepEqual(await f.settings(), {
    relayConfigured: true,
    registrable: true,
    pinSet: false,
    app: null,
    keyAvailable: false,
    keyErrorMessage: null,
    publishEnabled: false,
  });
  await f.call("PUT", "/pin", { newPin: PIN });

  const started = (await f.call("POST", "/manifest", { pin: PIN })).body as { action: string; manifest: string };
  const action = new URL(started.action);
  assert.equal(`${action.origin}${action.pathname}`, "https://github.com/settings/apps/new");
  const manifest = JSON.parse(started.manifest) as Record<string, unknown>;
  assert.equal(manifest.redirect_url, "http://localhost/settings/github");
  assert.equal(manifest.public, false);
  assert.deepEqual(manifest.default_permissions, {
    contents: "write",
    pull_requests: "write",
    issues: "write",
    metadata: "read",
  });
  assert.equal("hook_attributes" in manifest, false);

  const state = action.searchParams.get("state")!;
  assert.equal((await f.call("POST", "/manifest/complete", { code: "abc", state: "forged" })).status, 409);
  assert.deepEqual(f.conversions, []);
  const done = await f.call("POST", "/manifest/complete", { code: "abc", state });
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.app, { appId: "99", slug: "my-app" });
  assert.equal(done.body.keyAvailable, true);
  assert.deepEqual(f.conversions, ["https://api.github.com/app-manifests/abc/conversions"]);
  assert.deepEqual(f.relay.app, { appId: "99", privateKey: PEM });
  assert.equal((await f.call("POST", "/manifest/complete", { code: "abc", state })).status, 409);
});

test("changing the PIN or the registration cancels an App creation in progress", async (t) => {
  const f = await withApp(t);
  const changes: [string, string, unknown][] = [
    ["PUT", "/pin", { currentPin: PIN, newPin: PIN }],
    ["PUT", "/app", { ...app, pin: PIN }],
    ["POST", "/app/delete", { pin: PIN }],
  ];
  for (const [method, path, body] of changes) {
    const { action } = (await f.call("POST", "/manifest", { pin: PIN })).body as { action: string };
    assert.equal((await f.call(method, path, body)).status, 200);
    const state = new URL(action).searchParams.get("state");
    assert.equal((await f.call("POST", "/manifest/complete", { code: "abc", state })).status, 409, path);
  }
  assert.deepEqual(f.conversions, []);
});

test("masks the key in output however its lines are broken", async (t) => {
  const f = await withApp(t);
  const reopened = await openSettings(t, { dir: f.dir });
  const cipher = createAppSecretCipher(parseMasterKeys(TEST_MASTER_KEY));
  const exported = decryptStoredSecrets(f.appDb, { app: cipher, secret: null }).values;
  for (const secrets of [f.pi.retainedSecrets, reopened.pi.retainedSecrets, exported]) {
    const masker = createSecretMasker(secrets);
    for (const newline of ["\n", "\r\n", "\\n"]) {
      const output = masker.mask(`before ${PEM.replaceAll("\n", newline)} after`);
      assert.equal(output, "before [REDACTED] after");
    }
  }
});

test("explains what to do when GitHub created the App but its key was lost", async (t) => {
  const f = await openSettings(t);
  await f.call("PUT", "/pin", { newPin: PIN });
  f.setConversion(() => Response.json({ message: PEM }, { status: 404 }));
  const { action } = (await f.call("POST", "/manifest", { pin: PIN })).body as { action: string };
  const state = new URL(action).searchParams.get("state");
  const lost = await f.call("POST", "/manifest/complete", { code: "abc", state });
  assert.equal(lost.status, 502);
  assert.match(String(lost.body.error), /手入力で登録/);
  assert.equal((await f.settings()).app, null);
});

test("every change needs the PIN, and only the first PIN can be set freely", async (t) => {
  const f = await openSettings(t);
  assert.equal((await f.call("PUT", "/app", { ...app, pin: PIN })).body.code, "pin_unset");
  for (const newPin of ["12345", "1234567", "12345a", "１２３４５６"]) {
    assert.equal((await f.call("PUT", "/pin", { newPin })).status, 400, newPin);
  }
  assert.equal((await f.call("PUT", "/pin", { newPin: PIN })).status, 200);

  const wrong = { pin: "135791" };
  assert.equal((await f.call("PUT", "/pin", { newPin: "975310" })).body.code, "pin_invalid");
  assert.equal((await f.call("PUT", "/app", { ...app, ...wrong })).status, 403);
  assert.equal((await f.call("POST", "/manifest", wrong)).status, 403);
  assert.equal((await f.settings()).app, null);

  assert.equal((await f.call("PUT", "/app", { ...app, pin: PIN })).status, 200);
  assert.equal((await f.call("POST", "/app/delete", wrong)).status, 403);
  assert.equal((await f.call("PUT", "/pin", { currentPin: PIN, newPin: "975310" })).status, 200);
  assert.equal((await f.call("POST", "/app/delete", { pin: "975310" })).status, 200);
  const after = await f.settings();
  assert.equal(after.app, null);
  assert.equal(after.pinSet, true);
  assert.equal(f.relay.app, null, "中継からも消す");
});

test("repeated wrong PINs are locked out for longer each time", async () => {
  const stored = await hashPin(PIN);
  let now = 0;
  const verify = createPinVerifier({ read: () => stored, now: () => now });
  const code = async (pin: string) =>
    verify(pin).then(
      () => "ok",
      (error: { code: string }) => error.code,
    );
  for (let attempt = 0; attempt < 5; attempt += 1) assert.equal(await code("wrong"), "pin_invalid");
  assert.equal(await code(PIN), "pin_locked");
  now += 60_000;
  assert.equal(await code("wrong"), "pin_invalid");
  now += 60_000;
  assert.equal(await code(PIN), "pin_locked");
  now += 60_000;
  assert.equal(await code(PIN), "ok");
  assert.equal(await code("wrong"), "pin_invalid");
  assert.equal(await code(PIN), "ok");
});

test("refuses requests that do not come from the app's own pages", async (t) => {
  const f = await openSettings(t);
  for (const headers of [{}, { Origin: "https://evil.example" }] as { Origin: string }[]) {
    assert.equal((await f.call("PUT", "/pin", { newPin: PIN }, headers)).status, 403);
    assert.equal((await f.call("POST", "/check", undefined, headers)).status, 403);
  }
  assert.equal((await f.settings()).pinSet, false);
});

test("accepts a pasted key and rejects a broken one without echoing it", async (t) => {
  const f = await openSettings(t);
  await f.call("PUT", "/pin", { newPin: PIN });
  const broken = await f.call("PUT", "/app", { pin: PIN, appId: "1", privateKey: "broken-value" });
  assert.equal(broken.status, 400);
  assert.doesNotMatch(JSON.stringify(broken.body), /broken-value/);
  for (const pasted of [PEM.replaceAll("\n", "\\n"), PEM.replaceAll("\n", "\r\n"), `\n${PEM}\n`]) {
    assert.equal((await f.call("PUT", "/app", { pin: PIN, appId: "1", privateKey: pasted })).status, 200);
    assert.deepEqual(f.relay.app, { appId: "1", privateKey: PEM });
  }
});

test("keeps the registration encrypted across restarts and hands it to the relay again", async (t) => {
  const f = await withApp(t);
  const file = await readFile(join(f.dir, APP_DB_FILENAME), "latin1");
  assert.ok(!file.includes(PEM_LINE) && !file.includes(PIN));

  const reopened = await openSettings(t, { dir: f.dir });
  assert.equal((await reopened.settings()).keyAvailable, true);
  assert.equal((await reopened.call("POST", "/check")).status, 200);
  assert.deepEqual(reopened.relay.app, app);
  assert.equal((await reopened.call("POST", "/app/delete", { pin: "135791" })).status, 403);
});

test("the check names the App, its repositories, and what is still missing", async (t) => {
  const f = await withApp(t);
  assert.equal((await f.settings()).app?.slug, null);
  assert.deepEqual((await f.call("POST", "/check")).body, {
    slug: "my-app",
    repositories: ["owner/repo"],
    problem: null,
    issues: false,
  });
  assert.equal((await f.settings()).app?.slug, "my-app");
  f.relay.problem = "GitHub App がインストールされていません";
  assert.deepEqual((await f.call("POST", "/check")).body.problem, f.relay.problem);
  f.relay.down = true;
  assert.equal((await f.call("POST", "/check")).status, 502);
});

test("says why registration is impossible without a master key or a relay", async (t) => {
  const f = await openSettings(t, { relay: false });
  assert.equal((await f.settings()).relayConfigured, false);
  assert.equal((await f.call("POST", "/check")).status, 409);

  delete process.env[SECRET_MASTER_KEY_ENV];
  t.after(() => {
    process.env[SECRET_MASTER_KEY_ENV] = TEST_MASTER_KEY;
  });
  const keyless = await openSettings(t);
  assert.equal((await keyless.settings()).registrable, false);
  await keyless.call("PUT", "/pin", { newPin: PIN });
  for (const [method, path] of [
    ["PUT", "/app"],
    ["POST", "/manifest"],
  ] as const) {
    const refused = await keyless.call(method, path, { ...app, pin: PIN });
    assert.equal(refused.status, 503);
    assert.match(String(refused.body.error), /master key/);
  }
});

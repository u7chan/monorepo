// /api/usage の契約（認証必須、sources の並び、state、trends、source ごとの独立失敗）を固定する。
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { createAuthService } from "../src/server/auth";
import {
  openDatabase,
  saveClaudeResetCredits,
  saveProviderError,
  saveProviderSnapshot,
  type DatabaseHandle,
} from "../src/server/db";
import { codexSourceId } from "../src/server/codex/source";
import { buildHealthReport } from "../src/server/health";
import { parseGeminiUsage } from "../src/server/providers/gemini";
import { openCodeSourceId } from "../src/server/opencode/accounts";
import { parseCodexUsage } from "../src/server/providers/codex";
import { createUsageReader, type UsagePayload, type UsageSourceAccount } from "../src/server/usage";
import {
  BASE_TIME,
  stubClaudeApi,
  stubClaudeStart,
  stubCodexApi,
  stubGeminiApi,
  type StubGeminiApi,
  stubOpenCodeApi,
  usageSnapshot,
  stubProbeApi,
  stubFetchIntervals,
} from "./support";

const PIN = "123456";
const ORIGIN = "http://localhost";
const INTERVAL = 300_000;
const MINUTE = 60 * 1000;
const dirs: string[] = [];
const MAIN_ID = "11111111-1111-4111-8111-111111111111";
const SUB_ID = "22222222-2222-4222-8222-222222222222";
const ACCOUNTS: readonly UsageSourceAccount[] = [
  { id: MAIN_ID, name: "メイン", icon: "🦊" },
  { id: SUB_ID, name: "サブ", icon: "🐼" },
];

type Harness = {
  app: ReturnType<typeof createApp>;
  db: DatabaseHandle;
  dataDir: string;
  advance: (ms: number) => void;
};

function harness(
  accounts: readonly UsageSourceAccount[] = [],
  options: { codexSourceId?: () => string; gemini?: StubGeminiApi } = {},
): Harness {
  let clock = BASE_TIME;
  const dataDir = mkdtempSync(join(tmpdir(), "usage-portal-usage-api-"));
  const auth = createAuthService({ dataDir, now: () => clock });
  const db = openDatabase(join(dataDir, "usage.sqlite"));

  dirs.push(dataDir);
  auth.ensureSessionKey();

  const app = createApp({
    auth,
    usage: createUsageReader({
      db,
      intervalFor: () => INTERVAL,
      nextFetchAt: () => BASE_TIME + INTERVAL,
      now: () => clock,
      accounts: () => accounts,
      codexSourceId: options.codexSourceId,
    }),
    codex: stubCodexApi(),
    claude: stubClaudeApi(),
    claudeStart: stubClaudeStart(),
    gemini: options.gemini ?? stubGeminiApi(),
    probe: stubProbeApi(),
    fetchIntervals: stubFetchIntervals(),
    opencode: stubOpenCodeApi(),
    health: () => buildHealthReport("ok", auth.status()),
    now: () => clock,
    clientKey: () => "test-client",
  });

  return {
    app,
    db,
    dataDir,
    advance(ms: number) {
      clock += ms;
    },
  };
}

async function sessionCookie(app: Harness["app"]): Promise<string> {
  const response = await app.request(
    new Request("http://localhost/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ pin: PIN }),
    }),
  );

  expect(response.status).toBe(201);

  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function readUsage(harness: Harness, cookie: string): Promise<UsagePayload> {
  const response = await harness.app.request("/api/usage", { headers: { cookie } });

  expect(response.status).toBe(200);

  return (await response.json()) as UsagePayload;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("GET /api/usage", () => {
  test("未認証は 401 でデータを返さない", async () => {
    const { app } = harness();
    const response = await app.request("/api/usage");

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  test("アカウント 0 件でも Codex・Claude・Gemini を返し、未取得は loading", async () => {
    const h = harness();
    const payload = await readUsage(h, await sessionCookie(h.app));

    expect(payload.sources.map((source) => [source.id, source.provider, source.name, source.state])).toEqual([
      ["codex", "codex", "Codex", "loading"],
      ["claude", "claude", "Claude", "loading"],
      ["gemini", "gemini", "Gemini", "loading"],
    ]);
    expect(payload.sources[0]?.account).toBeNull();
    expect(payload.sources[0]?.fetchIntervalMs).toBe(INTERVAL);
    expect(payload.sources[0]?.nextFetchAt).toBe(BASE_TIME + INTERVAL);
    // Claude は周期取得をしないので、次回予定を持たない（カードのバーも出ない）。
    expect(payload.sources[1]?.nextFetchAt).toBeNull();
    expect(payload.sources[1]?.fetchIntervalMs).toBe(900_000);
    expect(payload.sources[2]?.nextFetchAt).toBeNull();
    expect(payload.sources[2]?.fetchIntervalMs).toBe(900_000);
    expect(payload.generatedAt).toBe(BASE_TIME);
  });

  test("Codex → Claude → Gemini → 登録順のアカウントで並べ、アカウントの名前とアイコンを返す", async () => {
    const h = harness(ACCOUNTS);
    const payload = await readUsage(h, await sessionCookie(h.app));

    expect(payload.sources.map((source) => [source.id, source.provider, source.name])).toEqual([
      ["codex", "codex", "Codex"],
      ["claude", "claude", "Claude"],
      ["gemini", "gemini", "Gemini"],
      [MAIN_ID, "opencode-go", "メイン"],
      [SUB_ID, "opencode-go", "サブ"],
    ]);
    expect(payload.sources[3]?.account).toEqual({ id: MAIN_ID, name: "メイン", icon: "🦊" });
    expect(payload.sources[3]?.plan).toBeNull();
    expect(payload.sources[3]?.state).toBe("loading");
  });

  test("snapshot を state ok として返し、窓の期間ぶんの推移を付ける", async () => {
    const h = harness();

    saveProviderSnapshot(h.db, "codex", usageSnapshot({ capturedAt: BASE_TIME - 30 * MINUTE }));
    saveProviderSnapshot(h.db, "codex", usageSnapshot({ capturedAt: BASE_TIME }));

    const payload = await readUsage(h, await sessionCookie(h.app));
    const codex = payload.sources.find((source) => source.provider === "codex");

    expect(codex?.state).toBe("ok");
    expect(codex?.name).toBe("Codex");
    expect(codex?.plan).toBe("Plus");
    expect(codex?.windows[0]?.usedPercent).toBe(62);
    expect(codex?.error).toBeNull();
    expect(codex?.trends).toEqual([
      {
        windowId: "primary",
        spanMs: 7 * 24 * 60 * 60 * 1000,
        points: [
          { at: BASE_TIME - 30 * MINUTE, usedPercent: 62 },
          { at: BASE_TIME, usedPercent: 62 },
        ],
        resets: [],
      },
    ]);
  });

  test("dayTrends は窓の期間によらず直近 24 時間の sample から作る", async () => {
    const h = harness();
    const HOUR = 60 * MINUTE;

    for (const hoursAgo of [72, 23, 10, 0]) {
      saveProviderSnapshot(
        h.db,
        "codex",
        usageSnapshot({
          capturedAt: BASE_TIME - hoursAgo * HOUR,
          windows: [
            { id: "rolling", label: "ローリング", durationSeconds: 18_000, usedPercent: 10, resetsAt: null },
            { id: "weekly", label: "週次", durationSeconds: 604_800, usedPercent: 20, resetsAt: null },
          ],
        }),
      );
    }

    const payload = await readUsage(h, await sessionCookie(h.app));
    const source = payload.sources[0];
    const dayPoints = [23, 10, 0].map((hoursAgo) => BASE_TIME - hoursAgo * HOUR);

    // 5 時間以内は 1 点だけなのでローリング自身の推移は無いが、24 時間の推移は出せる。
    expect(source?.trends.map((trend) => [trend.windowId, trend.points.length])).toEqual([["weekly", 4]]);
    expect(source?.dayTrends.map((trend) => [trend.windowId, trend.spanMs])).toEqual([
      ["rolling", 24 * HOUR],
      ["weekly", 24 * HOUR],
    ]);
    expect(source?.dayTrends.map((trend) => trend.points.map((point) => point.at))).toEqual([dayPoints, dayPoints]);
  });

  test("Codex のリセット枠を期限つきで返し、他 provider は null にする", async () => {
    const h = harness();
    const details = [
      { expiresAt: BASE_TIME + 14 * 24 * 60 * 60 * 1000 },
      { expiresAt: BASE_TIME + 28 * 24 * 60 * 60 * 1000 },
    ];

    saveProviderSnapshot(h.db, "codex", usageSnapshot({ resetCredits: { available: 2, details } }));

    const payload = await readUsage(h, await sessionCookie(h.app));
    const codex = payload.sources.find((source) => source.provider === "codex");

    expect(codex?.resetCredits).toEqual({ available: 2, details });
    expect(payload.sources.find((source) => source.provider === "claude")?.resetCredits).toBeNull();
  });

  test("Claude のリセット枠を取得時刻つきで返し、他 provider は null にする", async () => {
    const h = harness();
    const expiries = [BASE_TIME + 14 * 24 * 60 * 60 * 1000];

    saveClaudeResetCredits(h.db, { capturedAt: BASE_TIME, credits: { available: 1, expiries } });

    const payload = await readUsage(h, await sessionCookie(h.app));
    const claude = payload.sources.find((source) => source.provider === "claude");

    expect(claude?.claudeResetCredits).toEqual({
      credits: { available: 1, expiries },
      capturedAt: BASE_TIME,
      error: null,
    });
    expect(payload.sources.find((source) => source.provider === "codex")?.claudeResetCredits).toBeNull();
  });

  test("間引きで点列から消えるリセットも trends[].resets に残す", async () => {
    const h = harness();
    const snapshotAt = (capturedAt: number, usedPercent: number) =>
      usageSnapshot({
        capturedAt,
        windows: [{ id: "primary", label: "週次", durationSeconds: 604_800, usedPercent, resetsAt: null }],
      });

    for (const [capturedAt, usedPercent] of [
      [BASE_TIME - 24 * 60 * MINUTE, 20],
      [BASE_TIME - 25 * MINUTE, 20],
      [BASE_TIME - 10 * MINUTE, 0],
      [BASE_TIME - 5 * MINUTE, 20],
      [BASE_TIME, 20],
    ] as const) {
      saveProviderSnapshot(h.db, "codex", snapshotAt(capturedAt, usedPercent));
    }

    const payload = await readUsage(h, await sessionCookie(h.app));
    const trend = payload.sources[0]?.trends[0];

    // bucket の代表点はすべて 20% になり、点列だけではリセットを検出できない。
    expect(trend?.points.map((point) => point.usedPercent)).toEqual([20, 20, 20]);
    expect(trend?.resets).toEqual([BASE_TIME - 10 * MINUTE]);
  });

  test("サインイン中の Codex はアカウント別の履歴を読み、公開 id は codex のまま", async () => {
    let accountId: string | null = "account-1";
    const h = harness([], { codexSourceId: () => codexSourceId(accountId) });
    const cookie = await sessionCookie(h.app);

    saveProviderSnapshot(h.db, "codex:account-1", usageSnapshot({ capturedAt: BASE_TIME - 30 * MINUTE }));
    saveProviderSnapshot(h.db, "codex:account-1", usageSnapshot());

    const signedIn = (await readUsage(h, cookie)).sources[0];

    expect(signedIn?.id).toBe("codex");
    expect(signedIn?.state).toBe("ok");
    expect(signedIn?.trends[0]?.points).toHaveLength(2);

    // サインアウト中は base キーを見る。前のアカウントの snapshot は出さない。
    accountId = null;
    saveProviderError(h.db, "codex", {
      code: "not_connected",
      message: "Codex にサインインしていません",
      at: BASE_TIME,
    });

    const signedOut = (await readUsage(h, cookie)).sources[0];

    expect(signedOut?.id).toBe("codex");
    expect(signedOut?.state).toBe("error");
    expect(signedOut?.windows).toEqual([]);
    expect(signedOut?.trends).toEqual([]);

    // 同じアカウントで戻ると、残しておいた sample から推移が戻る。
    accountId = "account-1";

    const reloggedIn = (await readUsage(h, cookie)).sources[0];

    expect(reloggedIn?.state).toBe("ok");
    expect(reloggedIn?.trends[0]?.points).toHaveLength(2);
  });

  test("別のアカウントでサインインし直したら前の履歴を混ぜない", async () => {
    let accountId: string | null = "account-1";
    const h = harness([], { codexSourceId: () => codexSourceId(accountId) });
    const cookie = await sessionCookie(h.app);

    saveProviderSnapshot(h.db, "codex:account-1", usageSnapshot({ capturedAt: BASE_TIME - 30 * MINUTE }));
    saveProviderSnapshot(h.db, "codex:account-1", usageSnapshot());

    accountId = "account-2";
    saveProviderSnapshot(h.db, "codex:account-2", usageSnapshot());

    const source = (await readUsage(h, cookie)).sources[0];

    expect(source?.trends).toEqual([]);
  });

  test("アカウントごとに source id で state と trends を出す", async () => {
    const h = harness(ACCOUNTS);
    const cookie = await sessionCookie(h.app);

    saveProviderSnapshot(
      h.db,
      openCodeSourceId(MAIN_ID),
      usageSnapshot({
        provider: "opencode-go",
        name: "OpenCode Go",
        capturedAt: BASE_TIME - 30 * MINUTE,
        windows: [{ id: "rolling", label: "ローリング", durationSeconds: null, usedPercent: 30, resetsAt: null }],
      }),
    );
    saveProviderSnapshot(
      h.db,
      openCodeSourceId(MAIN_ID),
      usageSnapshot({
        provider: "opencode-go",
        name: "OpenCode Go",
        capturedAt: BASE_TIME,
        windows: [{ id: "rolling", label: "ローリング", durationSeconds: null, usedPercent: 40, resetsAt: null }],
      }),
    );
    saveProviderError(h.db, openCodeSourceId(SUB_ID), {
      code: "upstream",
      message: "OpenCode Go に接続できませんでした",
      at: BASE_TIME,
    });

    const payload = await readUsage(h, cookie);
    const main = payload.sources[3];
    const sub = payload.sources[4];

    expect(main?.name).toBe("メイン");
    expect(main?.state).toBe("ok");
    expect(main?.windows[0]?.usedPercent).toBe(40);
    expect(main?.trends[0]?.windowId).toBe("rolling");
    expect(main?.trends[0]?.spanMs).toBe(5 * 60 * 60 * 1000);
    expect(main?.trends[0]?.points).toHaveLength(2);

    expect(sub?.name).toBe("サブ");
    expect(sub?.state).toBe("error");
    expect(sub?.error?.code).toBe("upstream");
    expect(sub?.windows).toEqual([]);
    expect(sub?.trends).toEqual([]);
  });

  test("片方が落ちても他方は返し、失敗した源だけ error にする", async () => {
    const h = harness(ACCOUNTS);
    const cookie = await sessionCookie(h.app);

    saveProviderSnapshot(h.db, "codex", usageSnapshot());
    saveProviderError(h.db, openCodeSourceId(MAIN_ID), {
      code: "config",
      message: "API キーが受け付けられませんでした",
      at: BASE_TIME,
    });

    const payload = await readUsage(h, cookie);

    expect(payload.sources.map((source) => source.state)).toEqual(["ok", "loading", "loading", "error", "loading"]);
  });

  test("snapshot と error が両方あれば前回の値を stale として返す", async () => {
    const h = harness();
    const cookie = await sessionCookie(h.app);

    saveProviderSnapshot(h.db, "codex", usageSnapshot({ capturedAt: BASE_TIME - 10 * MINUTE }));
    saveProviderError(h.db, "codex", { code: "upstream", message: "HTTP 500", at: BASE_TIME });

    const codex = (await readUsage(h, cookie)).sources[0];

    expect(codex?.state).toBe("stale");
    expect(codex?.windows).toHaveLength(1);
    expect(codex?.error?.code).toBe("upstream");
  });

  test("取得が 2 周期を超えて止まっていれば error が無くても stale", async () => {
    const h = harness();
    const cookie = await sessionCookie(h.app);

    saveProviderSnapshot(h.db, "codex", usageSnapshot());
    h.advance(2 * INTERVAL + 1);

    expect((await readUsage(h, cookie)).sources[0]?.state).toBe("stale");
  });

  test("認証設定が壊れていれば 503 でデータを返さない", async () => {
    const h = harness();
    const cookie = await sessionCookie(h.app);

    writeFileSync(join(h.dataDir, "pin-hash"), "garbage\n");

    const response = await h.app.request("/api/usage", { headers: { cookie } });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "misconfigured" });
  });

  test("Cache-Control: no-store を付ける", async () => {
    const h = harness();
    const response = await h.app.request("/api/usage", { headers: { cookie: await sessionCookie(h.app) } });

    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("上流の識別子と token を API 応答にも DB にも残さない", async () => {
    const h = harness(ACCOUNTS);
    const cookie = await sessionCookie(h.app);
    const snapshot = parseCodexUsage(
      {
        plan_type: "plus",
        email: "sentinel@example.invalid",
        user_id: "user-sentinel",
        account_id: "account-sentinel",
        credits: { has_credits: true },
        rate_limit: {
          primary_window: { used_percent: 10, limit_window_seconds: 604_800, access_token: "token-sentinel" },
        },
      },
      BASE_TIME,
    );

    saveProviderSnapshot(h.db, "codex", snapshot);
    saveProviderError(h.db, openCodeSourceId(MAIN_ID), {
      code: "config",
      message: "OpenCode Go の API キーが設定されていません",
      at: BASE_TIME,
    });

    const response = await h.app.request("/api/usage", { headers: { cookie } });
    const body = await response.text();

    for (const table of ["provider_snapshot", "provider_error", "usage_sample"]) {
      const rows = JSON.stringify(h.db.db.query(`SELECT * FROM ${table}`).all());

      expect(rows).not.toContain("sentinel");
    }

    expect(body).not.toContain("sentinel");
  });
});

describe("provider ごとの取得間隔", () => {
  test("source ごとの間隔と次回予定を返す", () => {
    const h = harness(ACCOUNTS);
    const read = createUsageReader({
      db: h.db,
      intervalFor: (provider) => (provider === "codex" ? 300_000 : 1_800_000),
      nextFetchAt: (sourceId) => (sourceId === "codex" ? BASE_TIME + 300_000 : null),
      now: () => BASE_TIME,
      accounts: () => ACCOUNTS,
    });
    const payload = read();
    const codex = payload.sources.find((source) => source.provider === "codex");
    const openCode = payload.sources.find((source) => source.provider === "opencode-go");

    expect(codex?.fetchIntervalMs).toBe(300_000);
    expect(codex?.nextFetchAt).toBe(BASE_TIME + 300_000);
    expect(openCode?.fetchIntervalMs).toBe(1_800_000);
    expect(openCode?.nextFetchAt).toBeNull();

    const claude = payload.sources.find((source) => source.provider === "claude");

    const gemini = payload.sources.find((source) => source.provider === "gemini");

    // 設定できる間隔は Codex / OpenCode Go だけで、Claude と Gemini は 15 分固定。
    expect(claude?.fetchIntervalMs).toBe(900_000);
    expect(claude?.nextFetchAt).toBeNull();
    expect(gemini?.fetchIntervalMs).toBe(900_000);
    expect(gemini?.nextFetchAt).toBeNull();
  });
});

describe("Gemini の行", () => {
  const GEMINI_BODY = {
    command: {
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              {
                id: "gemini-5h",
                window: "5h",
                remaining_fraction: 0.75,
                reset_time: new Date(BASE_TIME + 3 * 60 * MINUTE).toISOString(),
              },
            ],
          },
        ],
      },
    },
  };

  test("保存済みの snapshot を plan なしで返し、窓の推移を付ける", async () => {
    const h = harness();

    saveProviderSnapshot(h.db, "gemini", parseGeminiUsage(GEMINI_BODY, BASE_TIME - 30 * MINUTE));
    saveProviderSnapshot(h.db, "gemini", parseGeminiUsage(GEMINI_BODY, BASE_TIME));

    const gemini = (await readUsage(h, await sessionCookie(h.app))).sources.find(
      (source) => source.provider === "gemini",
    );

    expect(gemini?.id).toBe("gemini");
    expect(gemini?.state).toBe("ok");
    expect(gemini?.plan).toBeNull();
    expect(gemini?.windows.map((window) => [window.id, window.usedPercent])).toEqual([["rolling", 25]]);
    expect(gemini?.trends[0]?.windowId).toBe("rolling");
    expect(gemini?.trends[0]?.points).toHaveLength(2);
  });

  test("取得から 15 分を超えたら stale、以内なら ok", async () => {
    const h = harness();
    const cookie = await sessionCookie(h.app);

    saveProviderSnapshot(h.db, "gemini", parseGeminiUsage(GEMINI_BODY, BASE_TIME));

    // 周期取得の 2 間隔（ここでは 10 分）ではなく、15 分を閾値にする。
    h.advance(15 * MINUTE);

    expect((await readUsage(h, cookie)).sources[2]?.state).toBe("ok");

    h.advance(1);

    expect((await readUsage(h, cookie)).sources[2]?.state).toBe("stale");
  });

  test("GET /api/usage は上流へ取りに行かない", async () => {
    const calls: string[] = [];
    const h = harness([], {
      gemini: stubGeminiApi({
        refresh: async (mode) => {
          calls.push(mode);

          return { state: "refreshed" };
        },
      }),
    });

    await readUsage(h, await sessionCookie(h.app));

    expect(calls).toEqual([]);
  });
});

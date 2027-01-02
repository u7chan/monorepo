// カスタムプロバイダーの実 SDK 結合。fake の OpenAI 互換サーバーへ登録 → 公開カタログ → 実リクエストまで通す。
// 実 LLM は呼ばず、送信ヘッダ (Authorization)・パス・本文の推論の指定を検証する。
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { createPiBff } from "../src/agent";
import { createBffApp } from "../src/app";
import { createSandboxService } from "../src/sandbox/service";
import type { EventEntry, SessionPayload } from "../src/schema/session";
import { SECRET_MASTER_KEY_ENV } from "../src/secret-crypto";
import { TEST_MASTER_KEY } from "./app-secret-fixture";

const KEY = "sk-custom-dummy-key-0123456789";

// カスタムプロバイダーのキーはアプリ DB に暗号化して保存する。このファイルの BFF には master key を立てる
process.env[SECRET_MASTER_KEY_ENV] = TEST_MASTER_KEY;

interface RecordedRequest {
  method: string;
  url: string;
  authorization: string | undefined;
  body: unknown;
}

interface FakeOpenAi {
  server: Server;
  baseUrl: string;
  requests: RecordedRequest[];
  /** 以降の応答を、返した関数を呼ぶまで保留する (実行中の状態を作る) */
  hold(): () => void;
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** OpenAI 互換の chat/completions だけを返す fake。届いたヘッダとパスを記録する */
async function startFakeOpenAi(): Promise<FakeOpenAi> {
  const requests: RecordedRequest[] = [];
  let gate: Promise<void> | undefined;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      const text = Buffer.concat(chunks).toString("utf8");
      requests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        authorization: req.headers.authorization,
        body: text ? JSON.parse(text) : undefined,
      });
      await gate;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
      chunk({
        id: "chatcmpl-custom",
        object: "chat.completion.chunk",
        created: 1,
        model: "qwen2.5-coder:7b",
        choices: [{ index: 0, delta: { role: "assistant", content: "こんにちは" }, finish_reason: null }],
      });
      chunk({
        id: "chatcmpl-custom",
        object: "chat.completion.chunk",
        created: 1,
        model: "qwen2.5-coder:7b",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const hold = () => {
    const held = deferred();
    gate = held.promise;
    return () => {
      gate = undefined;
      held.resolve();
    };
  };
  return { server, baseUrl: `http://127.0.0.1:${port}/v1`, requests, hold };
}

test("登録したカスタム provider は公開カタログに available で載り、送信は Authorization: Bearer で fake へ届く", async () => {
  const fake = await startFakeOpenAi();
  const agentDir = mkdtempSync(join(tmpdir(), "u7agent-custom-provider-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "u7agent-custom-provider-cwd-"));
  const sessionStoreDir = mkdtempSync(join(tmpdir(), "u7agent-custom-provider-store-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  let bff: Awaited<ReturnType<typeof createBffApp>> | undefined;
  try {
    const pi = await createPiBff({ cwd });
    bff = await createBffApp({ cwd, sessionStoreDir, pi, workspace: null });

    const created = await bff.app.request("/api/settings/custom-providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "local-llm",
        name: "Local LLM",
        baseUrl: fake.baseUrl,
        apiKey: KEY,
        model: { id: "qwen2.5-coder:7b", contextWindow: 32768 },
      }),
    });
    assert.equal(created.status, 200);
    assert.equal(((await created.json()) as any).state, "applied");

    const catalog = (await (await bff.app.request("/api/runtime/models")).json()) as any;
    const provider = catalog.providers.find((entry: any) => entry.provider === "local-llm");
    assert.ok(provider, "GET /api/runtime/models に provider が載る");
    assert.deepEqual(provider.auth, { configured: true, source: "runtime", environmentVariables: [] });
    assert.deepEqual(provider.models, [
      {
        id: "qwen2.5-coder:7b",
        name: "qwen2.5-coder:7b",
        available: true,
        supportsThinking: false,
        thinkingLevels: ["off"],
      },
    ]);
    assert.equal(catalog.availableCount, 1);

    const model = pi.modelRuntime.getModels().find((entry) => entry.provider === "local-llm");
    assert.ok(model, "SDK のカタログにもモデルが載る");
    const message = await pi.modelRuntime.completeSimple(
      model,
      {
        systemPrompt: "短く答えてください",
        messages: [{ role: "user", content: [{ type: "text", text: "こんにちは" }], timestamp: Date.now() }],
      },
      { maxTokens: 16 },
    );
    assert.equal(message.stopReason, "stop");
    assert.deepEqual(
      message.content.map((block) => (block.type === "text" ? block.text : block.type)),
      ["こんにちは"],
    );

    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0].method, "POST");
    assert.equal(fake.requests[0].url, "/v1/chat/completions");
    assert.equal(fake.requests[0].authorization, `Bearer ${KEY}`, "runtime overlay のキーを Bearer で送る");
    // What: 上流の `model` はモデル ID だけ。provider id を接頭しない (待ち受けはモデル名だけを受ける)
    assert.equal(
      (fake.requests[0].body as { model?: string }).model,
      "qwen2.5-coder:7b",
      "上流へは provider id を付けず、モデル ID をそのまま送る",
    );

    // 削除後はカタログから外れ、同じ id の再登録に古い overlay が残らない
    const deleted = await bff.app.request("/api/settings/custom-providers/local-llm", { method: "DELETE" });
    assert.equal(deleted.status, 200);
    const afterDelete = (await (await bff.app.request("/api/runtime/models")).json()) as any;
    assert.equal(
      afterDelete.providers.find((entry: any) => entry.provider === "local-llm"),
      undefined,
    );

    const recreated = await bff.app.request("/api/settings/custom-providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "local-llm",
        // What: 名前を空欄にすると provider の表示名は provider id になり、モデル ID には付かない
        baseUrl: fake.baseUrl,
        apiKey: KEY,
        model: { id: "qwen2.5-coder:7b", contextWindow: 32768 },
      }),
    });
    assert.equal(recreated.status, 200);
    const unnamed = (await (await bff.app.request("/api/settings/models")).json()) as any;
    assert.equal(
      unnamed.providers.find((entry: any) => entry.provider === "local-llm")?.name,
      "local-llm",
      "名前が空欄なら provider id を表示名にする",
    );
    const unnamedModel = pi.modelRuntime.getModels().find((entry) => entry.provider === "local-llm");
    assert.ok(unnamedModel);
    assert.equal(unnamedModel.name, "qwen2.5-coder:7b", "モデルの表示名も provider id を付けない");
    await pi.modelRuntime.completeSimple(
      unnamedModel,
      { messages: [{ role: "user", content: [{ type: "text", text: "こんにちは" }], timestamp: Date.now() }] },
      { maxTokens: 16 },
    );
    assert.equal(
      (fake.requests[1].body as { model?: string }).model,
      "qwen2.5-coder:7b",
      "名前が空欄でも上流の model はモデル ID のまま",
    );
    assert.equal(
      pi.modelRuntime.getProviderAuthStatus("local-llm")?.source,
      "runtime",
      "再登録したキーが runtime overlay として効く",
    );
  } finally {
    await bff?.close();
    fake.server.close();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    for (const dir of [agentDir, cwd, sessionStoreDir]) rmSync(dir, { recursive: true, force: true });
  }
});

test("BFF を作り直しても定義とキーが復号されて復元され、available と Bearer が保たれる", async () => {
  const fake = await startFakeOpenAi();
  const agentDir = mkdtempSync(join(tmpdir(), "u7agent-custom-restart-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "u7agent-custom-restart-cwd-"));
  const sessionStoreDir = mkdtempSync(join(tmpdir(), "u7agent-custom-restart-store-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    const first = await createPiBff({ cwd });
    const bff = await createBffApp({ cwd, sessionStoreDir, pi: first, workspace: null });
    try {
      const created = await bff.app.request("/api/settings/custom-providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "local-llm",
          name: "Local LLM",
          baseUrl: fake.baseUrl,
          apiKey: KEY,
          model: { id: "qwen2.5-coder:7b", contextWindow: 32768 },
        }),
      });
      assert.equal(created.status, 200);
    } finally {
      await bff.close();
    }

    // 同じ PI_SESSION_STORE と agent dir で BFF を作り直す (プロセスの再起動に相当)
    const restarted = await createPiBff({ cwd });
    const restartedBff = await createBffApp({ cwd, sessionStoreDir, pi: restarted, workspace: null });
    try {
      const settings = (await (await restartedBff.app.request("/api/settings/models")).json()) as any;
      assert.deepEqual(
        settings.customProviders.map((entry: any) => entry.id),
        ["local-llm"],
      );
      assert.equal(settings.customProviders[0].hasKey, true);
      assert.equal(settings.customProviders[0].degraded, undefined, "起動時に反映済みになる");
      assert.equal(settings.providers.find((entry: any) => entry.provider === "local-llm")?.custom, true);

      const catalog = (await (await restartedBff.app.request("/api/runtime/models")).json()) as any;
      const provider = catalog.providers.find((entry: any) => entry.provider === "local-llm");
      assert.ok(provider, "GET /api/runtime/models に provider が載る");
      assert.deepEqual(provider.models, [
        {
          id: "qwen2.5-coder:7b",
          name: "qwen2.5-coder:7b",
          available: true,
          supportsThinking: false,
          thinkingLevels: ["off"],
        },
      ]);

      const model = restarted.modelRuntime.getModels().find((entry) => entry.provider === "local-llm");
      assert.ok(model);
      await restarted.modelRuntime.completeSimple(
        model,
        { messages: [{ role: "user", content: [{ type: "text", text: "こんにちは" }], timestamp: Date.now() }] },
        { maxTokens: 16 },
      );
      assert.equal(fake.requests.at(-1)?.authorization, `Bearer ${KEY}`, "復号したキーを Bearer で送る");

      // 削除してから作り直すと、行も runtime の provider も残らない (幽霊 provider を作らない)
      assert.equal(
        (await restartedBff.app.request("/api/settings/custom-providers/local-llm", { method: "DELETE" })).status,
        200,
      );
    } finally {
      await restartedBff.close();
    }

    const third = await createPiBff({ cwd });
    const thirdBff = await createBffApp({ cwd, sessionStoreDir, pi: third, workspace: null });
    try {
      const settings = (await (await thirdBff.app.request("/api/settings/models")).json()) as any;
      assert.deepEqual(settings.customProviders, []);
      assert.equal(
        settings.providers.find((entry: any) => entry.provider === "local-llm"),
        undefined,
      );
      const catalog = (await (await thirdBff.app.request("/api/runtime/models")).json()) as any;
      assert.equal(
        catalog.providers.find((entry: any) => entry.provider === "local-llm"),
        undefined,
      );
    } finally {
      await thirdBff.close();
    }
  } finally {
    fake.server.close();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    for (const dir of [agentDir, cwd, sessionStoreDir]) rmSync(dir, { recursive: true, force: true });
  }
});

async function waitFor(check: () => boolean | Promise<boolean>, label: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out: ${label}`);
}

type Bff = Awaited<ReturnType<typeof createBffApp>>;

/** 実 SDK の会話を開ける BFF を立て、推論「指定しない」の provider を登録して run を実行する */
async function withReasoningBff(
  run: (context: {
    fake: FakeOpenAi;
    bff: () => Bff;
    restart(): Promise<void>;
    save(reasoning: unknown, contextWindow?: number): Promise<unknown>;
    /** 次のスキル探索の応答を保留する (会話の作成・復元を途中で止める) */
    holdSkills(): { reached(): Promise<void>; release(): void };
    createSession(options?: { thinkingLevel?: string; model?: { provider: string; id: string } }): Promise<string>;
    call(method: string, path: string, body?: unknown): Promise<any>;
    session(id: string): Promise<any>;
    post(id: string): Promise<any>;
    send(id: string): Promise<Record<string, unknown>>;
    choose(id: string, thinkingLevel: string): Promise<any>;
    events(id: string): EventEntry[];
  }) => Promise<void>,
): Promise<void> {
  const fake = await startFakeOpenAi();
  const agentDir = mkdtempSync(join(tmpdir(), "u7agent-custom-reasoning-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "u7agent-custom-reasoning-cwd-"));
  const sessionStoreDir = mkdtempSync(join(tmpdir(), "u7agent-custom-reasoning-store-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  // 会話の作成にはサンドボックスが要る
  const previousSandbox = { url: process.env.PI_SANDBOX_URL, token: process.env.PI_SANDBOX_TOKEN };
  const token = "test-sandbox-token-0123456789";
  const sandbox = createSandboxService({ rootCwd: cwd, token });
  let skills: { gate: Promise<void>; arrive(): void } | undefined;
  const sandboxServer = serve({
    fetch: async (request, env) => {
      if (skills && new URL(request.url).pathname === "/v1/skills") {
        skills.arrive();
        await skills.gate;
      }
      return sandbox.app.fetch(request, env);
    },
    port: 0,
    hostname: "127.0.0.1",
  });
  await once(sandboxServer, "listening");
  process.env.PI_SANDBOX_URL = `http://127.0.0.1:${(sandboxServer.address() as AddressInfo).port}`;
  process.env.PI_SANDBOX_TOKEN = token;
  let bff: Bff | undefined;
  const open = async () => {
    bff = await createBffApp({ cwd, sessionStoreDir, pi: await createPiBff({ cwd }) });
  };
  const current = () => {
    assert.ok(bff);
    return bff;
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await current().app.request(path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.ok(response.ok, `${method} ${path} -> ${response.status}`);
    return (await response.json()) as any;
  };
  const model = (reasoning?: unknown, contextWindow = 32768) => ({ id: "qwen2.5-coder:7b", contextWindow, reasoning });
  const session = (id: string) => call("GET", `/api/sessions/${id}`);
  const post = (id: string) => call("POST", `/api/sessions/${id}/messages`, { text: "こんにちは" });
  try {
    await open();
    await call("POST", "/api/settings/custom-providers", {
      id: "local-llm",
      baseUrl: fake.baseUrl,
      apiKey: KEY,
      model: model(),
    });
    await run({
      fake,
      bff: current,
      restart: async () => {
        await bff?.close();
        await open();
      },
      save: (reasoning, contextWindow) =>
        call("PUT", "/api/settings/custom-providers/local-llm", {
          baseUrl: fake.baseUrl,
          model: model(reasoning, contextWindow),
        }),
      holdSkills: () => {
        const arrived = deferred();
        const gate = deferred();
        skills = { gate: gate.promise, arrive: arrived.resolve };
        return {
          reached: () => arrived.promise,
          release: () => {
            skills = undefined;
            gate.resolve();
          },
        };
      },
      createSession: async (options) =>
        (
          await call("POST", "/api/sessions", {
            model: { provider: "local-llm", id: "qwen2.5-coder:7b" },
            ...options,
          })
        ).sessionId,
      call,
      session,
      post,
      send: async (id) => {
        const count = fake.requests.length;
        await post(id);
        // 終端の保存が済むまで待つ (済む前の会話は、定義の差し替えが後回しになる)
        await waitFor(async () => {
          if (fake.requests.length === count) return false;
          const { status, pendingSends } = await session(id);
          return status !== "running" && pendingSends.length === 0;
        }, "run did not finish");
        return fake.requests[count].body as Record<string, unknown>;
      },
      choose: (id, thinkingLevel) => call("PATCH", `/api/sessions/${id}/settings`, { thinkingLevel }),
      events: (id) => {
        const store = current().store;
        const record = store.get(id);
        assert.ok(record);
        const entries: EventEntry[] = [];
        store.subscribe(
          record,
          `${record.generation}:${record.seq}`,
          (entry) => entries.push(entry),
          () => {},
        );
        return entries;
      },
    });
  } finally {
    await bff?.close();
    fake.server.closeAllConnections();
    fake.server.close();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    sandboxServer.close();
    sandbox.close();
    for (const [name, value] of Object.entries({
      PI_SANDBOX_URL: previousSandbox.url,
      PI_SANDBOX_TOKEN: previousSandbox.token,
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const dir of [agentDir, cwd, sessionStoreDir]) rmSync(dir, { recursive: true, force: true });
  }
}

const resyncsOf = (entries: EventEntry[]) =>
  entries.flatMap((entry) => (entry.type === "resync" ? [entry.data as SessionPayload] : []));

test("推論の指定を変えると、開いたままの会話の Effort 候補と送る内容が追従する", () =>
  withReasoningBff(async ({ save, createSession, session, send, choose }) => {
    const id = await createSession();
    assert.deepEqual((await session(id)).availableThinkingLevels, ["off"]);
    const unspecified = await send(id);
    assert.ok(!("reasoning_effort" in unspecified) && !("chat_template_kwargs" in unspecified));

    await save({ mode: "levels", levels: ["low", "high"] });
    const staged = await session(id);
    assert.deepEqual(staged.availableThinkingLevels, ["low", "high"]);
    assert.equal(staged.thinkingLevel, "low", "チェックしていない Off は近い段階へ寄せる");
    assert.equal((await choose(id, "high")).thinkingLevel, "high");
    assert.equal((await send(id)).reasoning_effort, "high");

    await save({ mode: "levels", levels: ["off", "low"] });
    assert.equal((await session(id)).thinkingLevel, "low", "外した段階は残さない");
    await choose(id, "off");
    assert.equal((await send(id)).reasoning_effort, "none");

    await save({ mode: "toggle" });
    assert.deepEqual((await session(id)).availableThinkingLevels, ["off", "medium"]);
    assert.deepEqual((await send(id)).chat_template_kwargs, { enable_thinking: false, preserve_thinking: true });
    await choose(id, "medium");
    const on = await send(id);
    assert.deepEqual(on.chat_template_kwargs, { enable_thinking: true, preserve_thinking: true });
    assert.ok(!("reasoning_effort" in on));

    await save({ mode: "none" });
    const reverted = await session(id);
    assert.deepEqual(reverted.availableThinkingLevels, ["off"]);
    assert.equal(reverted.thinkingLevel, "off");
    const plain = await send(id);
    assert.ok(!("reasoning_effort" in plain) && !("chat_template_kwargs" in plain));
  }));

test("実行中に指定を変えた会話は、次の操作を待たず実行の終了後に Effort の候補が追従する", () =>
  withReasoningBff(async ({ fake, save, createSession, session, post, events }) => {
    const id = await createSession();
    const release = fake.hold();
    await post(id);
    await waitFor(() => fake.requests.length === 1, "request did not arrive");
    await save({ mode: "levels", levels: ["low", "high"] });
    assert.deepEqual((await session(id)).availableThinkingLevels, ["off"], "実行中の定義は変えない");

    const received = events(id);
    release();
    await waitFor(
      () => resyncsOf(received).some((payload) => payload.availableThinkingLevels?.join() === "low,high"),
      "候補の更新が配られない",
    );
    assert.equal((await session(id)).thinkingLevel, "low");
    assert.ok(
      resyncsOf(received)
        .filter((payload) => payload.availableThinkingLevels?.join() === "low,high")
        .every((payload) => payload.pendingSends.length === 0),
      "保存済みになった送信を残したまま配らない",
    );
  }));

test("送信の開始で定義を差し替えても、受理した送信は未送信として配らない", () =>
  withReasoningBff(async ({ bff, save, createSession, send, events }) => {
    const id = await createSession();
    // 保存直後の差し替えを止め、送信の開始が差し替える状況を作る
    bff().store.syncModelDefinitions = () => {};
    await save({ mode: "levels", levels: ["low", "high"] });

    const received = events(id);
    assert.equal((await send(id)).reasoning_effort, "low");
    const resyncs = resyncsOf(received);
    assert.deepEqual(resyncs[0]?.availableThinkingLevels, ["low", "high"]);
    assert.deepEqual(
      resyncs.flatMap((payload) => payload.pendingSends.filter((item) => item.state === "unsent")),
      [],
    );
    assert.equal(received[0]?.type, "run_start", "ランを立てる前に resync を配らない");
  }));

test("指定の変更で寄せた Effort は、送信せずに BFF を作り直しても残る", () =>
  withReasoningBff(async ({ restart, save, createSession, session, choose }) => {
    await save({ mode: "levels", levels: ["low", "high"] });
    const id = await createSession();
    await choose(id, "high");
    await save({ mode: "levels", levels: ["off", "low"] });
    await save({ mode: "levels", levels: ["low", "high"] });
    assert.equal((await session(id)).thinkingLevel, "low");

    await restart();
    assert.equal((await session(id)).thinkingLevel, "low");
  }));

test("作成・復元の途中で指定を変えても、公開する会話は新しい定義になる", () =>
  withReasoningBff(async ({ restart, save, holdSkills, createSession, session }) => {
    let held = holdSkills();
    const creating = createSession({ thinkingLevel: "high" });
    await held.reached();
    await save({ mode: "levels", levels: ["low", "high"] });
    held.release();
    const id = await creating;
    const created = await session(id);
    assert.deepEqual(created.availableThinkingLevels, ["low", "high"]);
    assert.equal(created.thinkingLevel, "high", "要求した段階は新しい定義で解く");

    await restart();
    held = holdSkills();
    const restoring = session(id);
    await held.reached();
    await save({ mode: "levels", levels: ["off", "high"] });
    held.release();
    const restored = await restoring;
    assert.deepEqual(restored.availableThinkingLevels, ["off", "high"]);
    assert.equal(restored.thinkingLevel, "high");
  }));

test("Effort が変わらない contextWindow だけの変更も、開いたままの会話へ配る", () =>
  withReasoningBff(async ({ save, createSession, events }) => {
    const id = await createSession();
    const received = events(id);
    await save(undefined);
    assert.deepEqual(resyncsOf(received), [], "定義が同じなら配らない");

    await save(undefined, 4096);
    assert.deepEqual(
      resyncsOf(received).map((payload) => payload.context?.contextWindow),
      [4096],
    );
  }));

test("モデルの切り替え中に切替先の指定を変えても、新しい定義になる", () =>
  withReasoningBff(async ({ fake, bff, call, save, createSession }) => {
    await call("POST", "/api/settings/custom-providers", {
      id: "other-llm",
      baseUrl: fake.baseUrl,
      apiKey: KEY,
      model: { id: "other", contextWindow: 32768 },
    });
    const id = await createSession({ model: { provider: "other-llm", id: "other" } });
    const session = bff().store.get(id)?.session;
    assert.ok(session?.setModel);
    const setModel = session.setModel.bind(session);
    const entered = deferred();
    const gate = deferred();
    session.setModel = async (...args) => {
      entered.resolve();
      await gate.promise;
      return setModel(...args);
    };

    const switching = call("PATCH", `/api/sessions/${id}/settings`, {
      model: { provider: "local-llm", id: "qwen2.5-coder:7b" },
      thinkingLevel: "high",
    });
    await entered.promise;
    await save({ mode: "levels", levels: ["low", "high"] });
    gate.resolve();
    const switched = await switching;
    assert.deepEqual(switched.availableThinkingLevels, ["low", "high"]);
    assert.equal(switched.thinkingLevel, "high");
  }));

test("Effort を指定しない作成の途中で指定を変えても、アプリ既定の段階で始まる", () =>
  withReasoningBff(async ({ save, holdSkills, createSession, send }) => {
    const held = holdSkills();
    const creating = createSession();
    await held.reached();
    await save({ mode: "levels", levels: ["off", "medium", "high"] });
    held.release();
    assert.equal((await send(await creating)).reasoning_effort, "medium");
  }));

test("文脈の内訳の文面は、実際にモデルへ送った system とツール定義に一致する", async () => {
  await withReasoningBff(async ({ createSession, send, call }) => {
    const id = await createSession();
    const body = (await send(id)) as {
      messages: { role: string; content: string }[];
      tools: { function: { name: string; description: string } }[];
    };
    const { groups } = await call("GET", `/api/sessions/${id}/context`);
    const items = (group: string) => groups.find((entry: any) => entry.id === group).items;
    const sent = body.messages.find((message) => message.role === "system" || message.role === "developer");
    for (const item of items("system").slice(0, -1)) assert.ok(sent?.content.includes(item.text), item.label);
    assert.deepEqual(
      items("tools")
        .map((item: any) => item.label)
        .sort(),
      body.tools.map((tool) => tool.function.name).sort(),
    );
    assert.deepEqual(
      items("conversation").map((item: any) => item.label),
      ["あなたの発言", "応答・思考・ツールの呼び出し"],
    );
  });
});

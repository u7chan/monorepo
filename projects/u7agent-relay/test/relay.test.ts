// 中継の投稿・返信の契約。Bearer 認証、キーごとの可視範囲、上流の状態の丸め方を固定する。
import { describe, expect, test } from "bun:test";
import type { FetchLike } from "../src/server/upstream";
import {
  bearer,
  createHarness,
  jsonResponse,
  NOW,
  RUN_ID,
  SESSION_ID,
  SPACE_ID,
  seedConnection,
  type Harness,
} from "./harness";

type Call = { url: string; method: string; body: string | null };

function createUpstream() {
  const calls: Call[] = [];
  let session: Record<string, unknown> = {
    sessionId: SESSION_ID,
    spaceId: SPACE_ID,
    status: "idle",
    queueDepth: 0,
    messages: [],
  };
  let accepted: unknown = { sessionId: SESSION_ID, queued: false, runId: RUN_ID };
  let failing = false;

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";

    calls.push({ url: String(input), method, body: typeof init?.body === "string" ? init.body : null });

    if (failing) {
      throw new Error("upstream down");
    }

    return method === "GET" ? jsonResponse(session) : jsonResponse(accepted, 202);
  };

  return {
    calls,
    fetchImpl,
    setSession(next: Record<string, unknown>) {
      session = next;
    },
    setAccepted(next: unknown) {
      accepted = next;
    },
    fail(on: boolean) {
      failing = on;
    },
  };
}

async function setup(fetchImpl: FetchLike): Promise<Harness> {
  return createHarness({ fetchImpl });
}

describe("中継 API", () => {
  test("healthz は認証なしで固定の応答を返し、上流へは行かない", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const response = await harness.app.request("/healthz");

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("u7agent-relay-ok\n");
      expect(upstream.calls).toHaveLength(0);
    } finally {
      harness.cleanup();
    }
  });

  test("Bearer が無い・形式が違う・未登録なら 401", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      for (const headers of [undefined, { Authorization: "Bearer nope" }, bearer(`ur_${"a".repeat(43)}`)]) {
        const response = await harness.app.request("/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ text: "hello" }),
        });

        expect(response.status).toBe(401);
        expect(response.headers.get("www-authenticate")).toContain("Bearer");
      }

      expect(upstream.calls).toHaveLength(0);
    } finally {
      harness.cleanup();
    }
  });

  test("本文の上限は trim 後の長さで判定する", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { token } = seedConnection(harness);

      const tooLarge = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "a".repeat(20_001) }),
      });

      expect(tooLarge.status).toBe(413);
      expect(await tooLarge.json()).toEqual({ error: "message_too_large" });

      // 前後の空白は送らないので、上限 + 改行はちょうど上限として受理する。
      const accepted = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: `${"a".repeat(20_000)}\n` }),
      });

      expect(accepted.status).toBe(202);
    } finally {
      harness.cleanup();
    }
  });

  test("投稿は接続先の会話へだけ送り、返信はその実行の最後の本文を返す", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { token, keyId } = seedConnection(harness);

      const posted = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "  調べて  " }),
      });

      expect(posted.status).toBe(202);
      expect(await posted.json()).toEqual({ runId: RUN_ID });
      expect(upstream.calls[0]?.url).toBe(`https://agent.example.com/api/sessions/${SESSION_ID}?spaceId=${SPACE_ID}`);
      expect(upstream.calls[1]?.url).toBe(
        `https://agent.example.com/api/sessions/${SESSION_ID}/messages?spaceId=${SPACE_ID}`,
      );
      expect(JSON.parse(upstream.calls[1]?.body ?? "")).toEqual({
        text: "調べて",
        source: { kind: "relay", id: keyId, label: "検証用 キー" },
      });

      upstream.setSession({
        sessionId: SESSION_ID,
        spaceId: SPACE_ID,
        status: "completed",
        queueDepth: 0,
        run: { id: RUN_ID, status: "completed" },
        messages: [
          { role: "user", text: "調べて" },
          { role: "assistant", text: "古い応答", assistantId: "aaaaaaaaaaaaaaaa:0" },
          { role: "assistant", text: "最終応答", assistantId: `${RUN_ID}:0` },
        ],
      });

      const reply = await harness.app.request(`/v1/replies/${RUN_ID}`, { headers: bearer(token) });

      expect(reply.status).toBe(200);
      expect(await reply.json()).toEqual({ status: "completed", text: "最終応答", files: [] });
    } finally {
      harness.cleanup();
    }
  });

  test("完了した実行の本文から生成物を拾い、files として返す", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { token } = seedConnection(harness);

      await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "画像を作って" }),
      });

      upstream.setSession({
        sessionId: SESSION_ID,
        spaceId: SPACE_ID,
        status: "completed",
        queueDepth: 0,
        cwd: "projects/app",
        run: { id: RUN_ID, status: "completed" },
        messages: [
          { role: "assistant", text: "![cafe](generated/cafe.png)", assistantId: `${RUN_ID}:0` },
          { role: "assistant", text: "完了しました", assistantId: `${RUN_ID}:1` },
        ],
      });

      const reply = await harness.app.request(`/v1/replies/${RUN_ID}`, { headers: bearer(token) });

      expect(await reply.json()).toEqual({
        status: "completed",
        text: "完了しました",
        files: [{ path: "generated/cafe.png", kind: "image" }],
      });
      expect(harness.store.getRunAssets(RUN_ID)).toEqual([{ path: "generated/cafe.png", kind: "image" }]);
    } finally {
      harness.cleanup();
    }
  });

  test("回答待ちの実行は sessionUrl を返す", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { token } = seedConnection(harness);

      await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "確認して" }),
      });

      upstream.setSession({
        sessionId: SESSION_ID,
        spaceId: SPACE_ID,
        status: "running",
        queueDepth: 0,
        run: {
          id: RUN_ID,
          status: "running",
          toolCalls: [{ done: false, questions: [{ question: "どちらにしますか" }] }],
        },
      });

      const reply = await harness.app.request(`/v1/replies/${RUN_ID}`, { headers: bearer(token) });

      expect(await reply.json()).toEqual({
        status: "awaiting_answer",
        sessionUrl: `https://agent.example.com/s/${SESSION_ID}?space=${SPACE_ID}`,
      });
    } finally {
      harness.cleanup();
    }
  });

  test("上流がキューに積んだ投稿は runId を返さず、追跡もできない", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { token } = seedConnection(harness);

      upstream.setAccepted({ sessionId: SESSION_ID, queued: true });

      const posted = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "あとで" }),
      });

      expect(await posted.json()).toEqual({
        status: "queued",
        sessionUrl: `https://agent.example.com/s/${SESSION_ID}?space=${SPACE_ID}`,
      });

      const reply = await harness.app.request(`/v1/replies/${RUN_ID}`, { headers: bearer(token) });

      expect(reply.status).toBe(404);
    } finally {
      harness.cleanup();
    }
  });

  test("実行中の会話とキューのある会話には投稿しない", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { token } = seedConnection(harness);

      upstream.setSession({
        sessionId: SESSION_ID,
        spaceId: SPACE_ID,
        status: "running",
        queueDepth: 0,
      });

      const busy = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "重ねて" }),
      });

      expect(busy.status).toBe(409);
      expect(await busy.json()).toEqual({ error: "session_busy" });

      upstream.setSession({
        sessionId: SESSION_ID,
        spaceId: SPACE_ID,
        status: "idle",
        queueDepth: 1,
      });

      const queued = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "重ねて" }),
      });

      expect(queued.status).toBe(409);

      // GET は 2 回だけで、POST messages は一度も呼ばれていない。
      expect(upstream.calls.filter((call) => call.method === "POST")).toHaveLength(0);
    } finally {
      harness.cleanup();
    }
  });

  test("別のキーからは他人の実行を読めない", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const first = seedConnection(harness, "A");
      const second = harness.keys.create({ name: "B", connectionId: first.connectionId });

      await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(first.token),
        body: JSON.stringify({ text: "A の依頼" }),
      });

      const reply = await harness.app.request(`/v1/replies/${RUN_ID}`, { headers: bearer(second.token) });

      expect(reply.status).toBe(404);
      expect(await reply.json()).toEqual({ error: "run_not_found" });
    } finally {
      harness.cleanup();
    }
  });

  test("終了済みの実行は上流が落ちていても保存値で答える", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { token } = seedConnection(harness);

      await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "止めて" }),
      });

      upstream.setSession({
        sessionId: SESSION_ID,
        spaceId: SPACE_ID,
        status: "stopped",
        queueDepth: 0,
        run: { id: RUN_ID, status: "stopped" },
        messages: [],
      });

      const first = await harness.app.request(`/v1/replies/${RUN_ID}`, { headers: bearer(token) });

      expect(await first.json()).toEqual({ status: "stopped" });

      upstream.fail(true);

      const cached = await harness.app.request(`/v1/replies/${RUN_ID}`, { headers: bearer(token) });

      expect(await cached.json()).toEqual({ status: "stopped" });
    } finally {
      harness.cleanup();
    }
  });

  test("上流が接続先と違う応答を返したら 502", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { token } = seedConnection(harness);

      upstream.setSession({ sessionId: "aaaaaaaaaa", spaceId: SPACE_ID, status: "idle", queueDepth: 0 });

      const posted = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "hello" }),
      });

      expect(posted.status).toBe(502);
      expect(await posted.json()).toEqual({ error: "upstream_mismatch" });
    } finally {
      harness.cleanup();
    }
  });

  test("失効したキーは 401", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { keyId, token } = seedConnection(harness);

      harness.keys.revoke(keyId);

      const response = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "hello" }),
      });

      expect(response.status).toBe(401);
    } finally {
      harness.cleanup();
    }
  });

  test("旧パス (/messages, /replies/:runId) も同じように動く", async () => {
    const upstream = createUpstream();
    const harness = await setup(upstream.fetchImpl);

    try {
      const { token } = seedConnection(harness);

      const posted = await harness.app.request("/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "旧経路" }),
      });

      expect(await posted.json()).toEqual({ runId: RUN_ID });

      upstream.setSession({
        sessionId: SESSION_ID,
        spaceId: SPACE_ID,
        status: "completed",
        queueDepth: 0,
        run: { id: RUN_ID, status: "completed" },
        messages: [{ role: "assistant", text: "OK", assistantId: `${RUN_ID}:0` }],
      });

      const reply = await harness.app.request(`/replies/${RUN_ID}`, { headers: bearer(token) });

      expect(await reply.json()).toEqual({ status: "completed", text: "OK", files: [] });
    } finally {
      harness.cleanup();
    }
  });
});

describe("中継の競合と上流応答の検証", () => {
  test("上流の確認中に失効したキーでは送信しない", async () => {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const startedPromise = new Promise<void>((resolve) => (started = resolve));
    let posts = 0;
    const harness = createHarness({
      fetchImpl: async (_input, init) => {
        if ((init?.method ?? "GET") === "POST") {
          posts += 1;

          return jsonResponse({ sessionId: SESSION_ID, queued: false, runId: RUN_ID }, 202);
        }

        started();
        await gate;

        return jsonResponse({ sessionId: SESSION_ID, spaceId: SPACE_ID, status: "idle", queueDepth: 0 });
      },
    });

    try {
      const { keyId, token } = seedConnection(harness);
      const pending = harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "失効中" }),
      });

      await startedPromise;
      harness.keys.revoke(keyId);
      release();

      const response = await pending;

      expect(response.status).toBe(401);
      expect(posts).toBe(0);
    } finally {
      harness.cleanup();
    }
  });

  test("投稿の応答を待つ間に接続先が消えたら履歴を残さない", async () => {
    let harness!: Harness;
    let connectionId = "";

    harness = createHarness({
      fetchImpl: async (_input, init) => {
        if ((init?.method ?? "GET") === "POST") {
          harness.store.deleteConnection(connectionId);

          return jsonResponse({ sessionId: SESSION_ID, queued: false, runId: RUN_ID }, 202);
        }

        return jsonResponse({ sessionId: SESSION_ID, spaceId: SPACE_ID, status: "idle", queueDepth: 0 });
      },
    });

    try {
      const seeded = seedConnection(harness);
      connectionId = seeded.connectionId;

      const response = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(seeded.token),
        body: JSON.stringify({ text: "削除中" }),
      });

      expect(response.status).toBe(401);
      expect(harness.store.listRuns(10)).toHaveLength(0);
    } finally {
      harness.cleanup();
    }
  });

  test("照会中に次の実行へ進んでも、保存済みの完了結果を返す", async () => {
    const nextRunId = "cccccccccccccccc";
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const startedPromise = new Promise<void>((resolve) => (started = resolve));
    const harness = createHarness({
      fetchImpl: async () => {
        started();
        await gate;

        return jsonResponse({
          sessionId: SESSION_ID,
          spaceId: SPACE_ID,
          status: "running",
          queueDepth: 0,
          run: { id: nextRunId, status: "running" },
        });
      },
    });

    try {
      const { connectionId, keyId, token } = seedConnection(harness);

      harness.store.insertRun({
        runId: RUN_ID,
        connectionId,
        keyId,
        status: "running",
        sessionUrl: `https://agent.example.com/s/${SESSION_ID}?space=${SPACE_ID}`,
        createdAt: NOW,
        updatedAt: NOW,
      });

      const pending = harness.app.request(`/v1/replies/${RUN_ID}`, { headers: bearer(token) });

      await startedPromise;
      // 投稿前処理が完了を保存した後、上流は次の実行へ進んでいる。
      harness.store.updateRun(RUN_ID, "completed", "保存済みの完了", null, NOW);
      release();

      const response = await pending;

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "completed", text: "保存済みの完了", files: [] });
    } finally {
      harness.cleanup();
    }
  });

  test("返信 API の遅れた応答が保存済みの完了を上書きしない", async () => {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const startedPromise = new Promise<void>((resolve) => (started = resolve));
    const harness = createHarness({
      fetchImpl: async () => {
        started();
        await gate;

        return jsonResponse({
          sessionId: SESSION_ID,
          spaceId: SPACE_ID,
          status: "running",
          queueDepth: 0,
          run: { id: RUN_ID, status: "running", toolCalls: [{ done: false, questions: ["?"] }] },
        });
      },
    });

    try {
      const { connectionId, keyId, token } = seedConnection(harness);

      harness.store.insertRun({
        runId: RUN_ID,
        connectionId,
        keyId,
        status: "running",
        sessionUrl: `https://agent.example.com/s/${SESSION_ID}?space=${SPACE_ID}`,
        createdAt: NOW,
        updatedAt: NOW,
      });

      const pending = harness.app.request(`/v1/replies/${RUN_ID}`, { headers: bearer(token) });

      await startedPromise;
      // 返信 API が上流を待つ間に、定期照会が完了と本文を保存する。
      harness.store.updateRun(RUN_ID, "completed", "定期処理の本文", null, NOW);
      release();

      const response = await pending;

      expect(await response.json()).toEqual({ status: "completed", text: "定期処理の本文", files: [] });
      expect(harness.store.getRun(RUN_ID)).toMatchObject({ status: "completed", text: "定期処理の本文" });
    } finally {
      harness.cleanup();
    }
  });

  test("投稿の前に、先行 GET で取得した前回の完了結果を保存する", async () => {
    const oldRunId = "aaaaaaaaaaaaaaaa";
    const newRunId = "bbbbbbbbbbbbbbbb";
    const session = {
      sessionId: SESSION_ID,
      spaceId: SPACE_ID,
      status: "completed",
      queueDepth: 0,
      run: { id: oldRunId, status: "completed" },
      messages: [{ role: "assistant", assistantId: `${oldRunId}:0`, text: "前回の結果" }],
    };
    const harness = createHarness({
      fetchImpl: async (_input, init) =>
        (init?.method ?? "GET") === "POST"
          ? jsonResponse({ sessionId: SESSION_ID, queued: false, runId: newRunId }, 202)
          : jsonResponse(session),
    });

    try {
      const { connectionId, keyId, token } = seedConnection(harness);

      harness.store.insertRun({
        runId: oldRunId,
        connectionId,
        keyId,
        status: "running",
        sessionUrl: `https://agent.example.com/s/${SESSION_ID}?space=${SPACE_ID}`,
        createdAt: NOW,
        updatedAt: NOW,
      });

      const posted = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "次の依頼" }),
      });

      expect(posted.status).toBe(202);
      expect(harness.store.getRun(oldRunId)).toMatchObject({ status: "completed", text: "前回の結果" });
      expect(harness.store.getRun(newRunId)?.status).toBe("running");
    } finally {
      harness.cleanup();
    }
  });

  test("投稿の 202 応答が別の会話を指したら 502", async () => {
    const harness = createHarness({
      fetchImpl: async (_input, init) =>
        (init?.method ?? "GET") === "POST"
          ? jsonResponse({ sessionId: "aaaaaaaaaa", queued: false, runId: RUN_ID }, 202)
          : jsonResponse({ sessionId: SESSION_ID, spaceId: SPACE_ID, status: "idle", queueDepth: 0 }),
    });

    try {
      const { token } = seedConnection(harness);
      const response = await harness.app.request("/v1/messages", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify({ text: "別会話" }),
      });

      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: "upstream_mismatch" });
      expect(harness.store.listRuns(10)).toHaveLength(0);
    } finally {
      harness.cleanup();
    }
  });
});

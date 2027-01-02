// 実 SDK + 偽プロバイダーで、圧縮をまたいで計画がモデルの入力に 1 つだけ残ることを確かめる。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CONTEXT_RESET_CUSTOM_TYPE, type PiSessionEntryLike } from "../src/pi-runtime";
import { createPlanToolDefinitions, latestPlanEntry } from "../src/plan-tool";
import { createSecretMasker } from "../src/redact";
import { createSessionResourceLoader, createSessionSettings } from "../src/session-settings";

type Call = Pick<ToolCall, "name" | "arguments">;
type Step = { calls?: Call[]; tokens?: number };

const planCall = (status: "pending" | "in_progress" | "completed", text = "手順A"): Call => ({
  name: "update_plan",
  arguments: { items: [{ text, status }] },
});
const work: Call = { name: "work", arguments: {} };
const RESTORED = /The latest plan of this run/g;

async function createFixture(t: TestContext, options: { autoCompact?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "u7agent-plan-sdk-"));
  const requests: string[] = [];
  const steps: Step[] = [];
  const run: { id: string | undefined } = { id: undefined };
  let calls = 0;
  const fetchMock = t.mock.method(globalThis, "fetch", () => {
    throw new Error("The plan probe must not make network requests");
  });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(root, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerProvider("plan-probe", {
    api: "plan-probe",
    apiKey: "mock-only",
    baseUrl: "https://example.invalid",
    models: [
      {
        id: "mock",
        name: "Mock",
        reasoning: false,
        input: ["text"],
        contextWindow: 100_000,
        maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, context) {
      // 要約の生成はツールを渡さない。会話の呼び出しだけを台本で進める
      const conversation = JSON.stringify(context).includes('"name":"update_plan"');
      const step: Step = conversation ? (steps.shift() ?? {}) : {};
      if (conversation) requests.push(JSON.stringify(context.messages));
      const tokens = step.tokens ?? 1000;
      const message: AssistantMessage = {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: step.calls
          ? step.calls.map((call) => ({ type: "toolCall" as const, id: `call-${(calls += 1)}`, ...call }))
          : [{ type: "text", text: conversation ? "返答" : "要約" }],
        stopReason: step.calls ? "toolUse" : "stop",
        timestamp: Date.now(),
        usage: {
          input: tokens,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: tokens,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason: step.calls ? "toolUse" : "stop", message });
      stream.end();
      return stream;
    },
  });
  const settingsManager = SettingsManager.inMemory(
    createSessionSettings({ enabled: options.autoCompact === true, reserveTokens: 20_000, keepRecentTokens: 500 }),
  );
  const masker = createSecretMasker([]);
  const resourceLoader = createSessionResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager,
    secretMasker: masker,
    appendSystemPrompt: [],
    activePlanRunId: () => run.id,
  });
  await resourceLoader.reload();
  const sessionManager = SessionManager.inMemory(root);
  const branch = () => sessionManager.getBranch() as unknown as PiSessionEntryLike[];
  const bulky: ToolDefinition = {
    name: "work",
    label: "work",
    description: "Return a long text",
    parameters: Type.Object({}),
    execute: async () => ({ content: [{ type: "text", text: "作業".repeat(2000) }], details: undefined }),
  };
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    modelRuntime,
    model: modelRuntime.getModel("plan-probe", "mock"),
    thinkingLevel: "off",
    resourceLoader,
    settingsManager,
    sessionManager,
    tools: ["update_plan", "work"],
    customTools: [
      bulky,
      ...createPlanToolDefinitions({
        enabled: true,
        sessionId: "session",
        masker,
        host: { activeRunId: () => run.id, latestPlan: () => latestPlanEntry(branch())?.plan },
      }),
    ],
  });
  t.after(async () => {
    session.dispose();
    await rm(root, { recursive: true, force: true });
    assert.equal(fetchMock.mock.callCount(), 0);
  });
  const prompt = async (runId: string, script: Step[]) => {
    run.id = runId;
    steps.push(...script);
    await session.prompt(`依頼 ${runId}`);
  };
  const compactions = () => branch().filter((entry) => entry.type === "compaction").length;
  return { session, sessionManager, requests, prompt, compactions, branch };
}

const restoredCount = (request: string) => request.match(RESTORED)?.length ?? 0;

test("run の途中の自動圧縮と再圧縮の後も、最新の計画が入力に 1 つだけ入る", async (t) => {
  const { requests, prompt, compactions, branch } = await createFixture(t, { autoCompact: true });
  await prompt("run-1", [
    { calls: [planCall("in_progress")] },
    { calls: [work] },
    { calls: [work], tokens: 90_000 },
    { calls: [work] },
    { calls: [work], tokens: 90_000 },
    {},
  ]);

  assert.equal(compactions(), 2);
  assert.equal(restoredCount(requests[1]), 0, "計画が残っている間は補わない");
  assert.equal(restoredCount(requests[3]), 1);
  assert.equal(restoredCount(requests[5]), 1, "再圧縮の後も重ねない");
  assert.match(requests[5], /\[in_progress\] 手順A/);
  assert.equal(
    branch().some((entry) => JSON.stringify(entry).includes("The latest plan of this run")),
    false,
    "補った内容を履歴へ残さない",
  );
});

test("圧縮の後に計画を更新すると、補わずに新しい計画だけが入る", async (t) => {
  const { requests, prompt } = await createFixture(t, { autoCompact: true });
  await prompt("run-1", [
    { calls: [planCall("in_progress")] },
    { calls: [work] },
    { calls: [work], tokens: 90_000 },
    { calls: [planCall("completed")] },
    {},
  ]);
  assert.equal(restoredCount(requests[3]), 1);
  assert.equal(restoredCount(requests[4]), 0);
});

test("手動圧縮の後の別の run には、前の run の計画を補わない", async (t) => {
  const { session, requests, prompt, compactions } = await createFixture(t);
  await prompt("run-1", [{ calls: [planCall("in_progress")] }, { calls: [work] }, {}]);
  await session.compact();
  assert.equal(compactions(), 1);
  await prompt("run-2", [{}]);
  assert.equal(restoredCount(requests.at(-1) ?? ""), 0);
  assert.doesNotMatch(requests.at(-1) ?? "", /手順A/);
});

test("文脈リセットの後は、同じ run の id でも計画が復活しない", async (t) => {
  const { session, sessionManager, requests, prompt } = await createFixture(t);
  await prompt("run-1", [{ calls: [planCall("in_progress")] }, {}]);
  sessionManager.resetLeaf();
  sessionManager.appendCustomEntry(CONTEXT_RESET_CUSTOM_TYPE, { at: Date.now() });
  session.refreshContext();
  await prompt("run-1", [{}]);
  assert.doesNotMatch(requests.at(-1) ?? "", /手順A/);
});

test("同じバッチの後続ツールが走っている間に、計画の結果は履歴へ入っている", async (t) => {
  const { session, prompt, branch } = await createFixture(t);
  let atWorkStart: unknown;
  session.subscribe((event) => {
    if (event.type === "tool_execution_start" && event.toolName === "work") atWorkStart = latestPlanEntry(branch());
  });
  await prompt("run-1", [{ calls: [planCall("in_progress"), work] }, {}]);
  assert.ok(atWorkStart);
});

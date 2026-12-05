// 実 SDK + 偽プロバイダーで、リセット後のモデル入力に旧本文と旧要約が出ないことを確かめる。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createExtensionRuntime,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import { CONTEXT_RESET_CUSTOM_TYPE } from "../src/pi-runtime";
import { createSessionSettings } from "../src/session-settings";

async function createSdkFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "u7agent-context-reset-sdk-"));
  const requests: string[] = [];
  const fetchMock = t.mock.method(globalThis, "fetch", () => {
    throw new Error("The context reset probe must not make network requests");
  });
  const runtime = await ModelRuntime.create({
    authPath: join(root, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerProvider("reset-probe", {
    api: "reset-probe",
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
      requests.push(JSON.stringify(context.messages));
      const message: AssistantMessage = {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [{ type: "text", text: "返答" }],
        stopReason: "stop",
        timestamp: Date.now(),
        usage: {
          input: 4000,
          output: 100,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 4100,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason: "stop", message });
      stream.end();
      return stream;
    },
  });
  const resourceLoader: ResourceLoader = {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => "Reset probe",
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
  const sessionManager = SessionManager.inMemory(root);
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    modelRuntime: runtime,
    model: runtime.getModel("reset-probe", "mock"),
    thinkingLevel: "off",
    resourceLoader,
    settingsManager: SettingsManager.inMemory({
      ...createSessionSettings({ enabled: false }),
      retry: { enabled: false },
      cacheWarming: "off",
    }),
    sessionManager,
    tools: [],
  });
  t.after(async () => {
    session.dispose();
    await rm(root, { recursive: true, force: true });
    assert.equal(fetchMock.mock.callCount(), 0);
  });
  return { session, sessionManager, requests };
}

/** BFF の `resetContext` が SDK へ行う 3 手と同じ */
function resetContext(session: AgentSession, sessionManager: SessionManager): void {
  sessionManager.resetLeaf();
  sessionManager.appendCustomEntry(CONTEXT_RESET_CUSTOM_TYPE, { at: Date.now() });
  session.refreshContext();
}

test("リセット後の次の入力に、旧の質問と旧の返答は含まれない", async (t) => {
  const { session, sessionManager, requests } = await createSdkFixture(t);
  await session.prompt("旧の質問");
  assert.equal(session.getContextUsage()?.tokens, 4100, "リセット前は直前の応答の実測がゲージになる");

  resetContext(session, sessionManager);
  assert.equal(session.messages.length, 0);
  assert.notEqual(session.getContextUsage()?.tokens, 4100, "リセット前のゲージの値を引き継がない");
  await session.prompt("新しい質問");

  assert.equal(requests.length, 2);
  assert.match(requests[0], /旧の質問/);
  assert.doesNotMatch(requests[1], /旧の質問|返答/, "旧の発言はモデルへ渡らない");
  assert.match(requests[1], /新しい質問/);
  const conversation = sessionManager
    .getEntries()
    .flatMap((entry) => (entry.type === "message" ? [entry.message.role] : []))
    .filter((role) => role === "user" || role === "assistant");
  assert.equal(conversation.length, 4, "旧履歴は残る");
});

test("リセット後の次の入力に、旧の圧縮要約も含まれない", async (t) => {
  const { session, sessionManager, requests } = await createSdkFixture(t);
  await session.prompt("旧の質問");
  const firstKept = sessionManager.getBranch().find((entry) => entry.type === "message");
  assert.ok(firstKept);
  sessionManager.appendCompaction("旧の要約", firstKept.id, 1000);
  session.refreshContext();
  await session.prompt("要約後の質問");
  assert.match(requests[1], /旧の要約/, "リセット前は要約がモデルへ渡る");

  resetContext(session, sessionManager);
  await session.prompt("新しい質問");

  assert.doesNotMatch(requests[2], /旧の要約|旧の質問|要約後の質問/, "要約も境界より前の発言も渡らない");
  assert.match(requests[2], /新しい質問/);
});

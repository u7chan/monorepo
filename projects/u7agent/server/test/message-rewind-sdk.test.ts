// 実 SDK + 偽プロバイダーで、送り直し後のモデル入力から旧ターンが消えることを確かめる。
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
import { MESSAGE_REWIND_CUSTOM_TYPE, discardAppendedEntry } from "../src/pi-runtime";
import { createSessionSettings } from "../src/session-settings";

async function createSdkFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "u7agent-message-rewind-sdk-"));
  const requests: string[] = [];
  const fetchMock = t.mock.method(globalThis, "fetch", () => {
    throw new Error("The message rewind probe must not make network requests");
  });
  const runtime = await ModelRuntime.create({
    authPath: join(root, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerProvider("rewind-probe", {
    api: "rewind-probe",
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
    getSystemPrompt: () => "Rewind probe",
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
    model: runtime.getModel("rewind-probe", "mock"),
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

/** BFF の `rewindAndPost` が SDK へ行う 3 手と同じ */
function rewind(session: AgentSession, sessionManager: SessionManager) {
  const target = [...sessionManager.getBranch()]
    .reverse()
    .find((entry) => entry.type === "message" && (entry.message as { role?: string } | undefined)?.role === "user");
  assert.ok(target);
  if (target.parentId) sessionManager.branch(target.parentId);
  else sessionManager.resetLeaf();
  const markerId = sessionManager.appendCustomEntry(MESSAGE_REWIND_CUSTOM_TYPE, { at: Date.now() });
  session.refreshContext();
  return markerId;
}

test("送り直し後の次の入力に、取り消した発言と応答は含まれない", async (t) => {
  const { session, sessionManager, requests } = await createSdkFixture(t);
  await session.prompt("途中送信");

  const markerId = rewind(session, sessionManager);
  assert.equal(session.messages.filter((message) => message.role !== "system").length, 0, "旧ターンは文脈から消える");
  await session.prompt("完成版");

  assert.equal(requests.length, 2);
  assert.match(requests[0], /途中送信/);
  assert.doesNotMatch(requests[1], /途中送信|返答/, "旧の発言はモデルへ渡らない");
  assert.match(requests[1], /完成版/);
  assert.ok(
    sessionManager.getBranch().some((entry) => entry.id === markerId),
    "marker は現行ブランチに残る",
  );
  const old = sessionManager
    .getEntries()
    .filter((entry) => entry.type === "message" && JSON.stringify(entry.message).includes("途中送信"));
  assert.equal(old.length, 1, "旧 entry は session.jsonl に残る");
});

test("保存に失敗した巻き戻しは marker を取り除き、元の枝で続けられる", async (t) => {
  const { session, sessionManager, requests } = await createSdkFixture(t);
  await session.prompt("旧の質問");
  const leaf = sessionManager.getLeafId();
  const entryCount = sessionManager.getEntries().length;

  const markerId = rewind(session, sessionManager);
  assert.equal(session.messages.filter((message) => message.role !== "system").length, 0);
  assert.equal(discardAppendedEntry(sessionManager, markerId, leaf), true, "固定版の SDK の内部で外せる");
  session.refreshContext();

  assert.equal(sessionManager.getEntries().length, entryCount, "marker は entry 列に残らない");
  assert.equal(sessionManager.getEntry(markerId), undefined);
  assert.equal(sessionManager.getLeafId(), leaf);
  assert.equal(session.messages.filter((message) => message.role !== "system").length, 2);
  await session.prompt("続きの質問");
  assert.match(requests[1], /旧の質問/, "取り除いた後は元の文脈がモデルへ渡る");
});

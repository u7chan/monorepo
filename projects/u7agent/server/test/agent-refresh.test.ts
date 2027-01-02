// クリアと選び直しで、会話のエージェントを今の定義に揃える。Model / Effort と、許可していない操作は変えない。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { sameAgentSnapshot, type AgentSnapshot } from "../src/agent-snapshot";
import { createAgentCatalog } from "../src/agents";
import type { SandboxCopyClient, SandboxWorkspaceClient } from "../src/sandbox/client";
import { SessionStore, type SessionRecord } from "../src/sessions";
import { sessionMetaPath } from "../src/session-store";
import { createStubPi, waitFor } from "./stub-pi";

const SPACE = "default";
const GITHUB = "github_pull_request";

const workspace = {
  createDir: async (path: string) => ({ path }),
  listFiles: async (path: string) => ({ path: path || ".", entries: [], truncated: false }),
} as unknown as SandboxWorkspaceClient;
const copySandbox: SandboxCopyClient = {
  copyDirectory: async (_from: string, to: string) => ({ path: to }),
};

async function createFixture(t: TestContext, toolNames: string[] = ["read"]) {
  const storeDir = await mkdtemp(join(tmpdir(), "u7agent-agent-refresh-"));
  const catalog = createAgentCatalog();
  const agent = catalog.createAgent({ name: "開発", systemPrompt: "以前の本文", toolNames, commonSkillNames: ["old"] });
  const pi = createStubPi();
  const stores: SessionStore[] = [];
  const open = async () => {
    const store = new SessionStore({
      pi,
      catalog,
      storeDir,
      workspace,
      copySandbox,
      capabilities: { getCapabilities: async () => ["no-follow-parents-v1", "copy-dir-v1"] },
      rootCwd: "/tmp/project",
    });
    await store.init();
    stores.push(store);
    return store;
  };
  t.after(async () => {
    for (const store of stores) await store.close();
    await rm(storeDir, { recursive: true, force: true });
  });
  const store = await open();
  const record = await store.create({ agentId: agent.id });
  const meta = async () => JSON.parse(await readFile(sessionMetaPath(record.id, storeDir), "utf8"));
  const update = (input: Parameters<typeof catalog.updateAgent>[1]) => catalog.updateAgent(agent.id, input);
  return { store, record, catalog, agent, pi, open, meta, update, storeDir };
}

async function runTurn(store: SessionStore, record: SessionRecord, text: string): Promise<void> {
  store.postMessage(record, text);
  await waitFor(() => store.statusOf(record) === "completed", 3000, `run: ${text}`);
}

const resetContext = (store: SessionStore, record: SessionRecord) =>
  store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });

const clearHistory = (store: SessionStore, id: string, expectHistoryGeneration = "") =>
  store.clearHistory(id, { expectHistoryGeneration, expectSpaceId: SPACE });

const LATEST = {
  systemPrompt: "新しい本文",
  toolNames: ["read", GITHUB],
  commonSkillNames: ["new"],
  allowNaturalInvocationFile: false,
  model: { provider: "stub", id: "stub-plain" },
  thinkingLevel: "off",
};

test("コンテキストをクリアすると、同じエージェントの今の定義で次の送信が動き、履歴と Model / Effort は残る", async (t) => {
  const { store, record, pi, open, meta, update } = await createFixture(t);
  await runTurn(store, record, "旧の質問");
  const before = store.payload(record);
  update(LATEST);
  assert.equal(store.payload(record).githubPublish, undefined, "クリアするまでは以前の定義のまま");

  assert.deepEqual(await resetContext(store, record), { sessionId: record.id, status: "completed" });

  const after = store.payload(record);
  assert.deepEqual(after.agent?.toolNames, ["read", GITHUB]);
  assert.equal(after.model, before.model);
  assert.equal(after.thinkingLevel, before.thinkingLevel);
  assert.equal(after.githubPublish, false, "増えた PR 作成は、オフのまま切り替えられる");
  const input = pi.createInputs.at(-1);
  assert.deepEqual(input?.toolNames, ["read", GITHUB]);
  assert.deepEqual(input?.commonSkillNames, ["new"]);
  assert.equal(input?.allowNaturalInvocationFile, false);
  assert.match(input?.promptSnapshot?.agent ?? "", /新しい本文/);

  await runTurn(store, record, "新しい質問");
  const history = store.history(record, {});
  assert.ok(history.ok);
  assert.deepEqual(
    history.page.items.map((item) => (item.kind === "message" ? item.text : item.kind)),
    ["旧の質問", "スタブの返答です", "context-reset", "新しい質問", "スタブの返答です"],
  );
  await store.close();

  assert.deepEqual((await meta()).agent.toolNames, ["read", GITHUB]);
  const restarted = await open();
  const restored = await restarted.resolve(record.id);
  assert.ok(restored);
  assert.match(restored.promptSnapshot.agent, /新しい本文/);
  assert.deepEqual(
    restarted.payload(restored).messages.map((message) => message.text),
    ["新しい質問", "スタブの返答です"],
  );
});

test("定義が変わっていなければ、クリアで SDK を作り直さない", async (t) => {
  const { store, record, pi } = await createFixture(t);
  await runTurn(store, record, "質問");
  const creates = pi.createInputs.length;
  await resetContext(store, record);
  assert.equal(pi.createInputs.length, creates);
});

test("削除済みのエージェントの会話は、今のスナップショットのままクリアできる", async (t) => {
  const { store, record, catalog, agent, open } = await createFixture(t);
  await runTurn(store, record, "質問");
  const snapshot = { agent: record.agent, prompt: record.promptSnapshot };
  catalog.removeAgent(agent.id);

  assert.deepEqual(await resetContext(store, record), { sessionId: record.id, status: "completed" });
  assert.deepEqual({ agent: record.agent, prompt: record.promptSnapshot }, snapshot);

  assert.equal((await clearHistory(store, record.id))?.changed, true);
  await store.close();
  const restored = await (await open()).resolve(record.id);
  assert.ok(restored);
  assert.deepEqual({ agent: restored.agent, prompt: restored.promptSnapshot }, snapshot);
});

test("PR 作成が外れた定義を反映すると許可もオフになり、後で戻しても勝手にオンにならない", async (t) => {
  const { store, record, meta, update } = await createFixture(t, ["read", GITHUB]);
  await store.setGithubPublish(record, true);
  await runTurn(store, record, "質問");
  update({ toolNames: ["read"] });
  await resetContext(store, record);
  assert.equal(store.payload(record).githubPublish, undefined);
  assert.equal((await meta()).githubPublish, undefined);

  update({ toolNames: ["read", GITHUB] });
  await store.changeAgent(record, { agentId: record.agentId, expectSpaceId: SPACE });
  assert.equal(store.payload(record).githubPublish, false);
});

test("PR 作成が残る定義では、許可のオンをクリアの後も保つ", async (t) => {
  const { store, record, meta, update } = await createFixture(t, ["read", GITHUB]);
  await store.setGithubPublish(record, true);
  await runTurn(store, record, "質問");
  update({ systemPrompt: "新しい本文" });
  await resetContext(store, record);
  assert.equal(store.payload(record).githubPublish, true);
  assert.deepEqual((await meta()).githubPublish, [GITHUB]);
});

test("読み取りだけでも切り替えられ、GitHub のツールが増えた定義を反映するとオフに戻る", async (t) => {
  const { store, record, update } = await createFixture(t, ["read", "github_read"]);
  assert.equal(store.payload(record).githubPublish, false);
  await store.setGithubPublish(record, true);
  const apply = () => store.changeAgent(record, { agentId: record.agentId, expectSpaceId: SPACE });

  update({ toolNames: ["github_read"] });
  assert.equal((await apply()).githubPublish, true, "GitHub のツールが同じなら保つ");
  update({ toolNames: ["github_read", GITHUB] });
  assert.equal((await apply()).githubPublish, false, "増えたツールを勝手にオンにしない");
});

test("許可した後にアプリの更新で GitHub のツールが増えた会話は、次に開いたときオフに戻る", async (t) => {
  const all = [GITHUB, "github_read", "github_comment", "github_review", "github_issue"];
  for (const [saved, toolNames, expected] of [
    [true, undefined, false],
    [true, [GITHUB], true],
    [[GITHUB], undefined, false],
    [all, undefined, true],
    [["github_read"], all, false],
    ["yes", [GITHUB], false],
  ] as const) {
    const { store, record, open, meta, storeDir } = await createFixture(t);
    await runTurn(store, record, "質問");
    await store.close();
    const value = await meta();
    const agent = { ...value.agent, toolNames };
    await writeFile(sessionMetaPath(record.id, storeDir), JSON.stringify({ ...value, agent, githubPublish: saved }));
    const restarted = await open();
    const restored = await restarted.resolve(record.id);
    assert.ok(restored);
    assert.equal(restarted.payload(restored).githubPublish, expected, JSON.stringify([saved, toolNames]));
  }
});

test("文脈が空の会話は、同じエージェントの選び直しで今の定義になる", async (t) => {
  const { store, record, pi, update } = await createFixture(t);
  update(LATEST);
  const generation = record.agentGeneration;
  const payload = await store.changeAgent(record, { agentId: record.agentId, expectSpaceId: SPACE });
  assert.deepEqual(payload.agent?.toolNames, ["read", GITHUB]);
  assert.throws(
    () => store.postMessage(record, "以前の定義で展開した送信", { expectAgentGeneration: generation }),
    (error: { statusCode?: number }) => error.statusCode === 409,
  );
  const creates = pi.createInputs.length;
  await store.changeAgent(record, { agentId: record.agentId, expectSpaceId: SPACE });
  assert.equal(pi.createInputs.length, creates, "もう差が無ければ何もしない");
});

test("定義の反映だけに失敗したら、クリアは残して失敗を伝え、選び直しでやり直せる", async (t) => {
  const { store, record, pi, update } = await createFixture(t);
  await runTurn(store, record, "質問");
  update(LATEST);
  const original = pi.createSession.bind(pi);
  pi.createSession = async () => {
    throw new Error("sdk");
  };
  const result = await resetContext(store, record);
  pi.createSession = original;

  assert.equal(result.agentRefreshFailed, true);
  assert.deepEqual(store.payload(record).messages, [], "クリアは成立している");
  assert.deepEqual(store.payload(record).agent?.toolNames, ["read"], "半端に新しい定義を見せない");
  await store.changeAgent(record, { agentId: record.agentId, expectSpaceId: SPACE });
  assert.deepEqual(store.payload(record).agent?.toolNames, ["read", GITHUB]);
  await runTurn(store, record, "続き");
});

test("反映を待っている間の送信は断り、終わると新しい定義で送れる", async (t) => {
  const { store, record, pi, update } = await createFixture(t);
  await runTurn(store, record, "質問");
  update(LATEST);
  const original = pi.createSession.bind(pi);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  pi.createSession = async (input) => {
    enter();
    await gate;
    return original(input);
  };
  const resetting = resetContext(store, record);
  await entered;
  assert.throws(
    () => store.postMessage(record, "途中の送信"),
    (error: { statusCode?: number }) => error.statusCode === 409,
  );
  release();
  await resetting;
  await runTurn(store, record, "後の送信");
});

test("反映中に入った削除が中断しても、メモリと保存した定義が食い違わない", async (t) => {
  for (const at of ["SDK の作成中", "meta の書き込み待ち"]) {
    await t.test(at, async (t) => {
      const { store, record, pi, meta, update } = await createFixture(t);
      await runTurn(store, record, "質問");
      update(LATEST);
      const original = pi.createSession.bind(pi);
      let deletion: Promise<boolean> | undefined;
      const startDeletion = () => {
        deletion = store.deleteSession(record.id, { expectSpaceId: "other" });
      };
      pi.createSession = async (input) => {
        if (at === "SDK の作成中") startDeletion();
        const created = await original(input);
        // 呼び出し側が作成の結果を受け取り、保存を予約した後に削除を始める
        if (at !== "SDK の作成中") setTimeout(startDeletion, 0);
        return created;
      };
      const result = await resetContext(store, record);
      pi.createSession = original;
      if (!deletion) await waitFor(() => deletion !== undefined, 1000, "deletion");
      assert.equal(await deletion, false, "別スペースの指定なので削除は中断する");

      assert.deepEqual((await meta()).agent.toolNames, store.payload(record).agent?.toolNames);
      assert.deepEqual(store.payload(record).messages, [], "クリアは成立している");
      if (at === "SDK の作成中") assert.equal(result.agentRefreshFailed, true);
      await runTurn(store, record, "続き");
    });
  }
});

test("会話履歴をクリアすると、開いていてもいなくても今の定義になり、Model / Effort は残る", async (t) => {
  for (const loaded of [true, false]) {
    await t.test(loaded ? "開いている会話" : "未ロードの会話", async (t) => {
      const fixture = await createFixture(t, ["read", GITHUB]);
      const { record, meta, update } = fixture;
      let { store } = fixture;
      await store.setGithubPublish(record, true);
      await runTurn(store, record, "質問");
      const before = store.payload(record);
      if (!loaded) {
        await store.close();
        store = await fixture.open();
      }
      update({ ...LATEST, toolNames: ["read"] });
      const seen: unknown[] = [];
      if (loaded) {
        store.subscribe(record, `${record.generation}:${record.seq}`, (entry) => {
          if (entry.type === "resync") seen.push((entry.data as { agent?: { toolNames?: string[] } }).agent?.toolNames);
        });
      }

      assert.equal((await clearHistory(store, record.id))?.changed, true);

      if (loaded) assert.deepEqual(seen, [["read"]], "購読中の画面にも新しい定義が届く");
      const saved = await meta();
      assert.deepEqual(saved.agent.toolNames, ["read"]);
      assert.match(saved.promptSnapshot.agent, /新しい本文/);
      assert.equal(saved.githubPublish, undefined, "外れた PR 作成の許可を残さない");
      const reopened = await store.resolve(record.id);
      assert.ok(reopened);
      const after = store.payload(reopened);
      assert.equal(after.model, before.model);
      assert.equal(after.thinkingLevel, before.thinkingLevel);
      assert.deepEqual(after.messages, []);
    });
  }
});

test("空の会話でも、定義が古ければ履歴のクリアで反映し、揃っていれば変更なしを返す", async (t) => {
  const { store, record, meta, update } = await createFixture(t);
  assert.equal((await clearHistory(store, record.id))?.changed, false);
  update(LATEST);
  const cleared = await clearHistory(store, record.id);
  assert.equal(cleared?.changed, true);
  assert.deepEqual((await meta()).agent.toolNames, ["read", GITHUB]);
  assert.equal((await clearHistory(store, record.id, cleared.historyGeneration))?.changed, false);
});

test("定義の比較は並びと省略の差を無視し、未指定とすべてオフは区別する", () => {
  const snapshot = (agent: Partial<AgentSnapshot["agent"]>, prompt = "本文"): AgentSnapshot => ({
    agent: { id: "a", name: "開発", description: "", ...agent },
    promptSnapshot: { agent: prompt },
  });
  assert.ok(sameAgentSnapshot(snapshot({ toolNames: ["a", "b"] }), snapshot({ toolNames: ["b", "a"] })));
  assert.ok(sameAgentSnapshot(snapshot({}), snapshot({ allowNaturalInvocationFile: true })));
  assert.ok(!sameAgentSnapshot(snapshot({}), snapshot({ toolNames: [] })));
  assert.ok(!sameAgentSnapshot(snapshot({}), snapshot({ builtinSkillNames: [] })));
  assert.ok(!sameAgentSnapshot(snapshot({}), snapshot({}, "別の本文")));
});

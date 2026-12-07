// GitHub 同期の BFF API を、同じワークスペースを持つサンドボックスと通信しない GitHub の応答でつないで
// 検証する。確認した版だけの反映、開いたままの会話への反映、許可リストとバックアップの扱いを固定する。

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBffApp } from "../src/app";
import { discoverSessionFileSkills } from "../src/file-skills";
import { createSandboxToolClient } from "../src/sandbox/client";
import { createSandboxService } from "../src/sandbox/service";
import type { SkillSource, SkillSourcePreview } from "../src/schema";
import { githubSkillRef } from "../src/skill-source";
import { fakeGithub, repositoryZip, skillText, type FakeRepository } from "./github-fixtures";
import { asPiBff, createStubPi } from "./stub-pi";

const TOKEN = "test-sandbox-token-0123456789abcdef";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const URL_SKILLS = "https://github.com/example/skills";

function repository(overrides: Partial<FakeRepository> = {}): FakeRepository {
  return {
    id: 101,
    owner: "example",
    repo: "skills",
    head: SHA_A,
    archives: {
      [SHA_A]: repositoryZip({ "alpha/SKILL.md": skillText("alpha", "version A\n") }),
      [SHA_B]: repositoryZip({
        "alpha/SKILL.md": skillText("alpha", "version B\n"),
        "beta/SKILL.md": skillText("beta"),
      }),
    },
    ...overrides,
  };
}

async function setup(repositories: FakeRepository[] = [repository()]) {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skill-sources-api-"));
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const client = createSandboxToolClient({
    baseUrl: "http://sandbox.test",
    token: TOKEN,
    fetchImpl: ((url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      service.app.request(String(url), init)) as typeof fetch,
  });
  const github = fakeGithub(repositories);
  const bff = await createBffApp({
    cwd: root,
    sessionStoreDir: null,
    pi: asPiBff(createStubPi()),
    workspace: client,
    skillSandbox: client,
    skillArchiveSandbox: client,
    skillSourceSandbox: client,
    githubFetch: github.fetch,
  });
  return { ...bff, root, client, github, repositories };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function call<T>(
  { app }: Setup,
  path: string,
  method = "GET",
  body?: unknown,
): Promise<{ status: number; body: T & { error?: string } }> {
  const response = await app.request(path, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T & { error?: string } };
}

const check = (env: Setup, body: { url: string } | { repoId: number }) =>
  call<SkillSourcePreview>(env, "/api/skills/sources/preview", "POST", body);
const confirm = (env: Setup, token: string) => call<SkillSource>(env, "/api/skills/sources/apply", "POST", { token });
const listSources = async (env: Setup) =>
  (await call<{ sources: SkillSource[] }>(env, "/api/skills/sources")).body.sources;
const unsync = (env: Setup, source: SkillSource) =>
  call<object>(env, `/api/skills/sources?repoId=${source.repoId}&revision=${source.revision}`, "DELETE");

async function importSource(env: Setup, url = URL_SKILLS): Promise<SkillSource> {
  const checked = await check(env, { url });
  assert.equal(checked.status, 200, checked.body.error);
  const applied = await confirm(env, checked.body.token);
  assert.equal(applied.status, 200, applied.body.error);
  return applied.body;
}

const managedAlpha = (env: Setup) => join(env.root, ".u7agent/skill-sources/repos/101/skills/alpha/SKILL.md");

test("URL の形式違反・非公開・取得失敗では登録せず、URL の形式違反は GitHub へ問い合わせない", async () => {
  const env = await setup([repository(), repository({ id: 202, repo: "secret", private: true })]);
  try {
    for (const url of [
      "http://github.com/example/skills",
      "https://example.com/example/skills",
      "https://github.com/example/skills/tree/main",
      "https://github.com/example/skills?ref=main",
      "git@github.com:example/skills.git",
    ]) {
      assert.equal((await check(env, { url })).status, 400, url);
    }
    assert.equal(env.github.requests.length, 0);

    const hidden = await check(env, { url: "https://github.com/example/secret" });
    assert.equal(hidden.status, 400);
    assert.match(hidden.body.error ?? "", /非公開/);
    assert.equal((await check(env, { url: "https://github.com/example/missing" })).status, 404);

    for (const [fragment, upstream, expected] of [
      ["api.github.com", 500, 502],
      ["api.github.com", 301, 409],
      ["/commits/", 409, 400],
      ["codeload", 429, 429],
      ["codeload", 404, 404],
    ] as const) {
      env.github.failures.set(fragment, upstream);
      assert.equal((await check(env, { url: URL_SKILLS })).status, expected, `${fragment} ${upstream}`);
      env.github.failures.clear();
    }
    assert.deepEqual(await listSources(env), []);

    for (const request of env.github.requests) {
      assert.match(request.url, /^https:\/\/(api|codeload)\.github\.com\//);
      assert.equal(request.redirect, "manual");
      assert.equal(request.headers.has("authorization"), false);
      assert.equal(request.headers.has("cookie"), false);
    }
  } finally {
    await env.close();
  }
});

test("反映するのは確認したコミットだけで、ID が変わった同期元は反映の確認に進まない", async () => {
  const env = await setup();
  try {
    const checked = await check(env, { url: `${URL_SKILLS}.git` });
    assert.deepEqual(
      [checked.body.mode, checked.body.commit, checked.body.skills.map((skill) => skill.name)],
      ["new", SHA_A, ["alpha"]],
    );
    assert.deepEqual(await listSources(env), [], "確認だけでは登録しない");

    env.repositories[0]!.head = SHA_B;
    const requests = env.github.requests.length;
    const applied = await confirm(env, checked.body.token);
    assert.equal(env.github.requests.length, requests, "確定では取得し直さない");
    assert.deepEqual([applied.body.commit, applied.body.skillNames], [SHA_A, ["alpha"]]);
    assert.match(await readFile(managedAlpha(env), "utf8"), /version A/);
    assert.equal((await confirm(env, checked.body.token)).status, 409);

    // 登録済みの URL の取り込みは、同じ同期元の同期の確認になる
    const again = await check(env, { url: URL_SKILLS });
    assert.deepEqual([again.body.mode, again.body.currentCommit, again.body.commit], ["sync", SHA_A, SHA_B]);

    const [source] = await listSources(env);
    env.repositories[0]!.id = 999;
    const recreated = await check(env, { repoId: 101 });
    assert.equal(recreated.status, 409);
    assert.match(recreated.body.error ?? "", /ID が登録時と異なる/);
    env.repositories.length = 0;
    assert.equal((await check(env, { repoId: 101 })).status, 404);
    assert.deepEqual(await listSources(env), [source]);
    assert.match(await readFile(managedAlpha(env), "utf8"), /version A/);
    assert.equal((await unsync(env, source!)).status, 204, "上流が消えても解除できる");
    assert.equal((await check(env, { repoId: 101 })).status, 404);
  } finally {
    await env.close();
  }
});

test("開いたままの会話は、次のスキル一覧と明示起動で現在の同期状態を使う", async () => {
  const env = await setup();
  try {
    const session = await call<{ sessionId: string }>(env, "/api/sessions", "POST", {});
    const sessionId = session.body.sessionId;
    const listed = async () =>
      (
        await call<{ skills: { name: string; disableModelInvocation: boolean; source?: object }[] }>(
          env,
          `/api/sessions/${sessionId}/skills`,
        )
      ).body.skills.filter((skill) => skill.source);
    const sent = async (text: string) => {
      assert.equal((await call(env, `/api/sessions/${sessionId}/messages`, "POST", { text })).status, 202);
      const payload = await call<{ messages: { role: string; text: string }[] }>(env, `/api/sessions/${sessionId}`);
      return payload.body.messages.filter((message) => message.role === "user").at(-1)!.text;
    };

    assert.deepEqual(await listed(), []);
    await importSource(env);
    assert.deepEqual(
      (await listed()).map((skill) => [skill.name, skill.disableModelInvocation, skill.source]),
      [["alpha", true, { repoId: 101, owner: "example", repo: "skills" }]],
    );
    const first = await sent("/skill:alpha 引数");
    assert.ok(first.startsWith(`<skill name="alpha" location="${managedAlpha(env)}">`), first);
    assert.match(first, /version A/);
    assert.ok(first.endsWith("</skill>\n\n引数"), first);

    env.repositories[0]!.head = SHA_B;
    const checked = await check(env, { repoId: 101 });
    const updated = await confirm(env, checked.body.token);
    assert.match(await sent("/skill:alpha"), /version B/);

    assert.equal((await unsync(env, updated.body)).status, 204);
    assert.deepEqual(await listed(), []);
    assert.equal(await sent("/skill:alpha"), "/skill:alpha", "解除後は展開しない");
  } finally {
    await env.close();
  }
});

test("同期スキルは SDK のスキル一覧に渡さず、起動モードの設定に依らず明示起動だけになる", async () => {
  const env = await setup();
  try {
    await importSource(env);
    const composed = await discoverSessionFileSkills(env.client, {
      rootCwd: env.root,
      relativeCwd: "",
      allowNaturalInvocationFile: true,
    });
    const row = composed.response.skills.find((item) => item.name === "alpha");
    assert.equal(row?.disableModelInvocation, true);
    assert.equal(
      composed.skills.some((skill) => skill.name === "alpha"),
      false,
    );
  } finally {
    await env.close();
  }
});

test("許可リストは同期元の ID まで指す指定だけが効き、手動の同名や別の同期元へ引き継がない", async () => {
  const other = repository({ id: 202, repo: "other", archives: { [SHA_A]: repository().archives[SHA_A]! } });
  const env = await setup([repository(), other]);
  try {
    const createAgent = async (commonSkillNames?: string[]) =>
      (
        await call<{ agent: { id: string } }>(env, "/api/agents", "POST", {
          name: "agent",
          ...(commonSkillNames ? { commonSkillNames } : {}),
        })
      ).body.agent.id;
    const visible = async (agentId: string) =>
      (
        await call<{ skills: { name: string; scope: string }[] }>(env, `/api/skills/session?agentId=${agentId}`)
      ).body.skills
        .filter((skill) => skill.scope === "user")
        .map((skill) => skill.name);
    const legacy = await createAgent(["alpha"]);
    const unrestricted = await createAgent();
    const pinned = await createAgent([githubSkillRef(101, "alpha")]);

    const source = await importSource(env);
    assert.deepEqual(await visible(legacy), [], "名前だけの指定は同期スキルを選ばない");
    assert.deepEqual(await visible(unrestricted), ["alpha"]);
    assert.deepEqual(await visible(pinned), ["alpha"]);

    assert.equal((await unsync(env, source)).status, 204);
    await importSource(env, "https://github.com/example/other");
    assert.deepEqual(await visible(pinned), [], "別の同期元の同名へは引き継がない");

    const [replacement] = await listSources(env);
    assert.equal((await unsync(env, replacement!)).status, 204);
    const manual = await call(env, "/api/skills/files", "POST", { name: "alpha", description: "手動", body: "x\n" });
    assert.equal(manual.status, 201);
    assert.deepEqual(await visible(pinned), [], "手動の同名へは引き継がない");
    assert.deepEqual(await visible(legacy), ["alpha"]);
  } finally {
    await env.close();
  }
});

test("バックアップは手動スキルだけを持ち、同期の指定は復元で保って未登録を差分に出す", async () => {
  const env = await setup();
  try {
    const manual = await call(env, "/api/skills/files", "POST", { name: "mine", description: "手動", body: "x\n" });
    assert.equal(manual.status, 201);
    const source = await importSource(env);
    const ref = githubSkillRef(101, "alpha");
    await call(env, "/api/agents", "POST", { name: "agent", commonSkillNames: [ref, "mine"] });
    const exported = await env.app.request("/api/backup/export?targets=agents&targets=skills");
    assert.equal(exported.status, 200);
    const archive = new Uint8Array(await exported.arrayBuffer());
    const restore = (query: string) =>
      env.app.request(`/api/backup/restore${query}`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: archive,
      });
    type Plan = {
      blocked: boolean;
      plans: { target: string; counts: { total?: number }; warnings: { code: string; name?: string }[] }[];
    };
    const plan = async () => (await (await restore("?dryRun=true")).json()) as Plan;
    const warningsOf = (body: Plan) => body.plans.flatMap((item) => item.warnings);

    assert.deepEqual(warningsOf(await plan()), []);
    assert.equal((await unsync(env, source)).status, 204);
    const missing = await plan();
    assert.equal(missing.blocked, false);
    assert.deepEqual(warningsOf(missing), [{ code: "synced_skill_not_found", name: "alpha" }]);

    const restored = await restore("");
    assert.equal(restored.status, 200);
    const agents = await call<{ agents: { name: string; commonSkillNames?: string[] }[] }>(env, "/api/agents");
    assert.deepEqual(agents.body.agents.find((agent) => agent.name === "agent")?.commonSkillNames, [ref, "mine"]);
    assert.deepEqual(await listSources(env), [], "復元は同期元を作らない");
  } finally {
    await env.close();
  }
});

test("同期中の同名を含むバックアップは、復元の確認で止める", async () => {
  const env = await setup();
  try {
    const manual = await call(env, "/api/skills/files", "POST", { name: "alpha", description: "手動", body: "x\n" });
    assert.equal(manual.status, 201);
    const exported = await env.app.request("/api/backup/export?targets=skills");
    const archive = new Uint8Array(await exported.arrayBuffer());
    const preview = await env.client.previewSkillDelete(".agents/skills/alpha/SKILL.md");
    await env.client.deleteSkillFolder(".agents/skills/alpha/SKILL.md", preview.treeVersion);
    await importSource(env);

    const response = await env.app.request("/api/backup/restore?dryRun=true", {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: archive,
    });
    const plan = (await response.json()) as {
      blocked: boolean;
      plans: { blocker: { code: string; names?: string[] } | null }[];
    };
    assert.equal(plan.blocked, true);
    assert.deepEqual([plan.plans[0]!.blocker?.code, plan.plans[0]!.blocker?.names], ["skill_synced", ["alpha"]]);
  } finally {
    await env.close();
  }
});

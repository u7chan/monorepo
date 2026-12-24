// GitHub 同期の画面の流れ (確認 → 反映) と、同期スキルを手動の共通スキルと取り違えないこと。

import assert from "node:assert/strict";
import test from "node:test";
import { filterFileSkills } from "../src/lib/fileSkills";
import { replaceableSkillNames } from "../src/lib/skillArchive";
import {
  createSkillSourceFlow,
  groupSkillsBySource,
  skillSourceSummary,
  type SkillSourceDeps,
} from "../src/lib/skillSources";
import { skillUsageByPath, skillUsageCount } from "../src/lib/skillUsage";
import type { AgentDef, FileSkillInfo, PreviewSkillSourceBody, SkillSource, SkillSourcePreview } from "../src/types";

const PREVIEW: SkillSourcePreview = {
  token: "token-1",
  mode: "new",
  repoId: 101,
  owner: "example",
  repo: "skills",
  url: "https://github.com/example/skills",
  commit: "a".repeat(40),
  skills: [{ name: "alpha", description: "alpha の説明", change: "added" }],
};

const SOURCE: SkillSource = {
  repoId: 101,
  owner: "example",
  repo: "skills",
  url: "https://github.com/example/skills",
  commit: "a".repeat(40),
  syncedAt: 0,
  revision: "r1",
  skillNames: ["alpha"],
};

function harness(overrides: Partial<SkillSourceDeps> = {}) {
  const calls: { preview: PreviewSkillSourceBody[]; apply: string[]; reload: number; notes: string[] } = {
    preview: [],
    apply: [],
    reload: 0,
    notes: [],
  };
  const flow = createSkillSourceFlow({
    preview: async (body) => {
      calls.preview.push(body);
      return PREVIEW;
    },
    apply: async (token) => {
      calls.apply.push(token);
      return SOURCE;
    },
    reload: () => {
      calls.reload += 1;
    },
    note: (text) => calls.notes.push(text),
    ...overrides,
  });
  return { flow, calls };
}

test("URL の入力では通信せず、確認してから確定したときだけ反映して一覧を取り直す", async () => {
  const { flow, calls } = harness();
  flow.openImport();
  flow.setUrl("  https://github.com/example/skills  ");
  assert.deepEqual(calls.preview, []);
  await flow.apply();
  assert.deepEqual(calls.apply, []);

  await flow.checkUrl();
  assert.deepEqual(calls.preview, [{ url: "https://github.com/example/skills" }]);
  assert.equal(flow.state().status, "review");
  assert.deepEqual(calls.apply, []);
  assert.equal(calls.reload, 0);

  const applying = flow.apply();
  void flow.apply();
  flow.close();
  assert.equal(flow.state().status, "applying", "反映中は閉じない");
  await applying;
  assert.deepEqual(calls.apply, ["token-1"]);
  assert.equal(flow.state().status, "idle");
  assert.equal(calls.reload, 1);
  assert.deepEqual(calls.notes, ["example/skills を取り込みました（スキル 1 件）。"]);
});

test("反映に失敗したら同じ確認を使い回さず、取り直した上で確認からやり直す", async () => {
  const { flow, calls } = harness({
    apply: async () => {
      throw new Error("確認が失効しました");
    },
  });
  flow.openImport();
  flow.setUrl("https://github.com/example/skills");
  await flow.checkUrl();
  await flow.apply();
  assert.deepEqual(flow.state(), {
    status: "input",
    url: "https://github.com/example/skills",
    error: "確認が失効しました",
  });
  assert.equal(calls.reload, 1);

  await flow.sync(SOURCE);
  await flow.apply();
  assert.equal(flow.state().status, "failed");
  await flow.retry();
  assert.deepEqual(calls.preview.at(-1), { repoId: 101 });
  assert.equal(flow.state().status, "review");
});

test("閉じた後に届いた確認の結果は表示しない", async () => {
  let resolve: (preview: SkillSourcePreview) => void = () => {};
  const { flow } = harness({
    preview: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  const checking = flow.sync(SOURCE);
  flow.close();
  resolve(PREVIEW);
  await checking;
  assert.equal(flow.state().status, "idle");
});

test("確認の要約は追加・更新・削除・変更なしの件数を出す", () => {
  const preview: SkillSourcePreview = {
    ...PREVIEW,
    mode: "sync",
    skills: (["added", "updated", "updated", "removed"] as const).map((change, index) => ({
      name: `skill-${index}`,
      description: "",
      change,
    })),
  };
  assert.equal(skillSourceSummary(preview), "追加 1\u2003更新 2\u2003削除 1\u2003変更なし 0");
});

function skill(name: string, overrides: Partial<FileSkillInfo> = {}): FileSkillInfo {
  return {
    name,
    description: "",
    path: `/workspace/skills/${name}/SKILL.md`,
    relativePath: `skills/${name}/SKILL.md`,
    scope: "user",
    disableModelInvocation: false,
    shadowed: [],
    overridden: false,
    ...overrides,
  };
}

const synced = skill("alpha", { source: { repoId: 101, owner: "example", repo: "skills" } });

test("使用中のエージェント数は、同期スキルを同期元の ID まで指す指定だけで数える", () => {
  const agent = (commonSkillNames?: string[]) =>
    ({ id: String(commonSkillNames), name: "agent", commonSkillNames }) as AgentDef;
  const usage = skillUsageByPath({
    agents: [agent(), agent(["alpha"]), agent(["github:101/alpha"]), agent(["github:202/alpha"])],
    skills: [synced],
  });
  assert.equal(skillUsageCount(usage, synced.relativePath), 2);
});

test("一覧は同期元の名前でも絞り込める", () => {
  const skills = [skill("manual"), synced];
  assert.deepEqual(
    filterFileSkills(skills, "all", "example/skills").map((item) => item.name),
    ["alpha"],
  );
});

test("一覧は同期元の順にまとめ、同期元が無いスキルも後ろに残す", () => {
  const second: SkillSource = {
    ...SOURCE,
    repoId: 202,
    owner: "other",
    repo: "tools",
    skillNames: ["beta", "gamma"],
  };
  const beta = skill("beta", { source: { repoId: 202, owner: "other", repo: "tools" } });
  const orphan = skill("orphan", { source: { repoId: 303, owner: "third", repo: "misc" } });

  const groups = groupSkillsBySource([skill("manual"), synced, beta, orphan], [SOURCE, second]);
  assert.deepEqual(
    groups.map((group) => group.name),
    ["example/skills", "other/tools", "third/misc"],
  );
  assert.equal(groups[0]?.source, SOURCE);
  assert.equal(groups[0]?.count, 1);
  assert.deepEqual(
    groups[0]?.skills.map((item) => item.name),
    ["alpha"],
  );
  // 一覧に 1 件しか無くても、見出しの件数は同期元の一覧が持つ 2 件
  assert.equal(groups[1]?.count, 2);
  assert.deepEqual(
    groups[1]?.skills.map((item) => item.name),
    ["beta"],
  );
  // 同期元を取得できていないスキルはフォールバックし、行数を見出しの件数にする
  assert.equal(groups[2]?.source, undefined);
  assert.equal(groups[2]?.count, 1);
});

test("同期元だけがありスキルが 0 件でも見出しを残す", () => {
  const groups = groupSkillsBySource([], [SOURCE]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.count, 1);
  assert.deepEqual(groups[0]?.skills, []);
});

test("ZIP のインポートは GitHub 同期と同名の行を置き換えの対象にしない", () => {
  const plan = {
    skills: [
      { name: "alpha", status: "conflict" as const, syncedSource: "example/skills" },
      { name: "manual", status: "conflict" as const },
    ],
    entries: 2,
    bytes: 2,
  };
  assert.deepEqual(replaceableSkillNames(plan), ["manual"]);
});

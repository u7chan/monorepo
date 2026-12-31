import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRecentSkillsStore,
  decodeRecentSkills,
  encodeRecentSkills,
  MAX_STORED_RECENT_SKILLS,
  RECENT_SKILLS_KEY,
  usedSkillNames,
} from "../src/lib/recentSkills";
import type { SessionSkillInfo } from "../src/types";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

const skill = (name: string): SessionSkillInfo => ({
  name,
  description: "",
  scope: "user",
  location: `/workspace/.agents/skills/${name}/SKILL.md`,
  relativePath: null,
  disableModelInvocation: false,
  shadowed: false,
  shadowedBy: null,
  shadows: [],
});

test("使ったスキルは新しい順に並び、使い直すと先頭へ移る", () => {
  const storage = memoryStorage();
  const store = createRecentSkillsStore(storage);
  store.record(["a"]);
  store.record(["b", "c"]);
  assert.deepEqual(store.record(["a"]), ["a", "b", "c"]);
  assert.deepEqual(createRecentSkillsStore(storage).read(), ["a", "b", "c"], "再読み込みの後も残る");
});

test("何も使っていない送信では保存しない", () => {
  const storage = memoryStorage();
  createRecentSkillsStore(storage).record([]);
  assert.equal(storage.getItem(RECENT_SKILLS_KEY), null);
});

test("別タブで増えた履歴を消さない", () => {
  const storage = memoryStorage();
  const first = createRecentSkillsStore(storage);
  const second = createRecentSkillsStore(storage);
  first.record(["a"]);
  second.record(["b"]);
  assert.deepEqual(first.record(["c"]), ["c", "b", "a"]);
});

test("保存する件数に上限があり、古いものから落ちる", () => {
  const store = createRecentSkillsStore(memoryStorage());
  for (let index = 0; index <= MAX_STORED_RECENT_SKILLS; index += 1) store.record([`s${index}`]);
  assert.equal(store.read().length, MAX_STORED_RECENT_SKILLS);
  assert.equal(store.read()[0], `s${MAX_STORED_RECENT_SKILLS}`);
  assert.ok(!store.read().includes("s0"));
});

test("保存できない環境でも、画面を開いている間は履歴を保つ", () => {
  const failing = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    },
  };
  for (const storage of [failing, null]) {
    const store = createRecentSkillsStore(storage);
    store.record(["a"]);
    store.record(["b"]);
    assert.deepEqual(store.read(), ["b", "a"]);
  }
});

test("壊れた保存値は捨て、形の合わない名前は 1 件ずつ落とす", () => {
  assert.deepEqual(decodeRecentSkills("{"), []);
  assert.deepEqual(decodeRecentSkills('{"version":2,"names":["a"]}'), []);
  assert.deepEqual(decodeRecentSkills('{"version":1,"names":["a",1,"","b c","a","b"]}'), ["a", "b"]);
  assert.deepEqual(decodeRecentSkills(encodeRecentSkills(["__proto__"])), ["__proto__"]);
});

test("発動するスキルだけを使ったと数える", () => {
  const ready = { status: "ready", skills: [skill("a"), skill("b")] } as const;
  const used = (text: string) => usedSkillNames(text, { ...ready, skills: [...ready.skills] });
  assert.deepEqual(used("/skill:b /skill:a 依頼"), ["b", "a"]);
  assert.deepEqual(used("/skill:a /skill:typo /skill:b"), ["a"], "未知の名前より後ろは発動しない");
  assert.deepEqual(used("本文の途中 /skill:a"), []);
  assert.deepEqual(usedSkillNames("/skill:a", { status: "loading" }), [], "一覧が無い間は数えない");
});

// 入力欄の `/` 補完。候補が出る位置・絞り込み・押せない理由・選択後の本文を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { CONTEXT_EMPTY_REASON, type ComposerMenuInput } from "../src/lib/composerMenu";
import { completeSlashSkill, exactSlashCommand, slashCommands, slashMenu } from "../src/lib/slashMenu";
import type { SessionSkillInfo } from "../src/types";

const skill = (name: string, description = ""): SessionSkillInfo => ({
  name,
  description,
  scope: "user",
  location: `/workspace/.agents/skills/${name}/SKILL.md`,
  relativePath: `.agents/skills/${name}/SKILL.md`,
  disableModelInvocation: false,
  shadowed: false,
  shadowedBy: null,
  shadows: [],
});

const base: ComposerMenuInput = {
  skills: { status: "ready", skills: [skill("reviewer", "writer の結果を見る"), skill("writer", "文章を書く")] },
  inSession: true,
  settings: { contextEmpty: false },
};

const keys = (value: string, input = base, caret = value.length, recent: string[] = []) =>
  slashMenu(value, caret, input, recent)?.items.map((item) => item.key) ?? null;

test("先頭の / でコマンド、スキルの順に出す", () => {
  const menu = slashMenu("/", 1, base);
  assert.deepEqual(
    menu?.sections.map((section) => [section.label, section.items.map((item) => item.key)]),
    [
      ["コマンド", ["/new", "/compact", "/clear"]],
      ["スキル", ["skill:reviewer", "skill:writer"]],
    ],
  );
});

test("最近使ったスキルを重複なしで先に出す", () => {
  assert.deepEqual(keys("/skill:", base, 7, ["writer"]), ["skill:writer", "skill:reviewer"]);
});

test("文中の / や、/ から離れたカーソルでは出さない", () => {
  assert.equal(keys("見て /"), null);
  assert.equal(keys("/new", base, 2), null);
  assert.equal(keys("/compact 続き"), null);
  assert.equal(keys("/home/user"), null);
});

test("skill: を省いても名前と説明で絞り込み、名前の一致を先に出す", () => {
  assert.deepEqual(keys("/wri"), ["skill:writer", "skill:reviewer"]);
  assert.deepEqual(keys("/skill:rev"), ["skill:reviewer"]);
  assert.deepEqual(keys("/文章"), ["skill:writer"]);
  assert.deepEqual(keys("/圧縮"), ["/compact"]);
  assert.deepEqual(keys("/sk"), ["skill:reviewer", "skill:writer"]);
});

test("2 つ目以降の / と、後ろに本文がある / では、まだ並べていないスキルだけを出す", () => {
  assert.deepEqual(keys("/skill:writer /"), ["skill:reviewer"]);
  assert.deepEqual(keys("/ 本文", base, 1), ["skill:reviewer", "skill:writer"]);
});

test("会話の作成前は /new だけ、空の文脈では理由つきで止める", () => {
  assert.deepEqual(
    slashCommands({ ...base, inSession: false }).map((command) => command.name),
    ["/new"],
  );
  const blocked = slashCommands({ ...base, settings: { contextEmpty: true } });
  assert.deepEqual(
    blocked.map((command) => [command.name, command.disabled]),
    [
      ["/new", false],
      ["/compact", true],
      ["/clear", true],
    ],
  );
  assert.equal(blocked[1]?.description, CONTEXT_EMPTY_REASON);
});

test("スキルの取得中と失敗は、コマンドを残したまま知らせる", () => {
  const loading = slashMenu("/", 1, { ...base, skills: { status: "loading" } });
  assert.equal(loading?.items.length, 3);
  assert.equal(loading?.notice?.warn, false);
  const failed = slashMenu("/skill:wri", 10, { ...base, skills: { status: "error", message: "503" } });
  assert.match(failed?.notice?.text ?? "", /503/);
});

test("本文がコマンドだけのときに限って実行の対象にする", () => {
  const commands = slashCommands(base);
  assert.equal(exactSlashCommand(" /compact ", commands)?.kind, "compact");
  assert.equal(exactSlashCommand("/clear", commands)?.kind, "reset-context");
  assert.equal(exactSlashCommand("/compact 続き", commands), undefined);
});

test("選んだスキルは打ちかけの / だけを置き換え、前のスキルと後ろの本文を残す", () => {
  assert.deepEqual(completeSlashSkill("/wri", 4, base.skills, "writer"), { value: "/skill:writer ", caret: 14 });
  assert.deepEqual(completeSlashSkill("/skill:writer /rev 本文", 18, base.skills, "reviewer"), {
    value: "/skill:writer /skill:reviewer 本文",
    caret: 30,
  });
});

test("スキルを選んでも、後ろの本文の改行と字下げを保つ", () => {
  assert.deepEqual(completeSlashSkill("/wri\n    code", 4, base.skills, "writer"), {
    value: "/skill:writer \n    code",
    caret: 14,
  });
  assert.equal(completeSlashSkill("/wri   code", 4, base.skills, "writer")?.value, "/skill:writer   code");
});

// 発動しない `/skill:` の検出と、注意を出す条件。入力の停止待ちと表示は GUI 受入で見る。
import assert from "node:assert/strict";
import test from "node:test";
import type { SessionSkillsState } from "../src/lib/sessionSkills";
import { findUnknownSkill, unknownSkillStep, unknownSkillText } from "../src/lib/unknownSkill";

const known = (name: string): boolean => ["writer", "reviewer"].includes(name);

test("検出: 先頭に並ぶ未知の名前と、その後ろで発動しない名前を返す", () => {
  assert.deepEqual(findUnknownSkill("/skill:old 本文", known), { unknown: "old", blocked: [] });
  assert.deepEqual(findUnknownSkill("/skill:old /skill:writer 本文", known), { unknown: "old", blocked: ["writer"] });
  assert.deepEqual(findUnknownSkill("  /skill:reviewer\n/skill:old\n/skill:writer /skill:writer", known), {
    unknown: "old",
    blocked: ["writer"],
  });
});

test("検出: すべて使える名前・本文の途中・名前の無い指定には反応しない", () => {
  for (const value of [
    "",
    "本文",
    "/skill:writer /skill:reviewer 本文",
    "要約して /skill:old",
    "/skill:writer 本文 /skill:old",
    "/skill:",
    "/skill: old",
  ]) {
    assert.equal(findUnknownSkill(value, known), null, value);
  }
});

test("検出: 空白を入れ忘れて本文が続いた名前も未知として拾う", () => {
  assert.equal(findUnknownSkill("/skill:writerで要約して", known)?.unknown, "writerで要約して");
});

test("検出: 入力中のカーソルに接する名前は判定せず、空白の後なら判定する", () => {
  assert.equal(findUnknownSkill("/skill:wri", known, 10), null, "末尾を打っている");
  assert.equal(findUnknownSkill("  /skill:wri", known, 12), null, "先頭の空白を数えてもずれない");
  assert.equal(findUnknownSkill("/skill:wri 本文", known, 8), null, "途中の名前を直している");
  assert.equal(findUnknownSkill("/skill:old ", known, 11)?.unknown, "old", "空白で確定する");
  assert.deepEqual(
    findUnknownSkill("/skill:old /skill:wri", known, 21),
    { unknown: "old", blocked: [] },
    "確定した名前だけを返す",
  );
});

test("条件: 取り直した一覧にも無いときだけ注意を出す", () => {
  const before: SessionSkillsState = { status: "ready", skills: [] };
  const after: SessionSkillsState = { status: "ready", skills: [] };
  const asked = { key: "old", skills: before.skills };
  assert.equal(unknownSkillStep("", before, null), "none");
  assert.equal(unknownSkillStep("old", before, null), "recheck");
  assert.equal(unknownSkillStep("old", before, asked), "none", "取り直しの完了を待つ");
  assert.equal(unknownSkillStep("old", after, asked), "show");
  assert.equal(unknownSkillStep("other", after, asked), "recheck", "別の名前は改めて確かめる");
});

test("条件: 読み込み中・取得失敗・取り直しの失敗では注意を出さない", () => {
  const skills: [] = [];
  const asked = { key: "old", skills: [] };
  assert.equal(unknownSkillStep("old", { status: "unavailable" }, asked), "none");
  assert.equal(unknownSkillStep("old", { status: "loading" }, asked), "none");
  assert.equal(unknownSkillStep("old", { status: "error", message: "x" }, asked), "none");
  assert.equal(unknownSkillStep("old", { status: "ready", skills, reloadError: "x" }, asked), "none");
});

test("文言: 未知の名前・巻き添えの名前・定型プロンプト由来が分かる", () => {
  const text = unknownSkillText({ unknown: "old", blocked: ["writer"] }, "suggestion");
  for (const part of ["定型プロンプト", "「old」", "「writer」"]) assert.ok(text.includes(part), part);
  assert.ok(!unknownSkillText({ unknown: "old", blocked: [] }, "body").includes("定型プロンプト"));
  assert.ok(unknownSkillText({ unknown: "あ".repeat(500), blocked: [] }, "body").length < 100, "長い名前は省略する");
});

test("文言: 巻き添えの名前が多いときは件数にまとめ、長さを抑える", () => {
  const names = Array.from({ length: 100 }, (_, index) => `skill-${index}`);
  const text = unknownSkillText({ unknown: "old", blocked: names }, "body");
  assert.ok(text.includes("「skill-0」"));
  assert.ok(text.includes("ほか97件"), text);
  assert.ok(text.length < 120, text);
  assert.ok(!unknownSkillText({ unknown: "old", blocked: names.slice(0, 3) }, "body").includes("ほか"));
});

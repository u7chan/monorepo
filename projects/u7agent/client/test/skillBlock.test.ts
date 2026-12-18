// 履歴の `<skill …>` ブロックの分解と、送信エコー照合用の正規形を DOM なしで固定する。
// 形式の正はサーバー (server/src/session-skills.ts) で、SDK の parseSkillBlock と互換。
import assert from "node:assert/strict";
import test from "node:test";
import { skillCommandForm, splitSkillBlock, splitSkillBlocks } from "../src/lib/skillBlock";

const fileBlock = [
  '<skill name="writer" location="/workspace/.agents/skills/writer/SKILL.md">',
  "References are relative to /workspace/.agents/skills/writer.",
  "",
  "# 書く",
  "",
  "本文です。",
  "</skill>",
].join("\n");

const secondBlock = [
  '<skill name="reviewer" location="/workspace/.agents/skills/reviewer/SKILL.md">',
  "References are relative to /workspace/.agents/skills/reviewer.",
  "",
  "# レビュー",
  "",
  "確認します。",
  "</skill>",
].join("\n");

test("splitSkillBlock はファイル / 組み込みのブロックを分解する", () => {
  assert.deepEqual(splitSkillBlock(fileBlock), {
    name: "writer",
    location: "/workspace/.agents/skills/writer/SKILL.md",
    content: "# 書く\n\n本文です。",
  });
  // 引数は userMessage として分ける (本文には混ぜない)
  assert.deepEqual(splitSkillBlock(`${fileBlock}\n\n3 行で書いて`)?.userMessage, "3 行で書いて");
});

test("splitSkillBlock は References 行の無いカタログのブロックも受ける", () => {
  const catalog = [
    '<skill name="catalog-writer" location="/workspace/.u7agent/agent-skills/catalog-writer/SKILL.md">',
    "本文だけ",
    "</skill>",
  ].join("\n");
  assert.deepEqual(splitSkillBlock(catalog), {
    name: "catalog-writer",
    location: "/workspace/.u7agent/agent-skills/catalog-writer/SKILL.md",
    content: "本文だけ",
  });
});

test("splitSkillBlocks は先頭に並ぶ複数ブロックと後ろの本文を分ける", () => {
  const split = splitSkillBlocks(`${fileBlock}\n\n${secondBlock}\n\n3 行で書いて`);
  assert.deepEqual(
    split?.blocks.map((block) => block.name),
    ["writer", "reviewer"],
  );
  assert.equal(split?.blocks[1]?.content, "# レビュー\n\n確認します。");
  assert.equal(split?.userMessage, "3 行で書いて");
  // 単一の入口は先頭ブロックに後ろの本文を添えて返す
  assert.equal(splitSkillBlock(`${fileBlock}\n\n${secondBlock}\n\n3 行で書いて`)?.name, "writer");
  assert.equal(splitSkillBlock(`${fileBlock}\n\n${secondBlock}\n\n3 行で書いて`)?.userMessage, "3 行で書いて");
});

test("splitSkillBlock は対象外の本文をそのまま扱う", () => {
  // 先頭がブロックでなければ分解しない (本文中の言及は触らない)
  assert.equal(splitSkillBlock('前置き\n<skill name="x" location="/x">\n本文\n</skill>'), null);
  assert.equal(splitSkillBlock("/skill:writer"), null);
  assert.equal(splitSkillBlock("ふつうのメッセージ"), null);
  assert.equal(splitSkillBlock(""), null);
  assert.equal(splitSkillBlocks('前置き\n<skill name="x" location="/x">\n本文\n</skill>'), null);
  // 本文の改行や空行はそのまま保つ
  assert.equal(
    splitSkillBlock(
      '<skill name="x" location="/x/SKILL.md">\nReferences are relative to /x.\n\n1行目\n\n3行目\n</skill>',
    )?.content,
    "1行目\n\n3行目",
  );
});

test("skillCommandForm は展開済みのブロックを打ったコマンドの形へ戻す", () => {
  assert.equal(skillCommandForm(fileBlock), "/skill:writer");
  assert.equal(skillCommandForm(`${fileBlock}\n\n3 行で書いて`), "/skill:writer 3 行で書いて");
  // ブロックでない本文と、引数の前後の空白はそのまま / trim して返す
  assert.equal(skillCommandForm("ふつうの本文"), "ふつうの本文");
  assert.equal(skillCommandForm(`${fileBlock}\n\n  余白つき  `), "/skill:writer 余白つき");
});

test("skillCommandForm は複数ブロックを打ったコマンドの並びへ戻す", () => {
  assert.equal(skillCommandForm(`${fileBlock}\n\n${secondBlock}`), "/skill:writer /skill:reviewer");
  assert.equal(
    skillCommandForm(`${fileBlock}\n\n${secondBlock}\n\n3 行で書いて`),
    "/skill:writer /skill:reviewer 3 行で書いて",
  );
  // 途中まで展開された後に残った未知のコマンドも本文としてつなぐ
  assert.equal(
    skillCommandForm(`${fileBlock}\n\n/skill:unknown 3 行で書いて`),
    "/skill:writer /skill:unknown 3 行で書いて",
  );
});

test("skillCommandForm は生の /skill: の並びも区切りを正規化する", () => {
  // サーバーは改行・連続空白も区切りとして展開するため、ローカルエコーの正規形を揃える
  assert.equal(skillCommandForm("/skill:a\n/skill:b\n本文"), "/skill:a /skill:b 本文");
  assert.equal(skillCommandForm("/skill:a   /skill:b   本文"), "/skill:a /skill:b 本文");
  assert.equal(skillCommandForm("/skill:a\n本文"), "/skill:a 本文");
  assert.equal(skillCommandForm("/skill:unknown\n本文"), "/skill:unknown 本文");
  // コマンドで始まらない本文の改行は変えない
  assert.equal(skillCommandForm("ふつうの\n本文"), "ふつうの\n本文");
});

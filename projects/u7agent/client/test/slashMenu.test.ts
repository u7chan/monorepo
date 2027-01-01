// 入力欄の `/` 補完。候補が出る位置・セクション分け・絞り込み・押せない理由・選択後の本文を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SlashMenu } from "../src/components/composer/SlashMenu";
import { CONTEXT_EMPTY_REASON, type ComposerMenuInput } from "../src/lib/composerMenu";
import { completeSlashSkill, exactSlashCommand, slashCommands, slashMenu } from "../src/lib/slashMenu";
import type { SessionSkillInfo } from "../src/types";

const skill = (name: string, description = "", overrides: Partial<SessionSkillInfo> = {}): SessionSkillInfo => ({
  name,
  description,
  scope: "user",
  location: `/workspace/.agents/skills/${name}/SKILL.md`,
  relativePath: `.agents/skills/${name}/SKILL.md`,
  disableModelInvocation: false,
  shadowed: false,
  shadowedBy: null,
  shadows: [],
  ...overrides,
});

const base: ComposerMenuInput = {
  skills: { status: "ready", skills: [skill("reviewer", "writer の結果を見る"), skill("writer", "文章を書く")] },
  inSession: true,
  settings: { contextEmpty: false },
};

const sectioned: ComposerMenuInput = {
  skills: {
    status: "ready",
    skills: [
      skill("reviewer", "writer の結果を見る"),
      skill("mobile-game", "ゲームを作る", { source: { repoId: 2, owner: "example", repo: "game-skills" } }),
      skill("alpha", "アルファ", { source: { repoId: 1, owner: "acme", repo: "shared" } }),
      skill("writer", "文章を書く", { scope: "builtin" }),
    ],
  },
  inSession: true,
  settings: { contextEmpty: false },
};

const keys = (value: string, input = base, caret = value.length, recent: string[] = []) =>
  slashMenu(value, caret, input, recent)?.items.map((item) => item.key) ?? null;

test("先頭の / でコマンドに続け、スキルを共通・GitHub 同期・組み込みに分けて出す", () => {
  const menu = slashMenu("/", 1, sectioned);
  assert.deepEqual(
    menu?.sections.map((section) => [
      section.label,
      section.github,
      section.kind,
      section.items.map((item) => item.key),
    ]),
    [
      ["コマンド", false, "commands", ["/new", "/compact", "/clear"]],
      ["共通", false, "skills", ["skill:reviewer"]],
      ["acme/shared", true, "skills", ["skill:alpha"]],
      ["example/game-skills", true, "skills", ["skill:mobile-game"]],
      ["組み込み", false, "skills", ["skill:writer"]],
    ],
  );
});

test("最近使ったスキルを先頭セクションに出し、元のセクションにも重複しないキーで残す", () => {
  const menu = slashMenu("/skill:", 7, sectioned, ["mobile-game"]);
  assert.deepEqual(
    menu?.sections.map((section) => [section.label, section.github, section.items.map((item) => item.key)]),
    [
      ["最近使った", false, ["recent:skill:mobile-game"]],
      ["共通", false, ["skill:reviewer"]],
      ["acme/shared", true, ["skill:alpha"]],
      ["example/game-skills", true, ["skill:mobile-game"]],
      ["組み込み", false, ["skill:writer"]],
    ],
  );
  const allKeys = menu?.items.map((item) => item.key) ?? [];
  assert.equal(new Set(allKeys).size, allKeys.length);
});

test("文中の / や、/ から離れたカーソルでは出さない", () => {
  assert.equal(keys("見て /"), null);
  assert.equal(keys("/new", base, 2), null);
  assert.equal(keys("/compact 続き"), null);
  assert.equal(keys("/home/user"), null);
});

test("skill: を省いても名前・説明・リポジトリ名で絞り込み、名前の一致を先に出す", () => {
  assert.deepEqual(keys("/wri"), ["skill:writer", "skill:reviewer"]);
  assert.deepEqual(keys("/skill:rev"), ["skill:reviewer"]);
  assert.deepEqual(keys("/文章"), ["skill:writer"]);
  assert.deepEqual(keys("/圧縮"), ["/compact"]);
  assert.deepEqual(keys("/sk"), ["skill:reviewer", "skill:writer"]);
  // 別セクションにある名前一致が、共通セクションの説明一致より先に出る
  assert.deepEqual(
    slashMenu("/wri", 4, sectioned, ["mobile-game"])?.sections.map((section) => [
      section.label,
      section.items.map((item) => item.key),
    ]),
    [
      ["組み込み", ["skill:writer"]],
      ["共通", ["skill:reviewer"]],
    ],
  );
  assert.deepEqual(keys("/game-skills", sectioned), ["skill:mobile-game"]);
});

test("2 つ目以降の / と、後ろに本文がある / では、まだ並べていないスキルだけを残し空のセクションは落とす", () => {
  assert.deepEqual(keys("/skill:writer /"), ["skill:reviewer"]);
  assert.deepEqual(keys("/ 本文", base, 1), ["skill:reviewer", "skill:writer"]);
  assert.deepEqual(
    slashMenu("/skill:alpha /", 14, sectioned)?.sections.map((section) => section.label),
    ["共通", "example/game-skills", "組み込み"],
  );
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

test("スキルの取得中・失敗・再取得失敗は、コマンドや一覧を残したまま知らせる", () => {
  const loading = slashMenu("/", 1, { ...base, skills: { status: "loading" } });
  assert.equal(loading?.items.length, 3);
  assert.equal(loading?.notice?.warn, false);
  const failed = slashMenu("/skill:wri", 10, { ...base, skills: { status: "error", message: "503" } });
  assert.match(failed?.notice?.text ?? "", /503/);
  const reloadFailed = slashMenu("/", 1, {
    ...sectioned,
    skills: {
      status: "ready",
      skills: sectioned.skills.status === "ready" ? sectioned.skills.skills : [],
      reloadError: "502",
    },
  });
  assert.match(reloadFailed?.notice?.text ?? "", /502/);
  assert.equal(reloadFailed?.sections[1]?.label, "共通");
});

test("SlashMenu はセクション見出し・GitHub アイコン・件数・再取得失敗の注意を描画する", () => {
  const menu = slashMenu(
    "/",
    1,
    {
      ...sectioned,
      skills: {
        status: "ready",
        skills: sectioned.skills.status === "ready" ? sectioned.skills.skills : [],
        reloadError: "502",
      },
    },
    ["mobile-game"],
  );
  const markup = renderToStaticMarkup(
    createElement(SlashMenu, {
      menu,
      listId: "slash-list",
      activeKey: menu?.items[0]?.key,
      expanded: false,
      inputRef: { current: null },
      onActivate: () => {},
      onChoose: () => {},
    }),
  );
  assert.ok(markup.includes('aria-label="最近使った"'));
  assert.ok(markup.includes('aria-label="共通"'));
  assert.ok(markup.includes('aria-label="example/game-skills"'));
  assert.ok(markup.includes('aria-label="組み込み"'));
  assert.ok(markup.includes("<svg"));
  assert.ok(markup.includes("1 件"));
  assert.ok(markup.includes("502"));
  assert.ok(markup.includes('id="slash-list-recent:skill:mobile-game"'));
  assert.ok(markup.includes('id="slash-list-skill:mobile-game"'));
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

// 設定 → スキルの一覧。行は名前・版・自動起動なし・説明 (1 行)・使用中エージェント数だけを持ち、
// 相対パスは詳細へ譲る。選択は root 相対 relativePath で区別し、読み上げ名は名前行に閉じる。
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { FileSkillList } from "../src/components/skill-settings/FileSkillList";
import type { FileSkillsState } from "../src/hooks/useFileSkills";
import {
  BUILTIN_SKILL_EMPTY_NOTE,
  BUILTIN_SKILL_OVERRIDE_NOTE,
  FILE_SKILL_ERROR_PREFIX,
  FILE_SKILL_LIST_COMMON_EMPTY_NOTE,
  FILE_SKILL_LOADING_NOTE,
  GITHUB_SKILL_EMPTY_NOTE,
  SKILL_USAGE_EMPTY_NOTE,
  type FileSkillScopeTab,
} from "../src/lib/fileSkills";
import { ALLOWLIST_SEARCH_EMPTY_NOTE } from "../src/lib/allowlistText";
import { skillUsageByPath } from "../src/lib/skillUsage";
import type { AgentDef, FileSkillInfo } from "../src/types";

/** GitHubIcon のパス先頭。行頭の印が GitHub のものか、他の装飾 svg かを区別する */
const GITHUB_MARK = 'd="M8 0C3.58 0 0 3.58 0 8c0 3.54';

const common: FileSkillInfo = {
  name: "alpha",
  description: "詳細な説明",
  path: "/workspace/.agents/skills/alpha/SKILL.md",
  relativePath: ".agents/skills/alpha/SKILL.md",
  scope: "user",
  disableModelInvocation: false,
  shadowed: [],
  overridden: false,
};
const builtin: FileSkillInfo = {
  ...common,
  name: "beta",
  description: "組み込みの説明",
  path: "/workspace/.u7agent/builtin-skills/beta/SKILL.md",
  relativePath: ".u7agent/builtin-skills/beta/SKILL.md",
  scope: "builtin",
  overridden: true,
  version: "1",
};

function agent(id: string): AgentDef {
  return { id, name: id, description: "", systemPrompt: "" };
}

function render({
  state = { status: "ready", skills: [common, builtin] } as FileSkillsState,
  scope = "all" as const,
  query = "",
  usage,
  selectedRelativePath,
}: {
  state?: FileSkillsState;
  scope?: FileSkillScopeTab;
  query?: string;
  usage?: ReturnType<typeof skillUsageByPath>;
  selectedRelativePath?: string;
} = {}): string {
  return renderToStaticMarkup(
    createElement(FileSkillList, { state, scope, query, usage, selectedRelativePath, onSelect: () => {} }),
  );
}

test("同名スキルもパスで選択を区別し、読み上げ名に説明やパスを含めない", () => {
  const sameName: FileSkillInfo = {
    ...common,
    scope: "builtin",
    path: "/builtin/alpha/SKILL.md",
    relativePath: ".u7agent/builtin-skills/alpha/SKILL.md",
    overridden: true,
  };
  const html = render({
    state: { status: "ready", skills: [common, sameName] },
    selectedRelativePath: sameName.relativePath,
  });
  const buttons = [...html.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)];
  assert.equal(buttons.length, 2);
  // すべて表示では組み込みが先に並ぶ (選択は組み込み側)
  assert.deepEqual(
    buttons.map((button) => button[1]),
    ["true", "false"],
  );
  for (const button of buttons) {
    const name = button[2].replace(/<[^>]*>/g, "");
    assert.ok(name.includes("alpha"));
    assert.ok(!name.includes(common.description));
    assert.ok(!name.includes("SKILL.md"));
  }
  assert.ok(html.includes(common.description));
  // 行の識別 (data-skill-row) には使うが、見えている文字には出さない (詳細へ譲る)
  assert.ok(!html.replace(/<[^>]*>/g, "").includes(".agents/skills/alpha/SKILL.md"));
});

test("GitHub 同期のスキルは同期元をアイコン付きのリンクで出し、読み上げにも出所を添える", () => {
  const synced: FileSkillInfo = { ...common, source: { repoId: 1, owner: "u7chan", repo: "html-slides" } };
  const html = render({ state: { status: "ready", skills: [synced] } });
  // 文字だけだと手元のスキルと同じ見た目で流し読みに拾えないため、同期元の行の頭に印を置く
  assert.ok(html.includes(GITHUB_MARK));
  assert.ok(html.indexOf(GITHUB_MARK) < html.indexOf(">u7chan/html-slides</span>"));
  assert.ok(html.includes("GitHub 同期元: </span>"));
  assert.match(
    html,
    /<a href="https:\/\/github\.com\/u7chan\/html-slides" target="_blank" rel="noreferrer noopener"[^>]*>([\s\S]*?)<\/a>/,
  );
  assert.ok(html.includes(">u7chan/html-slides</span>"));
  // リンクを押すと行の選択 (after の overlay) ではなくリポジトリを開く。button の中に a は置けない
  for (const button of html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)) {
    assert.ok(!button[1].includes("<a "));
  }
  // 同期していない行には出さない (印が全行に付くと見分けられない)
  const plain = render();
  assert.ok(!plain.includes("GitHub 同期元"));
  assert.ok(!plain.includes(GITHUB_MARK));
});

test("説明の全文は行の title に置き、空の説明では title を出さない", () => {
  const html = render();
  // 行全体をボタンの after が覆うので、子要素に置いた title は hover で出ない
  assert.equal(html.split('title="詳細な説明"').length - 1, 1);
  assert.match(html, /<div data-skill-row="[^"]*" title="詳細な説明"/);
  // 「説明なし」は見出しだけ。空文字の title で空の吹き出しを出さない
  const blank: FileSkillInfo = { ...common, name: "blank", description: "" };
  const empty = render({ state: { status: "ready", skills: [blank] } });
  assert.ok(empty.includes("説明なし"));
  assert.ok(!/data-skill-row="[^"]*" title=/.test(empty));
});

test("すべて表示では組み込みを先頭にし、スコープタブで絞る", () => {
  const all = render();
  assert.ok(all.indexOf(">組み込みスキル 1<") < all.indexOf(">共通 1<"));
  assert.ok(all.indexOf("beta") < all.indexOf("alpha"));
  // 同期元が 0 件なら GitHub 同期 の見出しは出さない (空の見出しを常設しない)
  assert.ok(!all.includes("GitHub 同期"));

  const builtinOnly = render({ scope: "builtin" });
  assert.ok(builtinOnly.includes("beta"));
  assert.ok(!builtinOnly.includes("alpha"));

  const commonOnly = render({ scope: "common" });
  assert.ok(commonOnly.includes("alpha"));
  assert.ok(!commonOnly.includes("beta"));
});

test("GitHub タブは同期分だけを出し、すべてでは手元の共通と別の見出しにまとめる", () => {
  const synced: FileSkillInfo = {
    ...common,
    name: "gamma",
    path: "/workspace/.u7agent/skill-sources/1/gamma/SKILL.md",
    relativePath: ".u7agent/skill-sources/1/gamma/SKILL.md",
    source: { repoId: 1, owner: "u7chan", repo: "html-slides" },
  };
  const skills = [common, builtin, synced];
  const all = render({ state: { status: "ready", skills } });
  // 件数はスコープごとに分け、すべてでは組み込み → 共通 → GitHub 同期の順に並べる
  assert.ok(all.includes(">共通 1<"));
  assert.ok(all.includes(">GitHub 同期 1<"));
  assert.ok(all.indexOf(">共通 1<") < all.indexOf(">GitHub 同期 1<"));
  assert.ok(all.indexOf(">alpha<") < all.indexOf(">gamma<"));

  const githubOnly = render({ state: { status: "ready", skills }, scope: "github" });
  assert.ok(githubOnly.includes("gamma"));
  assert.ok(!githubOnly.includes("alpha"));
  assert.ok(!githubOnly.includes("beta"));

  // 「共通」タブは手元の共通スキルだけ (同期分は混ぜない)
  const commonOnly = render({ state: { status: "ready", skills }, scope: "common" });
  assert.ok(commonOnly.includes("alpha"));
  assert.ok(!commonOnly.includes("gamma"));
});

test("GitHub 同期が 1 件も無いときの GitHub タブは取り込みの案内を出す", () => {
  const empty = render({ scope: "github" });
  assert.ok(empty.includes(GITHUB_SKILL_EMPTY_NOTE));
  assert.ok(!empty.includes(ALLOWLIST_SEARCH_EMPTY_NOTE));
});

test("検索は表示だけを絞り、一致しなければ案内を出す", () => {
  const found = render({ query: "詳細" });
  assert.ok(found.includes("alpha"));
  assert.ok(!found.includes("beta"));
  const empty = render({ query: "zzz" });
  assert.ok(empty.includes("条件に合う行がありません"));
  assert.equal(empty.includes("aria-pressed"), false);
});

test("スコープに 1 件も無いときはスコープの空文言、検索外れは検索の文言を出す", () => {
  // 共通 0 件 + 組み込み 1 件の「共通」タブ: 検索外れではないので、作成導線を示す共通の案内を出す
  const commonEmpty = render({ state: { status: "ready", skills: [builtin] }, scope: "common" });
  assert.ok(commonEmpty.includes(FILE_SKILL_LIST_COMMON_EMPTY_NOTE));
  assert.ok(commonEmpty.includes("新しいスキル"));
  assert.ok(!commonEmpty.includes(ALLOWLIST_SEARCH_EMPTY_NOTE));

  // 組み込み 0 件の「組み込み」タブ
  const builtinEmpty = render({ state: { status: "ready", skills: [common] }, scope: "builtin" });
  assert.ok(builtinEmpty.includes(BUILTIN_SKILL_EMPTY_NOTE));
  assert.ok(!builtinEmpty.includes(ALLOWLIST_SEARCH_EMPTY_NOTE));

  // 件数はあるが検索で 0 件のときは検索外れの文言
  const searchMiss = render({ query: "zzz" });
  assert.ok(searchMiss.includes(ALLOWLIST_SEARCH_EMPTY_NOTE));
  assert.ok(!searchMiss.includes(FILE_SKILL_LIST_COMMON_EMPTY_NOTE));
});

test("使用中エージェント数は渡したときだけ行の右に出す", () => {
  const usage = skillUsageByPath({ agents: [agent("a1"), agent("a2")], skills: [common, builtin] });
  const html = render({ usage });
  assert.ok(html.includes("使用中 2 体"));
  assert.ok(!html.includes(SKILL_USAGE_EMPTY_NOTE));
  // カタログ未取得 (usage を渡さない) では 0 と断定しない
  const unknown = render();
  assert.ok(!unknown.includes("使用中"));
});

test("上書きされた組み込みは警告を出し、行の状態は変えない", () => {
  assert.ok(render().includes(BUILTIN_SKILL_OVERRIDE_NOTE));
});

test("取得中と失敗時は状態を表示し、以前のスキル行は出さない", () => {
  const loading = render({ state: { status: "loading" } });
  assert.ok(loading.includes(FILE_SKILL_LOADING_NOTE));
  assert.ok(!loading.includes("aria-pressed"));
  const failed = render({ state: { status: "error", message: "読み取りに失敗" } });
  assert.ok(failed.includes(FILE_SKILL_ERROR_PREFIX));
  assert.ok(failed.includes("読み取りに失敗"));
  assert.ok(!failed.includes("aria-pressed"));
});

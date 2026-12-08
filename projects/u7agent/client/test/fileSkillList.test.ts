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
import { SKILL_SOURCE_ERROR_PREFIX } from "../src/lib/skillSources";
import { skillUsageByPath } from "../src/lib/skillUsage";
import type { AgentDef, FileSkillInfo, SkillSource } from "../src/types";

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
const source: SkillSource = {
  repoId: 1,
  owner: "u7chan",
  repo: "html-slides",
  url: "https://github.com/u7chan/html-slides",
  commit: "a".repeat(40),
  syncedAt: 0,
  revision: "r1",
  skillNames: ["gamma"],
};
const synced: FileSkillInfo = {
  ...common,
  name: "gamma",
  path: "/workspace/.u7agent/skill-sources/1/gamma/SKILL.md",
  relativePath: ".u7agent/skill-sources/1/gamma/SKILL.md",
  source: { repoId: 1, owner: "u7chan", repo: "html-slides" },
};

function agent(id: string): AgentDef {
  return { id, name: id, description: "", systemPrompt: "" };
}

function render({
  state = { status: "ready", skills: [common, builtin] } as FileSkillsState,
  scope = "all" as const,
  query = "",
  usage,
  sources = [] as readonly SkillSource[],
  sourcesError = null,
  onSync = () => {},
  onUnsync = () => {},
  selectedRelativePath,
}: {
  state?: FileSkillsState;
  scope?: FileSkillScopeTab;
  query?: string;
  usage?: ReturnType<typeof skillUsageByPath>;
  sources?: readonly SkillSource[];
  sourcesError?: string | null;
  onSync?: (source: SkillSource) => void;
  onUnsync?: (source: SkillSource) => void;
  selectedRelativePath?: string;
} = {}): string {
  return renderToStaticMarkup(
    createElement(FileSkillList, {
      state,
      scope,
      query,
      usage,
      sources,
      sourcesError,
      onSync,
      onUnsync,
      selectedRelativePath,
      onSelect: () => {},
    }),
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

test("GitHub 同期はリポジトリ見出しにまとめ、GitHub リンクをスキル行に置かない", () => {
  const html = render({ state: { status: "ready", skills: [common, synced] }, scope: "github", sources: [source] });
  // 見出しだけがリポジトリへのリンク。行の選択は button の after が覆うため、行に a を混ぜない
  assert.ok(html.includes(GITHUB_MARK));
  assert.match(
    html,
    /href="https:\/\/github\.com\/u7chan\/html-slides"[^>]*aria-label="u7chan\/html-slides を GitHub で開く"/,
  );
  assert.ok(html.includes(">1 件<"));
  assert.ok(html.includes("最終同期"));
  assert.ok(html.includes("Sync"));
  assert.ok(html.includes("UnSync"));
  assert.ok(html.includes("取り込んだスキル 1 件を削除"));
  const rows = [...html.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)];
  assert.equal(rows.length, 1);
  assert.ok(!rows[0]?.[2]?.includes("<a "));
  // リポジトリへのリンクは見出しの 1 本だけ
  assert.equal((html.match(/https:\/\/github\.com\//g) ?? []).length, 1);
  const plain = render();
  assert.ok(!plain.includes(GITHUB_MARK));
  assert.ok(!plain.includes("data-skill-source"));
});

test("同期元を取得できなくても、同期スキルはリポジトリ見出しで残す", () => {
  const html = render({
    state: { status: "ready", skills: [synced] },
    scope: "github",
    sourcesError: "取得に失敗",
  });
  assert.ok(html.includes(SKILL_SOURCE_ERROR_PREFIX));
  assert.ok(html.includes("取得に失敗"));
  assert.ok(html.includes('data-skill-source="u7chan/html-slides"'));
  assert.match(html, /href="https:\/\/github\.com\/u7chan\/html-slides"/);
  assert.ok(html.includes("gamma"));
  // 同期元の一覧が無いので最終同期と Sync / UnSync は出さない (誤った操作や日時を出さない)
  assert.ok(!html.includes("最終同期"));
  assert.ok(!html.includes("Sync"));
  assert.ok(!html.includes("aria-haspopup"));
});

test("同期元の順に並べ、見出しの件数は同期元の一覧から出す", () => {
  const other: SkillSource = {
    ...source,
    repoId: 2,
    owner: "other",
    repo: "tools",
    url: "https://github.com/other/tools",
    skillNames: ["delta", "epsilon"],
  };
  const delta: FileSkillInfo = {
    ...synced,
    name: "delta",
    path: "/workspace/.u7agent/skill-sources/2/delta/SKILL.md",
    relativePath: ".u7agent/skill-sources/2/delta/SKILL.md",
    source: { repoId: 2, owner: "other", repo: "tools" },
  };
  const html = render({
    state: { status: "ready", skills: [delta, synced] },
    scope: "github",
    sources: [source, other],
  });
  assert.ok(html.indexOf('data-skill-source="u7chan/html-slides"') < html.indexOf('data-skill-source="other/tools"'));
  // 一覧に 1 件しか無くても、見出しの件数は同期元が持つ 2 件
  assert.ok(html.includes(">2 件<"));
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
  assert.ok(all.indexOf(">組み込みスキル<") < all.indexOf(">共通スキル<"));
  assert.ok(all.indexOf("beta") < all.indexOf("alpha"));
  // 同期元が 0 件ならリポジトリの見出しは出さない (空の見出しを常設しない)
  assert.ok(!all.includes("data-skill-source"));

  const builtinOnly = render({ scope: "builtin" });
  assert.ok(builtinOnly.includes("beta"));
  assert.ok(!builtinOnly.includes("alpha"));

  const commonOnly = render({ scope: "common" });
  assert.ok(commonOnly.includes("alpha"));
  assert.ok(!commonOnly.includes("beta"));
});

test("GitHub タブは同期分だけを出し、すべてでは手元の共通と別の見出しにまとめる", () => {
  const skills = [common, builtin, synced];
  const all = render({ state: { status: "ready", skills }, sources: [source] });
  // 件数はスコープごとに分け、すべてでは組み込み → 共通 → GitHub 同期のリポジトリの順に並べる
  assert.ok(all.includes(">共通スキル<"));
  assert.ok(all.includes('data-skill-source="u7chan/html-slides"'));
  assert.ok(all.indexOf(">共通スキル<") < all.indexOf('data-skill-source="u7chan/html-slides"'));
  assert.ok(all.indexOf(">alpha<") < all.indexOf(">gamma<"));

  const githubOnly = render({ state: { status: "ready", skills }, scope: "github", sources: [source] });
  assert.ok(githubOnly.includes("gamma"));
  assert.ok(!githubOnly.includes("alpha"));
  assert.ok(!githubOnly.includes("beta"));
  assert.ok(githubOnly.includes('data-skill-source="u7chan/html-slides"'));

  // 「共通」タブは手元の共通スキルだけ (同期分は混ぜない)
  const commonOnly = render({ state: { status: "ready", skills }, scope: "common", sources: [source] });
  assert.ok(commonOnly.includes("alpha"));
  assert.ok(!commonOnly.includes("gamma"));
  assert.ok(!commonOnly.includes("data-skill-source"));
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

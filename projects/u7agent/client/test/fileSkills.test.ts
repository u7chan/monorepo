// スキル一覧の表示用導出 (グループ分け / 重複警告 / 上書き表示) を DOM なしで固定する。
import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILTIN_SKILL_GROUP_LABEL,
  FILE_SKILL_GROUP_LABEL,
  FILE_SKILL_RELOAD_ARIA_LABEL,
  FILE_SKILL_RELOAD_LABEL,
  FILE_SKILL_SCOPE_LABEL,
  SKILL_EXPORT_ALL_LABEL,
  fileSkillDir,
  fileSkillWarning,
  groupFileSkills,
  isExportableFileSkill,
  skillBodyMetaLabel,
  skillExportAllLabel,
  skillExportAriaLabel,
  skillExportStartedNote,
  skillBodyPreviewText,
  skillFileRefPath,
} from "../src/lib/fileSkills";
import type { FileSkillInfo } from "../src/types";

function fileSkill(overrides: Partial<FileSkillInfo> = {}): FileSkillInfo {
  return {
    name: "alpha",
    description: "アルファの説明",
    path: "/workspace/.agents/skills/alpha/SKILL.md",
    relativePath: ".agents/skills/alpha/SKILL.md",
    scope: "user",
    disableModelInvocation: false,
    shadowed: [],
    overridden: false,
    ...overrides,
  };
}

function builtinSkill(overrides: Partial<FileSkillInfo> = {}): FileSkillInfo {
  return fileSkill({
    name: "skill-creator",
    path: "/workspace/.u7agent/builtin-skills/skill-creator/SKILL.md",
    relativePath: ".u7agent/builtin-skills/skill-creator/SKILL.md",
    scope: "builtin",
    body: "---\nname: skill-creator\n---\n本文\n",
    version: "1",
    ...overrides,
  });
}

test("重複が無いスキルには警告を出さない", () => {
  assert.equal(fileSkillWarning(fileSkill()), null);
});

test("同名のスキルがあるときは有効な側と読み込まれない側を示す", () => {
  const warning = fileSkillWarning(
    fileSkill({
      shadowed: [
        { path: "/workspace/.agents/skills/shared/SKILL.md", relativePath: ".agents/skills/shared/SKILL.md" },
        { path: "/workspace/.agents/skills/b/SKILL.md", relativePath: ".agents/skills/b/SKILL.md" },
      ],
    }),
  );
  assert.equal(
    warning,
    "同名のスキルが 3 件あります。有効: .agents/skills/alpha/SKILL.md / 読み込まれない: .agents/skills/shared/SKILL.md, .agents/skills/b/SKILL.md",
  );
});

test("組み込みは上書きされているときだけ警告を出す", () => {
  assert.equal(fileSkillWarning(builtinSkill()), null);
  assert.equal(
    fileSkillWarning(builtinSkill({ overridden: true })),
    "上書きされています（同名の共通スキルが優先されます）",
  );
});

test("グループ分けは組み込みを共通スキルから分ける", () => {
  const common = fileSkill();
  const builtin = builtinSkill();
  const groups = groupFileSkills([common, builtin, fileSkill({ scope: "project" })]);
  assert.deepEqual(
    groups.common.map((skill) => [skill.scope, skill.name]),
    [
      ["user", "alpha"],
      ["project", "alpha"],
    ],
  );
  assert.deepEqual(
    groups.builtin.map((skill) => skill.name),
    ["skill-creator"],
  );
});

test("スコープの表示名は 3 種類そろっている", () => {
  assert.deepEqual(FILE_SKILL_SCOPE_LABEL, { user: "共通", project: "プロジェクト", builtin: "組み込み" });
});

test("再読み込みの読み上げ名は視覚ラベルを含み、更新される 2 つのグループを挙げる", () => {
  // 視覚ラベルを名前が含まないと、音声入力で「再読み込み」と言っても押せない (WCAG 2.5.3)
  assert.ok(FILE_SKILL_RELOAD_ARIA_LABEL.includes(FILE_SKILL_RELOAD_LABEL));
  assert.ok(FILE_SKILL_RELOAD_ARIA_LABEL.includes(FILE_SKILL_GROUP_LABEL));
  assert.ok(FILE_SKILL_RELOAD_ARIA_LABEL.includes(BUILTIN_SKILL_GROUP_LABEL));
});

test("ファイルタブの root は root 相対の SKILL.md の親だけを返す", () => {
  assert.equal(fileSkillDir(fileSkill()), ".agents/skills/alpha");
  assert.equal(
    fileSkillDir(fileSkill({ scope: "project", relativePath: "projects/app/.agents/skills/alpha/SKILL.md" })),
    "projects/app/.agents/skills/alpha",
  );
  // 親が無い / 本文ファイルでない / 途中に空セグメントがあるものは root にしない
  for (const relativePath of ["SKILL.md", ".agents/skills/alpha/README.md", ".agents//skills/alpha/SKILL.md"]) {
    assert.equal(fileSkillDir(fileSkill({ relativePath })), null, relativePath);
  }
});

test("単体でエクスポートできるのは共通の置き場の直下のスキルだけ", () => {
  assert.equal(isExportableFileSkill(fileSkill()), true);
  const rejected: Partial<FileSkillInfo>[] = [
    // 組み込みは実ファイルが無く、プロジェクトのスキルは共通の置き場の外
    builtinSkill(),
    { scope: "project", relativePath: "projects/app/.agents/skills/alpha/SKILL.md" },
    // 入れ子は一括エクスポートにも入らず、インポートも受けない
    { relativePath: ".agents/skills/group/sub/SKILL.md" },
    { relativePath: ".agents/skills/.hidden/SKILL.md" },
    { relativePath: ".agents/skills/alpha/README.md" },
    { relativePath: ".agents/skills//SKILL.md" },
    { relativePath: "SKILL.md" },
  ];
  for (const overrides of rejected) {
    assert.equal(isExportableFileSkill(fileSkill(overrides)), false, overrides.relativePath);
  }
});

test("単体エクスポートの読み上げ名は視覚ラベルとスキル名を含む", () => {
  // 一覧の帯の「一括エクスポート」と範囲を区別でき、視覚ラベルも含む (WCAG 2.5.3)
  assert.equal(skillExportAriaLabel("alpha"), "alpha をエクスポート");
});

test("一括エクスポートのラベルは一覧の件数を添え、未取得では件数を出さない", () => {
  assert.equal(skillExportAllLabel(3), `${SKILL_EXPORT_ALL_LABEL}（3）`);
  // 0 件は一覧が取れている事実なので、未取得と混ぜずに 0 を出す
  assert.equal(skillExportAllLabel(0), `${SKILL_EXPORT_ALL_LABEL}（0）`);
  assert.equal(skillExportAllLabel(), SKILL_EXPORT_ALL_LABEL);
});

test("エクスポート開始の注記は check の合計サイズを出す", () => {
  assert.equal(skillExportStartedNote(2048), "ZIP の保存を開始しました（合計 2.0 KB）。");
});

test("組み込みと root の外を指すパスにはファイルタブの root を返さない", () => {
  // 組み込みの relativePath は root 相対の形をしているが、ワークスペースに実体が無い仮想パス
  assert.equal(fileSkillDir(builtinSkill()), null);
  const rejected = [
    "",
    "/workspace/.agents/skills/alpha/SKILL.md",
    "C:/work/.agents/skills/alpha/SKILL.md",
    "C:\\work\\.agents\\skills\\alpha\\SKILL.md",
    "//server/share/skills/alpha/SKILL.md",
    "..",
    "../skills/alpha/SKILL.md",
    ".agents/skills/../other/SKILL.md",
  ];
  for (const relativePath of rejected) {
    assert.equal(fileSkillDir(fileSkill({ relativePath })), null, relativePath);
  }
  // .. はセグメント全体のときだけ親参照 (release..notes のような名前は巻き込まない)
  assert.equal(fileSkillDir(fileSkill({ relativePath: "skills/release..notes/SKILL.md" })), "skills/release..notes");
});

// スコープタブと検索で一覧を絞る。件数は検索で絞る前のスコープ単位で数える。
test("スコープタブの件数は組み込み・共通・GitHub に分け、すべては合計を出す", async () => {
  const { fileSkillScopeCounts } = await import("../src/lib/fileSkills");
  const counts = fileSkillScopeCounts([
    fileSkill({ scope: "user" }),
    fileSkill({ scope: "project", name: "beta" }),
    fileSkill({ scope: "builtin", name: "gamma" }),
    fileSkill({ name: "delta", source: { repoId: 1, owner: "example", repo: "skills" } }),
  ]);
  // 同期分は同じ共通スコープでも「共通」に混ぜない (タブの合計がすべてと一致する)
  assert.deepEqual(counts, { all: 4, builtin: 1, common: 2, github: 1 });
});

test("スコープと検索の絞り込みは組み込みを先頭にし、取得順を保つ", async () => {
  const { filterFileSkills } = await import("../src/lib/fileSkills");
  const alpha = fileSkill({ name: "alpha", description: "共通の説明" });
  const beta = fileSkill({ name: "beta", description: "組み込みの説明", scope: "builtin" });
  const gamma = fileSkill({ name: "gamma", description: "共通の説明" });
  const skills = [alpha, beta, gamma];

  assert.deepEqual(
    filterFileSkills(skills, "all", "").map((skill) => skill.name),
    ["beta", "alpha", "gamma"],
  );
  assert.deepEqual(
    filterFileSkills(skills, "builtin", "").map((skill) => skill.name),
    ["beta"],
  );
  assert.deepEqual(
    filterFileSkills(skills, "common", "").map((skill) => skill.name),
    ["alpha", "gamma"],
  );
  assert.deepEqual(
    filterFileSkills(skills, "all", "説明").map((skill) => skill.name),
    ["beta", "alpha", "gamma"],
  );
  assert.deepEqual(
    filterFileSkills(skills, "common", "gamma").map((skill) => skill.name),
    ["gamma"],
  );
});

test("GitHub タブは同期分だけを出し、すべてでは組み込み・共通の後ろにまとめる", async () => {
  const { filterFileSkills } = await import("../src/lib/fileSkills");
  const synced = fileSkill({ name: "delta", source: { repoId: 1, owner: "example", repo: "skills" } });
  const alpha = fileSkill({ name: "alpha" });
  const beta = fileSkill({ name: "beta", scope: "builtin" });
  const skills = [synced, alpha, beta];

  assert.deepEqual(
    filterFileSkills(skills, "github", "").map((skill) => skill.name),
    ["delta"],
  );
  assert.deepEqual(
    filterFileSkills(skills, "common", "").map((skill) => skill.name),
    ["alpha"],
  );
  assert.deepEqual(
    filterFileSkills(skills, "all", "").map((skill) => skill.name),
    ["beta", "alpha", "delta"],
  );
});

test("本文のプレビューは先頭の frontmatter を落とし、形が崩れたものは触らない", () => {
  // 名前と説明はヘッダと説明欄に出ているので、本文のプレビューでは繰り返さない
  assert.equal(skillBodyPreviewText("---\nname: alpha\ndescription: x\n---\n# 手順\n"), "# 手順\n");
  assert.equal(skillBodyPreviewText("---\r\nname: alpha\r\n---\r\n本文\n"), "本文\n");
  // frontmatter の無い本文、閉じの無い本文はそのまま (水平線だけを frontmatter と誤認しない)
  assert.equal(skillBodyPreviewText("# 手順\n本文\n"), "# 手順\n本文\n");
  assert.equal(skillBodyPreviewText("---\n\n本文\n"), "---\n\n本文\n");
  assert.equal(skillBodyPreviewText(""), "");
});

test("本文のヘッダの行数はソースの行数で、空の本文には行数を出さない", () => {
  assert.equal(skillBodyMetaLabel(""), "SKILL.md");
  assert.equal(skillBodyMetaLabel("a\n"), "SKILL.md · 1 行");
  assert.equal(skillBodyMetaLabel("a\nb\n"), "SKILL.md · 2 行");
});

test("本文のコードスパンはスキルディレクトリ配下のパスだけを参照として採る", () => {
  // 「パス + 引数」で書かれる本文が多いので、先頭の 1 語を見る
  assert.equal(skillFileRefPath("scripts/survey.sh <dir>"), "scripts/survey.sh");
  assert.equal(skillFileRefPath("references/checklist.md"), "references/checklist.md");
  assert.equal(skillFileRefPath("./scripts/a.py"), "scripts/a.py");
  // コマンド行の先頭がパスでないもの、裸名、ディレクトリ、root の外はリンクにしない
  assert.equal(skillFileRefPath("bash scripts/a.sh"), null);
  assert.equal(skillFileRefPath('rg -l "func main"'), null);
  assert.equal(skillFileRefPath("AGENTS.md"), null);
  assert.equal(skillFileRefPath("src/"), null);
  assert.equal(skillFileRefPath("/etc/passwd"), null);
  assert.equal(skillFileRefPath("../secrets/x.env"), null);
  assert.equal(skillFileRefPath("a b/c.sh"), null);
});

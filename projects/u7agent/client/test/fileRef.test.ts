// インラインコードからファイル参照を拾う matcher と、面の種別つきで解決する純関数。
// 採否は docs/file-tree.md#字面の判定matcher の採否表をそのままテストケースにする。
import assert from "node:assert/strict";
import test from "node:test";
import {
  directChildName,
  isCommonSkillPath,
  matchFileRef,
  resolveBareFileRef,
  resolveFileRef,
  resolveFileRefTarget,
  resolveLinkRefTarget,
} from "../src/lib/fileRef";

const ACCEPTED: [input: string, path: string][] = [
  ["index.html", "index.html"],
  ["./a/b.png", "a/b.png"],
  ["a//b.png", "a/b.png"],
  ["a/./b.png", "a/b.png"],
  ["foo(bar).png", "foo(bar).png"],
  ["release..notes.md", "release..notes.md"],
  [".u7agent/uploads/3a7bfba36f/a.png", ".u7agent/uploads/3a7bfba36f/a.png"],
];

test("matcher: 採用する字面は正規化したパスを返す", () => {
  for (const [input, path] of ACCEPTED) {
    assert.equal(matchFileRef(input), path, input);
  }
});

test("matcher: 別表記は同じタブのキーになる", () => {
  assert.equal(matchFileRef("a//b.png"), matchFileRef("a/./b.png"));
  assert.equal(matchFileRef("./a/b.png"), matchFileRef("a/b.png"));
});

const REJECTED: [input: string, reason: string][] = [
  ["assets/", "末尾スラッシュ (ディレクトリ)"],
  ["localStorage", "ドット付き拡張子が無い"],
  ["node --check script.js", "空白を含むコマンド行"],
  ["v1.2.3", "拡張子が数字だけ"],
  ["https://example.com/a.html", "scheme 付き (URL)"],
  ["file:///tmp/a.html", "scheme 付き (URL)"],
  ["//host/a.png", "authority 形式"],
  ["foo.bar()", "拡張子に記号が入る"],
  ["a\u0000.png", "制御文字 (U+0000)"],
  ["a\u007f.png", "制御文字 (U+007F)"],
  ["a\u00a0b.png", "Unicode 空白 (U+00A0)"],
  ["a\u3000b.png", "Unicode 空白 (U+3000)"],
  ["a/../b.html", "親参照セグメント"],
  [".gitignore", "最終セグメントが dotfile"],
  [".env.local", "最終セグメントが dotfile"],
  ["x.", "末尾ドットのセグメント"],
  ["a.png/.", "末尾ドットのセグメント (正規化前の検査)"],
  ["a\\b.png", "バックスラッシュ"],
  ["", "空文字"],
];

test("matcher: 採用しない字面は null になる", () => {
  for (const [input, reason] of REJECTED) {
    assert.equal(matchFileRef(input), null, `${JSON.stringify(input)} (${reason})`);
  }
});

test("解決: rootCwd 前置きの絶対パスは cwd 相対になる", () => {
  const root = "/workspace";
  const cwd = "projects/u7agent";
  assert.equal(resolveFileRef("/workspace/projects/u7agent/index.html", root, cwd), "index.html");
  assert.equal(resolveFileRef("/workspace/projects/u7agent/nested/a.png", root, cwd), "nested/a.png");
  assert.equal(resolveFileRef("./index.html", root, cwd), "index.html");
  // rootCwd の末尾スラッシュは有無を問わない
  assert.equal(resolveFileRef("/workspace/projects/u7agent/index.html", `${root}/`, cwd), "index.html");
});

test("解決: cwd 外の絶対パスは null になる", () => {
  const root = "/workspace";
  const cwd = "projects/u7agent";
  assert.equal(resolveFileRef("/workspace/other/a.html", root, cwd), null, "別ディレクトリ");
  assert.equal(resolveFileRef("/workspace/.u7agent/uploads/3a7bfba36f/a.png", root, cwd), null, "添付の置き場");
  assert.equal(resolveFileRef("/workspace/a.html", root, cwd), null, "root 直下 (cwd の親)");
  assert.equal(resolveFileRef("/etc/passwd.md", root, cwd), null, "root の外");
});

test("解決: rootCwd 未取得なら絶対パスは不採用、相対は cwd 相対のまま", () => {
  assert.equal(resolveFileRef("/workspace/projects/u7agent/index.html", "", "projects/u7agent"), null);
  assert.equal(resolveFileRef("index.html", "", "projects/u7agent"), "index.html");
});

test("解決: 明示的な相対は cwd 前置きを剥がさない", () => {
  const root = "/workspace";
  const cwd = "projects/u7agent";
  assert.equal(resolveFileRef("projects/u7agent/a.html", root, cwd), "projects/u7agent/a.html");
  assert.equal(resolveFileRef(".u7agent/uploads/3a7bfba36f/a.png", root, cwd), ".u7agent/uploads/3a7bfba36f/a.png");
});

test("解決: cwd 未確定 (セッションなし) は対象外", () => {
  assert.equal(resolveFileRef("index.html", "/workspace", ""), null);
  assert.equal(resolveFileRef("/workspace/index.html", "/workspace", ""), null);
});

test("解決: matcher を通らない字面は解決しない", () => {
  assert.equal(resolveFileRef("localStorage", "/workspace", "projects/u7agent"), null);
  assert.equal(resolveFileRef("a/../b.html", "/workspace", "projects/u7agent"), null);
});

/** 未所属チャットの作業フォルダ。共通スキルの置き場 (root 直下) とは別の座標になる */
const UNASSIGNED_CWD = ".u7agent/sessions/s1";

/** コードスパンでは裸名を採らない (画像の src 解決は matchFileRef / resolveFileRef のまま) */
test("面つき解決: ディレクトリ区切りを持たない裸名は不採用にする", () => {
  const root = "/workspace";
  const cwd = "projects/u7agent";
  // 存在しない語 (AGENTS.md / index.html / navigator.clipboard) をリンク化しないための除外
  for (const raw of ["AGENTS.md", "index.html", "navigator.clipboard", "cafe.png", "feedback.md"]) {
    assert.equal(resolveFileRefTarget(raw, root, cwd), null, raw);
  }
  // 区切りを持つ字面は、正規化後の最終セグメントが裸名でも採用する (元の字面で判定する)
  assert.deepEqual(resolveFileRefTarget("./index.html", root, cwd), { kind: "work", path: "index.html" });
  assert.deepEqual(resolveFileRefTarget("docs/readme.md", root, cwd), { kind: "work", path: "docs/readme.md" });
  assert.deepEqual(resolveFileRefTarget(`${root}/projects/u7agent/index.html`, root, cwd), {
    kind: "work",
    path: "index.html",
  });
});

test("裸名の除外はコードスパンの解決だけに閉じる (画像が使う matcher は変更しない)", () => {
  const root = "/workspace";
  const cwd = "projects/u7agent";
  for (const raw of ["cafe.png", "index.html"]) {
    assert.equal(matchFileRef(raw), raw, raw);
    assert.equal(resolveFileRef(raw, root, cwd), raw, raw);
  }
});

test("共通スキル配下のパス判定は、置き場の名前の位置を見る", () => {
  assert.equal(isCommonSkillPath(".agents/skills/alpha/SKILL.md"), true);
  assert.equal(isCommonSkillPath(".agents/skills"), false, "ディレクトリ自身はファイルパスではない");
  assert.equal(isCommonSkillPath(".agents/skillsx/alpha/SKILL.md"), false);
  assert.equal(isCommonSkillPath("projects/u7agent/.agents/skills/alpha/SKILL.md"), false);
});

test("面つき解決: 共通スキルの絶対パスはスキル面の (root, path) になる", () => {
  const root = "/workspace";
  assert.deepEqual(resolveFileRefTarget(`${root}/.agents/skills/alpha/SKILL.md`, root, UNASSIGNED_CWD), {
    kind: "skill",
    root: ".agents/skills/alpha",
    path: "SKILL.md",
  });
  // 補助ファイルも SKILL.md と同じ skill dir を root にする
  assert.deepEqual(resolveFileRefTarget(`${root}/.agents/skills/alpha/assets/a.png`, root, UNASSIGNED_CWD), {
    kind: "skill",
    root: ".agents/skills/alpha",
    path: "assets/a.png",
  });
  // SKILL.md 以外の配置も開く (首尾に置ける名前は見ない)
  assert.deepEqual(resolveFileRefTarget(`${root}/.agents/skills/alpha/notes.md`, root, UNASSIGNED_CWD), {
    kind: "skill",
    root: ".agents/skills/alpha",
    path: "notes.md",
  });
  assert.deepEqual(resolveFileRefTarget(`${root}/.agents/skills/alpha/nested/deep/x.md`, root, UNASSIGNED_CWD), {
    kind: "skill",
    root: ".agents/skills/alpha",
    path: "nested/deep/x.md",
  });
});

test("リンク解決: 遷移先を字面で示すため裸名も採り、クエリとフラグメントは落とす", () => {
  const root = "/workspace";
  const cwd = "projects/u7agent";
  assert.deepEqual(resolveLinkRefTarget("docs/design.md", root, cwd), {
    kind: "work",
    path: "docs/design.md",
  });
  // コードスパンでは不採用の裸名も、リンクなら遷移先を明示しているので採る
  assert.deepEqual(resolveLinkRefTarget("AGENTS.md", root, cwd), { kind: "work", path: "AGENTS.md" });
  assert.deepEqual(resolveLinkRefTarget("./index.html", root, cwd), { kind: "work", path: "index.html" });
  // タブに写せない位置指定とクエリは落とし、実在確認はパスだけで行う
  assert.deepEqual(resolveLinkRefTarget("notes/a.md#L10", root, cwd), { kind: "work", path: "notes/a.md" });
  assert.deepEqual(resolveLinkRefTarget("notes/a.md?raw=1#top", root, cwd), { kind: "work", path: "notes/a.md" });
  assert.deepEqual(resolveLinkRefTarget(`${root}/projects/u7agent/a.md`, root, cwd), { kind: "work", path: "a.md" });
  // 共通スキルの絶対パスはコードスパンと同じくスキル面へ回す
  assert.deepEqual(resolveLinkRefTarget(`${root}/.agents/skills/alpha/SKILL.md`, root, UNASSIGNED_CWD), {
    kind: "skill",
    root: ".agents/skills/alpha",
    path: "SKILL.md",
  });
});

test("リンク解決: ページ内リンク・外部 URL・開けない字面は対象外", () => {
  const root = "/workspace";
  const cwd = "projects/u7agent";
  for (const href of [
    "#section",
    "?tab=1",
    "",
    "https://example.com/a.md",
    "mailto:a@example.com",
    "//host/a.md",
    "a/../b.md",
    "assets/",
    ".gitignore",
    "localStorage",
    "/etc/passwd.md",
    "/workspace/other/a.md",
  ]) {
    assert.equal(resolveLinkRefTarget(href, root, cwd), null, href);
  }
  assert.equal(resolveLinkRefTarget("a.md", root, ""), null, "cwd 未確定");
  assert.equal(resolveLinkRefTarget("/workspace/projects/u7agent/a.md", "", cwd), null, "rootCwd 未取得");
});

test("面つき解決: root / path の境界はスキル名の位置で切る", () => {
  const root = "/workspace";
  // 名前は最初のセグメント 1 つ。`alpha-2` は別のスキルで、`alpha` へ混ぜない
  assert.deepEqual(resolveFileRefTarget(`${root}/.agents/skills/alpha-2/SKILL.md`, root, UNASSIGNED_CWD), {
    kind: "skill",
    root: ".agents/skills/alpha-2",
    path: "SKILL.md",
  });
  // 空セグメントは matcher の正規化後の座標で見る
  assert.deepEqual(resolveFileRefTarget(`${root}/.agents/skills/alpha/./SKILL.md`, root, UNASSIGNED_CWD), {
    kind: "skill",
    root: ".agents/skills/alpha",
    path: "SKILL.md",
  });
  // rootCwd の末尾スラッシュは有無を問わない
  assert.equal(
    resolveFileRefTarget(`${root}/.agents/skills/alpha/SKILL.md`, `${root}/`, UNASSIGNED_CWD)?.kind,
    "skill",
  );
});

test("面つき解決: 名前が取れない階層と、共通スキル以外の root 外パスは不採用", () => {
  const root = "/workspace";
  assert.equal(resolveFileRefTarget(`${root}/.agents/skills`, root, UNASSIGNED_CWD), null, ".agents/skills 直下");
  assert.equal(resolveFileRefTarget(`${root}/.agents/skills/alpha`, root, UNASSIGNED_CWD), null, "名前だけの階層");
  assert.equal(
    resolveFileRefTarget(`${root}/.agents/skillsx/alpha/SKILL.md`, root, UNASSIGNED_CWD),
    null,
    "接頭辞の別名",
  );
  assert.equal(resolveFileRefTarget(`${root}/generated/cafe.png`, root, UNASSIGNED_CWD), null, "root 直下の成果物");
  assert.equal(resolveFileRefTarget("/etc/passwd.md", root, UNASSIGNED_CWD), null, "root の外");
  // プロジェクトスキルは未所属チャットの cwd 外で、共通スキルの置き場でもない
  assert.equal(
    resolveFileRefTarget(`${root}/projects/x/.agents/skills/alpha/SKILL.md`, root, UNASSIGNED_CWD),
    null,
    "プロジェクトスキル",
  );
  assert.equal(resolveFileRefTarget(`${root}/.agents/skills/alpha/`, root, UNASSIGNED_CWD), null, "末尾スラッシュ");
  assert.equal(resolveFileRefTarget("/etc/passwd.md", "", UNASSIGNED_CWD), null, "rootCwd 未取得");
  assert.equal(resolveFileRefTarget(`${root}/.agents/skills/alpha/SKILL.md`, root, ""), null, "cwd 未確定");
});

test("面つき解決: cwd 配下の絶対パスは既存の作業フォルダ面を優先する", () => {
  const root = "/workspace";
  // プロジェクトの cwd が共通スキル配下にある場合でも、既存の採否を変えない
  assert.deepEqual(resolveFileRefTarget(`${root}/.agents/skills/alpha/SKILL.md`, root, ".agents/skills/alpha"), {
    kind: "work",
    path: "SKILL.md",
  });
  // workspace 相対の `.agents/skills/...` は cwd 相対のまま (project skill と衝突するため振り分けない)
  assert.deepEqual(resolveFileRefTarget(".agents/skills/alpha/SKILL.md", root, UNASSIGNED_CWD), {
    kind: "work",
    path: ".agents/skills/alpha/SKILL.md",
  });
  // 明示的な相対と cwd 配下の絶対パスは従来どおり (裸名は区切りを持つ字面の例へ変える)
  assert.deepEqual(resolveFileRefTarget("./index.html", root, "projects/u7agent"), {
    kind: "work",
    path: "index.html",
  });
  assert.deepEqual(resolveFileRefTarget(`${root}/projects/u7agent/a.html`, root, "projects/u7agent"), {
    kind: "work",
    path: "a.html",
  });
});

test("裸名の解決: 区切りを持たない字面だけを cwd 直下の名前にし、採否は一覧に任せる", () => {
  assert.equal(resolveBareFileRef("月次レポート.xlsx", "/workspace", "proj"), "月次レポート.xlsx");
  assert.equal(resolveBareFileRef("build_report.py", "/workspace", "proj"), "build_report.py");
  // 区切りを持つ字面は resolveFileRefTarget の担当
  assert.equal(resolveBareFileRef("out/a.xlsx", "/workspace", "proj"), null);
  assert.equal(resolveBareFileRef("./a.xlsx", "/workspace", "proj"), null);
  // 参照にならない字面と、作業フォルダが未確定のセッション
  assert.equal(resolveBareFileRef("localStorage", "/workspace", "proj"), null);
  assert.equal(resolveBareFileRef(".env", "/workspace", "proj"), null);
  assert.equal(resolveBareFileRef("a.xlsx", "/workspace", ""), null);
});

test("直下の判定: 作業フォルダ面で、解決後に cwd 直下を指す参照だけが直下の名前を持つ", () => {
  // ./ 付きと cwd 配下の絶対パスは、解決すると直下の名前になる (書き方で出し分けない)
  assert.equal(directChildName({ kind: "work", path: "a.xlsx" }), "a.xlsx");
  assert.equal(
    directChildName(resolveFileRefTarget("./a.xlsx", "/workspace", "proj") ?? { kind: "work", path: "x/y" }),
    "a.xlsx",
  );
  assert.equal(
    directChildName(
      resolveFileRefTarget("/workspace/proj/a.xlsx", "/workspace", "proj") ?? { kind: "work", path: "x/y" },
    ),
    "a.xlsx",
  );
  assert.equal(directChildName({ kind: "work", path: "out/a.xlsx" }), null);
  assert.equal(directChildName({ kind: "skill", root: ".agents/skills/alpha", path: "SKILL.md" }), null);
});

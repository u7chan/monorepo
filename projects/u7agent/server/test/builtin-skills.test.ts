// 同梱スキル (server/src/builtin-skills/<name>/SKILL.md) の規約と、仮想パスの解決・read 用の整形を固定する。
// バンドル本体は SDK の loadSkillsFromDir で読み込むため、ここでも同じ入口で検証する。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSkillsFromDir, DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateHead } from "@earendil-works/pi-coding-agent";
import {
  assertBuiltinSkillBodyFits,
  BUILTIN_SKILLS,
  BUILTIN_SKILLS_DIR_REL,
  builtinSkillByName,
  builtinSkillEntries,
  builtinSkillForRequestedPath,
  builtinSkillPath,
  formatBuiltinSkillBody,
  loadBuiltinSkills,
} from "../src/builtin-skills";

const ROOT = "/workspace";
const BUNDLED_DIR = fileURLToPath(new URL("../src/builtin-skills/", import.meta.url));
const SKILL_CREATOR = builtinSkillByName("skill-creator");
const SERVE = builtinSkillByName("serve");
const BROWSER = builtinSkillByName("browser");
const XLSX = builtinSkillByName("xlsx");
const GITHUB_IMPORT = builtinSkillByName("github-import");

test("同梱 SKILL.md は SDK の frontmatter 検証を通り、registry と名前が一致する", () => {
  const loaded = loadSkillsFromDir({ dir: BUNDLED_DIR, source: "u7agent" });
  assert.deepEqual(loaded.diagnostics, []);
  assert.deepEqual(
    loaded.skills.map((skill) => skill.name),
    BUILTIN_SKILLS.map((skill) => skill.name),
  );
  for (const skill of BUILTIN_SKILLS) {
    const file = loaded.skills.find((candidate) => candidate.name === skill.name);
    assert.ok(file, `${skill.name} の SKILL.md がある`);
    assert.equal(skill.body, readFileSync(file.filePath, "utf8"));
    assert.equal(skill.disableModelInvocation, file.disableModelInvocation);
  }
});

test("同梱スキルは name / description / version の規約を満たす", () => {
  assert.ok(SKILL_CREATOR, "skill-creator が同梱されている");
  for (const skill of BUILTIN_SKILLS) {
    assert.match(skill.name, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${skill.name}: 小文字英数字とハイフン`);
    assert.ok(skill.name.length <= 64, `${skill.name}: 64 字以内`);
    assert.ok(skill.description.trim().length > 0, `${skill.name}: description が空でない`);
    assert.ok(skill.description.length <= 1024, `${skill.name}: description は 1024 字以内`);
    assert.ok(skill.version.trim().length > 0, `${skill.name}: version がある`);
    assert.match(skill.body, /^---\n/, `${skill.name}: frontmatter から始まる`);
    assert.match(skill.body, new RegExp(`\\nname: ${skill.name}\\n`), `${skill.name}: name が一致する`);
  }
});

test("同梱の serve スキルは到達条件と検証ループを本文に持つ", () => {
  assert.ok(SERVE, "serve が同梱されている");
  // 以前は appendSystemPrompt が名指ししていた作法。契約の正はこの本文へ移した
  for (const text of [
    "0.0.0.0",
    "8080",
    "--strictPort",
    "curl -fsS http://127.0.0.1:8080/",
    ".u7agent/serve/app.log",
    "nohup",
    "serve` ツール",
  ]) {
    assert.ok(SERVE.body.includes(text), text);
  }
  // モデルが自分で起動するスキルなので、自動起動を止めない
  assert.equal(SERVE.disableModelInvocation, false);
  // description は索引から引くための短い trigger に留める (本文の目次を写さない)
  assert.match(SERVE.description, /成果物を見せるためにアプリを起動/);
  // 自己確認はデバッグ用 serve (127.0.0.1 の 18000 帯) を使わせ、公開枠はユーザーの閲覧用に残す
  for (const text of [
    "debug_start",
    "debug_stop",
    "debug_status",
    "U7AGENT_DEBUG_PORT",
    "18000",
    "127.0.0.1",
    ".u7agent/serve/debug/",
  ]) {
    assert.ok(SERVE.body.includes(text), text);
  }
  assert.match(SERVE.body, /実績[^。]*記録されない/);
});

test("同梱の serve スキルは種別ごとの注入先と値を見せない確認方法を本文に持つ", () => {
  assert.ok(SERVE, "serve が同梱されている");
  // 本文を変えたら VERSIONS も上げる運用なので、版そのものを固定して上げ忘れを検出する
  assert.equal(SERVE.version, "4");
  for (const text of [
    "自分の `bash`",
    "`serve` / `debug_start` の起動プロセス",
    '[ -n "${NAME+x}" ]',
    'String("NAME" in process.env)',
    "[REDACTED]",
    "注入されたことの証明にはならない",
  ]) {
    assert.ok(SERVE.body.includes(text), text);
  }
  // bash の undefined を未登録と読ませない (シークレットは bash へ渡らない)
  assert.match(SERVE.body, /シークレットは `bash` へ渡らない/);
});

test("同梱の browser スキルは確認の流れと、外部到達・保存・見えないときの契約を本文に持つ", () => {
  assert.ok(BROWSER, "browser が同梱されている");
  // エージェントが自分で使うスキルなので、索引から見える (自動起動を止めない)
  assert.equal(BROWSER.disableModelInvocation, false);
  assert.match(BROWSER.description, /ブラウザ/);

  for (const text of [
    // デバッグ用 serve のポートをブラウザで見る流れ (公開枠はユーザーへ見せるときだけ)
    "u7agent-browser check http://127.0.0.1:18000/",
    "u7agent-browser shot http://127.0.0.1:18000/ shot.png",
    // 外部到達の制限と、3 表記だけを許可すること
    "localhost",
    "[::1]",
    "--no-sandbox",
    "ループバック以外へは通信しません",
    "外部へ redirect されました",
    // 起動に失敗したときのログと、ログと原因が一対一でないこと
    "No usable sandbox",
    "Failed to create headless user data directory container.",
    "chrome_crashpad_handler: --database is required",
    "ログと原因は一対一ではない",
    // run が任意コードで、ポリシーは標準経路にだけ効くこと
    "run <file.mjs>",
    // 画像を見られないモデルでは注記だけが返ること
    "does not support images",
    // 保証しないこと (GPU を使わない描画)
    "WebGL",
  ]) {
    assert.ok(BROWSER.body.includes(text), text);
  }

  // 外部到達の拒否は shot / dom が 2、check が 1。一律に入力エラーと読ませない
  assert.match(BROWSER.body, /`shot` \/ `dom` は[^。]*`2`、`check` は[^。]*`1`/);
  // 返された保存パスを read してから Markdown へ貼らせる (要求したパスは使わせない)
  assert.match(BROWSER.body, /返されたパスを `read` して目視する/);
  assert.match(BROWSER.body, /返されたパスだけを使う/);
  assert.match(BROWSER.body, /!\[/);
  // 私用の確認サーバーに公開枠 (8080) を奪わせない
  assert.match(BROWSER.body, /8080 を自分用の確認サーバーで使う/);
  // 確認はデバッグ用 serve のポートを開く (公開枠はユーザーへ見せるときだけ)
  assert.match(BROWSER.body, /debug_start/);
  // 同梱物を入れ直させない
  assert.match(BROWSER.body, /自分でブラウザやドライバを導入する/);
});

test("同梱の xlsx スキルは再計算・PNG・変換の入口と、出力を上書きしない契約を本文に持つ", () => {
  assert.ok(XLSX, "xlsx が同梱されている");
  // 本文を変えたら VERSIONS も上げる運用なので、版そのものを固定して上げ忘れを検出する
  assert.equal(XLSX.version, "1");
  assert.equal(XLSX.disableModelInvocation, false);
  for (const text of [
    "u7agent-office recalc",
    "u7agent-office png",
    "data_only=True",
    "command -v u7agent-office",
    "`.xlsm`（マクロ）は対象外",
  ]) {
    assert.ok(XLSX.body.includes(text), text);
  }
  // 出力の上書きを拒否する契約と、作り直すときの手順
  assert.match(XLSX.body, /終了コード 2 で拒否/);
  assert.match(XLSX.body, /前の出力を `rm` してから/);
  // .xls / .ods は変換だけで、読み書きの手順は持たない
  assert.match(XLSX.body, /`\.xls` \/ `\.ods` は変換だけ/);
  // 生の soffice を呼ばせない
  assert.match(XLSX.body, /`soffice` を直接呼ばない/);
});

test("同梱物の読み込みは空 dir・壊れた frontmatter・版の不足で落ちる", () => {
  const dir = mkdtempSync(join(tmpdir(), "u7agent-builtin-load-"));
  const write = (content: string) => {
    mkdirSync(join(dir, "sample"), { recursive: true });
    writeFileSync(join(dir, "sample", "SKILL.md"), content);
  };

  // dir ごと欠けたイメージ (SKILL.md が 1 つも無い)
  assert.throws(() => loadBuiltinSkills({ dir, versions: { sample: "1" } }), /同梱スキルがありません/);

  write("---\nname: sample\ndescription: サンプル\n---\n本文\n");
  assert.deepEqual(
    loadBuiltinSkills({ dir, versions: { sample: "2" } }).map((skill) => [skill.name, skill.version]),
    [["sample", "2"]],
  );

  // description が無い frontmatter は SDK の diagnostics で落とす
  write("---\nname: sample\n---\n本文\n");
  assert.throws(() => loadBuiltinSkills({ dir, versions: { sample: "2" } }), /SKILL\.md が不正です/);

  // version の宣言が無い / VERSIONS に取り残しがある
  write("---\nname: sample\ndescription: サンプル\n---\n本文\n");
  assert.throws(() => loadBuiltinSkills({ dir, versions: {} }), /version が未定義です/);
  assert.throws(() => loadBuiltinSkills({ dir, versions: { sample: "2", ghost: "1" } }), /ghost が見つかりません/);

  // 大きすぎる本文は read が切り詰めるため、load 経由でも落とす
  write(`---\nname: sample\ndescription: サンプル\n---\n${"x\n".repeat(DEFAULT_MAX_LINES + 1)}`);
  assert.throws(() => loadBuiltinSkills({ dir, versions: { sample: "2" } }), /大きすぎます/);

  // 同じ name を別ディレクトリで宣言すると後勝ちで片方が静かに消えるため落とす
  write("---\nname: sample\ndescription: サンプル\n---\n本文\n");
  mkdirSync(join(dir, "sample-copy"), { recursive: true });
  writeFileSync(join(dir, "sample-copy", "SKILL.md"), "---\nname: sample\ndescription: 複製\n---\n本文\n");
  assert.throws(() => loadBuiltinSkills({ dir, versions: { sample: "2" } }), /name が重複しています/);
});

test("同梱 SKILL.md は read の切り詰め上限に収まっている", () => {
  for (const skill of BUILTIN_SKILLS) {
    assert.equal(truncateHead(skill.body).truncated, false, `${skill.name}: ${skill.body.length} bytes`);
  }
});

test("assertBuiltinSkillBodyFits は read と同じ上限 (truncateHead) で判定する", () => {
  assertBuiltinSkillBodyFits("line\n".repeat(500), "small");
  // 境界は SDK の truncateHead と同じくちょうど上限まで通る (末尾の改行は 1 行として数えない)
  assertBuiltinSkillBodyFits("x\n".repeat(DEFAULT_MAX_LINES), "boundary-lines");
  assertBuiltinSkillBodyFits("x".repeat(DEFAULT_MAX_BYTES), "boundary-bytes");
  assert.throws(() => assertBuiltinSkillBodyFits("x\n".repeat(DEFAULT_MAX_LINES + 1), "big"), /大きすぎます/);
  assert.throws(() => assertBuiltinSkillBodyFits("x".repeat(DEFAULT_MAX_BYTES + 1), "big"), /大きすぎます/);
});

test("github-import のコピー手順は既存のフォルダとリポジトリ外へのリンクを拒む", () => {
  const block = (GITHUB_IMPORT?.body ?? "").match(/## 4\..*?```bash\n(.*?)```/s)?.[1];
  assert.ok(block, "コピー手順のコマンドがある");
  const root = mkdtempSync(join(tmpdir(), "u7agent-github-import-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  // /tmp がシンボリックリンクの環境でも取り込めることを、リンク越しのパスで確かめる
  mkdirSync(join(root, "real-tmp"));
  symlinkSync(join(root, "real-tmp"), join(root, "linked-tmp"));
  const tmp = join(root, "linked-tmp/download");
  const cwd = join(root, "work");
  const outside = join(root, "outside");
  const prepare = () => {
    mkdirSync(join(tmp, "src/games/panda/assets"), { recursive: true });
    writeFileSync(join(tmp, "src/games/panda/index.html"), "new");
    writeFileSync(join(tmp, "src/games/panda/assets/a.bin"), "asset");
    writeFileSync(join(tmp, "src/README.md"), "root");
    writeFileSync(join(tmp, "src/LICENSE"), "MIT");
  };
  const run = () => spawnSync("bash", ["-c", block], { cwd, env: { ...process.env, tmp }, encoding: "utf8" });
  mkdirSync(cwd);
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");

  prepare();
  const copied = run();
  assert.equal(copied.status, 0, copied.stderr);
  assert.match(copied.stdout, /ライセンス: LICENSE/, "一時ファイルを消す前にライセンスの有無を出す");
  assert.deepEqual(readdirSync(cwd), ["panda"]);
  assert.deepEqual(readdirSync(join(cwd, "panda")).sort(), ["assets", "index.html"]);
  assert.equal(existsSync(tmp), false, "取得した一時ファイルを残さない");

  prepare();
  writeFileSync(join(cwd, "panda/index.html"), "edited");
  assert.notEqual(run().status, 0);
  assert.equal(readFileSync(join(cwd, "panda/index.html"), "utf8"), "edited");

  rmSync(join(cwd, "panda"), { recursive: true });
  rmSync(join(tmp, "src/games/panda"), { recursive: true });
  symlinkSync(outside, join(tmp, "src/games/panda"));
  assert.notEqual(run().status, 0);
  assert.deepEqual(readdirSync(cwd), []);
});

test("skill-creator は置き場所・frontmatter・検証・反映タイミングを書いている", () => {
  const body = SKILL_CREATOR?.body ?? "";
  assert.match(body, /\.agents\/skills\/<name>\/SKILL\.md/);
  assert.match(body, /description:.*いつ使うか/s);
  assert.match(body, /1024/);
  assert.match(body, /64 字以内/);
  assert.match(body, /references\//);
  assert.match(body, /新規セッションと復元セッション/);
  assert.match(body, /\.pi\/skills/);
  assert.match(body, /disable-model-invocation/);
  // チャット側の呼び出し方 (Phase 2) も伝える
  assert.match(body, /\/skill:<name>/);
});

test("builtinSkillPath は仮想パスを組み立てる", () => {
  assert.equal(builtinSkillPath(ROOT, "skill-creator"), `${ROOT}/${BUILTIN_SKILLS_DIR_REL}/skill-creator/SKILL.md`);
});

test("builtinSkillEntries は本文と版つきの仮想エントリを返す", () => {
  const entries = builtinSkillEntries(ROOT);
  assert.equal(entries.length, BUILTIN_SKILLS.length);
  for (const entry of entries) {
    assert.equal(entry.path, builtinSkillPath(ROOT, entry.name));
    assert.equal(entry.body, builtinSkillByName(entry.name)?.body);
    assert.equal(entry.version, builtinSkillByName(entry.name)?.version);
  }
});

test("builtinSkillForRequestedPath は仮想パスだけを組み込みスキルへ解決する", () => {
  // セッション cwd は root 直下のプロジェクトか、その下の階層のどちらもあり得る
  const cwd = join(ROOT, "proj");
  const path = builtinSkillPath(ROOT, "skill-creator");
  for (const requested of [
    path,
    ".u7agent/builtin-skills/skill-creator/SKILL.md",
    `./${BUILTIN_SKILLS_DIR_REL}/skill-creator/SKILL.md`,
    `../.u7agent/builtin-skills/skill-creator/SKILL.md`,
  ]) {
    assert.equal(builtinSkillForRequestedPath(requested, { cwd, rootCwd: ROOT })?.name, "skill-creator", requested);
  }

  for (const requested of [
    // 既知の dir でも SKILL.md 以外は対象外 (同梱していない参照ファイル)
    ".u7agent/builtin-skills/skill-creator/references/schema.md",
    // 未知の名前
    ".u7agent/builtin-skills/unknown/SKILL.md",
    // root の外
    "/other/.u7agent/builtin-skills/skill-creator/SKILL.md",
    // 仮想パスですらない
    ".agents/skills/skill-creator/SKILL.md",
    "",
    undefined,
    42,
  ]) {
    assert.equal(builtinSkillForRequestedPath(requested, { cwd, rootCwd: ROOT }), undefined, String(requested));
  }
});

test("formatBuiltinSkillBody は read と同じ offset / limit の整形をする", () => {
  const skill = { ...SKILL_CREATOR!, body: "line1\nline2\nline3\nline4" };
  assert.equal(formatBuiltinSkillBody(skill), "line1\nline2\nline3\nline4");
  assert.equal(
    formatBuiltinSkillBody(skill, { offset: 2, limit: 2 }),
    "line2\nline3\n\n[1 more lines in file. Use offset=4 to continue.]",
  );
  assert.equal(formatBuiltinSkillBody(skill, { offset: 4 }), "line4");
  assert.equal(
    formatBuiltinSkillBody(skill, { limit: 1 }),
    "line1\n\n[3 more lines in file. Use offset=2 to continue.]",
  );
  assert.throws(() => formatBuiltinSkillBody(skill, { offset: 9 }), /beyond end of file/);
});

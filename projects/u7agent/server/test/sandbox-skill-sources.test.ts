// /v1/skill-sources と、同期の管理領域に対する保護。実ファイルシステムと固定の ZIP を使い、listen せず
// app.request() で検証する。対象の選定、反映の原子性と確認の失効、手動スキルとの同名の扱いを固定する。

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import type {
  SandboxSkillsImportApply,
  SandboxSkillsImportPlan,
  SandboxSkillSource,
  SandboxSkillSourcePreview,
} from "../src/sandbox/protocol";
import { createSandboxService, type SandboxServiceOptions } from "../src/sandbox/service";
import { recoverSkillSources } from "../src/sandbox/skill-sources";
import { repositoryZip, skillText, SYMLINK_ATTRIBUTES, type RepositoryFile } from "./github-fixtures";
import { buildZip, skillEntries } from "./zip-fixtures";

const TOKEN = "test-sandbox-token-0123456789abcdef";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const MANAGED = ".u7agent/skill-sources";

type App = ReturnType<typeof createSandboxService>["app"];

function workspace(options: Partial<SandboxServiceOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skill-sources-"));
  const open = () => createSandboxService({ token: TOKEN, rootCwd: root, ...options }).app;
  return { root, app: open(), restart: open };
}

function headers(contentType = "application/json"): Record<string, string> {
  return { Authorization: `Bearer ${TOKEN}`, "Content-Type": contentType };
}

async function requestJson<T>(
  app: App,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: T & { error?: string } }> {
  const response = await app.request(path, { headers: headers(), ...init });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T & { error?: string } };
}

function preview(
  app: App,
  files: Record<string, RepositoryFile> | Buffer<ArrayBuffer>,
  { repoId = 101, owner = "example", repo = "skills", commit = SHA_A } = {},
) {
  const query = new URLSearchParams({ repoId: String(repoId), owner, repo, commit });
  return requestJson<SandboxSkillSourcePreview>(app, `/v1/skill-sources/preview?${query}`, {
    method: "POST",
    headers: headers("application/zip"),
    body: Buffer.isBuffer(files) ? files : repositoryZip(files),
  });
}

function apply(app: App, token: string) {
  return requestJson<SandboxSkillSource>(app, "/v1/skill-sources/apply", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

async function sync(app: App, files: Record<string, RepositoryFile>, target: Parameters<typeof preview>[2] = {}) {
  const checked = await preview(app, files, target);
  assert.equal(checked.status, 200, checked.body.error);
  const applied = await apply(app, checked.body.token);
  assert.equal(applied.status, 200, applied.body.error);
  return applied.body;
}

async function sources(app: App): Promise<SandboxSkillSource[]> {
  return (await requestJson<{ sources: SandboxSkillSource[] }>(app, "/v1/skill-sources")).body.sources;
}

function unsync(app: App, repoId: number, revision: string) {
  const query = new URLSearchParams({ repoId: String(repoId), revision });
  return requestJson<object>(app, `/v1/skill-sources?${query}`, { method: "DELETE" });
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

const changesOf = (body: SandboxSkillSourcePreview) => body.skills.map((skill) => [skill.name, skill.change]);

test("ルートの SKILL.md は単一スキルとして、標準フォルダとライセンスだけを相対位置のまま取り込む", async () => {
  const { app, root } = workspace();
  const source = await sync(app, {
    "SKILL.md": skillText("slides"),
    "references/guide.md": "guide",
    "references/nested/SKILL.md": skillText("nested"),
    "references/.secret": "x",
    "scripts/run.sh": "echo run",
    "scripts/CLAUDE.md": "x",
    "assets/theme.css": "body{}",
    "examples/one.md": "one",
    LICENSE: "license",
    "NOTICE.txt": "notice",
    "README.md": "readme",
    "AGENTS.md": "x",
    ".env": "x",
    "src/other.ts": "x",
  });

  assert.deepEqual(
    source.skills.map((skill) => [skill.name, skill.disableModelInvocation]),
    [["slides", true]],
  );
  assert.equal(source.skills[0]!.path, join(root, MANAGED, "repos/101/skills/slides/SKILL.md"));
  assert.deepEqual(await filesUnder(join(root, MANAGED, "repos/101/skills/slides")), [
    "LICENSE",
    "NOTICE.txt",
    "SKILL.md",
    "assets/theme.css",
    "examples/one.md",
    "references/guide.md",
    "references/nested/SKILL.md",
    "scripts/run.sh",
  ]);
});

test("ルートに SKILL.md が無ければ、直下の非隠しフォルダを 1 件ずつの配布単位にする", async () => {
  const { app, root } = workspace();
  const source = await sync(app, {
    "alpha/SKILL.md": skillText("alpha"),
    "alpha/custom-dir/data.json": "{}",
    "alpha/README.md": "readme",
    "alpha/AGENTS.md": "x",
    "alpha/.cache/tmp": "x",
    "beta/SKILL.md": skillText("beta"),
    "beta/deeper/SKILL.md": skillText("deeper"),
    ".hidden/SKILL.md": skillText("hidden"),
    "docs/guide.md": "guide",
    "README.md": "readme",
    LICENSE: "license",
  });

  assert.deepEqual(
    source.skills.map((skill) => skill.name),
    ["alpha", "beta"],
  );
  assert.deepEqual(await filesUnder(join(root, MANAGED, "repos/101/skills")), [
    "alpha/README.md",
    "alpha/SKILL.md",
    "alpha/custom-dir/data.json",
    "beta/SKILL.md",
    "beta/deeper/SKILL.md",
  ]);
});

test("対象内に安全に取り込めない項目や不正なスキルがあれば、リポジトリ全体を登録しない", async () => {
  const { app, root } = workspace();
  const valid = { "alpha/SKILL.md": skillText("alpha") };
  const link = { data: "target", externalAttributes: SYMLINK_ATTRIBUTES };
  const cases: [string, Record<string, RepositoryFile> | Buffer<ArrayBuffer>, number, RegExp][] = [
    ["対象内の symlink", { ...valid, "alpha/link": link }, 400, /シンボリックリンク/],
    ["SKILL.md が symlink", { "alpha/SKILL.md": link }, 400, /シンボリックリンク/],
    ["ルートの SKILL.md がフォルダ", { "SKILL.md/file": "x" }, 400, /通常ファイルではありません/],
    ["標準フォルダが symlink", { "SKILL.md": skillText("alpha"), scripts: link }, 400, /シンボリックリンク/],
    [
      "特殊ファイル",
      { ...valid, "alpha/fifo": { externalAttributes: (0o010644 << 16) >>> 0 } },
      400,
      /通常ファイルではない/,
    ],
    ["name が無い", { "alpha/SKILL.md": '---\ndescription: "d"\n---\nbody\n' }, 400, /name がありません/],
    [
      "YAML が壊れている",
      { ...valid, "beta/SKILL.md": "---\nname: beta\ndescription: a: b\n---\n" },
      400,
      /beta\/SKILL\.md を取り込めません: スキルとして読み込めません/,
    ],
    ["name が不正", { "alpha/SKILL.md": skillText("Not Valid") }, 400, /alpha\/SKILL\.md を取り込めません/],
    ["リポジトリ内の同名", { ...valid, "other/SKILL.md": skillText("alpha") }, 409, /alpha（リポジトリ内で重複）/],
    ["パスの逸脱", buildZip([{ name: "root/../escape", data: "x" }]), 400, /不正なパス/],
    [
      "共通ルートが 2 つ",
      buildZip([
        { name: "one/SKILL.md", data: skillText("alpha") },
        { name: "two/x", data: "x" },
      ]),
      400,
      /共通ルート/,
    ],
  ];

  for (const [label, files, status, message] of cases) {
    const result = await preview(app, files);
    assert.equal(result.status, status, `${label}: ${result.body.error}`);
    assert.match(result.body.error ?? "", message, label);
  }
  assert.deepEqual(await sources(app), []);
  assert.deepEqual(await readdir(join(root, MANAGED, "tmp")), [], "一時展開を残さない");
});

test("対象外の項目は種類を問わず展開しない", async () => {
  const { app, root } = workspace();
  const link = { data: "/etc/passwd", externalAttributes: SYMLINK_ATTRIBUTES };
  await sync(app, { "alpha/SKILL.md": skillText("alpha"), "alpha/.link": link, "docs/link": link, link });
  assert.deepEqual(await filesUnder(join(root, MANAGED, "repos/101/skills")), ["alpha/SKILL.md"]);
});

test("取り込める対象が無い初回は登録しない", async () => {
  const { app } = workspace();
  const result = await preview(app, { "README.md": "readme", "docs/guide.md": "guide" });
  assert.equal(result.status, 400);
  assert.match(result.body.error ?? "", /取り込めるスキルがありません/);
  assert.deepEqual(await sources(app), []);
});

test("受信量・展開量・件数の上限を超える ZIP は登録しない", async () => {
  const files = { "alpha/SKILL.md": skillText("alpha"), "alpha/data": "x".repeat(2000) };
  for (const limit of [{ maxUploadBytes: 100 }, { maxArchiveBytes: 100 }, { maxArchiveEntries: 2 }]) {
    const { app } = workspace(limit);
    const result = await preview(app, files);
    assert.equal(result.status, 413, JSON.stringify(limit));
    assert.deepEqual(await sources(app), []);
  }
});

test("反映は再起動後も残り、同期は追加・更新・削除を示して同じコミットの改変も元に戻す", async () => {
  const { app, root, restart } = workspace();
  const first = { "alpha/SKILL.md": skillText("alpha", "v1\n"), "beta/SKILL.md": skillText("beta") };
  const created = await preview(app, first);
  assert.equal(created.body.mode, "new");
  assert.deepEqual(changesOf(created.body), [
    ["alpha", "added"],
    ["beta", "added"],
  ]);
  assert.equal((await apply(app, created.body.token)).status, 200);

  const reopened = restart();
  const [registered] = await sources(reopened);
  assert.deepEqual(
    [registered!.repoId, registered!.url, registered!.commit, registered!.skills.map((skill) => skill.name)],
    [101, "https://github.com/example/skills", SHA_A, ["alpha", "beta"]],
  );

  const alpha = join(root, MANAGED, "repos/101/skills/alpha");
  await writeFile(join(alpha, "SKILL.md"), skillText("alpha", "local\n"));
  await writeFile(join(alpha, "extra.txt"), "local");
  const repair = await preview(reopened, first);
  assert.equal(repair.body.mode, "sync", "同じ ID は重複登録せず同期として扱う");
  assert.deepEqual(changesOf(repair.body), [
    ["alpha", "updated"],
    ["beta", "unchanged"],
  ]);
  assert.equal((await apply(reopened, repair.body.token)).status, 200);
  assert.equal(await readFile(join(alpha, "SKILL.md"), "utf8"), skillText("alpha", "v1\n"));
  assert.deepEqual(await filesUnder(alpha), ["SKILL.md"]);

  const second = { "alpha/SKILL.md": skillText("alpha", "v2\n"), "gamma/SKILL.md": skillText("gamma") };
  const updated = await preview(reopened, second, { commit: SHA_B });
  assert.equal(updated.body.currentCommit, SHA_A);
  assert.deepEqual(changesOf(updated.body), [
    ["alpha", "updated"],
    ["beta", "removed"],
    ["gamma", "added"],
  ]);
  assert.equal((await apply(reopened, updated.body.token)).status, 200);
  assert.deepEqual(await filesUnder(join(root, MANAGED, "repos/101/skills")), ["alpha/SKILL.md", "gamma/SKILL.md"]);
  assert.equal((await sources(reopened)).length, 1);

  // 全件の削除は検証できた版の差分として反映し、登録は残す
  const emptied = await preview(reopened, { "README.md": "readme" }, { commit: SHA_A });
  assert.deepEqual(changesOf(emptied.body), [
    ["alpha", "removed"],
    ["gamma", "removed"],
  ]);
  assert.equal((await apply(reopened, emptied.body.token)).status, 200);
  assert.deepEqual(
    (await sources(reopened)).map((source) => [source.repoId, source.skills.length]),
    [[101, 0]],
  );
});

test("確認は 1 回だけ使え、反映や解除を跨いだ古い確認は何も変えない", async () => {
  const { app } = workspace();
  const files = { "alpha/SKILL.md": skillText("alpha") };

  const beforeRegistration = await preview(app, files);
  const first = await preview(app, files);
  assert.equal((await apply(app, first.body.token)).status, 200);
  assert.equal((await apply(app, first.body.token)).status, 409, "二重の確定");
  let [source] = await sources(app);
  assert.equal((await unsync(app, 101, source!.revision)).status, 204);
  // 未登録 → 登録 → 未登録でも、最初の未登録のときの確認は使えない
  assert.equal((await apply(app, beforeRegistration.body.token)).status, 409);
  assert.deepEqual(await sources(app), []);

  await sync(app, files);
  const stale = await preview(app, files);
  const resynced = await sync(app, files);
  assert.equal((await apply(app, stale.body.token)).status, 409, "同じコミットの再同期を跨ぐ");
  const acrossUnsync = await preview(app, files);
  assert.equal((await unsync(app, 101, resynced.revision)).status, 204);
  await sync(app, files);
  assert.equal((await apply(app, acrossUnsync.body.token)).status, 409);
  [source] = await sources(app);
  assert.notEqual(source!.revision, resynced.revision);
  assert.equal((await apply(app, "unknown")).status, 409);
});

test("確認後の名前の衝突と反映の失敗では、前回の実体と登録情報を保つ", async (t) => {
  const { app, root } = workspace();
  const previous = await sync(app, { "alpha/SKILL.md": skillText("alpha", "v1\n") });
  const next = { "alpha/SKILL.md": skillText("alpha", "v2\n"), "mine/SKILL.md": skillText("mine") };
  const unchanged = async () => {
    assert.deepEqual(await sources(app), [previous]);
    assert.equal(
      await readFile(join(root, MANAGED, "repos/101/skills/alpha/SKILL.md"), "utf8"),
      skillText("alpha", "v1\n"),
    );
  };

  const checked = await preview(app, next, { commit: SHA_B });
  const created = await requestJson<object>(app, "/v1/skills/file", {
    method: "POST",
    body: JSON.stringify({ name: "mine", description: "手動", body: "本文\n" }),
  });
  assert.equal(created.status, 201);
  const collided = await apply(app, checked.body.token);
  assert.equal(collided.status, 409);
  assert.match(collided.body.error ?? "", /mine（手動の共通スキル）/);
  await unchanged();

  const otherSource = await preview(app, { "SKILL.md": skillText("alpha") }, { repoId: 202, repo: "other" });
  assert.equal(otherSource.status, 409);
  assert.match(otherSource.body.error ?? "", /alpha（example\/skills）/);

  if (process.getuid?.() === 0) {
    t.diagnostic("root では権限による失敗を再現できないため、反映の失敗の確認を省く");
    return;
  }
  const retry = await preview(app, { "alpha/SKILL.md": skillText("alpha", "v2\n") }, { commit: SHA_B });
  const repos = join(root, MANAGED, "repos");
  await chmod(repos, 0o500);
  try {
    const failed = await apply(app, retry.body.token);
    assert.equal(failed.status, 500);
    assert.equal(failed.body.error, "同期の反映に失敗しました", "内部のパスを返さない");
  } finally {
    await chmod(repos, 0o755);
  }
  await unchanged();
});

test("反映の途中で停止した同期元は、起動時の復旧で旧版へ戻る", async () => {
  const { app, root, restart } = workspace();
  const previous = await sync(app, { "alpha/SKILL.md": skillText("alpha") });
  await mkdir(join(root, MANAGED, "tmp"), { recursive: true });
  await rename(join(root, MANAGED, "repos/101"), join(root, MANAGED, "tmp/previous-101"));
  await mkdir(join(root, MANAGED, "tmp/preview-stale/publish"), { recursive: true });

  await recoverSkillSources(root);

  assert.deepEqual(await sources(restart()), [previous]);
  assert.deepEqual(await readdir(join(root, MANAGED, "tmp")), []);
});

test("解除は確認した版のときだけ、登録とスキル群をまとめて削除する", async () => {
  const { app, root } = workspace();
  const first = await sync(app, { "alpha/SKILL.md": skillText("alpha") });
  const second = await sync(app, { "alpha/SKILL.md": skillText("alpha"), "beta/SKILL.md": skillText("beta") });
  await sync(app, { "gamma/SKILL.md": skillText("gamma") }, { repoId: 202, repo: "other" });

  assert.equal((await unsync(app, 101, first.revision)).status, 409);
  assert.equal((await sources(app)).length, 2);
  assert.equal((await unsync(app, 101, second.revision)).status, 204);
  assert.deepEqual(
    (await sources(app)).map((source) => source.repoId),
    [202],
  );
  assert.deepEqual(await readdir(join(root, MANAGED, "repos")), ["202"]);
  assert.equal((await unsync(app, 101, second.revision)).status, 404);
});

test("管理領域への直接・祖先・別名経由の変更はファイル API が拒否し、読み取りは通す", async () => {
  const { app, root } = workspace();
  await sync(app, { "alpha/SKILL.md": skillText("alpha"), "alpha/note.txt": "note" });
  const folder = `${MANAGED}/repos/101/skills/alpha`;
  await writeFile(join(root, "mine.txt"), "mine");
  await symlink(join(root, folder), join(root, "alias"));
  await symlink(join(root, ".u7agent"), join(root, "app-alias"));
  const post = (path: string, body: object) =>
    requestJson<object>(app, path, { method: "POST", body: JSON.stringify(body) });
  const remove = (path: string) => requestJson<object>(app, path, { method: "DELETE" });
  const query = (value: string) => encodeURIComponent(value);

  const attempts: [string, () => Promise<{ status: number; body: { error?: string } }>][] = [
    ["ファイル削除", () => remove(`/v1/files?path=${query(`${folder}/note.txt`)}`)],
    ["別名のファイル削除", () => remove(`/v1/files?path=alias/note.txt`)],
    ["スキルのフォルダ削除", () => remove(`/v1/dirs?path=${query(folder)}&recursive=true`)],
    ["管理領域の削除", () => remove(`/v1/dirs?path=${query(MANAGED)}&recursive=true`)],
    ["祖先の削除", () => remove(`/v1/dirs?path=.u7agent&recursive=true`)],
    ["別名の祖先の下", () => remove(`/v1/dirs?path=${query("app-alias/skill-sources")}&recursive=true`)],
    [
      "アップロード",
      () =>
        requestJson<object>(app, `/v1/files/upload?dir=alias&name=new.txt`, {
          method: "POST",
          headers: headers("application/octet-stream"),
          body: "x",
        }),
    ],
    ["フォルダ作成", () => post("/v1/dirs", { path: `${folder}/new` })],
    ["外への移動", () => post("/v1/files/move", { from: `${folder}/note.txt`, to: "moved.txt" })],
    ["中への移動", () => post("/v1/files/move", { from: "mine.txt", to: "alias/mine.txt" })],
    ["祖先の改名", () => post("/v1/files/rename", { path: ".u7agent", name: "renamed" })],
    ["配下の改名", () => post("/v1/files/rename", { path: `${folder}/note.txt`, name: "renamed.txt" })],
    ["引き継ぎメモ", () => post("/v1/files/handoff", { path: "alias/HANDOFF.md", section: "x", dedupeKey: "key" })],
  ];
  for (const [label, attempt] of attempts) {
    const result = await attempt();
    assert.equal(result.status, 400, `${label}: ${result.body.error}`);
    assert.match(result.body.error ?? "", /管理領域は変更できません/, label);
  }
  assert.deepEqual(await filesUnder(join(root, folder)), ["SKILL.md", "note.txt"]);

  const read = await requestJson<{ text: string }>(app, `/v1/files/preview?path=${query(`${folder}/note.txt`)}`);
  assert.equal(read.body.text, "note");
  assert.equal((await post("/v1/dirs", { path: ".u7agent/sessions/abc" })).status, 200, "隣の領域は変更できる");
  assert.equal((await remove(`/v1/dirs?path=${query(".u7agent/sessions")}&recursive=true`)).status, 204);
});

test("write / edit ツールは管理領域のスキルを変更できない", async () => {
  const { app, root } = workspace();
  await sync(app, { "alpha/SKILL.md": skillText("alpha") });
  const path = `${MANAGED}/repos/101/skills/alpha/SKILL.md`;
  for (const [tool, params] of [
    ["write", { path, content: "changed" }],
    ["edit", { path, edits: [{ oldText: "本文", newText: "changed" }] }],
  ] as const) {
    const response = await app.request(`/v1/tools/${tool}/execute`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ toolCallId: "call-1", params, cwd: "" }),
    });
    assert.match(await response.text(), /管理領域は変更できません/, tool);
  }
  assert.equal(await readFile(join(root, path), "utf8"), skillText("alpha"));
});

test("同期中の同名は手動の作成と ZIP で追加できず、ZIP の他の行と持ち出しは手動分だけを扱う", async () => {
  const { app, root } = workspace();
  await sync(app, { "alpha/SKILL.md": skillText("alpha", "synced\n") });

  const created = await requestJson<object>(app, "/v1/skills/file", {
    method: "POST",
    body: JSON.stringify({ name: "alpha", description: "手動", body: "本文\n" }),
  });
  assert.equal(created.status, 409);
  assert.match(created.body.error ?? "", /GitHub 同期（example\/skills）/);

  const archive = buildZip([
    ...skillEntries("alpha", { "SKILL.md": skillText("alpha", "zip\n") }),
    ...skillEntries("other", { "SKILL.md": skillText("other") }),
  ]);
  const upload = <T>(search: string) =>
    requestJson<T>(app, `/v1/skills/import${search}`, {
      method: "POST",
      headers: headers("application/zip"),
      body: archive,
    });
  const plan = await upload<SandboxSkillsImportPlan>("?dryRun=true");
  assert.deepEqual(plan.body.skills, [
    { name: "alpha", status: "conflict", syncedSource: "example/skills" },
    { name: "other", status: "new" },
  ]);
  const imported = await upload<SandboxSkillsImportApply>("?replace=alpha");
  assert.deepEqual(
    imported.body.applied.map((item) => item.name),
    ["other"],
  );
  assert.deepEqual(
    imported.body.skipped.map((item) => item.name),
    ["alpha"],
  );
  assert.deepEqual(await filesUnder(join(root, ".agents/skills")), ["other/SKILL.md"]);

  const manual = await requestJson<{ skills: { name: string }[] }>(app, "/v1/skills?dir=.agents/skills");
  assert.deepEqual(
    manual.body.skills.map((skill) => skill.name),
    ["other"],
  );
  const exported = await requestJson<{ entries: number }>(app, "/v1/skills/export/check");
  assert.equal(exported.body.entries, 2, "持ち出すのは other のフォルダと SKILL.md だけ");

  await rm(join(root, ".agents/skills"), { recursive: true });
  assert.equal((await sources(app)).length, 1, "手動の置き場を消しても同期元は残る");
});

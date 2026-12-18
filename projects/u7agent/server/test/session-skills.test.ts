// セッションのスキル一覧 (GET /api/sessions/:id/skills) と送信経路の /skill: 展開を、
// stub の pi / サンドボックスで検証する。実 LLM API は呼ばない。
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { parseSkillBlock, stripFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Hono } from "hono";
import { createBffApp } from "../src/app";
import { BUILTIN_SKILLS, builtinSkillByName, builtinSkillPath } from "../src/builtin-skills";
import { SandboxRequestError, type SandboxWorkspaceClient } from "../src/sandbox/client";
import type { SandboxSkillEntry } from "../src/sandbox/protocol";
import { SessionSkillsPreviewSchema } from "../src/schema";
import {
  expandSkillCommand,
  expandSkillCommands,
  listSessionSkills,
  MAX_EXPANDED_SKILL_CHARS,
  MAX_SKILL_COMMANDS_PER_MESSAGE,
  parseSkillCommands,
  resolveSessionSkills,
  type SessionSkillsInput,
} from "../src/session-skills";
import { jsonBody, jsonPost } from "./http-helpers";
import { asPiBff, createStubPi } from "./stub-pi";

function skillEntry(path: string, name: string, overrides: Partial<SandboxSkillEntry> = {}): SandboxSkillEntry {
  return { name, description: `${name} の説明`, path, disableModelInvocation: false, ...overrides };
}

/** 一覧と本文の両方を受ける stub。dir / path ごとの応答をテストが決める。 */
function stubWorkspace(input: { skills?: Record<string, SandboxSkillEntry[]>; bodies?: Record<string, string> }): {
  workspace: SandboxWorkspaceClient;
  previewed: string[];
} {
  const previewed: string[] = [];
  return {
    previewed,
    workspace: {
      // git 情報はこのテストでは扱わない
      getGitInfo: async () => ({ branch: null }),
      listSkills: async (dir: string) => ({ skills: input.skills?.[dir] ?? [] }),
      previewFile: async (path: string) => {
        previewed.push(path);
        const text = input.bodies?.[path];
        if (text === undefined) throw new SandboxRequestError(`Path not found: ${path}`, 404);
        return { text };
      },
      listFiles: async (path: string) => ({ path: path || ".", entries: [], truncated: false }),
      statFile: async (path: string) => ({ path }),
      createDir: async (path: string) => ({ path }),
      renameEntry: async (path: string, name: string) => ({ path, name }),
      deleteFile: async () => {},
      deleteDirectory: async () => {},
      uploadFile: async ({ name }) => ({ path: `uploads/${name}`, name, renamed: false, size: 0 }),
      rawFile: async () => ({ status: 200, contentType: "image/png", body: null }),
      // ダウンロードはこのテストでは扱わない
      downloadEntry: async () => ({
        contentType: "application/octet-stream",
        contentDisposition: "attachment",
        body: null,
      }),
      checkDownload: async () => ({ kind: "file", name: "a.txt", bytes: 0, entries: 0, skipped: [] }),
      findFiles: async () => ({ path: ".", matches: [], truncated: false }),
    },
  };
}

/** 共通スキルとしても置いて組み込み側を上書きさせる組み込み。優先順位の検査に使う */
const BUILTIN = builtinSkillByName("serve") as (typeof BUILTIN_SKILLS)[number];

test("parseSkillCommands は先頭から連続する /skill: を読み、最初の非スキル以降を本文にする", () => {
  assert.deepEqual(parseSkillCommands("/skill:foo"), { names: ["foo"], args: "" });
  assert.deepEqual(parseSkillCommands("/skill:foo bar baz"), { names: ["foo"], args: "bar baz" });
  assert.deepEqual(parseSkillCommands("/skill:foo   spaced  "), { names: ["foo"], args: "spaced" });
  assert.deepEqual(parseSkillCommands("/skill:foo /skill:bar 本文"), { names: ["foo", "bar"], args: "本文" });
  assert.deepEqual(parseSkillCommands("/skill:foo /skill:bar"), { names: ["foo", "bar"], args: "" });
  // 改行区切りの並びも受け、名前は空白までにする
  assert.deepEqual(parseSkillCommands("/skill:foo\n/skill:bar\n本文"), { names: ["foo", "bar"], args: "本文" });
  assert.deepEqual(parseSkillCommands("/skill:foo\nbar"), { names: ["foo"], args: "bar" });
  // 先頭以外の /skill: と、名前が空の指定は展開しない (SDK と同じ素通し)
  assert.equal(parseSkillCommands(" /skill:foo"), undefined);
  assert.equal(parseSkillCommands("/skill:"), undefined);
  assert.equal(parseSkillCommands("/skill: foo"), undefined);
  assert.equal(parseSkillCommands("スキルを使って"), undefined);
});

test("resolveSessionSkills は project > user > builtin の順で一意化し、影を記録する", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-session-skills-"));
  const projectPath = join(root, "proj/.agents/skills/shared/SKILL.md");
  const commonPath = join(root, ".agents/skills/shared/SKILL.md");
  const overridingPath = join(root, ".agents/skills", BUILTIN.name, "SKILL.md");
  const { workspace } = stubWorkspace({
    skills: {
      "proj/.agents/skills": [skillEntry(projectPath, "shared", { description: "プロジェクト側" })],
      ".agents/skills": [
        skillEntry(commonPath, "shared", { description: "共通側" }),
        skillEntry(overridingPath, BUILTIN.name, { disableModelInvocation: true }),
      ],
    },
  });

  const resolved = await resolveSessionSkills({ rootCwd: root, relativeCwd: "proj", client: workspace });

  assert.deepEqual(
    resolved.map((item) => [
      item.info.name,
      item.info.scope,
      item.info.shadowed,
      item.info.shadowedBy,
      item.info.disableModelInvocation,
    ]),
    [
      // ファイル同士の重複は採用側だけが行になる (隠した側は shadows)
      ["shared", "project", false, null, false],
      [BUILTIN.name, "user", false, null, true],
      // 組み込みは上書きされても行として残り、優先される側を指す。並びは registry の順のまま
      ...BUILTIN_SKILLS.map((skill) =>
        skill.name === BUILTIN.name
          ? [skill.name, "builtin", true, overridingPath, false]
          : [skill.name, "builtin", false, null, skill.disableModelInvocation],
      ),
    ],
  );
  const shared = resolved.find((item) => item.info.name === "shared" && item.info.scope === "project");
  const overridden = resolved.find((item) => item.info.name === BUILTIN.name && item.info.scope === "builtin");
  assert.deepEqual(shared?.info.shadows, [commonPath]);
  assert.equal(shared?.info.relativePath, "proj/.agents/skills/shared/SKILL.md");
  assert.equal(overridden?.info.relativePath, `.u7agent/builtin-skills/${BUILTIN.name}/SKILL.md`);
});

test("resolveSessionSkills は共通スキルだけを commonSkillNames で絞り、同名の浮上を許す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-session-skills-allowlist-"));
  const projectPath = join(root, "proj/.agents/skills/writer/SKILL.md");
  const commonPath = join(root, ".agents/skills/writer/SKILL.md");
  const commonManual = join(root, ".agents/skills/manual/SKILL.md");
  const { workspace } = stubWorkspace({
    skills: {
      "proj/.agents/skills": [skillEntry(projectPath, "writer", { description: "プロジェクト側" })],
      ".agents/skills": [
        skillEntry(commonPath, "writer", { description: "共通側" }),
        skillEntry(commonManual, "manual"),
      ],
    },
  });
  const input: SessionSkillsInput = {
    rootCwd: root,
    relativeCwd: "proj",
    client: workspace,
  };
  const shapeOf = (resolved: Awaited<ReturnType<typeof resolveSessionSkills>>) =>
    resolved.map((item) => [item.info.name, item.info.scope, item.info.shadowed, item.info.shadowedBy]);

  // 未指定は全可視。共通側も一意化に参加し、同名の下位は影になる
  assert.deepEqual(shapeOf(await resolveSessionSkills(input)), [
    ["writer", "project", false, null],
    ["manual", "user", false, null],
    ...BUILTIN_SKILLS.map((skill) => [skill.name, "builtin", false, null]),
  ]);

  // `[]` は共通を全部落とす (プロジェクト / 組み込みは対象外)。
  assert.deepEqual(shapeOf(await resolveSessionSkills({ ...input, commonSkillNames: [] })), [
    ["writer", "project", false, null],
    ...BUILTIN_SKILLS.map((skill) => [skill.name, "builtin", false, null]),
  ]);

  // 許可リストに残した共通スキルだけが行に残る
  assert.deepEqual(shapeOf(await resolveSessionSkills({ ...input, commonSkillNames: ["manual"] })), [
    ["writer", "project", false, null],
    ["manual", "user", false, null],
    ...BUILTIN_SKILLS.map((skill) => [skill.name, "builtin", false, null]),
  ]);
});

test("expandSkillCommand と一覧は許可リストで外した共通スキルを同じに扱う", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-expand-allowlist-"));
  const keepPath = join(root, ".agents/skills/keep/SKILL.md");
  const dropPath = join(root, ".agents/skills/drop/SKILL.md");
  const { workspace, previewed } = stubWorkspace({
    skills: { ".agents/skills": [skillEntry(keepPath, "keep"), skillEntry(dropPath, "drop")] },
    bodies: { [keepPath]: "keep の本文", [dropPath]: "drop の本文" },
  });
  const input: SessionSkillsInput = { rootCwd: root, relativeCwd: "", client: workspace, commonSkillNames: ["keep"] };

  // 外した名前は素通し (未知のスキルと同じ)。本文も取りに行かない
  assert.equal(await expandSkillCommand("/skill:drop", input), "/skill:drop");
  assert.deepEqual(previewed, []);
  assert.equal(
    parseSkillBlock(await expandSkillCommand("/skill:keep", input))?.content,
    `References are relative to ${dirname(keepPath)}.\n\nkeep の本文`,
  );
  assert.deepEqual(
    (await listSessionSkills(input)).map((item) => [item.name, item.scope]),
    [["keep", "user"], ...BUILTIN_SKILLS.map((skill) => [skill.name, "builtin"])],
  );
});

test("expandSkillCommand と一覧は外した組み込みスキルも同じに扱う", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-expand-builtin-allowlist-"));
  const [keep, drop] = BUILTIN_SKILLS;
  assert.ok(keep && drop, "組み込みが 2 件以上ある");
  const input: SessionSkillsInput = { rootCwd: root, relativeCwd: "", builtinSkillNames: [keep.name] };

  // 外した名前は素通し (未知のスキルと同じ)。本文は registry から取るので client 無しでも解決できる
  assert.equal(await expandSkillCommand(`/skill:${drop.name}`, input), `/skill:${drop.name}`);
  const block = parseSkillBlock(await expandSkillCommand(`/skill:${keep.name}`, input));
  assert.equal(block?.location, builtinSkillPath(root, keep.name));
  assert.deepEqual(
    (await listSessionSkills(input)).map((item) => [item.name, item.scope]),
    [[keep.name, "builtin"]],
  );
});

test("resolveSessionSkills はサンドボックス無しでも組み込みを返す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-session-skills-"));
  const resolved = await resolveSessionSkills({ rootCwd: root, relativeCwd: "proj" });
  assert.deepEqual(
    resolved.map((item) => [item.info.name, item.info.scope]),
    BUILTIN_SKILLS.map((skill) => [skill.name, "builtin"]),
  );
});

test("組み込みの serve スキルは仮想パスで解決し、/skill:serve で展開する", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-serve-skill-"));
  const serve = builtinSkillByName("serve");
  assert.ok(serve, "serve スキルが同梱されている");

  const resolved = await resolveSessionSkills({ rootCwd: root, relativeCwd: "proj" });
  const info = resolved.find((item) => item.info.name === "serve")?.info;
  assert.equal(info?.scope, "builtin");
  assert.equal(info?.location, builtinSkillPath(root, "serve"));
  assert.equal(info?.relativePath, ".u7agent/builtin-skills/serve/SKILL.md");
  assert.equal(info?.disableModelInvocation, false);

  const expanded = await expandSkillCommand("/skill:serve", { rootCwd: root, relativeCwd: "proj" });
  const block = parseSkillBlock(expanded);
  assert.equal(block?.location, builtinSkillPath(root, "serve"));
  assert.equal(
    block?.content,
    `References are relative to ${dirname(builtinSkillPath(root, "serve"))}.\n\n${stripFrontmatter(serve.body).trim()}`,
  );
});

/** 展開の共通入力。root 配下に project / common のスキルを持つサンドボックスを組む */
function expansionFixture(options: { builtinOverridden?: boolean; previewError?: Error } = {}) {
  const root = mkdtempSync(join(tmpdir(), "u7agent-expand-"));
  const projectPath = join(root, "proj/.agents/skills/writer/SKILL.md");
  const commonPath = join(root, ".agents/skills/writer/SKILL.md");
  const overridingPath = join(root, ".agents/skills", BUILTIN.name, "SKILL.md");
  const bodies: Record<string, string> = {
    [projectPath]: "---\nname: writer\ndescription: プロジェクト側\n---\n\nプロジェクトの本文\n",
    [commonPath]: "---\nname: writer\ndescription: 共通側\n---\n\n共通の本文\n",
    [overridingPath]: `---\nname: ${BUILTIN.name}\n---\n\n上書きした本文\n`,
  };
  const { workspace, previewed } = stubWorkspace({
    skills: {
      "proj/.agents/skills": [skillEntry(projectPath, "writer")],
      ".agents/skills": [
        skillEntry(commonPath, "writer"),
        ...(options.builtinOverridden ? [skillEntry(overridingPath, BUILTIN.name)] : []),
      ],
    },
    bodies,
  });
  const client: SessionSkillsInput["client"] = options.previewError
    ? {
        listSkills: workspace.listSkills,
        previewFile: async () => {
          throw options.previewError;
        },
      }
    : workspace;
  const input: SessionSkillsInput = {
    rootCwd: root,
    relativeCwd: "proj",
    client,
  };
  return { input, root, projectPath, commonPath, overridingPath, previewed };
}

test("expandSkillCommand はファイルスキルを frontmatter 抜きの SDK 形式ブロックへ展開する", async () => {
  const { input, projectPath } = expansionFixture();
  const expanded = await expandSkillCommand("/skill:writer 3 行で書いて", input);

  // SDK の parseSkillBlock で読み直せること (既存の _expandSkillCommand と同じ形式)
  const parsed = parseSkillBlock(expanded);
  assert.ok(parsed, `SDK が解釈できないブロック: ${expanded}`);
  assert.equal(parsed.name, "writer");
  assert.equal(parsed.location, projectPath);
  assert.equal(parsed.content, `References are relative to ${dirname(projectPath)}.\n\nプロジェクトの本文`);
  assert.equal(parsed.userMessage, "3 行で書いて");
  assert.ok(!expanded.includes("---"), "frontmatter は本文に残さない");
});

test("expandSkillCommand は引数なし・組み込みをそれぞれの形式で展開する", async () => {
  const { input, root } = expansionFixture();

  // 引数なし: ブロックだけ (末尾に空行を足さない)
  const noArgs = await expandSkillCommand("/skill:writer", input);
  assert.equal(parseSkillBlock(noArgs)?.userMessage, undefined);
  assert.equal(noArgs, noArgs.trimEnd());

  // 組み込み: 仮想パスと registry の本文 (ファイルが無いので preview は呼ばない)
  const builtin = await expandSkillCommand(`/skill:${BUILTIN.name}`, input);
  const builtinBlock = parseSkillBlock(builtin);
  assert.equal(builtinBlock?.location, builtinSkillPath(root, BUILTIN.name));
  assert.equal(
    builtinBlock?.content,
    `References are relative to ${dirname(builtinSkillPath(root, BUILTIN.name))}.\n\n${stripFrontmatter(BUILTIN.body).trim()}`,
  );
});

test("expandSkillCommand は未知の名前と対象外の本文を素通しする", async () => {
  const { input } = expansionFixture();
  assert.equal(await expandSkillCommand("/skill:unknown", input), "/skill:unknown");
  assert.equal(await expandSkillCommand("/skill:unknown 引数", input), "/skill:unknown 引数");
  assert.equal(await expandSkillCommand("writer を呼んで", input), "writer を呼んで");
  assert.equal(await expandSkillCommand(" /skill:writer", input), " /skill:writer");
});

test("expandSkillCommands は先頭に並ぶ複数スキルを順に展開し、後ろに本文を残す", async () => {
  const { input, root, projectPath } = expansionFixture();
  const expanded = await expandSkillCommands(`/skill:writer /skill:${BUILTIN.name} 3 行で書いて`, input);

  assert.equal(expanded.count, 2);
  const writerBlock = `<skill name="writer" location="${projectPath}">`;
  const builtinBlock = `<skill name="${BUILTIN.name}" location="${builtinSkillPath(root, BUILTIN.name)}">`;
  assert.equal(expanded.text.startsWith(writerBlock), true);
  assert.ok(expanded.text.includes(`</skill>\n\n${builtinBlock}`), "ブロックは空行で区切る");
  assert.equal(expanded.text.endsWith("</skill>\n\n3 行で書いて"), true);
  // 先頭ブロックは SDK の parseSkillBlock で読み直せる
  assert.equal(parseSkillBlock(expanded.text)?.name, "writer");
});

test("expandSkillCommands は未知のスキルに当たった時点で打ち切り、その以降を本文に残す", async () => {
  const { input } = expansionFixture();
  const expanded = await expandSkillCommands("/skill:writer /skill:unknown 続きの本文", input);

  assert.equal(expanded.count, 1);
  assert.ok(expanded.text.includes('<skill name="writer"'));
  assert.equal(expanded.text.endsWith("</skill>\n\n/skill:unknown 続きの本文"), true);
  // 先頭が未知なら全体を素通しする
  assert.deepEqual(await expandSkillCommands("/skill:unknown /skill:writer 本文", input), {
    text: "/skill:unknown /skill:writer 本文",
    count: 0,
  });
});

test("expandSkillCommands は同じスキルの本文を 1 回だけ取得して使い回す", async () => {
  const { input, previewed } = expansionFixture();
  const expanded = await expandSkillCommands("/skill:writer /skill:writer 本文", input);

  assert.equal(expanded.count, 2);
  assert.equal(previewed.length, 1, "同じスキルの preview は 1 回だけ");
  assert.equal(expanded.text.match(/<skill name="writer"/g)?.length, 2, "ブロックは出現ごとに並べる");
});

test("expandSkillCommands はスキル数が上限を超えると本文を取得せず拒否する", async () => {
  const { input, previewed } = expansionFixture();
  const text = Array.from({ length: MAX_SKILL_COMMANDS_PER_MESSAGE + 1 }, () => "/skill:writer").join(" ");
  await assert.rejects(
    () => expandSkillCommands(text, input),
    (thrown: unknown) => {
      assert.equal((thrown as { statusCode?: number }).statusCode, 400);
      return true;
    },
  );
  assert.deepEqual(previewed, [], "上限超過は本文を読みに行かない");
});

test("expandSkillCommands は展開後の合計文字数が上限を超えると拒否する", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-expand-chars-"));
  const path = join(root, "proj/.agents/skills/big/SKILL.md");
  const { workspace } = stubWorkspace({
    skills: { "proj/.agents/skills": [skillEntry(path, "big")] },
    bodies: { [path]: "あ".repeat(MAX_EXPANDED_SKILL_CHARS) },
  });
  const input: SessionSkillsInput = { rootCwd: root, relativeCwd: "proj", client: workspace };
  await assert.rejects(
    () => expandSkillCommands("/skill:big", input),
    (thrown: unknown) => {
      assert.equal((thrown as { statusCode?: number }).statusCode, 413);
      return true;
    },
  );
});

test("expandSkillCommand は上書きされた組み込みではなく採用側の本文を使う", async () => {
  const { input, overridingPath } = expansionFixture({ builtinOverridden: true });
  const expanded = await expandSkillCommand(`/skill:${BUILTIN.name}`, input);
  assert.equal(parseSkillBlock(expanded)?.location, overridingPath);
  assert.equal(parseSkillBlock(expanded)?.content.includes("上書きした本文"), true);
});

test("expandSkillCommand は本文が取れないときだけ 4xx / 502 で止める", async () => {
  const cases: Array<[SandboxRequestError, number, RegExp]> = [
    [new SandboxRequestError("Path not found: /workspace/x", 404), 404, /削除された可能性/],
    [new SandboxRequestError("プレビューは2 MiB以下のファイルに対応しています", 400), 400, /2 MiB/],
    [new SandboxRequestError("サンドボックスに接続できません", 502), 502, /本文を取得できません/],
  ];
  for (const [error, status, message] of cases) {
    const { input } = expansionFixture({ previewError: error });
    await assert.rejects(
      () => expandSkillCommand("/skill:writer", input),
      (thrown: unknown) => {
        assert.equal((thrown as { statusCode?: number }).statusCode, status);
        assert.match((thrown as Error).message, message);
        return true;
      },
    );
  }
});

test("組み込み OFF / ファイル ON は組み込みだけを索引から外し、/skill: の展開は両方残す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-manual-session-skills-"));
  const commonPath = join(root, ".agents/skills/alpha/SKILL.md");
  const { workspace } = stubWorkspace({
    skills: { ".agents/skills": [skillEntry(commonPath, "alpha")] },
    bodies: { [commonPath]: "---\nname: alpha\ndescription: アルファ\n---\n本文" },
  });
  const input: SessionSkillsInput = {
    rootCwd: root,
    relativeCwd: "",
    client: workspace,
    allowNaturalInvocationBuiltin: false,
  };

  const listed = await listSessionSkills(input);
  assert.ok(listed.length > 1, "共通 + 組み込みを返す");
  // ファイル側は既定 ON なので、共通は索引に残り、組み込みだけが外れる
  assert.equal(listed.find((item) => item.name === "alpha")?.disableModelInvocation, false);
  assert.ok(
    listed.filter((item) => item.scope === "builtin").every((item) => item.disableModelInvocation),
    "組み込みは索引から外れる",
  );

  // /skill: の展開はフラグに関係なく残る
  const expanded = await expandSkillCommand("/skill:alpha 追加", input);
  assert.match(expanded, /<skill name="alpha"/);
  assert.match(expanded, /本文/);
  assert.match(expanded, /追加/);

  const fileOff = await listSessionSkills({
    ...input,
    allowNaturalInvocationBuiltin: true,
    allowNaturalInvocationFile: false,
  });
  assert.ok(fileOff.every((item) => item.scope === "builtin" || item.disableModelInvocation));
  assert.ok(fileOff.filter((item) => item.scope === "builtin").every((item) => !item.disableModelInvocation));
  assert.match(await expandSkillCommand("/skill:alpha", { ...input, allowNaturalInvocationFile: false }), /本文/);
});

test("expandSkillCommand は disable-model-invocation のスキルも展開する (一覧にしか出ない設定)", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-expand-disabled-"));
  const path = join(root, "proj/.agents/skills/manual/SKILL.md");
  const { workspace } = stubWorkspace({
    skills: { "proj/.agents/skills": [skillEntry(path, "manual", { disableModelInvocation: true })] },
    bodies: { [path]: "手動の本文" },
  });
  const expanded = await expandSkillCommand("/skill:manual", {
    rootCwd: root,
    relativeCwd: "proj",
    client: workspace,
  });
  assert.equal(parseSkillBlock(expanded)?.content, `References are relative to ${dirname(path)}.\n\n手動の本文`);
});

/** project 配下のセッションを 1 つ作る (プロジェクト登録 → セッション作成) */
async function createProjectSession(app: Hono): Promise<string> {
  const project = await app.request("/api/projects", jsonPost({ cwd: "proj", create: true }));
  assert.equal(project.status, 201);
  const projectId = (await jsonBody(project)).project.id as string;
  const session = await app.request("/api/sessions", jsonPost({ projectId }));
  assert.equal(session.status, 201);
  return (await jsonBody(session)).sessionId as string;
}

/** 作成前プレビュー用のエージェントを 1 件作り、id を返す (許可リスト未指定 = 全可視) */
async function createPreviewAgent(app: Hono, name: string): Promise<string> {
  const agent = await app.request("/api/agents", jsonPost({ name: `${name} のエージェント` }));
  assert.equal(agent.status, 201);
  return (await jsonBody(agent)).agent.id as string;
}

test("GET /api/sessions/:id/skills はセッションのスキルを優先順位つきで返す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-api-"));
  const projectPath = join(root, "proj/.agents/skills/writer/SKILL.md");
  const { workspace } = stubWorkspace({ skills: { "proj/.agents/skills": [skillEntry(projectPath, "writer")] } });
  const pi = createStubPi();
  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(pi), workspace });
  try {
    const sessionId = await createProjectSession(bff.app);
    const response = await bff.app.request(`/api/sessions/${sessionId}/skills`);
    assert.equal(response.status, 200);
    const body = await jsonBody(response);
    assert.equal(body.sessionId, sessionId);
    assert.equal(body.cwd, "proj");
    assert.equal(body.projectSkills, true);
    assert.deepEqual(
      body.skills.map((skill: { name: string; scope: string; shadowed: boolean }) => [
        skill.name,
        skill.scope,
        skill.shadowed,
      ]),
      [["writer", "project", false], ...BUILTIN_SKILLS.map((skill) => [skill.name, "builtin", false])],
    );

    // 未知のセッションは 404、サンドボックス未設定は 503
    assert.equal((await bff.app.request("/api/sessions/0123456789/skills")).status, 404);
  } finally {
    await bff.close();
  }

  const withoutSandbox = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(createStubPi()) });
  try {
    assert.equal((await withoutSandbox.app.request("/api/sessions/0123456789/skills")).status, 404);
  } finally {
    await withoutSandbox.close();
  }
});

test("一覧 API は発見の失敗を 502 にし、置き場が無い 404 は空として扱う", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-strict-"));
  const pi = createStubPi();
  // 置き場が無い (404) は「そのスコープにスキルが無い」だけなので 200 + 組み込みだけ
  const missing = stubWorkspace({});
  missing.workspace.listSkills = async (dir: string) => {
    throw new SandboxRequestError(`Path not found: ${dir}`, 404);
  };
  const empty = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(pi), workspace: missing.workspace });
  try {
    const sessionId = await createProjectSession(empty.app);
    const response = await empty.app.request(`/api/sessions/${sessionId}/skills`);
    assert.equal(response.status, 200);
    assert.deepEqual(
      (await jsonBody(response)).skills.map((skill: { name: string }) => skill.name),
      BUILTIN_SKILLS.map((skill) => skill.name),
    );
  } finally {
    await empty.close();
  }

  // 接続できない / サンドボックス側の失敗は「取れなかった」なのでエラーにする (組み込みだけ見せて縮退しない)
  for (const status of [502, 503]) {
    const failing = stubWorkspace({});
    failing.workspace.listSkills = async () => {
      throw new SandboxRequestError("サンドボックスに接続できません", status);
    };
    const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(pi), workspace: failing.workspace });
    try {
      const sessionId = await createProjectSession(bff.app);
      const response = await bff.app.request(`/api/sessions/${sessionId}/skills`);
      // サンドボックスが返した status をそのまま通す (接続失敗は SandboxRequestError の 502)
      assert.equal(response.status, status, `sandbox status=${status}`);
      assert.match((await jsonBody(response)).error, /サンドボックスに接続できません/);

      // strict は一覧だけ。セッション作成と /skill: の展開は従来どおり縮退して続く
      const builtin = await bff.app.request(
        `/api/sessions/${sessionId}/messages`,
        jsonPost({ text: `/skill:${BUILTIN.name}` }),
      );
      assert.equal(builtin.status, 202, "組み込みはサンドボックスに依らないので展開できる");
      const passthrough = await bff.app.request(
        `/api/sessions/${sessionId}/messages`,
        jsonPost({ text: "/skill:writer" }),
      );
      assert.equal(passthrough.status, 202, "発見できない名前は素通し (SDK と同じ)");
      const payload = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}`));
      assert.ok(
        (payload.messages[0].text as string).startsWith(`<skill name="${BUILTIN.name}"`),
        payload.messages[0].text,
      );
      assert.equal(payload.messages.at(-2).text, "/skill:writer");
    } finally {
      await bff.close();
    }
  }
});

test("未所属セッションの一覧は projectSkills=false でプロジェクトスキルを探索しない", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-scratch-"));
  const { workspace } = stubWorkspace({ skills: { "proj/.agents/skills": [skillEntry("/proj/x/SKILL.md", "x")] } });
  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(createStubPi()), workspace });
  try {
    const created = await bff.app.request("/api/sessions", jsonPost({}));
    const sessionId = (await jsonBody(created)).sessionId as string;
    const body = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}/skills`));
    assert.equal(body.projectSkills, false);
    assert.equal(body.cwd, "");
    assert.deepEqual(
      body.skills.map((skill: { scope: string }) => skill.scope),
      BUILTIN_SKILLS.map(() => "builtin"),
    );
  } finally {
    await bff.close();
  }
});

test("POST /api/sessions/:id/messages は /skill: を展開し、タイトルは打った本文から作る", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-post-"));
  const projectPath = join(root, "proj/.agents/skills/writer/SKILL.md");
  const { workspace, previewed } = stubWorkspace({
    skills: { "proj/.agents/skills": [skillEntry(projectPath, "writer")] },
    bodies: { [projectPath]: "---\nname: writer\n---\n\nプロジェクトの本文\n" },
  });
  const pi = createStubPi();
  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(pi), workspace });
  try {
    const sessionId = await createProjectSession(bff.app);
    const response = await bff.app.request(
      `/api/sessions/${sessionId}/messages`,
      jsonPost({ text: "/skill:writer 短く書いて" }),
    );
    assert.equal(response.status, 202);
    assert.deepEqual(previewed, [projectPath], "本文はサンドボックスから取り直す");

    const payload = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}`));
    // タイトルは認識したスキル参照を外し、後ろの依頼本文から作る (固定文で一覧が埋まらないように)
    assert.equal(payload.title, "短く書いて");
    const sent = payload.messages[0].text as string;
    assert.ok(sent.startsWith(`<skill name="writer" location="${projectPath}">`), sent);
    assert.ok(sent.includes("プロジェクトの本文"));
    assert.ok(sent.endsWith("\n\n短く書いて"));

    // 通常のメッセージは展開せずそのまま送る
    await bff.app.request(`/api/sessions/${sessionId}/messages`, jsonPost({ text: "そのまま" }));
    const after = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}`));
    assert.equal(after.messages.at(-2).text, "そのまま");
  } finally {
    await bff.close();
  }
});

test("POST /api/sessions/:id/messages は複数スキルをまとめて展開し、認識した数だけタイトルから外す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-post-multi-"));
  const projectPath = join(root, "proj/.agents/skills/writer/SKILL.md");
  const { workspace, previewed } = stubWorkspace({
    skills: { "proj/.agents/skills": [skillEntry(projectPath, "writer")] },
    bodies: { [projectPath]: "---\nname: writer\n---\n\nプロジェクトの本文\n" },
  });
  const pi = createStubPi();
  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(pi), workspace });
  try {
    const sessionId = await createProjectSession(bff.app);
    const response = await bff.app.request(
      `/api/sessions/${sessionId}/messages`,
      jsonPost({ text: `/skill:writer /skill:${BUILTIN.name} 短く書いて` }),
    );
    assert.equal(response.status, 202);
    assert.deepEqual(previewed, [projectPath], "ファイルスキルだけサンドボックスから取り直す");

    const payload = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}`));
    assert.equal(payload.title, "短く書いて");
    const sent = payload.messages[0].text as string;
    assert.ok(sent.startsWith(`<skill name="writer" location="${projectPath}">`), sent);
    assert.ok(
      sent.includes(`</skill>\n\n<skill name="${BUILTIN.name}" location="${builtinSkillPath(root, BUILTIN.name)}">`),
    );
    assert.ok(sent.endsWith("</skill>\n\n短く書いて"));
  } finally {
    await bff.close();
  }
});

test("POST /api/sessions/:id/messages は本文が取れないスキルを送らずにエラーを返す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-post-error-"));
  const projectPath = join(root, "proj/.agents/skills/writer/SKILL.md");
  const { workspace } = stubWorkspace({ skills: { "proj/.agents/skills": [skillEntry(projectPath, "writer")] } });
  const pi = createStubPi();
  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(pi), workspace });
  try {
    const sessionId = await createProjectSession(bff.app);
    const response = await bff.app.request(`/api/sessions/${sessionId}/messages`, jsonPost({ text: "/skill:writer" }));
    assert.equal(response.status, 404);
    assert.match((await jsonBody(response)).error, /スキル "writer" の本文が見つかりません/);

    const payload = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}`));
    assert.deepEqual(payload.messages, [], "展開に失敗したメッセージは送らない");
    assert.equal(payload.title, "", "送れなかった本文でタイトルを作らない");
  } finally {
    await bff.close();
  }
});

test("GET /api/skills/session はセッション無しで一覧を返し、同じ選択で作ったセッションの一覧と一致する", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-preview-"));
  const projectPath = join(root, "proj/.agents/skills/writer/SKILL.md");
  const commonPath = join(root, ".agents/skills/writer/SKILL.md");
  const { workspace } = stubWorkspace({
    skills: {
      "proj/.agents/skills": [skillEntry(projectPath, "writer", { description: "プロジェクト側" })],
      ".agents/skills": [skillEntry(commonPath, "writer", { description: "共通側" })],
    },
  });
  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(createStubPi()), workspace });
  try {
    const project = await bff.app.request("/api/projects", jsonPost({ cwd: "proj", create: true }));
    const projectId = (await jsonBody(project)).project.id as string;
    const agentId = await createPreviewAgent(bff.app, "writer");

    // 未所属 × エージェント未選択 (クエリ省略) は共通 + 組み込みだけ。cwd は "" になる
    const bare = await jsonBody(await bff.app.request("/api/skills/session"));
    assert.equal(bare.cwd, "");
    assert.equal(bare.projectSkills, false);
    assert.deepEqual(
      bare.skills.map((skill: { name: string; scope: string }) => [skill.name, skill.scope]),
      [["writer", "user"], ...BUILTIN_SKILLS.map((skill) => [skill.name, "builtin"])],
    );

    // プロジェクト選択 × エージェント選択は優先順位 (project > user > builtin) と影を返す
    const response = await bff.app.request(`/api/skills/session?projectId=${projectId}&agentId=${agentId}`);
    assert.equal(response.status, 200);
    const preview = await jsonBody(response);
    assert.equal(preview.cwd, "proj");
    assert.equal(preview.projectSkills, true);
    assert.deepEqual(
      preview.skills.map((skill: { name: string; scope: string; shadowed: boolean }) => [
        skill.name,
        skill.scope,
        skill.shadowed,
      ]),
      [["writer", "project", false], ...BUILTIN_SKILLS.map((skill) => [skill.name, "builtin", false])],
    );
    // ファイル同士の重複は敗者が行にならず、採用側の shadows に入る
    assert.deepEqual(preview.skills[0].shadows, [commonPath]);
    assert.equal(SessionSkillsPreviewSchema.safeParse(preview).success, true, "応答は schema を満たす");

    // 本文と説明の出所が同じなので、同じ選択で作ったセッションの一覧と skills は一致する
    const created = await bff.app.request("/api/sessions", jsonPost({ projectId, agentId }));
    assert.equal(created.status, 201);
    const sessionId = (await jsonBody(created)).sessionId as string;
    const session = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}/skills`));
    assert.equal(session.cwd, "proj");
    assert.deepEqual(session.skills, preview.skills);

    // エージェント未選択はビルトインへ解決する (カタログのスキルは載らない)
    const withoutAgent = await jsonBody(await bff.app.request(`/api/skills/session?projectId=${projectId}`));
    assert.deepEqual(
      withoutAgent.skills.map((skill: { name: string }) => skill.name),
      ["writer", ...BUILTIN_SKILLS.map((skill) => skill.name)],
    );
  } finally {
    await bff.close();
  }
});

test("エージェントの共通スキル許可リストはプレビューと作成後の一覧に同じ形で効く", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-allowlist-api-"));
  const projectPath = join(root, "proj/.agents/skills/dropped/SKILL.md");
  const commonPath = join(root, ".agents/skills/dropped/SKILL.md");
  const gonePath = join(root, ".agents/skills/gone/SKILL.md");
  const { workspace } = stubWorkspace({
    skills: {
      "proj/.agents/skills": [skillEntry(projectPath, "dropped", { description: "プロジェクト側" })],
      ".agents/skills": [skillEntry(commonPath, "dropped", { description: "共通側" }), skillEntry(gonePath, "gone")],
    },
    bodies: { [projectPath]: "---\nname: dropped\n---\n\nプロジェクト側の本文\n" },
  });
  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(createStubPi()), workspace });
  try {
    const project = await bff.app.request("/api/projects", jsonPost({ cwd: "proj", create: true }));
    const projectId = (await jsonBody(project)).project.id as string;
    const created = await bff.app.request(
      "/api/agents",
      jsonPost({ name: "絞ったエージェント", commonSkillNames: ["dropped"] }),
    );
    assert.equal(created.status, 201);
    const agent = (await jsonBody(created)).agent;
    const agentId = agent.id as string;
    assert.deepEqual(agent.commonSkillNames, ["dropped"]);

    // 共通の dropped は外れてプロジェクト側が浮上し、共通だけの gone は消える。組み込みは対象外
    const preview = await jsonBody(
      await bff.app.request(`/api/skills/session?projectId=${projectId}&agentId=${agentId}`),
    );
    assert.deepEqual(
      preview.skills.map((skill: { name: string; scope: string; shadowed: boolean }) => [
        skill.name,
        skill.scope,
        skill.shadowed,
      ]),
      [["dropped", "project", false], ...BUILTIN_SKILLS.map((skill) => [skill.name, "builtin", false])],
    );

    const session = await bff.app.request("/api/sessions", jsonPost({ projectId, agentId }));
    assert.equal(session.status, 201);
    const sessionId = (await jsonBody(session)).sessionId as string;
    const listed = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}/skills`));
    assert.deepEqual(listed.skills, preview.skills, "プレビューと作成後の一覧が一致する");

    // 外した名前の `/skill:` は素通しし、浮上したプロジェクト側は展開できる
    assert.equal(
      (await bff.app.request(`/api/sessions/${sessionId}/messages`, jsonPost({ text: "/skill:gone" }))).status,
      202,
    );
    assert.equal(
      (await bff.app.request(`/api/sessions/${sessionId}/messages`, jsonPost({ text: "/skill:dropped" }))).status,
      202,
    );
    const payload = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}`));
    assert.equal(payload.messages.at(-4).text, "/skill:gone");
    assert.ok(
      (payload.messages.at(-2).text as string).startsWith(`<skill name="dropped" location="${projectPath}"`),
      payload.messages.at(-2).text,
    );
  } finally {
    await bff.close();
  }
});

test("GET /api/skills/session は 503 / 未知の id 400 / プロジェクトディレクトリ消失 400 を返す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-preview-errors-"));
  const pi = createStubPi();

  // サンドボックス未設定はセッション作成と同じ 503 (組み込みだけを見せて縮退しない)
  const unconfigured = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(pi) });
  try {
    const response = await unconfigured.app.request("/api/skills/session");
    assert.equal(response.status, 503);
    assert.match((await jsonBody(response)).error, /サンドボックスが設定されていません/);
  } finally {
    await unconfigured.close();
  }

  const { workspace } = stubWorkspace({});
  // 存在確認は永続化あり × プロジェクト選択のときだけ行う (作成と同じ条件) ので、store を有効にする
  const bff = await createBffApp({
    cwd: root,
    sessionStoreDir: join(root, ".u7agent/sessions"),
    pi: asPiBff(pi),
    workspace,
  });
  try {
    const unknownProject = await bff.app.request("/api/skills/session?projectId=nope");
    assert.equal(unknownProject.status, 400);
    assert.match((await jsonBody(unknownProject)).error, /Project not found: nope/);

    const unknownAgent = await bff.app.request("/api/skills/session?agentId=nope");
    assert.equal(unknownAgent.status, 400);
    assert.match((await jsonBody(unknownAgent)).error, /Agent not found/);

    // 登録したディレクトリが消えていれば、セッション作成と同じ 400 にする (出した一覧はそのまま送れる)
    const project = await bff.app.request("/api/projects", jsonPost({ cwd: "proj", create: true }));
    const projectId = (await jsonBody(project)).project.id as string;
    workspace.listFiles = async (path: string) => {
      throw new SandboxRequestError(`Path not found: ${path}`, 404);
    };
    const missing = await bff.app.request(`/api/skills/session?projectId=${projectId}`);
    assert.equal(missing.status, 400);
    assert.match((await jsonBody(missing)).error, /Path not found: proj/);
  } finally {
    await bff.close();
  }
});

test("GET /api/skills/session は探索の 404 を空、サンドボックス由来の非 404 を sandboxFailure にする", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-preview-strict-"));
  const pi = createStubPi();
  const cases: Array<[Error, number, RegExp]> = [
    // 置き場が無いだけの 404 は「そのスコープにスキルが無い」なので、組み込みだけを返す
    [new SandboxRequestError("Path not found: .agents/skills", 404), 200, /^$/],
    // 接続失敗 / サンドボックス側の失敗は「取れなかった」なので、サンドボックスが返した status を通す
    [new SandboxRequestError("サンドボックスに接続できません", 502), 502, /サンドボックスに接続できません/],
    [new SandboxRequestError("サンドボックスが混雑しています", 503), 503, /サンドボックスが混雑しています/],
    // SandboxRequestError 以外は内部エラーとして 500 のままにする (502 へ丸めない)
    [new Error("想定外の内部エラー"), 500, /想定外の内部エラー/],
  ];
  for (const [error, status, message] of cases) {
    const { workspace } = stubWorkspace({});
    workspace.listSkills = async () => {
      throw error;
    };
    const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: asPiBff(pi), workspace });
    try {
      const response = await bff.app.request("/api/skills/session");
      assert.equal(response.status, status, `thrown=${error.message}`);
      const body = await jsonBody(response);
      if (status === 200) {
        assert.deepEqual(
          body.skills.map((skill: { name: string }) => skill.name),
          BUILTIN_SKILLS.map((skill) => skill.name),
        );
      } else {
        assert.match(body.error, message);
      }
    } finally {
      await bff.close();
    }
  }
});

test("セッション確定後は保存された projectCwd で解決し、登録解除後もプレビューへ切り替わらない", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-skills-restored-"));
  const projectPath = join(root, "proj/.agents/skills/writer/SKILL.md");
  const { workspace } = stubWorkspace({ skills: { "proj/.agents/skills": [skillEntry(projectPath, "writer")] } });
  const bff = await createBffApp({
    cwd: root,
    sessionStoreDir: join(root, ".u7agent/sessions"),
    pi: asPiBff(createStubPi()),
    workspace,
  });
  try {
    const project = await bff.app.request("/api/projects", jsonPost({ cwd: "proj", create: true }));
    const projectId = (await jsonBody(project)).project.id as string;
    const created = await bff.app.request("/api/sessions", jsonPost({ projectId }));
    const sessionId = (await jsonBody(created)).sessionId as string;

    // 登録解除 (保存値とディレクトリは残す) → sweep でメモリから外し、復元経路を通す
    assert.equal((await bff.app.request(`/api/projects/${projectId}`, { method: "DELETE" })).status, 200);
    const record = bff.store.records.get(sessionId);
    assert.ok(record);
    record.lastUsedAt = 0;
    await bff.store.sweep();
    assert.equal(bff.store.records.get(sessionId), undefined, "復元させる");

    const restored = await jsonBody(await bff.app.request(`/api/sessions/${sessionId}/skills`));
    assert.equal(restored.cwd, "proj", "meta.projectCwd をそのまま使う");
    assert.deepEqual(
      restored.skills.map((skill: { name: string; scope: string }) => [skill.name, skill.scope]),
      [["writer", "project"], ...BUILTIN_SKILLS.map((skill) => [skill.name, "builtin"])],
    );

    // 解除済みの id はプレビューでは解決できない (セッションがある間は既存 API だけを使う根拠)
    assert.equal((await bff.app.request(`/api/skills/session?projectId=${projectId}`)).status, 400);
  } finally {
    await bff.close();
  }
});

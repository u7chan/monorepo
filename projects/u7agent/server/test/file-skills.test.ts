// BFF 側のファイルスキル (発見・合成・注入・一覧 API) を stub と実 SDK の resource loader で検証する。
// 実 LLM API は呼ばない (createAgentSession は組み立てない)。
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatSkillsForPrompt, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createSessionResourceLoader } from "../src/session-settings";
import { COMMON_SKILLS_DIR } from "../src/app-paths";
import { createBffApp } from "../src/app";
import { BUILTIN_SKILLS, builtinSkillByName, builtinSkillEntries, builtinSkillPath } from "../src/builtin-skills";
import { composeFileSkills, discoverSessionFileSkills, type FileSkillSource } from "../src/file-skills";
import { createSecretMasker } from "../src/redact";
import { SandboxRequestError, type SandboxToolClient, type SandboxWorkspaceClient } from "../src/sandbox/client";
import type { SandboxSkillEntry, SandboxSkillsResponse } from "../src/sandbox/protocol";

function skillEntry(path: string, overrides: Partial<SandboxSkillEntry> = {}): SandboxSkillEntry {
  return {
    name: path.split("/").slice(-2)[0] ?? "skill",
    description: `${path} の説明`,
    path,
    disableModelInvocation: false,
    ...overrides,
  };
}

/** 発見経路だけを使う stub。execute などは呼ばない。 */
function skillsClient(listSkills: (dir: string) => Promise<SandboxSkillsResponse>): SandboxToolClient {
  return { listSkills } as unknown as SandboxToolClient;
}

test("composeFileSkills は同じスコープ内の同名も先勝ちで一意化する", () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-file-skills-dupe-"));
  const first = join(root, ".agents/skills/a/SKILL.md");
  const second = join(root, ".agents/skills/b/SKILL.md");
  const composed = composeFileSkills(
    [{ scope: "user", entries: [skillEntry(first, { name: "same" }), skillEntry(second, { name: "same" })] }],
    root,
  );
  assert.deepEqual(
    composed.skills.map((skill) => skill.filePath),
    [first],
  );
  assert.equal(composed.response.skills[0].shadowed.length, 1);
});

test("composeFileSkills は共通スコープだけを許可リストで絞り、一意化の前に当てる", () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-file-skills-allowlist-"));
  const builtinNames = BUILTIN_SKILLS.map((skill) => skill.name);
  const overridden = builtinNames[0] as string;
  const sources: FileSkillSource[] = [
    {
      scope: "user",
      entries: [
        skillEntry(join(root, ".agents/skills", overridden, "SKILL.md")),
        skillEntry(join(root, ".agents/skills/keep/SKILL.md")),
      ],
    },
    { scope: "builtin", entries: builtinSkillEntries(root) },
  ];
  const builtinRows = (hidden?: string) => builtinNames.map((name) => [name, "builtin", name === hidden]);
  const rowsOf = (composed: ReturnType<typeof composeFileSkills>) =>
    composed.response.skills.map((row) => [row.name, row.scope, row.overridden]);

  // 未指定は全可視
  assert.deepEqual(rowsOf(composeFileSkills(sources, root)), [
    [overridden, "user", false],
    ["keep", "user", false],
    ...builtinRows(overridden),
  ]);

  // 外した共通スキルと同名の組み込みが浮上し、影の組み合わせ自体が消える
  const filtered = composeFileSkills(sources, root, { commonSkillNames: ["keep"] });
  assert.deepEqual(rowsOf(filtered), [["keep", "user", false], ...builtinRows()]);
  assert.deepEqual(filtered.shadowed, []);
  assert.deepEqual(
    filtered.skills.map((skill) => skill.name),
    ["keep", ...builtinNames],
  );

  // `[]` は共通を全部落とす。組み込みは影響を受けない
  assert.deepEqual(rowsOf(composeFileSkills(sources, root, { commonSkillNames: [] })), builtinRows());
});

test("discoverSessionFileSkills は許可リストで発見とモデル索引を揃える", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-file-skills-allowlist-loader-"));
  const keepPath = join(root, ".agents/skills/keep/SKILL.md");
  const dropPath = join(root, ".agents/skills/drop/SKILL.md");
  const client = skillsClient(async () => ({
    skills: [skillEntry(keepPath, { name: "keep" }), skillEntry(dropPath, { name: "drop" })],
  }));
  const builtinNames = BUILTIN_SKILLS.map((skill) => skill.name);

  // `[]` は共通を全部落とし、system prompt の available_skills にも残さない
  const off = await discoverSessionFileSkills(client, {
    rootCwd: root,
    commonSkillNames: [],
  });
  assert.deepEqual(
    off.response.skills.map((row) => row.name),
    builtinNames,
  );
  assert.deepEqual(fileSkillNamesForPrompt(off), builtinNames);

  const kept = await discoverSessionFileSkills(client, {
    rootCwd: root,
    commonSkillNames: ["keep"],
  });
  assert.deepEqual(
    kept.response.skills.map((row) => row.name),
    ["keep", ...builtinNames],
  );
  assert.deepEqual(fileSkillNamesForPrompt(kept), ["keep", ...builtinNames]);

  // 未指定は従来どおり全可視 (既存挙動を変えない)
  const all = await discoverSessionFileSkills(client, { rootCwd: root });
  assert.deepEqual(
    all.response.skills.map((row) => row.name),
    ["keep", "drop", ...builtinNames],
  );

  // 組み込みの許可リストも同じ経路で索引から落ちる (`[]` は全部 OFF)
  const builtinOff = await discoverSessionFileSkills(client, {
    rootCwd: root,
    builtinSkillNames: [],
  });
  assert.deepEqual(
    builtinOff.response.skills.map((row) => row.name),
    ["keep", "drop"],
  );
  assert.deepEqual(fileSkillNamesForPrompt(builtinOff), ["keep", "drop"]);

  const builtinKept = await discoverSessionFileSkills(client, {
    rootCwd: root,
    builtinSkillNames: [builtinNames[0] as string],
  });
  assert.deepEqual(
    builtinKept.response.skills.map((row) => row.name),
    ["keep", "drop", builtinNames[0]],
  );
});

test("builtinSkillNames は一意化の前に効き、外した組み込みと同名の共通側は影を持たない", () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-file-skills-builtin-allowlist-"));
  const [first, second] = BUILTIN_SKILLS;
  assert.ok(first && second);
  const overridingPath = join(root, ".agents/skills", first.name, "SKILL.md");
  const sources: FileSkillSource[] = [
    { scope: "user", entries: [skillEntry(overridingPath, { name: first.name })] },
    { scope: "builtin", entries: builtinSkillEntries(root) },
  ];

  // 未指定は従来どおり全部 ON。ファイル側が勝ち、組み込みは overridden の行として残る
  const all = composeFileSkills(sources, root);
  assert.deepEqual(
    all.response.skills.map((row) => [row.name, row.scope, row.overridden]),
    [
      [first.name, "user", false],
      [first.name, "builtin", true],
      ...BUILTIN_SKILLS.slice(1).map((skill) => [skill.name, "builtin", false]),
    ],
  );

  // `[]` は組み込みを全部落とす。一意化の前に当てるので影も消える
  const none = composeFileSkills(sources, root, { builtinSkillNames: [] });
  assert.deepEqual(
    none.response.skills.map((row) => [row.name, row.scope, row.overridden]),
    [[first.name, "user", false]],
  );
  assert.deepEqual(none.response.skills[0]?.shadowed, []);
  assert.deepEqual(none.shadowed, []);

  // 明示リストは指定した名前だけを残す
  const onlySecond = composeFileSkills(sources, root, { builtinSkillNames: [second.name] });
  assert.deepEqual(
    onlySecond.response.skills.map((row) => [row.name, row.scope]),
    [
      [first.name, "user"],
      [second.name, "builtin"],
    ],
  );
});

test("discoverSessionFileSkills はワークスペース直下の共通スキルだけを探す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-file-skills-discovery-"));
  const calls: string[] = [];
  const client = skillsClient(async (dir) => {
    calls.push(dir);
    return { skills: [skillEntry(join(root, dir, "alpha/SKILL.md"))] };
  });

  const composed = await discoverSessionFileSkills(client, { rootCwd: root });
  assert.deepEqual(calls, [COMMON_SKILLS_DIR]);
  assert.deepEqual(
    composed.response.skills.map((skill) => skill.scope),
    ["user", ...BUILTIN_SKILLS.map(() => "builtin")],
  );
});

test("discoverSessionFileSkills は 404 とサンドボックス障害でスキル無しに落として続行する", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-file-skills-degrade-"));
  for (const status of [404, 502]) {
    const client = skillsClient(async () => {
      throw new SandboxRequestError("共通スキルを取得できません", status);
    });
    const composed = await discoverSessionFileSkills(client, { rootCwd: root });
    // 組み込みはサンドボックスに依らないので残る
    assert.deepEqual(
      composed.response.skills.map((skill) => skill.name),
      BUILTIN_SKILLS.map((skill) => skill.name),
    );
  }
});

test("composeFileSkills は組み込みを最低優先にし、上書きされた組み込みも一覧に残す", () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-builtin-compose-"));
  const userSkill = join(root, ".agents/skills/skill-creator/SKILL.md");
  const other = join(root, ".agents/skills/other/SKILL.md");
  const composed = composeFileSkills(
    [
      {
        scope: "user",
        entries: [
          skillEntry(userSkill, { name: "skill-creator", description: "ユーザー側" }),
          skillEntry(other, { name: "other" }),
        ],
      },
      { scope: "builtin", entries: builtinSkillEntries(root) },
    ],
    root,
  );

  // 注入は同名を畳む (ユーザー側が勝ち、組み込みは入らない)。上書きされていない組み込みはそのまま入る
  assert.deepEqual(
    composed.skills.map((skill) => [skill.name, skill.filePath]),
    [
      ["skill-creator", userSkill],
      ["other", other],
      ...BUILTIN_SKILLS.filter((skill) => skill.name !== "skill-creator").map((skill) => [
        skill.name,
        builtinSkillPath(root, skill.name),
      ]),
    ],
  );
  const userRow = composed.response.skills.find((row) => row.scope === "user" && row.name === "skill-creator");
  const builtinRow = composed.response.skills.find((row) => row.scope === "builtin" && row.name === "skill-creator");
  assert.equal(userRow?.overridden, false);
  // 上書きは組み込み側に立てる (ファイル同士の重複警告と二重に出さない)
  assert.deepEqual(userRow?.shadowed, []);
  assert.equal(builtinRow?.overridden, true);
  assert.equal(builtinRow?.path, builtinSkillPath(root, "skill-creator"));
  assert.equal(builtinRow?.relativePath, ".u7agent/builtin-skills/skill-creator/SKILL.md");
  assert.equal(builtinRow?.version, builtinSkillByName("skill-creator")?.version);
  assert.match(builtinRow?.body ?? "", /^---\nname: skill-creator\n/);
  // ログ用には影の組み合わせを残す
  assert.deepEqual(
    composed.shadowed.map((item) => item.name),
    ["skill-creator"],
  );
});

test("composeFileSkills は上書きが無ければ組み込みを SDK の Skill として渡す", () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-builtin-only-"));
  const composed = composeFileSkills([{ scope: "builtin", entries: builtinSkillEntries(root) }], root);
  assert.deepEqual(
    composed.skills.map((skill) => [skill.name, skill.filePath, skill.sourceInfo.scope, skill.sourceInfo.source]),
    BUILTIN_SKILLS.map((skill) => [skill.name, builtinSkillPath(root, skill.name), "temporary", "u7agent"]),
  );
  assert.deepEqual(
    fileSkillNamesForPrompt(composed),
    BUILTIN_SKILLS.map((skill) => skill.name),
  );
});

test("自然文での発火はスコープ別で、片方の false が他方へ波及しない", () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-manual-skills-"));
  const commonPath = join(root, ".agents/skills/user-only/SKILL.md");
  const sources: FileSkillSource[] = [
    { scope: "user", entries: [skillEntry(commonPath, { name: "user-only" })] },
    { scope: "builtin", entries: builtinSkillEntries(root) },
  ];

  // 既定は両方 ON。ファイル側の指定だけに従う
  const on = composeFileSkills(sources, root);
  assert.deepEqual(fileSkillNamesForPrompt(on), ["user-only", ...BUILTIN_SKILLS.map((skill) => skill.name)]);

  // 組み込み ON / ファイル OFF: 組み込みだけが索引に残り、共通は手動
  const fileOff = composeFileSkills(sources, root, { allowNaturalInvocationFile: false });
  assert.deepEqual(
    fileSkillNamesForPrompt(fileOff),
    BUILTIN_SKILLS.map((skill) => skill.name),
  );
  for (const row of fileOff.response.skills) {
    assert.equal(row.disableModelInvocation, row.scope === "builtin" ? false : true, `${row.scope}:${row.name}`);
  }

  // 組み込み OFF / ファイル ON: 逆になる
  const builtinOff = composeFileSkills(sources, root, { allowNaturalInvocationBuiltin: false });
  assert.deepEqual(fileSkillNamesForPrompt(builtinOff), ["user-only"]);
  for (const row of builtinOff.response.skills) {
    assert.equal(row.disableModelInvocation, row.scope === "builtin" ? true : false, `${row.scope}:${row.name}`);
  }

  // 両方 false なら全スコープが索引から外れる
  const off = composeFileSkills(sources, root, {
    allowNaturalInvocationBuiltin: false,
    allowNaturalInvocationFile: false,
  });
  assert.deepEqual(fileSkillNamesForPrompt(off), []);
  assert.ok(off.skills.every((skill) => skill.disableModelInvocation));
  assert.ok(off.response.skills.every((row) => row.disableModelInvocation));

  // ファイル側の disable-model-invocation とは OR で、設定で発火に戻すことはできない
  const locked = composeFileSkills(
    [{ scope: "user", entries: [skillEntry(commonPath, { name: "user-only", disableModelInvocation: true })] }],
    root,
    { allowNaturalInvocationFile: false },
  );
  assert.equal(locked.skills[0].disableModelInvocation, true);
  assert.equal(locked.response.skills[0].disableModelInvocation, true);
});

test("同名で共通が勝ったときは、組み込み ON / ファイル OFF でも組み込みを索引へ繰り上げない", () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-manual-shadowed-builtin-"));
  const commonServe = join(root, ".agents/skills/serve/SKILL.md");
  const sources: FileSkillSource[] = [
    { scope: "user", entries: [skillEntry(commonServe, { name: "serve" })] },
    { scope: "builtin", entries: builtinSkillEntries(root) },
  ];

  const fileOff = composeFileSkills(sources, root, { allowNaturalInvocationFile: false });
  // 共通 serve は手動のまま勝ち、組み込みは overridden で索引に載らない
  assert.equal(fileSkillNamesForPrompt(fileOff).includes("serve"), false);
  const shadowed = fileOff.response.skills.find((row) => row.scope === "builtin" && row.name === "serve");
  assert.equal(shadowed?.overridden, true);
  assert.equal(shadowed?.disableModelInvocation, false, "組み込み側の手動専用はファイル側と独立");
  assert.equal(
    fileOff.response.skills.find((row) => row.scope === "user" && row.name === "serve")?.disableModelInvocation,
    true,
  );

  // 共通を許可リストで外したときだけ、組み込みが索引に載る
  const withoutCommon = composeFileSkills(sources, root, {
    commonSkillNames: [],
    allowNaturalInvocationFile: false,
  });
  assert.ok(fileSkillNamesForPrompt(withoutCommon).includes("serve"));
});

/** SDK の system prompt 一覧に入る名前 (disable-model-invocation は入らない) */
function fileSkillNamesForPrompt(composed: ReturnType<typeof composeFileSkills>): string[] {
  const skills = composed.skills.filter((skill) => !skill.disableModelInvocation);
  return formatSkillsForPrompt(skills)
    .split("\n")
    .flatMap((line) => {
      const match = line.match(/^ {4}<name>(.+)<\/name>$/);
      return match?.[1] ? [match[1]] : [];
    });
}

test("GET /api/skills/files は組み込みスキルを本文つきで返す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-builtin-api-"));
  const workspace = {
    listSkills: async () => ({ skills: [] }),
  } as unknown as SandboxWorkspaceClient;
  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/skills/files");
    assert.equal(response.status, 200);
    const body = (await response.json()) as { skills: Array<Record<string, unknown>> };
    assert.deepEqual(
      body.skills.map((skill) => skill.scope),
      BUILTIN_SKILLS.map(() => "builtin"),
    );
    const builtin = body.skills.find((skill) => skill.name === "skill-creator");
    assert.equal(builtin?.overridden, false);
    assert.equal(builtin?.relativePath, ".u7agent/builtin-skills/skill-creator/SKILL.md");
    assert.equal(builtin?.version, builtinSkillByName("skill-creator")?.version);
    assert.match(String(builtin?.body), /\.agents\/skills/);
  } finally {
    await bff.close();
  }
});

test("GET /api/skills/files は同名の共通スキルがあると組み込みを上書き表示にする", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-builtin-override-api-"));
  const userSkill = join(root, ".agents/skills/skill-creator/SKILL.md");
  const workspace = {
    listSkills: async () => ({ skills: [skillEntry(userSkill, { name: "skill-creator", description: "ユーザー側" })] }),
  } as unknown as SandboxWorkspaceClient;
  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: null, workspace });
  try {
    const body = (await (await bff.app.request("/api/skills/files")).json()) as {
      skills: Array<{ name: string; scope: string; overridden: boolean; relativePath: string }>;
    };
    const rows = body.skills.filter((skill) => skill.name === "skill-creator");
    assert.deepEqual(
      rows.map((row) => [row.scope, row.overridden]),
      [
        ["user", false],
        ["builtin", true],
      ],
    );
    // ユーザー側は "上書き" ではなく通常の行のままで、パスも実ファイルを指す
    assert.equal(rows.find((row) => row.scope === "user")?.relativePath, ".agents/skills/skill-creator/SKILL.md");
  } finally {
    await bff.close();
  }
});

test("discoverSessionFileSkills は組み込みを読み取り専用で SDK の一覧に載せる", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-builtin-loader-"));
  const client = skillsClient(async () => ({ skills: [] }));
  const composed = await discoverSessionFileSkills(client, { rootCwd: root });
  const loader = createSessionResourceLoader({
    cwd: root,
    agentDir: join(root, "agent-dir"),
    settingsManager: SettingsManager.inMemory({}),
    secretMasker: createSecretMasker([]),
    appendSystemPrompt: [],
    fileSkills: composed.skills,
  });
  await loader.reload();

  const prompt = formatSkillsForPrompt(loader.getSkills().skills);
  assert.match(prompt, /<name>skill-creator<\/name>/);
  assert.match(prompt, /\.u7agent\/builtin-skills\/skill-creator\/SKILL\.md/);
});

test("createSessionResourceLoader は skillsOverride 経由でファイルスキルを system prompt へ載せる", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-file-skills-loader-"));
  const composed = composeFileSkills(
    [
      {
        scope: "user",
        entries: [
          skillEntry(join(root, ".agents/skills/alpha/SKILL.md"), {
            name: "alpha",
            description: "アルファの説明",
          }),
          skillEntry(join(root, ".agents/skills/hidden/SKILL.md"), {
            name: "hidden",
            description: "明示呼び出しのみ",
            disableModelInvocation: true,
          }),
        ],
      },
    ],
    root,
  );

  const loader = createSessionResourceLoader({
    cwd: root,
    agentDir: join(root, "agent-dir"),
    settingsManager: SettingsManager.inMemory({}),
    secretMasker: createSecretMasker([]),
    appendSystemPrompt: [],
    fileSkills: composed.skills,
  });
  await loader.reload();

  // SDK は noSkills でも skillsOverride の結果を一覧に使う
  assert.deepEqual(
    loader.getSkills().skills.map((skill) => skill.name),
    ["alpha", "hidden"],
  );
  const prompt = formatSkillsForPrompt(loader.getSkills().skills);
  assert.match(prompt, /<available_skills>/);
  assert.match(prompt, /アルファの説明/);
  assert.match(prompt, /alpha\/SKILL\.md/);
  // disable-model-invocation は一覧から外れる (本文は read で読める)
  assert.doesNotMatch(prompt, /明示呼び出しのみ/);
});

test("GET /api/skills/files は共通スキルを読み取り専用の一覧として返す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-file-skills-api-"));
  const first = join(root, ".agents/skills/a/SKILL.md");
  const second = join(root, ".agents/skills/shared/SKILL.md");
  const workspace = {
    listSkills: async (dir: string) => {
      assert.equal(dir, COMMON_SKILLS_DIR);
      return {
        skills: [skillEntry(first, { name: "dup" }), skillEntry(second, { name: "dup" })],
      };
    },
  } as unknown as SandboxWorkspaceClient;

  const bff = await createBffApp({ cwd: root, sessionStoreDir: null, pi: null, workspace });
  try {
    const response = await bff.app.request("/api/skills/files");
    assert.equal(response.status, 200);
    const body = (await response.json()) as { skills: Array<Record<string, unknown>> };
    assert.equal(body.skills.length, 1 + BUILTIN_SKILLS.length);
    assert.equal(body.skills[0].name, "dup");
    assert.equal(body.skills[0].scope, "user");
    assert.equal(body.skills[0].relativePath, ".agents/skills/a/SKILL.md");
    assert.deepEqual(body.skills[0].shadowed, [{ path: second, relativePath: ".agents/skills/shared/SKILL.md" }]);
    assert.ok(body.skills.some((skill) => skill.scope === "builtin" && skill.name === "skill-creator"));
  } finally {
    await bff.close();
  }
});

test("GET /api/skills/files は未設定・サンドボックス障害・不正応答を区別して返す", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-file-skills-api-errors-"));
  const unconfigured = await createBffApp({ cwd: root, sessionStoreDir: null, pi: null, workspace: null });
  try {
    assert.equal((await unconfigured.app.request("/api/skills/files")).status, 503);
  } finally {
    await unconfigured.close();
  }

  const failing = {
    listSkills: async () => {
      throw new SandboxRequestError("サンドボックス (http://sandbox) に接続できません", 502);
    },
  } as unknown as SandboxWorkspaceClient;
  const down = await createBffApp({ cwd: root, sessionStoreDir: null, pi: null, workspace: failing });
  try {
    const response = await down.app.request("/api/skills/files");
    assert.equal(response.status, 502);
    assert.match(((await response.json()) as { error: string }).error, /接続できません/);
  } finally {
    await down.close();
  }

  const malformed = {
    listSkills: async () => ({ skills: [{ name: "only-name" }] }),
  } as unknown as SandboxWorkspaceClient;
  const broken = await createBffApp({ cwd: root, sessionStoreDir: null, pi: null, workspace: malformed });
  try {
    const response = await broken.app.request("/api/skills/files");
    assert.equal(response.status, 502);
    assert.match(((await response.json()) as { error: string }).error, /スキル一覧が不正/);
  } finally {
    await broken.close();
  }

  // 置き場が無いだけの 404 はエラーにせず空の一覧にする (新規 workspace の設定画面の初期表示)
  const empty = {
    listSkills: async () => {
      throw new SandboxRequestError("Path not found: /workspace/.agents/skills", 404);
    },
  } as unknown as SandboxWorkspaceClient;
  const fresh = await createBffApp({ cwd: root, sessionStoreDir: null, pi: null, workspace: empty });
  try {
    const response = await fresh.app.request("/api/skills/files");
    assert.equal(response.status, 200);
    const body = (await response.json()) as { skills: Array<{ scope: string }> };
    // 置き場が無くても組み込みは返す (設定画面は空表示 + 組み込みグループになる)
    assert.deepEqual(
      body.skills.map((skill) => skill.scope),
      BUILTIN_SKILLS.map(() => "builtin"),
    );
  } finally {
    await fresh.close();
  }
});

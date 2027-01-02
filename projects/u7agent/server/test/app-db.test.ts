// アプリデータの SQLite (server/src/app-db.ts) の単体テスト。実ファイルは一時ディレクトリに作る。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  AppDb,
  APP_DB_FILENAME,
  type AssistantMetricsRow,
  type RunMetricsRow,
  type ContentSettingsRow,
  type ContentTrialRow,
  type CustomProviderRow,
  type SecretRow,
} from "../src/app-db";
import { APP_DB_SCHEMA_VERSION } from "../src/app-db-schema";
import type { ImageParameterDeclarations } from "../src/images";
import type { AgentDef } from "../src/schema";
import { storedSecret, encryptedSecret, testAppCipher } from "./app-secret-fixture";
import { VoiceInputSettingsService } from "../src/voice-input";
import { APP_SECRET_DECRYPT_FAILED_MESSAGE } from "../src/app-secrets";

function tempStoreDir(): string {
  return mkdtempSync(join(tmpdir(), "u7agent-app-db-"));
}

/** 保存形は Buffer と Uint8Array が混ざるため、バイト列で比べる */
function assertSameSecret(
  actual: { ciphertext: Uint8Array; nonce: Uint8Array; keyVersion: number } | undefined,
  expected: { ciphertext: Uint8Array; nonce: Uint8Array; keyVersion: number },
): void {
  assert.ok(actual);
  assert.equal(Buffer.from(actual.ciphertext).equals(Buffer.from(expected.ciphertext)), true);
  assert.equal(Buffer.from(actual.nonce).equals(Buffer.from(expected.nonce)), true);
  assert.equal(actual.keyVersion, expected.keyVersion);
}

function isServiceUnavailable(error: unknown): boolean {
  return (error as { statusCode?: number }).statusCode === 503;
}

function tableNames(db: DatabaseSync): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
    (row) => row.name,
  );
}

function columnNames(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name);
}

const agent = (id: string): AgentDef => ({
  id,
  name: id,
  description: "",
  systemPrompt: "",
});

/** 旧版の DB に残る定義。加算移行が既存の行を消さないことの目印にする */
const insertOldAgent = (raw: DatabaseSync): void => {
  raw
    .prepare("INSERT INTO agents (id, name, description, systemPrompt, skillIds) VALUES (?, ?, ?, ?, ?)")
    .run("a1", "a1", "", "", "[]");
};

test("an in-memory db has no path, no seed agents and the default git identity", () => {
  const db = AppDb.open({ storeDir: null });
  assert.deepEqual(db.status(), { path: null, ok: true });
  assert.deepEqual(db.listAgents(), []);
  assert.deepEqual(db.readGitSettings(), { userName: "u7agent", userEmail: "u7agent@example.com" });
  db.close();
});

test("a new file db does not seed agents and keeps a deleted definition deleted", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    assert.deepEqual(first.status(), { path: join(dir, APP_DB_FILENAME), ok: true });
    assert.deepEqual(first.listAgents(), []);
    first.saveAgent(agent("a1"));
    first.deleteAgent("a1");
    first.close();

    // 同じディレクトリを開き直す = 再起動。既存の DB なので seed しない
    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.listAgents(), []);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("keeps agents across reopen", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent({ ...agent("a1"), icon: "data:image/png;base64,AA==", thinkingLevel: "high" });
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.listAgents(), [
      { ...agent("a1"), icon: "data:image/png;base64,AA==", thinkingLevel: "high" },
    ]);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("persists the natural-invocation flags per scope and normalizes true to the default", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent({ ...agent("manual"), allowNaturalInvocationBuiltin: false, allowNaturalInvocationFile: false });
    first.saveAgent({ ...agent("builtin-only"), allowNaturalInvocationBuiltin: false });
    first.saveAgent(agent("default"));
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.equal(second.getAgent("manual")?.allowNaturalInvocationBuiltin, false);
    assert.equal(second.getAgent("manual")?.allowNaturalInvocationFile, false);
    // 片方だけの false がもう片方へ波及しない
    assert.equal(second.getAgent("builtin-only")?.allowNaturalInvocationBuiltin, false);
    assert.equal(Object.hasOwn(second.getAgent("builtin-only") ?? {}, "allowNaturalInvocationFile"), false);
    assert.equal(Object.hasOwn(second.getAgent("default") ?? {}, "allowNaturalInvocationBuiltin"), false);
    assert.equal(Object.hasOwn(second.getAgent("default") ?? {}, "allowNaturalInvocationFile"), false);

    // true は既定へ戻す (NULL) ので、読み直すとキーごと省略される
    const manual = second.getAgent("manual");
    assert.ok(manual);
    second.saveAgent({ ...manual, allowNaturalInvocationBuiltin: true, allowNaturalInvocationFile: true });
    assert.equal(Object.hasOwn(second.getAgent("manual") ?? {}, "allowNaturalInvocationBuiltin"), false);
    assert.equal(Object.hasOwn(second.getAgent("manual") ?? {}, "allowNaturalInvocationFile"), false);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrates the single natural-invocation flag into the two scope columns (v36 -> v37)", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(`
      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        systemPrompt TEXT NOT NULL,
        icon TEXT,
        model TEXT,
        thinkingLevel TEXT,
        commonSkillNames TEXT,
        builtinSkillNames TEXT,
        toolNames TEXT,
        allowNaturalInvocation INTEGER,
        sortOrder INTEGER
      );
    `);
    raw.exec("PRAGMA user_version = 36");
    const insert = raw.prepare(
      "INSERT INTO agents (id, name, description, systemPrompt, allowNaturalInvocation) VALUES (?, ?, '', '', ?)",
    );
    // 旧 NULL = 既定 (ON)、旧 0 = 「全部手動」の意図
    insert.run("a-on", "on", null);
    insert.run("a-off", "off", 0);
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    assert.equal(Object.hasOwn(first.getAgent("a-on") ?? {}, "allowNaturalInvocationBuiltin"), false);
    assert.equal(Object.hasOwn(first.getAgent("a-on") ?? {}, "allowNaturalInvocationFile"), false);
    assert.equal(first.getAgent("a-off")?.allowNaturalInvocationBuiltin, false);
    assert.equal(first.getAgent("a-off")?.allowNaturalInvocationFile, false);
    first.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const names = columnNames(check, "agents");
    assert.equal(names.includes("allowNaturalInvocation"), false, "旧列は移行後に落とす");
    assert.ok(names.includes("allowNaturalInvocationBuiltin"));
    assert.ok(names.includes("allowNaturalInvocationFile"));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recreates the tables without the seed when the schema version differs", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent(agent("a1"));
    first.close();

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION + 1}`);
    raw.close();

    const second = AppDb.open({ storeDir: dir });
    // 作り直してもサンプルは入れない (消した定義が復活しない)
    assert.deepEqual(second.listAgents(), []);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rolls back a transaction that fails in the middle", () => {
  const db = AppDb.open({ storeDir: null });
  db.saveAgent(agent("kept"));

  // name は NOT NULL。2 件目の書き込みで失敗させ、1 件目が残らないことを見る
  const broken = { ...agent("broken"), name: null as unknown as string };
  assert.throws(
    () =>
      db.transaction(() => {
        db.saveAgent(agent("rolled-back"));
        db.saveAgent(broken);
      }),
    isServiceUnavailable,
  );

  assert.deepEqual(
    db.listAgents().map((entry) => entry.id),
    ["kept"],
  );
  db.close();
});

test("a new db has no skills table and no agents.skillIds column", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    db.saveAgent(agent("a1"));
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    // 新規作成の時点でカタログの行と列は定義に入っていない
    assert.equal(tableNames(check).includes("skills"), false);
    assert.equal(columnNames(check, "agents").includes("skillIds"), false);
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unusable path makes the db unavailable and every query a 503", () => {
  const dir = tempStoreDir();
  try {
    // ディレクトリではなくファイルを store dir に指定する (open が失敗する)
    const filePath = join(dir, "not-a-dir");
    writeFileSync(filePath, "");

    const db = AppDb.open({ storeDir: filePath });
    const status = db.status();
    assert.equal(status.ok, false);
    assert.equal(status.path, join(filePath, APP_DB_FILENAME));
    assert.ok(status.error);
    // 失敗を握って空のカタログを返さない
    assert.throws(() => db.listAgents(), isServiceUnavailable);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a transient failure clears on the next successful query", () => {
  const db = AppDb.open({ storeDir: null });
  assert.throws(() => db.saveAgent({ ...agent("broken"), name: null as unknown as string }), isServiceUnavailable);
  assert.equal(db.status().ok, false);

  assert.equal(db.probe(), true);
  assert.equal(db.status().ok, true);
  db.close();
});

test("a failing recreate leaves the previous state and makes the db unavailable", () => {
  const dir = tempStoreDir();
  try {
    AppDb.open({ storeDir: dir }).close();

    // DROP TABLE が失敗する状態を作る (agents を view に差し替える) + 版を上げる
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE agents; CREATE VIEW agents AS SELECT 1 AS id;");
    raw.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION + 1}`);
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    assert.equal(db.status().ok, false);
    assert.throws(() => db.listAgents(), isServiceUnavailable);
    db.close();

    // rollback で view は残り、版も変わっていない (部分適用なし)
    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(check.prepare("SELECT type FROM sqlite_master WHERE name = 'agents'").get()?.type, "view");
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION + 1);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recreating the schema does not touch the conversation files", () => {
  const dir = tempStoreDir();
  try {
    AppDb.open({ storeDir: dir }).close();
    const sessionDir = join(dir, "a1b2c3d4e5");
    mkdirSync(sessionDir);
    writeFileSync(join(sessionDir, "session.jsonl"), '{"type":"header"}\n');

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION + 1}`);
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    assert.deepEqual(db.listAgents(), []);
    db.close();
    // 会話は session.jsonl のままで、DB の作り直しに巻き込まれない
    assert.equal(readFileSync(join(sessionDir, "session.jsonl"), "utf8"), '{"type":"header"}\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v1 相当のスキーマ (notification_settings が無い状態) */
const V1_TABLES = `
CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, cwd TEXT NOT NULL, createdAt INTEGER NOT NULL);
CREATE TABLE skills (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, systemPrompt TEXT NOT NULL,
  icon TEXT, model TEXT, thinkingLevel TEXT, skillIds TEXT NOT NULL, suggestions TEXT
);
`;

test("migrates a v1 db additively, then drops only the catalog and the projects", () => {
  const dir = tempStoreDir();
  try {
    // v1 の DB を直接作る (このリリースより前の実ファイルと同じ形)
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V1_TABLES);
    raw.exec("PRAGMA user_version = 1");
    raw.prepare("INSERT INTO projects (id, name, cwd, createdAt) VALUES (?, ?, ?, ?)").run("p1", "p1", "proj-a", 1);
    raw.prepare("INSERT INTO skills (id, name, description, body) VALUES (?, ?, ?, ?)").run("s1", "s1", "", "body");
    raw
      .prepare("INSERT INTO agents (id, name, description, systemPrompt, skillIds) VALUES (?, ?, ?, ?, ?)")
      .run("a1", "a1", "", "", '["s1"]');
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    // 加算的な移行で既存の定義は消えない (agents の他の列)
    assert.deepEqual(db.listAgents(), [agent("a1")]);
    assert.equal(db.getNotificationSettings(), undefined);
    db.saveNotificationSettings({
      enabled: true,
      askUser: true,
      webhook: storedSecret(1),
      baseUrl: null,
      lastResult: null,
    });
    db.close();

    // 版が上がり、カタログの行と列は物理的に消えている
    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    assert.equal(tableNames(check).includes("skills"), false);
    assert.equal(tableNames(check).includes("projects"), false, "廃止したプロジェクトの登録も消す");
    assert.equal(columnNames(check, "agents").includes("skillIds"), false);
    check.close();

    // 開き直しても作り直されず、残したデータはそのまま読める
    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.listAgents(), [agent("a1")]);
    assert.deepEqual(second.getNotificationSettings(), {
      enabled: true,
      askUser: true,
      webhook: storedSecret(1),
      baseUrl: null,
      lastResult: null,
    });
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("notification settings round-trip through the sqlite row", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    assert.equal(first.getNotificationSettings(), undefined);
    const settings = {
      enabled: true,
      askUser: false,
      webhook: storedSecret(2),
      baseUrl: "http://127.0.0.1:5173",
      lastResult: { ok: false, status: 404, latencyMs: 98, message: "Unknown Webhook", code: 10015, at: 1 },
    };
    first.saveNotificationSettings(settings);
    // 設定は 1 行を上書きする
    first.saveNotificationSettings({ ...settings, enabled: false, lastResult: null });
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.getNotificationSettings(), {
      enabled: false,
      askUser: false,
      webhook: storedSecret(2),
      baseUrl: "http://127.0.0.1:5173",
      lastResult: null,
    });
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v2 相当のスキーマ (archive_settings が無い状態)。v2 の実ファイルと同じ形 */
const V2_TABLES = `
CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, cwd TEXT NOT NULL, createdAt INTEGER NOT NULL);
CREATE TABLE skills (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, systemPrompt TEXT NOT NULL,
  icon TEXT, model TEXT, thinkingLevel TEXT, skillIds TEXT NOT NULL, suggestions TEXT
);
CREATE TABLE notification_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, webhookUrl TEXT, baseUrl TEXT,
  mention TEXT NOT NULL, lastResult TEXT
);
`;

test("migrates a v2 db additively and keeps archive settings across reopen", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V2_TABLES);
    raw.exec("PRAGMA user_version = 2");
    insertOldAgent(raw);
    raw.prepare("INSERT INTO notification_settings (id, enabled, mention) VALUES (1, 1, 'here')").run();
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 加算移行なので既存 4 テーブルは消えない。行が無い = 未設定
    assert.deepEqual(first.listAgents(), [agent("a1")]);
    // 旧行には askUser 列が無いため既定 (ON) で読む。Webhook URL の列も無いので未設定
    assert.deepEqual(first.getNotificationSettings(), {
      enabled: true,
      askUser: true,
      webhook: null,
      baseUrl: null,
      lastResult: null,
    });
    assert.equal(first.readArchiveExcludeNames(), undefined);
    first.saveNotificationSettings({ enabled: true, askUser: false, webhook: null, baseUrl: null, lastResult: null });
    first.saveArchiveExcludeNames(["node_modules", "dist"]);
    first.close();

    const normalized = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(normalized.prepare("SELECT mention FROM notification_settings WHERE id = 1").get()?.mention, "none");
    normalized.close();

    // 開き直しても残り、リセットで行ごと消える (既定名を保存し直さない)
    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readArchiveExcludeNames(), ["node_modules", "dist"]);
    assert.equal(second.resetArchiveExcludeNames(), true);
    assert.equal(second.readArchiveExcludeNames(), undefined);
    // 行が無い状態のリセットは false (存在しない削除を成功と見せない)
    assert.equal(second.resetArchiveExcludeNames(), false);
    second.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("archive settings keep an explicit empty list and reject a broken JSON value", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    // 明示空 ([]) は未設定 (undefined) と別の状態として残る
    db.saveArchiveExcludeNames([]);
    assert.deepEqual(db.readArchiveExcludeNames(), []);
    db.close();

    // 壊れた JSON は黙って既定へ落とさず、他の列と同じく 503 にする
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.prepare("UPDATE archive_settings SET excludeNames = ?").run("not json");
    raw.close();
    const broken = AppDb.open({ storeDir: dir });
    assert.throws(() => broken.readArchiveExcludeNames(), isServiceUnavailable);
    // 配列でない JSON も同じ扱い
    broken.probe();
    const rawAgain = new DatabaseSync(join(dir, APP_DB_FILENAME));
    rawAgain.prepare("UPDATE archive_settings SET excludeNames = ?").run('{"a":1}');
    rawAgain.close();
    assert.throws(() => broken.readArchiveExcludeNames(), isServiceUnavailable);
    broken.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shared content settings keep an explicit empty list and reject a broken JSON value", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    assert.equal(db.sharedContents.readSharedContentExcludeNames(), undefined);
    db.sharedContents.saveSharedContentExcludeNames(["AGENTS.md", ".env"]);
    assert.deepEqual(db.sharedContents.readSharedContentExcludeNames(), ["AGENTS.md", ".env"]);
    // 明示空 ([]) は未設定 (undefined) と別の状態として残る
    db.sharedContents.saveSharedContentExcludeNames([]);
    assert.deepEqual(db.sharedContents.readSharedContentExcludeNames(), []);
    assert.equal(db.sharedContents.resetSharedContentExcludeNames(), true);
    assert.equal(db.sharedContents.readSharedContentExcludeNames(), undefined);
    assert.equal(db.sharedContents.resetSharedContentExcludeNames(), false);
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(tableNames(check).includes("shared_content_settings"), true);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a broken shared content settings row is a 503 and survives a reopen", () => {
  const dir = tempStoreDir();
  try {
    AppDb.open({ storeDir: dir }).close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    // 既定へ黙って落とさない (利用者が除外したつもりの名前が公開対象へ戻る)
    raw.prepare("INSERT INTO shared_content_settings (id, excludeNames) VALUES (1, ?)").run("not json");
    raw.close();
    const broken = AppDb.open({ storeDir: dir });
    assert.throws(() => broken.sharedContents.readSharedContentExcludeNames(), isServiceUnavailable);
    broken.probe();
    const rawAgain = new DatabaseSync(join(dir, APP_DB_FILENAME));
    rawAgain.prepare("UPDATE shared_content_settings SET excludeNames = ?").run('{"a":1}');
    rawAgain.close();
    assert.throws(() => broken.sharedContents.readSharedContentExcludeNames(), isServiceUnavailable);
    broken.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recreating the schema keeps the shared content settings table (not in DROP_TABLES)", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.sharedContents.saveSharedContentExcludeNames(["AGENTS.md"]);
    first.close();

    // 古いビルド (このテーブルを知らない) が開いて作り直す経路を再現する
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION + 1}`);
    raw.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.sharedContents.readSharedContentExcludeNames(), ["AGENTS.md"]);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unavailable() keeps the reason for health", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.unavailable({ storeDir: dir, error: "path is inside the workspace" });
    assert.deepEqual(db.status(), {
      path: join(dir, APP_DB_FILENAME),
      ok: false,
      error: "path is inside the workspace",
    });
    assert.throws(() => db.saveAgent(agent("a1")), isServiceUnavailable);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v3 相当のスキーマ (provider_credentials が無い状態)。v3 の実ファイルと同じ形 */
const V3_TABLES = `
${V2_TABLES}
CREATE TABLE archive_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  excludeNames TEXT NOT NULL
);
`;

test("migrates a v3 db additively and stores provider credentials as ciphertext", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V3_TABLES);
    raw.exec("PRAGMA user_version = 3");
    insertOldAgent(raw);
    raw.prepare("INSERT INTO archive_settings (id, excludeNames) VALUES (1, ?)").run('["dist"]');
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 加算移行なので既存テーブルは消えない。新しいテーブルは空で始まる
    assert.deepEqual(first.listAgents(), [agent("a1")]);
    assert.deepEqual(first.readArchiveExcludeNames(), ["dist"]);
    assert.deepEqual(first.listProviderCredentials(), []);
    first.saveProviderCredential("anthropic", storedSecret(1), 100);
    // 同じ provider への保存は上書き (行を増やさず、保存日時も更新する)
    first.saveProviderCredential("anthropic", storedSecret(2), 200);
    first.saveProviderCredential("openai", storedSecret(3), 300);
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.listProviderCredentials(), [
      { provider: "anthropic", ...storedSecret(2), updatedAt: 200 },
      { provider: "openai", ...storedSecret(3), updatedAt: 300 },
    ]);
    assert.deepEqual(second.getProviderCredential("anthropic"), {
      provider: "anthropic",
      ...storedSecret(2),
      updatedAt: 200,
    });
    assert.equal(second.getProviderCredential("ghost"), undefined);
    assert.equal(second.deleteProviderCredential("anthropic"), true);
    assert.equal(second.deleteProviderCredential("anthropic"), false, "無い行の削除は false");
    second.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v4 相当のスキーマ (model_settings が無い状態)。v4 の実ファイルと同じ形 */
const V4_TABLES = `
${V3_TABLES}
CREATE TABLE provider_credentials (
  provider TEXT PRIMARY KEY,
  apiKey TEXT NOT NULL
);
`;

test("migrates a v4 db additively and keeps model settings across reopen", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V4_TABLES);
    raw.exec("PRAGMA user_version = 4");
    insertOldAgent(raw);
    raw.prepare("INSERT INTO provider_credentials (provider, apiKey) VALUES (?, ?)").run("anthropic", "sk-ant-1");
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 加算移行なので既存テーブルは消えない。新しいテーブルは空 (行が無い = 未設定) で始まる
    assert.deepEqual(first.listAgents(), [agent("a1")]);
    assert.deepEqual(first.listProviderCredentials(), [], "平文の行は移行で破棄する");
    assert.equal(first.readModelSettings(), undefined);
    first.saveModelSettings({
      allowedModels: [
        { provider: "anthropic", id: "claude-sonnet-4-5" },
        { provider: "openai", id: "gpt-5.6-luna" },
      ],
      defaultModel: "anthropic/claude-sonnet-4-5",
      defaultThinkingLevel: "high",
    });
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readModelSettings(), {
      allowedModels: [
        { provider: "anthropic", id: "claude-sonnet-4-5" },
        { provider: "openai", id: "gpt-5.6-luna" },
      ],
      defaultModel: "anthropic/claude-sonnet-4-5",
      defaultThinkingLevel: "high",
    });
    // 1 行を上書きする (行を増やさない)
    second.saveModelSettings({
      allowedModels: null,
      defaultModel: "anthropic/claude-haiku-4-5",
      defaultThinkingLevel: null,
    });
    assert.deepEqual(second.readModelSettings(), {
      allowedModels: null,
      defaultModel: "anthropic/claude-haiku-4-5",
      defaultThinkingLevel: null,
    });
    assert.equal(second.resetModelSettings(), true);
    assert.equal(second.readModelSettings(), undefined);
    assert.equal(second.resetModelSettings(), false, "行が無い状態の削除は false");
    second.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v50 の custom_providers は推論の指定の列を足すだけで、定義とキーを保ち指定なしで読む", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveCustomProvider(customRow("local-llm", 1));
    first.close();

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("ALTER TABLE custom_providers DROP COLUMN reasoningMode");
    raw.exec("ALTER TABLE custom_providers DROP COLUMN reasoningLevels");
    raw.exec("PRAGMA user_version = 50");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.deepEqual(migrated.getCustomProvider("local-llm"), customRow("local-llm", 1));
    const staged = { ...customRow("local-llm", 1), reasoningMode: "levels", reasoningLevels: "low,high" };
    migrated.saveCustomProvider(staged);
    assert.deepEqual(migrated.getCustomProvider("local-llm"), staged);
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v49 の model_settings は既定 Effort の列を足すだけで、選択と暗号化済みキーを保つ", () => {
  const dir = tempStoreDir();
  try {
    // v50 で作った DB を、列を消して v49 の形へ戻す
    const first = AppDb.open({ storeDir: dir });
    first.saveModelSettings({
      allowedModels: [{ provider: "anthropic", id: "claude-sonnet-4-5" }],
      defaultModel: "anthropic/claude-sonnet-4-5",
      defaultThinkingLevel: null,
    });
    first.saveProviderCredential("anthropic", storedSecret(1), 100);
    first.close();

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("ALTER TABLE model_settings DROP COLUMN defaultThinkingLevel");
    raw.exec("PRAGMA user_version = 49");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.deepEqual(migrated.readModelSettings(), {
      allowedModels: [{ provider: "anthropic", id: "claude-sonnet-4-5" }],
      defaultModel: "anthropic/claude-sonnet-4-5",
      defaultThinkingLevel: null,
    });
    assert.deepEqual(migrated.listProviderCredentials(), [
      { provider: "anthropic", ...storedSecret(1), updatedAt: 100 },
    ]);
    assert.equal(
      Number(new DatabaseSync(join(dir, APP_DB_FILENAME)).prepare("PRAGMA user_version").get()?.user_version),
      APP_DB_SCHEMA_VERSION,
    );
    // 移行後に既定 Effort を保存できる
    migrated.saveModelSettings({
      allowedModels: [{ provider: "anthropic", id: "claude-sonnet-4-5" }],
      defaultModel: "anthropic/claude-sonnet-4-5",
      defaultThinkingLevel: "high",
    });
    assert.equal(migrated.readModelSettings()?.defaultThinkingLevel, "high");
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("model settings normalize empty lists and reject a broken JSON value", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    // 空配列は制限なし (NULL) と同じ状態へ正規化する
    db.saveModelSettings({ allowedModels: [], defaultModel: null, defaultThinkingLevel: null });
    assert.equal(db.readModelSettings(), undefined, "すべて未設定の保存は行ごと消す");
    db.saveModelSettings({
      allowedModels: [],
      defaultModel: "anthropic/claude-sonnet-4-5",
      defaultThinkingLevel: null,
    });
    assert.deepEqual(db.readModelSettings(), {
      allowedModels: null,
      defaultModel: "anthropic/claude-sonnet-4-5",
      defaultThinkingLevel: null,
    });
    // 既定 Effort だけの保存も行として残す (既定モデルを選ばなくても、明示モデルの会話へ効く)
    db.saveModelSettings({ allowedModels: null, defaultModel: null, defaultThinkingLevel: "low" });
    assert.deepEqual(db.readModelSettings(), {
      allowedModels: null,
      defaultModel: null,
      defaultThinkingLevel: "low",
    });
    db.saveModelSettings({ allowedModels: null, defaultModel: null, defaultThinkingLevel: null });
    assert.equal(db.readModelSettings(), undefined, "Effort だけの行も未設定へ戻せる");
    // 以降の壊れた保存値の検査のために、既定モデルの行を残す
    db.saveModelSettings({
      allowedModels: [],
      defaultModel: "anthropic/claude-sonnet-4-5",
      defaultThinkingLevel: null,
    });
    db.close();

    // 壊れた JSON は黙って既定へ落とさず、他の列と同じく 503 にする
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.prepare("UPDATE model_settings SET allowedModels = ?").run("not json");
    raw.close();
    const broken = AppDb.open({ storeDir: dir });
    assert.throws(() => broken.readModelSettings(), isServiceUnavailable);
    // 壊れた保存値は別テーブルの読取成功や probe() の成功で消えない (health が失敗を示し続ける)
    assert.deepEqual(broken.listProviderCredentials(), [], "別テーブルの読取は成功する");
    assert.equal(broken.probe(), true);
    const status = broken.status();
    assert.equal(status.ok, false, "制限なしで起動したことを health から見せる");
    assert.match(status.error ?? "", /model_settings\.allowedModels/);
    // 配列でない JSON も同じ扱い
    const rawAgain = new DatabaseSync(join(dir, APP_DB_FILENAME));
    rawAgain.prepare("UPDATE model_settings SET allowedModels = ?").run('{"a":1}');
    rawAgain.close();
    assert.throws(() => broken.readModelSettings(), isServiceUnavailable);
    assert.equal(broken.status().ok, false, "同じテーブルの失敗を重ねても残る");
    // 行を直したあとの読取成功でだけ解除される
    const rawFixed = new DatabaseSync(join(dir, APP_DB_FILENAME));
    rawFixed
      .prepare("UPDATE model_settings SET allowedModels = ?")
      .run(JSON.stringify([{ provider: "anthropic", id: "claude-sonnet-4-5" }]));
    rawFixed.close();
    assert.deepEqual(broken.readModelSettings(), {
      allowedModels: [{ provider: "anthropic", id: "claude-sonnet-4-5" }],
      defaultModel: "anthropic/claude-sonnet-4-5",
      defaultThinkingLevel: null,
    });
    assert.deepEqual(broken.status(), { path: join(dir, APP_DB_FILENAME), ok: true });
    broken.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v5 相当のスキーマ (provider_memos が無い状態)。v5 の実ファイルと同じ形 */
const V5_TABLES = `
${V4_TABLES}
CREATE TABLE model_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  allowedModels TEXT,
  defaultModel TEXT
);
`;

test("migrates a v5 db additively and keeps provider memos across reopen", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V5_TABLES);
    raw.exec("PRAGMA user_version = 5");
    insertOldAgent(raw);
    raw.prepare("INSERT INTO provider_credentials (provider, apiKey) VALUES (?, ?)").run("anthropic", "sk-ant-1");
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 平文のキーは移行で破棄する。メモのテーブルは空 (行が無い = 未設定) で始まる
    assert.deepEqual(first.listProviderCredentials(), []);
    assert.deepEqual(first.listProviderMemos(), []);
    assert.equal(first.getProviderMemo("anthropic"), undefined);
    first.saveProviderMemo("anthropic", "個人アカウントの本番キー");
    // 同じ provider への保存は上書き (行を増やさない)
    first.saveProviderMemo("anthropic", "会社アカウント");
    first.saveProviderMemo("openai", "無料枠");
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.listProviderCredentials(), [], "平文の行は移行で破棄する");
    assert.deepEqual(second.listProviderMemos(), [
      { provider: "anthropic", memo: "会社アカウント" },
      { provider: "openai", memo: "無料枠" },
    ]);
    assert.deepEqual(second.getProviderMemo("anthropic"), { provider: "anthropic", memo: "会社アカウント" });
    assert.equal(second.getProviderMemo("ghost"), undefined);
    // キー行とメモは独立する (移行でキーが消えてもメモは残り、キー削除の 1 操作でメモも消したりしない)
    assert.equal(second.deleteProviderCredential("anthropic"), false, "移行で消えた行の削除は false");
    assert.deepEqual(second.getProviderMemo("anthropic"), { provider: "anthropic", memo: "会社アカウント" });
    assert.equal(second.deleteProviderMemo("anthropic"), true);
    assert.equal(second.deleteProviderMemo("anthropic"), false, "無い行の削除は false");
    second.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v6 相当のスキーマ (provider_credentials.updatedAt が無い状態)。v6 の実ファイルと同じ形 */
const V6_TABLES = `
${V5_TABLES}
CREATE TABLE provider_memos (
  provider TEXT PRIMARY KEY,
  memo     TEXT NOT NULL
);
`;

test("migrates a v6 db, discards the plaintext provider key and keeps the key-only table", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V6_TABLES);
    raw.exec("PRAGMA user_version = 6");
    insertOldAgent(raw);
    raw.prepare("INSERT INTO provider_credentials (provider, apiKey) VALUES (?, ?)").run("anthropic", "sk-ant-1");
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 平文キーは移行で破棄する (再入力で復旧する)。agents は残る
    assert.deepEqual(first.listAgents(), [agent("a1")]);
    assert.deepEqual(first.listProviderCredentials(), [], "平文の行は残さない");
    first.saveProviderCredential("anthropic", storedSecret(2), 1234);
    assert.deepEqual(first.getProviderCredential("anthropic"), {
      provider: "anthropic",
      ...storedSecret(2),
      updatedAt: 1234,
    });
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.listProviderCredentials(), [
      { provider: "anthropic", ...storedSecret(2), updatedAt: 1234 },
    ]);
    second.close();

    // user_version を戻して再 open しても、暗号化済みの行は消さない (判定は平文列の有無)
    const rawAgain = new DatabaseSync(join(dir, APP_DB_FILENAME));
    rawAgain.exec("PRAGMA user_version = 6");
    rawAgain.close();

    const third = AppDb.open({ storeDir: dir });
    assert.deepEqual(third.listProviderCredentials(), [{ provider: "anthropic", ...storedSecret(2), updatedAt: 1234 }]);
    third.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(provider_credentials)").all() as { name: string }[];
    assert.equal(columns.filter((column) => column.name === "updatedAt").length, 1, "列は重複しない");
    assert.equal(
      columns.some((column) => column.name === "apiKey"),
      false,
      "平文の列を残さない",
    );
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v7 相当のスキーマ (content_settings が無い状態)。v7 の実ファイルと同じ形 */
const V7_TABLES = `
${V6_TABLES}
ALTER TABLE provider_credentials ADD COLUMN updatedAt INTEGER;
`;

test("migrates a v7 db, discards the plaintext content key and keeps the selection", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V7_TABLES);
    raw.exec("PRAGMA user_version = 7");
    insertOldAgent(raw);
    raw
      .prepare("INSERT INTO provider_credentials (provider, apiKey, updatedAt) VALUES (?, ?, ?)")
      .run("anthropic", "sk-ant-1", 10);
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 平文キーは移行で破棄する。agents は残り、content_settings は行が無い = 未設定で始まる
    assert.deepEqual(first.listAgents(), [agent("a1")]);
    assert.deepEqual(first.listProviderCredentials(), [], "平文の行は残さない");
    assert.equal(first.readContentSettings(), undefined);
    first.saveContentSettings({
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ciphertext: storedSecret(1).ciphertext,
      nonce: storedSecret(1).nonce,
      keyVersion: 1,
    });
    // id = 1 の upsert なので上書きしても行は増えない
    first.saveContentSettings({
      provider: "openrouter",
      imageModel: "black-forest-labs/flux.2-max",
      speechModel: "google/gemini-3.8-flash-tts",
      speechVoice: "Kore",
      imageParams: null,
      enabled: true,
      ciphertext: storedSecret(2).ciphertext,
      nonce: storedSecret(2).nonce,
      keyVersion: 2,
    });
    assert.deepEqual(first.readContentSettings(), {
      provider: "openrouter",
      imageModel: "black-forest-labs/flux.2-max",
      speechModel: "google/gemini-3.8-flash-tts",
      speechVoice: "Kore",
      imageParams: null,
      enabled: true,
      ciphertext: storedSecret(2).ciphertext,
      nonce: storedSecret(2).nonce,
      keyVersion: 2,
    });
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readContentSettings(), {
      provider: "openrouter",
      imageModel: "black-forest-labs/flux.2-max",
      speechModel: "google/gemini-3.8-flash-tts",
      speechVoice: "Kore",
      imageParams: null,
      enabled: true,
      ciphertext: storedSecret(2).ciphertext,
      nonce: storedSecret(2).nonce,
      keyVersion: 2,
    });
    assert.equal(second.deleteContentSettings(), true);
    assert.equal(second.readContentSettings(), undefined);
    assert.equal(second.deleteContentSettings(), false, "無い行の削除は false");
    second.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(content_settings)").all() as { name: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      [
        "id",
        "provider",
        "imageModel",
        "speechModel",
        "speechVoice",
        "enabled",
        "ciphertext",
        "nonce",
        "keyVersion",
        "imageParams",
      ],
    );
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v8 相当のスキーマ (image_catalog が無い状態)。v8 の実ファイルと同じ形 (v14 -> v15 で改名する前の image_settings) */
const V8_TABLES = `
${V7_TABLES}
CREATE TABLE IF NOT EXISTS image_settings (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  provider TEXT NOT NULL,
  model    TEXT NOT NULL,
  apiKey   TEXT NOT NULL
);
`;

test("migrates a v8 db additively and keeps the image catalog cache across reopen", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V8_TABLES);
    raw.exec("PRAGMA user_version = 8");
    raw
      .prepare("INSERT INTO image_settings (id, provider, model, apiKey) VALUES (1, ?, ?, ?)")
      .run("openrouter", "openai/gpt-image-2", "sk-image-1");
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 既存の設定は改名して残り、カタログは行が無い = 未取得で始まる
    assert.deepEqual(
      first.readContentSettings(),
      {
        provider: "openrouter",
        imageModel: "openai/gpt-image-2",
        speechModel: null,
        speechVoice: null,
        imageParams: null,
        enabled: true,
        ciphertext: null,
        nonce: null,
        keyVersion: null,
      },
      "平文のキーは移行で破棄し、選択だけを残す",
    );
    assert.equal(first.readImageCatalog(), undefined);
    first.saveImageCatalog({ fetchedAt: 1000, models: [{ id: "openai/gpt-image-2", name: "GPT Image 2" }] });
    // id = 1 の upsert なので、保存し直すと行は増えずに置き換わる
    first.saveImageCatalog({
      fetchedAt: 2000,
      models: [{ id: "recraft/recraft-v4.1-flash", name: "Recraft V4.1 Flash" }],
    });
    assert.deepEqual(first.readImageCatalog(), {
      fetchedAt: 2000,
      models: [{ id: "recraft/recraft-v4.1-flash", name: "Recraft V4.1 Flash" }],
    });
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readImageCatalog(), {
      fetchedAt: 2000,
      models: [{ id: "recraft/recraft-v4.1-flash", name: "Recraft V4.1 Flash" }],
    });
    second.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(image_catalog)").all() as { name: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      ["id", "fetchedAt", "models"],
    );
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the content cost settings and price snapshot survive reopen and unreadable rows are treated as unset", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    // 行が無い = 未設定。OFF の投影は呼び出し側が作る
    assert.equal(first.readContentCostSettings(), undefined);
    assert.equal(first.readContentCostCatalog(), undefined);

    first.saveContentCostSettings({ enabled: true, url: "https://cost-master.example.com/api/models" });
    first.saveContentCostCatalog({
      fetchedAt: 1000,
      sourceUrl: "https://cost-master.example.com/api/models",
      version: 3,
      models: [
        {
          modelId: "acme/image-a",
          unit: "image",
          side: "output",
          variant: "",
          costUsd: 0.04,
          currency: "USD",
          enabled: false,
          note: "高価",
        },
        {
          modelId: "acme/tts-a",
          unit: "character",
          side: "input",
          variant: "",
          costUsd: 0.000015,
          currency: "USD",
          enabled: true,
          note: null,
        },
      ],
    });
    assert.deepEqual(first.readContentCostSettings(), {
      enabled: true,
      url: "https://cost-master.example.com/api/models",
    });
    assert.deepEqual(first.readContentCostCatalog(), {
      fetchedAt: 1000,
      sourceUrl: "https://cost-master.example.com/api/models",
      version: 3,
      models: [
        {
          modelId: "acme/image-a",
          unit: "image",
          side: "output",
          variant: "",
          costUsd: 0.04,
          currency: "USD",
          enabled: false,
          note: "高価",
        },
        {
          modelId: "acme/tts-a",
          unit: "character",
          side: "input",
          variant: "",
          costUsd: 0.000015,
          currency: "USD",
          enabled: true,
          note: null,
        },
      ],
    });
    first.close();

    // 派生データなので、壊れた行は未取得として読み、設定の読取を失敗させない
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.prepare("UPDATE content_cost_catalog SET models = ? WHERE id = 1").run('{"not":"array"}');
    raw.close();
    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readContentCostSettings(), {
      enabled: true,
      url: "https://cost-master.example.com/api/models",
    });
    assert.equal(second.readContentCostCatalog(), undefined);

    second.deleteContentCostSettings();
    second.deleteContentCostCatalog();
    assert.equal(second.readContentCostSettings(), undefined);
    assert.equal(second.readContentCostCatalog(), undefined);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a cost snapshot from before the side column reads as output", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    db.saveContentCostCatalog({
      fetchedAt: 1,
      sourceUrl: "https://cost-master.example.com/api/models",
      version: 1,
      models: [],
    });
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.prepare("UPDATE content_cost_catalog SET models = ? WHERE id = 1").run(
      JSON.stringify([
        {
          modelId: "acme/image-a",
          unit: "image",
          variant: "",
          costUsd: 0.04,
          currency: "USD",
          enabled: true,
          note: null,
        },
      ]),
    );
    raw.close();
    db.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.equal(reopened.readContentCostCatalog()?.models[0]?.side, "output");
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the v47 -> v48 migration creates the content cost tables", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.close();

    // v47 の DB と同じ状態（新テーブルが無く、版だけ 1 つ前）を再現する
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE content_cost_settings");
    raw.exec("DROP TABLE content_cost_catalog");
    raw.exec("PRAGMA user_version = 47");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    // 移行でテーブルが無いまま版だけ上がると、保存 API が再起動後も 503 のままになる
    migrated.saveContentCostSettings({ enabled: true, url: "https://cost-master.example.com/api/models" });
    assert.deepEqual(migrated.readContentCostSettings(), {
      enabled: true,
      url: "https://cost-master.example.com/api/models",
    });
    migrated.saveContentCostCatalog({
      fetchedAt: 1000,
      sourceUrl: "https://cost-master.example.com/api/models",
      version: 3,
      models: [],
    });
    assert.deepEqual(migrated.readContentCostCatalog(), {
      fetchedAt: 1000,
      sourceUrl: "https://cost-master.example.com/api/models",
      version: 3,
      models: [],
    });
    migrated.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    const tables = check
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('content_cost_settings', 'content_cost_catalog')",
      )
      .all() as { name: string }[];
    assert.deepEqual(tables.map((table) => table.name).sort(), ["content_cost_catalog", "content_cost_settings"]);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the image catalog cache keeps the output format declaration across reopen", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    db.saveImageCatalog({
      fetchedAt: 1000,
      models: [
        { id: "recraft/recraft-v4.1-vector", name: "Recraft V4.1 Vector", outputFormats: ["svg"] },
        { id: "openai/gpt-image-2", name: "GPT Image 2" },
      ],
    });
    assert.deepEqual(db.readImageCatalog(), {
      fetchedAt: 1000,
      models: [
        { id: "recraft/recraft-v4.1-vector", name: "Recraft V4.1 Vector", outputFormats: ["svg"] },
        { id: "openai/gpt-image-2", name: "GPT Image 2" },
      ],
    });
    db.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readImageCatalog(), {
      fetchedAt: 1000,
      models: [
        { id: "recraft/recraft-v4.1-vector", name: "Recraft V4.1 Vector", outputFormats: ["svg"] },
        { id: "openai/gpt-image-2", name: "GPT Image 2" },
      ],
    });
    second.close();

    // outputFormats は任意フィールドなので migration は不要。形が違う宣言は「宣言なし」として読み、
    // id / 表示名が正しい行まで捨てない（この項目より前のキャッシュが宣言なしで読めるのと同じ扱い）
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw
      .prepare("UPDATE image_catalog SET models = ? WHERE id = 1")
      .run(JSON.stringify([{ id: "openai/gpt-image-2", name: "GPT Image 2", outputFormats: "svg" }]));
    raw.close();

    const third = AppDb.open({ storeDir: dir });
    assert.deepEqual(third.readImageCatalog(), {
      fetchedAt: 1000,
      models: [{ id: "openai/gpt-image-2", name: "GPT Image 2" }],
    });
    assert.equal(third.status().ok, true, "任意フィールドの形違いで行を捨てない");
    third.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the image catalog cache round-trips the image input declaration", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    const input = {
      modalities: ["text", "image"],
      references: { min: 1, max: 16 },
      endpoints: ["/api/v1/images/models/openai/gpt-image-2/endpoints"],
    };
    db.saveImageCatalog({
      fetchedAt: 1000,
      models: [
        { id: "openai/gpt-image-2", name: "GPT Image 2", input },
        { id: "text-only/model", name: "Text Only", outputFormats: ["png"] },
      ],
    });
    assert.deepEqual(db.readImageCatalog(), {
      fetchedAt: 1000,
      models: [
        { id: "openai/gpt-image-2", name: "GPT Image 2", input },
        { id: "text-only/model", name: "Text Only", outputFormats: ["png"] },
      ],
    });
    db.close();

    // 旧キャッシュ / 形違いの入力宣言は「不明」（鍵ごと落とす）として読み、行自体は残す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.prepare("UPDATE image_catalog SET models = ? WHERE id = 1").run(
      JSON.stringify([
        { id: "openai/gpt-image-2", name: "GPT Image 2" },
        { id: "broken/reference", name: "Broken", input: { references: { min: "1", max: 2 }, modalities: "image" } },
        { id: "partial/reference", name: "Partial", input: { modalities: ["image"], endpoints: [] } },
      ]),
    );
    raw.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readImageCatalog(), {
      fetchedAt: 1000,
      models: [
        { id: "openai/gpt-image-2", name: "GPT Image 2" },
        { id: "broken/reference", name: "Broken" },
        { id: "partial/reference", name: "Partial", input: { modalities: ["image"] } },
      ],
    });
    assert.equal(second.status().ok, true);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the image catalog cache round-trips the image parameter declarations", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    const parameters: ImageParameterDeclarations = {
      aspect_ratio: { type: "enum", values: ["1:1", "16:9"] },
      seed: { type: "range", min: 0, max: 2_147_483_647 },
      background: { type: "boolean" },
    };
    db.saveImageCatalog({
      fetchedAt: 1000,
      models: [
        { id: "openai/gpt-image-2", name: "GPT Image 2", parameters },
        { id: "text-only/model", name: "Text Only", outputFormats: ["png"] },
      ],
    });
    assert.deepEqual(db.readImageCatalog(), {
      fetchedAt: 1000,
      models: [
        { id: "openai/gpt-image-2", name: "GPT Image 2", parameters },
        { id: "text-only/model", name: "Text Only", outputFormats: ["png"] },
      ],
    });
    db.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readImageCatalog(), {
      fetchedAt: 1000,
      models: [
        { id: "openai/gpt-image-2", name: "GPT Image 2", parameters },
        { id: "text-only/model", name: "Text Only", outputFormats: ["png"] },
      ],
    });
    second.close();

    // 形が違う descriptor / 未知のキーは「宣言なし」として読み、行自体は残す（列は増やさない）
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.prepare("UPDATE image_catalog SET models = ? WHERE id = 1").run(
      JSON.stringify([
        { id: "openai/gpt-image-2", name: "GPT Image 2", parameters },
        {
          id: "broken/descriptor",
          name: "Broken",
          parameters: {
            aspect_ratio: { type: "enum", values: "1:1" },
            resolution: { type: "range", min: "1", max: 2 },
            output_format: { type: "enum", values: ["svg"] },
            unknown_parameter: { type: "boolean" },
          },
        },
        { id: "partial/descriptor", name: "Partial", parameters: { quality: { type: "boolean" } } },
      ]),
    );
    raw.close();

    const third = AppDb.open({ storeDir: dir });
    assert.deepEqual(third.readImageCatalog(), {
      fetchedAt: 1000,
      models: [
        { id: "openai/gpt-image-2", name: "GPT Image 2", parameters },
        { id: "broken/descriptor", name: "Broken" },
        { id: "partial/descriptor", name: "Partial", parameters: { quality: { type: "boolean" } } },
      ],
    });
    assert.equal(third.status().ok, true, "壊れた descriptor で health を落とさない");
    third.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a broken image catalog cache row reads as unset", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    // 形が違う行 / 空配列 / JSON でない行は「未取得」として読む。キャッシュを理由に health を落とすと、
    // 取り直して直せる設定画面自体が 503 で開かなくなる
    db.saveImageCatalog({ fetchedAt: 1, models: [{ id: "openai/gpt-image-2", name: "GPT Image 2" }] });
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    for (const models of ['[{"id":1}]', "[]", "not json"]) {
      raw.prepare("UPDATE image_catalog SET models = ? WHERE id = 1").run(models);
      assert.equal(db.readImageCatalog(), undefined);
    }
    raw.close();
    assert.equal(db.status().ok, true, "壊れたキャッシュ行を保存値の失敗として扱わない");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a content settings row with empty values reads as unset", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V7_TABLES);
    raw.exec("PRAGMA user_version = 7");
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    // 手編集で壊れた行を「設定済み」と読み違えない (メモと同じ規約)
    db.saveContentSettings({
      provider: "",
      imageModel: "",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ciphertext: null,
      nonce: null,
      keyVersion: null,
    });
    assert.equal(db.readContentSettings(), undefined);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new db creates provider_credentials as a key-only table", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    db.saveProviderCredential("anthropic", storedSecret(1), 42);
    assert.deepEqual(db.getProviderCredential("anthropic"), {
      provider: "anthropic",
      ...storedSecret(1),
      updatedAt: 42,
    });
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(provider_credentials)").all() as { name: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      ["provider", "ciphertext", "nonce", "keyVersion", "updatedAt"],
    );
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hand-edited empty memo row reads as unset", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    db.saveProviderMemo("anthropic", "memo");
    db.close();

    // 手編集された空文字の行を「メモあり」と読み違えない
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.prepare("UPDATE provider_memos SET memo = ''").run();
    raw.close();

    const broken = AppDb.open({ storeDir: dir });
    assert.equal(broken.getProviderMemo("anthropic"), undefined);
    assert.deepEqual(broken.listProviderMemos(), []);
    broken.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ciphertext reflected into a sqlite error never reaches the log, health or 503", () => {
  const dir = tempStoreDir();
  // SQLite の hex() は大文字。トリガーが実際に反射する「更新後の暗号文」を同じ表現で検査する
  const reflectedHex = (fill: number): string =>
    Buffer.from(storedSecret(fill).ciphertext).toString("hex").toUpperCase();
  const firstHex = reflectedHex(0xcd);
  const secondHex = reflectedHex(0xef);
  try {
    // マスカーは暗号文の hex を守れない。値なし境界 (#secretQuery) だけで外へ出さないことを確かめる
    const db = AppDb.open({ storeDir: dir });
    db.saveProviderCredential("anthropic", storedSecret(0xab), 1);
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(
      `CREATE TRIGGER leak BEFORE UPDATE ON provider_credentials
       BEGIN SELECT RAISE(ABORT, 'boom ' || hex(NEW.ciphertext)); END`,
    );
    raw.close();

    const logged: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    try {
      assert.throws(() => db.saveProviderCredential("anthropic", storedSecret(0xcd), 2), isServiceUnavailable);
    } finally {
      console.error = originalError;
    }
    const status = db.status();
    assert.equal(status.ok, false);
    assert.ok(status.error && !status.error.includes(firstHex), `status.error を暗号文で汚さない: ${status.error}`);
    assert.ok(!logged.join("\n").includes(firstHex), "ログにも生の暗号文を出さない");
    assert.throws(
      () => db.saveProviderCredential("anthropic", storedSecret(0xef), 3),
      (error: unknown) => !String((error as Error).message).includes(secondHex),
      "503 の本文にも暗号文を出さない",
    );
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("provider memo failures keep the memo value out of the log, health and 503 message", () => {
  const dir = tempStoreDir();
  const memo = "review-memo-sensitive-text";
  try {
    const db = AppDb.open({ storeDir: dir });
    // 実 DB のトリガーで例外文言へメモ値を写す経路を作る (マスカー未登録のまま境界を通す)
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.prepare("INSERT INTO provider_memos (provider, memo) VALUES (?, ?)").run("openai", memo);
    raw.exec(
      `CREATE TRIGGER memo_insert_failure BEFORE INSERT ON provider_memos
       BEGIN SELECT RAISE(ABORT, 'boom ' || NEW.memo); END`,
    );
    raw.exec(
      `CREATE TRIGGER memo_delete_failure BEFORE DELETE ON provider_memos
       BEGIN SELECT RAISE(ABORT, 'boom ' || OLD.memo); END`,
    );
    raw.close();

    const logged: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    try {
      for (const run of [() => db.saveProviderMemo("anthropic", memo), () => db.deleteProviderMemo("openai")]) {
        assert.throws(
          run,
          (error: unknown) =>
            isServiceUnavailable(error) &&
            !String((error as Error).message).includes(memo) &&
            String((error as Error).message).includes("provider memo query failed"),
          "503 へ値を含まない固定文言だけを載せる",
        );
      }
    } finally {
      console.error = originalError;
    }
    const status = db.status();
    assert.equal(status.ok, false);
    assert.equal(status.error, "provider memo query failed", "health へ載る保持エラーも固定文言にする");
    assert.ok(!logged.join("\n").includes(memo), `ログにもメモを出さない: ${logged.join("\n")}`);
    assert.ok(logged.join("\n").includes("provider memo query failed"), "固定文言は残す");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("open() failure messages pass through sanitizeError", () => {
  const dir = tempStoreDir();
  try {
    // ディレクトリの位置に通常ファイルを置き、DB を開けない失敗を作る
    mkdirSync(join(dir, "store"));
    const fileAsDir = join(dir, "store", "u7agent.db");
    writeFileSync(fileAsDir, "x");
    const logged: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    let db: AppDb;
    try {
      db = AppDb.open({ storeDir: fileAsDir, sanitizeError: (text) => `masked: ${text}` });
    } finally {
      console.error = originalError;
    }
    assert.equal(db.status().ok, false);
    assert.ok(db.status().error?.startsWith("masked: "), `sanitizeError を通す: ${db.status().error}`);
    assert.ok(logged.length > 0 && logged[0]?.includes("masked: "), "起動時のログもマスクする");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v10 相当のスキーマ (secrets が無い状態)。v10 の実ファイルと同じ形 */
const V10_TABLES = `
${V8_TABLES}
CREATE TABLE IF NOT EXISTS image_catalog (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  fetchedAt INTEGER NOT NULL,
  models    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS serve_commands (
  cwd       TEXT PRIMARY KEY,
  command   TEXT NOT NULL,
  updatedAt INTEGER NOT NULL
);
`;

/** v11 相当のスキーマ (web_search_settings が無い状態)。v11 の実ファイルと同じ形 */
const V11_TABLES = `
${V10_TABLES}
CREATE TABLE IF NOT EXISTS secrets (
  secretId    TEXT PRIMARY KEY,
  cwd         TEXT NOT NULL,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  plaintext   TEXT,
  ciphertext  BLOB,
  nonce       BLOB,
  keyVersion  INTEGER,
  sortOrder   INTEGER NOT NULL,
  createdAt   INTEGER NOT NULL,
  updatedAt   INTEGER NOT NULL,
  UNIQUE (cwd, name)
);
`;

/** v12 相当のスキーマ (web_search_settings に provider が無く、キーのテーブルも無い状態)。v12 の実ファイルと同じ形 */
const V12_TABLES = `
${V11_TABLES}
CREATE TABLE IF NOT EXISTS web_search_settings (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL
);
`;

const secretRow = (overrides: Partial<SecretRow> = {}): SecretRow => ({
  secretId: "s1",
  cwd: "projects/alpha",
  name: "API_KEY",
  kind: "secret",
  plaintext: null,
  ciphertext: new Uint8Array([1, 2, 3]),
  nonce: new Uint8Array([4, 5, 6]),
  keyVersion: 1,
  sortOrder: 1,
  createdAt: 10,
  updatedAt: 10,
  ...overrides,
});

test("migrates a v10 db additively and keeps the secrets table across reopen", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V10_TABLES);
    raw.exec("PRAGMA user_version = 10");
    insertOldAgent(raw);
    raw.prepare("INSERT INTO serve_commands (cwd, command, updatedAt) VALUES (?, ?, ?)").run("proj-a", "pnpm dev", 1);
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 加算移行なので既存の行は残り、secrets は行が無い = 未設定で始まる
    assert.deepEqual(first.listAgents(), [agent("a1")]);
    assert.deepEqual(first.getServeCommand("proj-a"), { cwd: "proj-a", command: "pnpm dev", updatedAt: 1 });
    assert.deepEqual(first.listSecrets("proj-a"), []);
    first.insertSecret(secretRow({ cwd: "proj-a" }));
    first.close();

    const second = AppDb.open({ storeDir: dir });
    const [row] = second.listSecrets("proj-a");
    assert.equal(row?.name, "API_KEY");
    assert.deepEqual([...(row?.ciphertext ?? [])], [1, 2, 3]);
    assert.deepEqual([...(row?.nonce ?? [])], [4, 5, 6]);
    assert.equal(row?.keyVersion, 1);
    assert.equal(second.findSecretByName("proj-a", "API_KEY")?.secretId, "s1");
    assert.equal(second.findSecretByName("proj-a", "MISSING"), undefined);
    assert.equal(second.findSecretByName("proj-b", "API_KEY"), undefined, "cwd が違えば同名でも引かない");
    second.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recreating the schema (a newer code's db) keeps the secrets table and its rows", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent(agent("a1"));
    first.insertSecret(secretRow());
    first.insertSecret(secretRow({ secretId: "s2", name: "NODE_ENV", kind: "variable", plaintext: "production" }));
    first.close();

    // 古いビルド (このテーブルを知らない) が開いて作り直す経路を再現する
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION + 1}`);
    raw.close();

    const second = AppDb.open({ storeDir: dir });
    // 既知のテーブルは作り直される (エージェントは消える) が、秘密は消えない
    assert.deepEqual(second.listAgents(), []);
    assert.deepEqual(
      second.listSecrets("projects/alpha").map((row) => [row.secretId, row.name, row.kind]),
      [
        ["s1", "API_KEY", "secret"],
        ["s2", "NODE_ENV", "variable"],
      ],
    );
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("secrets の並びは sortOrder + name で、削除しても詰めない", () => {
  const db = AppDb.open({ storeDir: null });
  assert.equal(db.nextSecretSortOrder("projects/alpha"), 1);
  db.insertSecret(secretRow({ secretId: "s1", name: "B", sortOrder: 1 }));
  db.insertSecret(secretRow({ secretId: "s2", name: "A", sortOrder: 2 }));
  assert.equal(db.nextSecretSortOrder("projects/alpha"), 3);
  assert.deepEqual(
    db.listSecrets("projects/alpha").map((row) => row.name),
    ["B", "A"],
    "sortOrder の昇順で、名前順は同じ sortOrder のときだけ効く",
  );
  assert.equal(db.deleteSecret("s1"), true);
  assert.equal(db.deleteSecret("s1"), false);
  assert.deepEqual(
    db.listSecrets("projects/alpha").map((row) => row.name),
    ["A"],
  );
  // 名前の上書きはできず、値の列だけが入れ替わる (種別ごとに使う列は排他)
  db.updateSecretValue("s2", {
    plaintext: null,
    ciphertext: new Uint8Array([9]),
    nonce: new Uint8Array([8]),
    keyVersion: 3,
    updatedAt: 99,
  });
  const [row] = db.listSecrets("projects/alpha");
  assert.equal(row.name, "A");
  assert.equal(row.updatedAt, 99);
  assert.equal(row.keyVersion, 3);
  assert.equal(row.plaintext, null);
  db.close();
});

test("secrets の並べ替えは cwd 内だけを 1..n に振り直し、別 cwd の id は動かさない", () => {
  const db = AppDb.open({ storeDir: null });
  db.insertSecret(secretRow({ secretId: "s1", name: "A", sortOrder: 1 }));
  db.insertSecret(secretRow({ secretId: "s2", name: "B", sortOrder: 2 }));
  db.insertSecret(secretRow({ secretId: "s3", cwd: "projects/beta", name: "C", sortOrder: 1 }));
  // 別 cwd の id を混ぜても、この cwd の行だけが書き換わる
  db.reorderSecrets("projects/alpha", ["s2", "s3", "s1"]);
  assert.deepEqual(
    db.listSecrets("projects/alpha").map((row) => row.name),
    ["B", "A"],
  );
  assert.deepEqual(
    db.listSecrets("projects/beta").map((row) => row.name),
    ["C"],
  );
  db.close();
});

test("moveCwd は secrets と serve_commands を 1 トランザクションで付け替える", () => {
  const db = AppDb.open({ storeDir: null });
  db.insertSecret(secretRow({ cwd: "sessions/a", name: "A" }));
  db.insertSecret(secretRow({ secretId: "s2", cwd: "sessions/a", name: "B", sortOrder: 2 }));
  db.saveServeCommand({ cwd: "sessions/a", command: "pnpm dev", updatedAt: 1 });

  db.moveCwd("sessions/a", "spaces/x/sessions/a");
  assert.deepEqual(db.listSecrets("sessions/a"), []);
  assert.deepEqual(
    db.listSecrets("spaces/x/sessions/a").map((row) => row.name),
    ["A", "B"],
  );
  assert.equal(db.getServeCommand("sessions/a"), undefined);
  assert.equal(db.getServeCommand("spaces/x/sessions/a")?.command, "pnpm dev");

  // 移動先に同名の行があると 2 本目の UPDATE が UNIQUE で失敗し、1 本目も巻き戻る
  db.insertSecret(secretRow({ secretId: "s3", cwd: "spaces/y/sessions/a", name: "A" }));
  assert.throws(() => db.moveCwd("spaces/x/sessions/a", "spaces/y/sessions/a"));
  assert.equal(db.getServeCommand("spaces/x/sessions/a")?.command, "pnpm dev");
  assert.equal(db.getServeCommand("spaces/y/sessions/a"), undefined);
  assert.deepEqual(
    db.listSecrets("spaces/x/sessions/a").map((row) => row.name),
    ["A", "B"],
  );
  db.close();
});

test("deleteSpace removes the space row and the cwd-key rows under its root only", () => {
  const db = AppDb.open({ storeDir: null });
  const space = "space-0123456789abcdef";
  const other = "space-fedcba9876543210";
  const dir = `.u7agent/spaces/${space}`;
  // 対象スペースの根の配下 (作業フォルダと、`%` / `_` / 非 ASCII を含む cwd) だけを消す
  db.insertSecret(secretRow({ cwd: `${dir}/sessions/aaaa000001`, name: "A" }));
  db.saveServeCommand({ cwd: `${dir}/sessions/aaaa000001`, command: "pnpm dev", updatedAt: 1 });
  db.insertSecret(secretRow({ secretId: "s2", cwd: `${dir}/sessions/aaaa000002/100%_の絵`, name: "B" }));
  // 同じ接頭辞の別 id / 根そのもの / 既定スペース / 他会話スペースの cwd は残す (前方一致は `/` まで)
  db.insertSecret(secretRow({ secretId: "s3", cwd: `.u7agent/spaces/${other}/sessions/aaaa000001`, name: "C" }));
  db.insertSecret(secretRow({ secretId: "s4", cwd: dir, name: "D" }));
  db.insertSecret(secretRow({ secretId: "s5", cwd: ".u7agent/sessions/aaaa000001", name: "E" }));
  db.insertSecret(secretRow({ secretId: "s6", cwd: ".u7agent/spaces/space-0123456789abcde1/sessions/a", name: "F" }));
  db.saveServeCommand({ cwd: `.u7agent/spaces/${other}/sessions/aaaa000001`, command: "pnpm start", updatedAt: 2 });
  db.insertSpace({ id: space, name: "消す", createdAt: 1 });
  db.insertSpace({ id: other, name: "残す", createdAt: 2 });

  assert.equal(db.deleteSpace(space), true);
  assert.deepEqual(
    db.listSpaces().map((row) => row.id),
    [other],
  );
  assert.deepEqual(db.listSecrets(`${dir}/sessions/aaaa000001`), []);
  assert.deepEqual(db.listSecrets(`${dir}/sessions/aaaa000002/100%_の絵`), []);
  assert.equal(db.getServeCommand(`${dir}/sessions/aaaa000001`), undefined);
  for (const [cwd, name] of [
    [`.u7agent/spaces/${other}/sessions/aaaa000001`, "C"],
    [dir, "D"],
    [".u7agent/sessions/aaaa000001", "E"],
    [".u7agent/spaces/space-0123456789abcde1/sessions/a", "F"],
  ] as const) {
    assert.deepEqual(
      db.listSecrets(cwd).map((row) => row.name),
      [name],
    );
  }
  assert.equal(db.getServeCommand(`.u7agent/spaces/${other}/sessions/aaaa000001`)?.command, "pnpm start");
  // 同じ id の再実行は行が無い (route 側は claim の 404 で先に止まる)
  assert.equal(db.deleteSpace(space), false);
  db.close();
});

test("deleteSpace rolls back the cwd-key rows when the spaces row cannot be deleted", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    const space = "space-0123456789abcdef";
    db.insertSecret(secretRow({ cwd: `.u7agent/spaces/${space}/sessions/aaaa000001`, name: "A" }));
    db.saveServeCommand({ cwd: `.u7agent/spaces/${space}/sessions/aaaa000001`, command: "pnpm dev", updatedAt: 1 });
    db.insertSpace({ id: space, name: "消す", createdAt: 1 });
    db.close();

    // 最後の文 (spaces 行) だけを失敗させ、手前の削除が巻き戻ることを見る
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("CREATE TRIGGER block_space_delete BEFORE DELETE ON spaces BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    raw.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.throws(() => reopened.deleteSpace(space), isServiceUnavailable);
    assert.deepEqual(
      reopened.listSecrets(`.u7agent/spaces/${space}/sessions/aaaa000001`).map((row) => row.name),
      ["A"],
    );
    assert.equal(reopened.getServeCommand(`.u7agent/spaces/${space}/sessions/aaaa000001`)?.command, "pnpm dev");
    assert.deepEqual(
      reopened.listSpaces().map((row) => row.id),
      [space],
    );
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrates a v11 db additively and keeps the web search toggle across reopen", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V11_TABLES);
    raw.exec("PRAGMA user_version = 11");
    insertOldAgent(raw);
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 加算移行なので既存の行は残り、web_search_settings は行が無い = 既定（無効 / Exa）
    assert.deepEqual(first.listAgents(), [agent("a1")]);
    assert.equal(first.readWebSearchSettings(), undefined);
    first.saveWebSearchSettings({ enabled: false, provider: "tavily" });
    assert.deepEqual(first.readWebSearchSettings(), { enabled: false, provider: "tavily" });
    // id = 1 の upsert なので上書きしても行は増えない
    first.saveWebSearchSettings({ enabled: true, provider: "exa" });
    assert.deepEqual(first.readWebSearchSettings(), { enabled: true, provider: "exa" });
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readWebSearchSettings(), { enabled: true, provider: "exa" });
    second.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(web_search_settings)").all() as { name: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      ["id", "enabled", "provider"],
    );
    const count = check.prepare("SELECT COUNT(*) AS count FROM web_search_settings").get() as { count: number };
    assert.equal(Number(count.count), 1, "id = 1 の 1 行だけ");
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrates a v12 db additively and keeps the web search provider with ciphertext keys", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V12_TABLES);
    raw.exec("PRAGMA user_version = 12");
    insertOldAgent(raw);
    // v12 の行は id と enabled だけ。provider 列は加算移行の既定 (exa) で埋まる
    raw.prepare("INSERT INTO web_search_settings (id, enabled) VALUES (1, 0)").run();
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    assert.deepEqual(first.listAgents(), [agent("a1")]);
    assert.deepEqual(
      first.readWebSearchSettings(),
      { enabled: false, provider: "exa" },
      "既存行は既定 provider で読む",
    );
    assert.equal(first.readWebSearchProviderKey("tavily"), undefined);
    first.saveWebSearchProviderKey("tavily", storedSecret(1));
    first.saveWebSearchSettings({ enabled: false, provider: "tavily" });
    first.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readWebSearchSettings(), { enabled: false, provider: "tavily" });
    assert.deepEqual(second.readWebSearchProviderKey("tavily"), storedSecret(1));
    // provider 主キーの upsert なので上書きしても行は増えず、削除で未設定へ戻る
    second.saveWebSearchProviderKey("tavily", storedSecret(2));
    assert.deepEqual(second.readWebSearchProviderKey("tavily"), storedSecret(2));
    assert.equal(second.deleteWebSearchProviderKey("tavily"), true);
    assert.equal(second.deleteWebSearchProviderKey("tavily"), false);
    assert.equal(second.readWebSearchProviderKey("tavily"), undefined);
    second.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(web_search_settings)").all() as { name: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      ["id", "enabled", "provider"],
    );
    const keyColumns = check.prepare("PRAGMA table_info(web_search_provider_keys)").all() as { name: string }[];
    assert.deepEqual(
      keyColumns.map((column) => column.name),
      ["provider", "ciphertext", "nonce", "keyVersion"],
    );
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v14 相当のスキーマ (content_settings が無く、image_settings が model 列を持つ状態)。v14 の実ファイルと同じ形 */
const V14_TABLES = `
${V12_TABLES}
CREATE TABLE IF NOT EXISTS web_search_provider_keys (
  provider TEXT PRIMARY KEY,
  apiKey   TEXT NOT NULL
);
ALTER TABLE web_search_settings ADD COLUMN provider TEXT NOT NULL DEFAULT 'exa';
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, createdAt INTEGER NOT NULL
);
`;

/**
 * v14 の古いビルドの #recreate 相当。content_settings を知らないので DROP の対象に入らず、行は残る。
 * 新しい版へ戻す往復 (v15 -> v14 -> v15) の途中状態を再現する。
 */
const V14_RECREATE = `
DROP TABLE IF EXISTS agents;
DROP TABLE IF EXISTS skills;
DROP TABLE IF EXISTS projects;
DROP TABLE IF EXISTS notification_settings;
DROP TABLE IF EXISTS archive_settings;
DROP TABLE IF EXISTS provider_credentials;
DROP TABLE IF EXISTS model_settings;
DROP TABLE IF EXISTS provider_memos;
DROP TABLE IF EXISTS image_settings;
DROP TABLE IF EXISTS image_catalog;
DROP TABLE IF EXISTS serve_commands;
DROP TABLE IF EXISTS web_search_settings;
DROP TABLE IF EXISTS web_search_provider_keys;
${V14_TABLES}
`;

test("migrates a v14 db by renaming image_settings to content_settings", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V14_TABLES);
    raw.exec("PRAGMA user_version = 14");
    raw
      .prepare("INSERT INTO image_settings (id, provider, model, apiKey) VALUES (1, ?, ?, ?)")
      .run("openrouter", "openai/gpt-image-2", "sk-image-1");
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 改名しても選択は読める (列名は imageModel になる)。平文のキーは移行で破棄する
    assert.deepEqual(first.readContentSettings(), {
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ciphertext: null,
      nonce: null,
      keyVersion: null,
    });
    first.saveContentSettings({
      provider: "openrouter",
      imageModel: "black-forest-labs/flux.2-max",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ciphertext: storedSecret(3).ciphertext,
      nonce: storedSecret(3).nonce,
      keyVersion: 3,
    });
    first.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.readContentSettings(), {
      provider: "openrouter",
      imageModel: "black-forest-labs/flux.2-max",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ...storedSecret(3),
    });
    reopened.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    // v14 の `image_settings` は `content_settings` へ改名され、空の `image_settings` が v42 で作り直される。
    // 古い行が新しいテーブルへ紛れ込んでいないことを見る
    const imageRows = check.prepare("SELECT * FROM image_settings").all();
    assert.deepEqual(imageRows, [], "改名後の image_settings は空で始まる");
    assert.equal(
      (check.prepare("SELECT COUNT(*) AS count FROM content_settings").get() as { count: number }).count,
      1,
      "改名した行は content_settings に残る",
    );
    const columns = check.prepare("PRAGMA table_info(content_settings)").all() as { name: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      // 加算移行の列追加は末尾に付き、平文の apiKey は消える (読み書きは名前で行う)
      [
        "id",
        "provider",
        "imageModel",
        "speechModel",
        "speechVoice",
        "enabled",
        "imageParams",
        "ciphertext",
        "nonce",
        "keyVersion",
      ],
    );
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a db with both image_settings and content_settings reads the content_settings row", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V14_TABLES);
    // v14 -> v15 の改名を経た content_settings と、古いビルドが作り直した image_settings が並ぶ状態
    raw.exec(`
CREATE TABLE content_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  provider   TEXT NOT NULL,
  imageModel TEXT NOT NULL,
  apiKey     TEXT NOT NULL
);`);
    raw.exec("PRAGMA user_version = 14");
    raw
      .prepare("INSERT INTO content_settings (id, provider, imageModel, apiKey) VALUES (1, ?, ?, ?)")
      .run("openrouter", "openai/gpt-image-2", "sk-content-1");
    raw
      .prepare("INSERT INTO image_settings (id, provider, model, apiKey) VALUES (1, ?, ?, ?)")
      .run("openrouter", "ghost/stale", "sk-stale");
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    // 併存時は content_settings を正とし、image_settings の行は読まない。平文のキーは破棄する
    assert.deepEqual(db.readContentSettings(), {
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ciphertext: null,
      nonce: null,
      keyVersion: null,
    });
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a round trip through the v14 schema keeps content settings readable", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveContentSettings({
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ciphertext: storedSecret(4).ciphertext,
      nonce: storedSecret(4).nonce,
      keyVersion: 4,
    });
    first.close();

    // 古いビルド (v14) が開いて #recreate する経路。content_settings は知られないため暗号文の行が残る
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V14_RECREATE);
    raw.exec("PRAGMA user_version = 14");
    raw.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readContentSettings(), {
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ...storedSecret(4),
    });
    assert.deepEqual(second.listAgents(), [], "既知のテーブルは作り直される");
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v15 相当のスキーマ (content_settings に音声の列が無い状態)。v15 の実ファイルと同じ形 */
const V15_TABLES = `
${V14_TABLES}
ALTER TABLE image_settings RENAME TO content_settings;
ALTER TABLE content_settings RENAME COLUMN model TO imageModel;
`;

test("migrates a v15 db additively by adding the speech columns", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V15_TABLES);
    raw.exec("PRAGMA user_version = 15");
    raw
      .prepare("INSERT INTO content_settings (id, provider, imageModel, apiKey) VALUES (1, ?, ?, ?)")
      .run("openrouter", "openai/gpt-image-2", "sk-image-1");
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 音声の列は NULL で足され、既存行は未設定として読める。平文のキーは破棄する
    assert.deepEqual(first.readContentSettings(), {
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ciphertext: null,
      nonce: null,
      keyVersion: null,
    });
    first.saveContentSettings({
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: "google/gemini-3.8-flash-tts",
      speechVoice: "Kore",
      imageParams: null,
      enabled: true,
      ciphertext: storedSecret(5).ciphertext,
      nonce: storedSecret(5).nonce,
      keyVersion: 5,
    });
    first.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(content_settings)").all() as { name: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      // 加算移行の列追加は末尾に付き、平文の apiKey は消える (読み書きは名前で行う)
      [
        "id",
        "provider",
        "imageModel",
        "speechModel",
        "speechVoice",
        "enabled",
        "imageParams",
        "ciphertext",
        "nonce",
        "keyVersion",
      ],
    );
    assert.equal(check.prepare("SELECT count(*) AS n FROM speech_catalog").get()?.n, 0, "キャッシュは未取得で始まる");
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.readContentSettings(), {
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: "google/gemini-3.8-flash-tts",
      speechVoice: "Kore",
      imageParams: null,
      enabled: true,
      ...storedSecret(5),
    });
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v16 相当のスキーマ (agents に commonSkillNames が無い状態)。v16 の実ファイルと同じ形 */
const V16_TABLES = `
${V15_TABLES}
ALTER TABLE content_settings ADD COLUMN speechModel TEXT;
ALTER TABLE content_settings ADD COLUMN speechVoice TEXT;
CREATE TABLE IF NOT EXISTS speech_catalog (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  fetchedAt INTEGER NOT NULL,
  models    TEXT NOT NULL
);
`;

test("migrates a v16 db additively and keeps NULL and [] of the skill allowlists apart", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V16_TABLES);
    raw.exec("PRAGMA user_version = 16");
    raw.prepare("INSERT INTO skills (id, name, description, body) VALUES (?, ?, ?, ?)").run("s1", "s1", "", "body");
    // v16 の agents はこの列を持たないので、既存行は未指定 (全可視) として移行される
    raw
      .prepare("INSERT INTO agents (id, name, description, systemPrompt, skillIds) VALUES (?, ?, ?, ?, ?)")
      .run("a1", "a1", "", "", '["s1"]');
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    // 加算移行なので既存の定義は消えない
    // NULL = 未指定。`?? []` で読むと「すべて OFF」に化けるのでキーごと省略される
    assert.equal(Object.hasOwn(first.getAgent("a1") ?? {}, "commonSkillNames"), false);
    assert.equal(Object.hasOwn(first.getAgent("a1") ?? {}, "builtinSkillNames"), false);

    const migrated = first.getAgent("a1");
    assert.ok(migrated);
    first.saveAgent({ ...migrated, commonSkillNames: [], builtinSkillNames: [] });
    first.saveAgent(agent("a2")); // 未指定のまま (NULL)
    first.saveAgent({ ...agent("a3"), commonSkillNames: ["writer", "gh"], builtinSkillNames: ["serve"] });
    first.close();

    // 列は既存の列の後ろに足され、カタログの列は消えている。書き込みは `[]` を "[]" として残す
    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(agents)").all() as { name: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      [
        "id",
        "name",
        "description",
        "systemPrompt",
        "icon",
        "model",
        "thinkingLevel",
        // v33 -> v34 で定型プロンプトはマスタへ移し、旧列は落とす
        "commonSkillNames",
        "builtinSkillNames",
        "toolNames",
        // v36 -> v37 で 1 本の allowNaturalInvocation をスコープ別の 2 列へ分け、旧列は落とす
        "allowNaturalInvocationBuiltin",
        "allowNaturalInvocationFile",
        "networkApproval",
        "sortOrder",
      ],
    );
    assert.equal(tableNames(check).includes("skills"), false);
    const rows = check.prepare("SELECT id, commonSkillNames, builtinSkillNames FROM agents ORDER BY rowid").all() as {
      id: string;
      commonSkillNames: unknown;
      builtinSkillNames: unknown;
    }[];
    assert.deepEqual(
      rows.map((row) => [row.id, row.commonSkillNames, row.builtinSkillNames]),
      [
        ["a1", "[]", "[]"],
        ["a2", null, null],
        ["a3", '["writer","gh"]', '["serve"]'],
      ],
    );
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();

    // 開き直しても NULL と "[]" は区別したまま読める
    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.getAgent("a1")?.commonSkillNames, []);
    assert.deepEqual(reopened.getAgent("a1")?.builtinSkillNames, []);
    assert.equal(Object.hasOwn(reopened.getAgent("a2") ?? {}, "commonSkillNames"), false);
    assert.equal(Object.hasOwn(reopened.getAgent("a2") ?? {}, "builtinSkillNames"), false);
    assert.deepEqual(reopened.getAgent("a3")?.commonSkillNames, ["writer", "gh"]);
    assert.deepEqual(reopened.getAgent("a3")?.builtinSkillNames, ["serve"]);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v18 相当のスキーマ (agents にツール許可リストが無い状態)。v18 の実ファイルと同じ形 */
const V18_TABLES = `
${V16_TABLES}
ALTER TABLE agents ADD COLUMN commonSkillNames TEXT;
ALTER TABLE agents ADD COLUMN builtinSkillNames TEXT;
`;

test("migrates a v18 db additively and keeps NULL and [] of the tool allowlist apart", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V18_TABLES);
    raw.exec("PRAGMA user_version = 18");
    // v18 の agents はこの列を持たないので、既存行は未指定 (全部 ON) として移行される
    raw
      .prepare("INSERT INTO agents (id, name, description, systemPrompt, skillIds) VALUES (?, ?, ?, ?, ?)")
      .run("a1", "a1", "", "", "[]");
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    const migrated = first.getAgent("a1");
    assert.ok(migrated);
    // NULL = 未指定。`?? []` で読むと「すべて OFF」に化けるのでキーごと省略される
    assert.equal(Object.hasOwn(migrated, "toolNames"), false);

    first.saveAgent({ ...migrated, toolNames: [] });
    first.saveAgent(agent("a2")); // 未指定のまま (NULL)
    first.saveAgent({ ...agent("a3"), toolNames: ["read", "bash"] });
    first.close();

    // 列は既存の列の後ろに足され、書き込みは `[]` を "[]" として残す
    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(agents)").all() as { name: string }[];
    assert.deepEqual(columns.map((column) => column.name).slice(-1), ["sortOrder"]);
    const rows = check.prepare("SELECT id, toolNames FROM agents ORDER BY rowid").all() as {
      id: string;
      toolNames: unknown;
    }[];
    assert.deepEqual(
      rows.map((row) => [row.id, row.toolNames]),
      [
        ["a1", "[]"],
        ["a2", null],
        ["a3", '["read","bash"]'],
      ],
    );
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();

    // 開き直しても NULL と "[]" は区別したまま読める
    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.getAgent("a1")?.toolNames, []);
    assert.equal(Object.hasOwn(reopened.getAgent("a2") ?? {}, "toolNames"), false);
    assert.deepEqual(reopened.getAgent("a3")?.toolNames, ["read", "bash"]);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the speech catalog cache keeps the voice declaration across reopen", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    assert.equal(db.readSpeechCatalog(), undefined);
    db.saveSpeechCatalog({
      fetchedAt: 1000,
      models: [
        { id: "google/gemini-3.8-flash-tts", name: "Google: Gemini 3.8 Flash TTS", voices: ["Zephyr", "Kore"] },
        { id: "fish/audio", name: "Fish Audio" },
      ],
    });
    assert.deepEqual(db.readSpeechCatalog(), {
      fetchedAt: 1000,
      models: [
        { id: "google/gemini-3.8-flash-tts", name: "Google: Gemini 3.8 Flash TTS", voices: ["Zephyr", "Kore"] },
        { id: "fish/audio", name: "Fish Audio" },
      ],
    });
    // id = 1 の upsert なので、保存し直すと行は増えずに置き換わる
    db.saveSpeechCatalog({ fetchedAt: 2000, models: [{ id: "mine/voice", name: "Mine", voices: ["A"] }] });
    assert.deepEqual(db.readSpeechCatalog(), {
      fetchedAt: 2000,
      models: [{ id: "mine/voice", name: "Mine", voices: ["A"] }],
    });
    db.close();

    const second = AppDb.open({ storeDir: dir });
    assert.deepEqual(second.readSpeechCatalog(), {
      fetchedAt: 2000,
      models: [{ id: "mine/voice", name: "Mine", voices: ["A"] }],
    });
    // 形が違う行 / 空配列 / JSON でない行は「未取得」として読む（キャッシュを理由に health を落とさない）
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    for (const models of ['[{"id":1}]', "[]", "not json"]) {
      raw.prepare("UPDATE speech_catalog SET models = ? WHERE id = 1").run(models);
      assert.equal(second.readSpeechCatalog(), undefined);
    }
    raw.close();
    assert.equal(second.status().ok, true, "壊れたキャッシュ行を保存値の失敗として扱わない");
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v20 相当のスキーマ (agents に表示順が無い状態)。v20 の実ファイルと同じ形 */
const V20_TABLES = `
${V18_TABLES}
ALTER TABLE agents ADD COLUMN toolNames TEXT;
ALTER TABLE notification_settings ADD COLUMN askUser INTEGER NOT NULL DEFAULT 1;
`;

test("migrates a v20 db additively and keeps the creation order of the existing rows", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V20_TABLES);
    raw.exec("PRAGMA user_version = 20");
    // v20 の agents は sortOrder を持たないので、既存行は NULL のまま移行される
    for (const id of ["a1", "a2", "a3"]) {
      raw
        .prepare("INSERT INTO agents (id, name, description, systemPrompt, skillIds) VALUES (?, ?, ?, ?, ?)")
        .run(id, id, "", "", "[]");
    }
    raw.close();

    const first = AppDb.open({ storeDir: dir });
    const ids = () => first.listAgents().map((entry) => entry.id);
    assert.deepEqual(ids(), ["a1", "a2", "a3"], "移行前の行は作成順のまま読める");
    // NULL は sortOrder より前に並ぶので、移行後の追加は既存行の後ろ (末尾) に付く
    first.saveAgent(agent("a4"));
    assert.deepEqual(ids(), ["a1", "a2", "a3", "a4"]);
    first.reorderAgents(["a4", "a2", "a1", "a3"]);
    assert.deepEqual(ids(), ["a4", "a2", "a1", "a3"]);
    first.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(agents)").all() as { name: string }[];
    assert.deepEqual(columns.map((column) => column.name).slice(-1), ["sortOrder"]);
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();

    // 再起動しても並びは残る
    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(
      reopened.listAgents().map((entry) => entry.id),
      ["a4", "a2", "a1", "a3"],
    );
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reorderAgents は途中で失敗したら 1 つも書かない", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    for (const id of ["a1", "a2", "a3"]) first.saveAgent(agent(id));
    first.close();

    // 2 件目の更新だけを失敗させる (部分適用が残れば a1 だけ 1 になる)
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(
      "CREATE TRIGGER boom BEFORE UPDATE OF sortOrder ON agents WHEN NEW.id = 'a2' BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    const before = db.listAgents().map((entry) => entry.id);
    assert.throws(
      () => db.reorderAgents(["a3", "a2", "a1"]),
      (error: unknown) => isServiceUnavailable(error),
      "失敗は 503 へ寄せる",
    );
    assert.deepEqual(
      db.listAgents().map((entry) => entry.id),
      before,
      "rollback で部分適用を残さない",
    );
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v21 相当のスキーマ (spaces に表示順が無い状態)。v21 の実ファイルと同じ形 */
const V21_TABLES = `
${V20_TABLES}
ALTER TABLE agents ADD COLUMN sortOrder INTEGER;
`;

test("migrates a v21 db additively and keeps the creation order of the existing spaces", () => {
  const dir = tempStoreDir();
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V21_TABLES);
    raw.exec("PRAGMA user_version = 21");
    // v21 の spaces は sortOrder を持たないので、既存行は NULL のままで移行される
    for (const [id, createdAt] of [
      ["space-0123456789abcde1", 1],
      ["space-0123456789abcde2", 2],
      ["space-0123456789abcde3", 3],
    ] as const) {
      raw.prepare("INSERT INTO spaces (id, name, createdAt) VALUES (?, ?, ?)").run(id, id, createdAt);
    }
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    const ids = () => db.listSpaces().map((space) => space.id);
    assert.deepEqual(ids(), ["space-0123456789abcde1", "space-0123456789abcde2", "space-0123456789abcde3"]);
    // NULL は sortOrder より前に並ぶので、移行後の追加は既存行の後ろ (末尾) に付く
    db.insertSpace({ id: "space-0123456789abcde4", name: "4", createdAt: 4 });
    assert.deepEqual(ids(), [
      "space-0123456789abcde1",
      "space-0123456789abcde2",
      "space-0123456789abcde3",
      "space-0123456789abcde4",
    ]);
    // 並べ替えは全件を渡す (部分適用では、渡さなかった行と値が衝突し得る)
    db.reorderSpaces([
      "space-0123456789abcde4",
      "space-0123456789abcde2",
      "space-0123456789abcde1",
      "space-0123456789abcde3",
    ]);
    assert.deepEqual(ids(), [
      "space-0123456789abcde4",
      "space-0123456789abcde2",
      "space-0123456789abcde1",
      "space-0123456789abcde3",
    ]);
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    const columns = check.prepare("PRAGMA table_info(spaces)").all() as { name: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      ["id", "name", "createdAt", "sortOrder"],
    );
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();

    // 再起動しても並びは残る
    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(
      reopened.listSpaces().map((space) => space.id),
      ["space-0123456789abcde4", "space-0123456789abcde2", "space-0123456789abcde1", "space-0123456789abcde3"],
    );
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reorderSpaces は途中で失敗したら 1 つも書かない", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    for (const id of ["space-0123456789abcde1", "space-0123456789abcde2", "space-0123456789abcde3"]) {
      first.insertSpace({ id, name: id, createdAt: 1 });
    }
    first.close();

    // 2 件目の更新だけを失敗させる (部分適用が残れば 1 件目だけ 1 になる)
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(
      "CREATE TRIGGER boom BEFORE UPDATE OF sortOrder ON spaces WHEN NEW.id = 'space-0123456789abcde2' BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    const before = db.listSpaces().map((space) => space.id);
    assert.throws(
      () => db.reorderSpaces(["space-0123456789abcde3", "space-0123456789abcde2", "space-0123456789abcde1"]),
      (error: unknown) => isServiceUnavailable(error),
      "失敗は 503 へ寄せる",
    );
    assert.deepEqual(
      db.listSpaces().map((space) => space.id),
      before,
      "rollback で部分適用を残さない",
    );
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v22 からの限定削除でカタログだけを消し、他の行と列は残す", () => {
  const dir = tempStoreDir();
  try {
    // 現行スキーマで作った DB を v22 相当に戻し、旧カタログの行と列を再現する
    AppDb.open({ storeDir: dir }).close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("ALTER TABLE agents ADD COLUMN skillIds TEXT");
    raw.exec(
      "CREATE TABLE skills (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL)",
    );
    raw.exec("PRAGMA user_version = 22");
    raw.prepare("INSERT INTO skills (id, name, description, body) VALUES (?, ?, ?, ?)").run("s1", "s1", "", "body");
    raw
      .prepare(
        "INSERT INTO agents (id, name, description, systemPrompt, skillIds, commonSkillNames) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run("a1", "a1", "説明", "プロファイル", '["s1"]', '["writer"]');
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    assert.equal(db.status().ok, true);
    // 残す行と列はそのまま読める
    assert.deepEqual(db.getAgent("a1"), {
      ...agent("a1"),
      description: "説明",
      systemPrompt: "プロファイル",
      commonSkillNames: ["writer"],
    });
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(tableNames(check).includes("skills"), false);
    assert.equal(columnNames(check, "agents").includes("skillIds"), false);
    // 他の列は落ちていない
    for (const column of ["id", "name", "description", "systemPrompt", "commonSkillNames", "sortOrder"]) {
      assert.ok(columnNames(check, "agents").includes(column), `${column} must remain`);
    }
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();

    // 再起動で安定する (同じ版なので再度の移行は走らない)
    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.getAgent("a1"), {
      ...agent("a1"),
      description: "説明",
      systemPrompt: "プロファイル",
      commonSkillNames: ["writer"],
    });
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("カタログの限定削除が失敗したら部分適用を残さない", () => {
  const dir = tempStoreDir();
  try {
    AppDb.open({ storeDir: dir }).close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    // 加算更新 (sortOrder の再追加) を通した後に失敗させるため、先に消しておく
    raw.exec("ALTER TABLE agents DROP COLUMN sortOrder");
    raw.exec("ALTER TABLE agents ADD COLUMN skillIds TEXT");
    raw.exec(
      "CREATE TABLE skills (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL)",
    );
    raw.exec("PRAGMA user_version = 22");
    // 索引から列を参照させ、DROP COLUMN を失敗させる
    raw.exec("CREATE INDEX idx_agents_skill ON agents(skillIds)");
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    assert.equal(db.status().ok, false);
    db.close();

    // rollback で DROP も列変更も版更新も残らない (加算の sortOrder も戻る)
    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.ok(tableNames(check).includes("skills"));
    assert.ok(columnNames(check, "agents").includes("skillIds"));
    assert.equal(columnNames(check, "agents").includes("sortOrder"), false);
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), 22);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renaming a shared content keeps its state and timestamps", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    db.sharedContents.insertSharedContent({
      id: "sc1",
      sessionId: "s1",
      name: "最初の名前",
      sourcePath: "projects/app/dist",
      sourceKind: "directory",
      provider: "cloudflare",
      providerAccount: "acc-a",
      remoteId: "u7s-sc1",
      publicUrl: "https://u7s-sc1.demo.workers.dev/",
      status: "published",
      createdAt: 1,
      updatedAt: 2,
      publishedAt: 2,
      stoppedAt: null,
      lastError: null,
    });
    db.sharedContents.updateSharedContentName("sc1", "あとから変えた名前");
    const row = db.sharedContents.getSharedContent("sc1");
    assert.equal(row?.name, "あとから変えた名前");
    // 名前はラベルなので、公開ライフサイクルの時刻と状態は動かさない
    assert.equal(row?.updatedAt, 2);
    assert.equal(row?.publishedAt, 2);
    assert.equal(row?.status, "published");
    db.close();

    // 再オープンしても残る
    const reopened = AppDb.open({ storeDir: dir });
    assert.equal(reopened.sharedContents.getSharedContent("sc1")?.name, "あとから変えた名前");
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrates a v23 db additively and adds the sharing tables", () => {
  const dir = tempStoreDir();
  try {
    // 現行スキーマで作った DB から新しい 2 テーブルだけを落とし、v23 相当に戻す
    AppDb.open({ storeDir: dir }).close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE shared_contents");
    raw.exec("DROP TABLE cloudflare_settings");
    raw.exec("PRAGMA user_version = 23");
    raw.prepare("INSERT INTO agents (id, name, description, systemPrompt) VALUES (?, ?, ?, ?)").run("a1", "a1", "", "");
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    // 加算移行なので既存の行は消えない
    assert.deepEqual(db.listAgents(), [agent("a1")]);
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.deepEqual(columnNames(check, "shared_contents"), [
      "id",
      "sessionId",
      "name",
      "sourcePath",
      "sourceKind",
      "provider",
      "providerAccount",
      "remoteId",
      "publicUrl",
      "status",
      "createdAt",
      "updatedAt",
      "publishedAt",
      "stoppedAt",
      "lastError",
      "thumbnailUpdatedAt",
      "thumbnailWidth",
      "thumbnailHeight",
      "thumbnailBytes",
      "thumbnailCapture",
      "extraExcludeNames",
      "releasedPaths",
      "autoExcluded",
    ]);
    assert.deepEqual(columnNames(check, "cloudflare_settings"), [
      "id",
      "accountId",
      "ciphertext",
      "nonce",
      "keyVersion",
      "updatedAt",
    ]);
    // provider 側の識別子は (provider, アカウント) の中で一意。同じ script を 2 つの共有物が指さない
    const insertShared = check.prepare(
      `INSERT INTO shared_contents
         (id, sessionId, name, sourcePath, provider, providerAccount, remoteId, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const sharedRow = (id: string, provider: string, account: string, remoteId: string | null) => [
      id,
      "0123456789",
      id,
      "dist",
      provider,
      account,
      remoteId,
      "published",
      1,
      1,
    ];
    insertShared.run(...sharedRow("sc1", "cloudflare", "acc-a", "u7s-0123456789"));
    assert.throws(
      () => insertShared.run(...sharedRow("sc2", "cloudflare", "acc-a", "u7s-0123456789")),
      /UNIQUE constraint failed/,
      "同じ provider / アカウント / remoteId の重複を拒否する",
    );
    // 別の provider・別のアカウント・未作成 (NULL) の remoteId はそれぞれ独立して持てる
    insertShared.run(...sharedRow("sc3", "other", "acc-a", "u7s-0123456789"));
    insertShared.run(...sharedRow("sc4", "cloudflare", "acc-b", "u7s-0123456789"));
    insertShared.run(...sharedRow("sc5", "cloudflare", "acc-a", null));
    insertShared.run(...sharedRow("sc6", "cloudflare", "acc-a", null));
    assert.equal(
      Number(check.prepare("SELECT COUNT(*) AS n FROM shared_contents").get()?.n),
      5,
      "重複しなかった行だけが入る",
    );
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// v28 までの title_summary_settings には Effort が無く、既存行は NULL = 未指定として読む。
// 移行後は保存した値を再オープンしても読める。
test("migrates a v28 db additively and round-trips title_summary_settings.thinkingLevel", () => {
  const dir = tempStoreDir();
  try {
    AppDb.open({ storeDir: dir }).close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw
      .prepare(
        `INSERT INTO title_summary_settings (id, enabled, model, thinkingLevel, definition)
         VALUES (1, 1, 'stub/stub-model', 'high', '短く')`,
      )
      .run();
    // v28 相当へ戻す (列を落とし、版を下げる)
    raw.exec("ALTER TABLE title_summary_settings DROP COLUMN thinkingLevel");
    raw.exec("PRAGMA user_version = 28");
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    assert.equal(db.readTitleSummarySettings()?.thinkingLevel, null, "移行前からある行は未指定");
    db.saveTitleSummarySettings({
      enabled: true,
      model: "stub/stub-model",
      thinkingLevel: "high",
      definition: "短く",
    });
    db.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.readTitleSummarySettings(), {
      enabled: true,
      model: "stub/stub-model",
      thinkingLevel: "high",
      definition: "短く",
    });
    reopened.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.ok(columnNames(check, "title_summary_settings").includes("thinkingLevel"));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// v52 までの shared_contents には追加除外が無く、既存行は追加なしとして読む。読めない保存値は空へ倒さず、
// その行の値だけを null にして一覧の取得を通す (空にすると、除外したファイルが次の更新で公開される)。
test("migrates a v52 db additively and round-trips shared_contents.extraExcludeNames", () => {
  const dir = tempStoreDir();
  const row = (id: string, createdAt: number) => ({
    id,
    sessionId: "s1",
    name: id,
    sourcePath: "projects/app/dist",
    provider: "cloudflare",
    providerAccount: "acc-a",
    remoteId: `u7s-${id}`,
    publicUrl: null,
    status: "published" as const,
    createdAt,
    updatedAt: createdAt,
    publishedAt: createdAt,
    stoppedAt: null,
    lastError: null,
  });
  const state = { status: "publishing" as const, updatedAt: 9, publishedAt: 1, stoppedAt: null, lastError: null };
  try {
    const seed = AppDb.open({ storeDir: dir });
    seed.sharedContents.insertSharedContent(row("old", 1));
    seed.close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("ALTER TABLE shared_contents DROP COLUMN extraExcludeNames");
    raw.exec("PRAGMA user_version = 52");
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    assert.deepEqual(db.sharedContents.getSharedContent("old")?.extraExcludeNames, []);
    db.sharedContents.insertSharedContent({ ...row("new", 2), extraExcludeNames: ["notes.md"] });
    // 渡さない更新は保存値を維持し、渡した更新は状態と一緒に置き換える
    db.sharedContents.updateSharedContentState("new", state);
    assert.deepEqual(db.sharedContents.getSharedContent("new")?.extraExcludeNames, ["notes.md"]);
    db.sharedContents.updateSharedContentState("new", { ...state, extraExcludeNames: ["a", "b"] });
    db.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.sharedContents.getSharedContent("new")?.extraExcludeNames, ["a", "b"]);
    reopened.sharedContents.updateSharedContentState("new", { ...state, extraExcludeNames: [] });
    assert.deepEqual(reopened.sharedContents.getSharedContent("new")?.extraExcludeNames, []);
    reopened.close();

    for (const value of ["{", "{}", '["a",1]', '["index.html"]', '[" notes.md "]', '["  "]', '["a","a"]', ""]) {
      const edit = new DatabaseSync(join(dir, APP_DB_FILENAME));
      edit.prepare("UPDATE shared_contents SET extraExcludeNames = ? WHERE id = 'old'").run(value);
      edit.close();
      const broken = AppDb.open({ storeDir: dir });
      assert.deepEqual(
        broken.sharedContents.listSharedContents().map((item) => [item.id, item.extraExcludeNames]),
        [
          ["new", []],
          ["old", null],
        ],
        value,
      );
      broken.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// v60 までの画像はすべて利用者が保存したもの。自動撮影の対象は、一度も画像を持たなかった行だけになる。
test("migrates a v60 db so that only shares without a thumbnail history are captured automatically", () => {
  const dir = tempStoreDir();
  const row = {
    sessionId: "s1",
    name: "x",
    sourcePath: "projects/app/dist",
    provider: "cloudflare",
    providerAccount: "acc-a",
    publicUrl: null,
    status: "published" as const,
    createdAt: 1,
    updatedAt: 1,
    publishedAt: 1,
    stoppedAt: null,
    lastError: null,
  };
  const thumbnail = { updatedAt: 5, width: 800, height: 500, bytes: 10, capture: null };
  try {
    const seed = AppDb.open({ storeDir: dir });
    for (const id of ["never", "manual", "removed"]) {
      seed.sharedContents.insertSharedContent({ ...row, id, remoteId: id });
      if (id !== "never") seed.sharedContents.updateSharedContentThumbnail(id, thumbnail);
    }
    seed.sharedContents.updateSharedContentThumbnail("removed", null);
    seed.close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("ALTER TABLE shared_contents DROP COLUMN thumbnailCapture");
    raw.exec("PRAGMA user_version = 60");
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    const auto = (id: string) => db.sharedContents.getSharedContent(id)?.thumbnailAutoCapture;
    assert.deepEqual([auto("never"), auto("manual"), auto("removed")], [true, false, false]);
    assert.deepEqual(db.sharedContents.getSharedContent("manual")?.thumbnail, thumbnail);
    db.sharedContents.updateSharedContentThumbnail("never", { ...thumbnail, capture: "partial" });
    assert.equal(db.sharedContents.getSharedContent("never")?.thumbnail?.capture, "partial");
    // 実体だけが失われた行は、次の公開で撮り直せる
    db.sharedContents.clearSharedContentThumbnail("never", 5);
    assert.equal(auto("never"), true);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// v53 までの shared_contents には検出の列が無い。既存行は「解除なし・検出の記録なし」として読み、
// 読めない解除は空へ倒さず null にする。記録は表示だけに使うので、読めなければ記録なしとして扱う。
test("migrates a v53 db additively and round-trips the dangerous file columns", () => {
  const dir = tempStoreDir();
  const row = {
    id: "a",
    sessionId: "s1",
    name: "a",
    sourcePath: "projects/app/dist",
    provider: "cloudflare",
    providerAccount: "acc-a",
    remoteId: "u7s-a",
    publicUrl: null,
    status: "published" as const,
    createdAt: 1,
    updatedAt: 1,
    publishedAt: 1,
    stoppedAt: null,
    lastError: null,
  };
  const state = { status: "published" as const, updatedAt: 9, publishedAt: 1, stoppedAt: null, lastError: null };
  const record = { files: [{ path: ".env", reason: "env" as const }], truncated: true, confirmed: false };
  try {
    const seed = AppDb.open({ storeDir: dir });
    seed.sharedContents.insertSharedContent(row);
    seed.close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("ALTER TABLE shared_contents DROP COLUMN releasedPaths");
    raw.exec("ALTER TABLE shared_contents DROP COLUMN autoExcluded");
    raw.exec("PRAGMA user_version = 53");
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    const read = () => {
      const item = db.sharedContents.getSharedContent("a");
      return [item?.releasedPaths, item?.autoExcluded, item?.updatedAt];
    };
    assert.deepEqual(read(), [[], null, 1]);
    db.sharedContents.updateSharedContentAutoExcluded("a", record);
    assert.deepEqual(read(), [[], record, 1], "記録だけの更新は時刻を進めない");
    db.sharedContents.updateSharedContentState("a", { ...state, releasedPaths: ["x/ a.key"] });
    db.sharedContents.updateSharedContentState("a", state);
    assert.deepEqual(read(), [["x/ a.key"], record, 9], "渡さない更新は保存値を維持する");
    db.sharedContents.updateSharedContentState("a", { ...state, autoExcluded: { ...record, confirmed: true } });
    assert.deepEqual(read(), [["x/ a.key"], { ...record, confirmed: true }, 9]);
    db.sharedContents.insertSharedContent({ ...row, id: "b", remoteId: "u7s-b", releasedPaths: ["b.pem"] });
    assert.deepEqual(db.sharedContents.getSharedContent("b")?.releasedPaths, ["b.pem"]);
    db.close();

    for (const value of ["{", "{}", '["a.key",1]', '["../a.key"]', '["a.key","a.key"]', '{"files":[{"path":"a"}]}']) {
      const edit = new DatabaseSync(join(dir, APP_DB_FILENAME));
      edit.prepare("UPDATE shared_contents SET releasedPaths = ?, autoExcluded = ? WHERE id = 'a'").run(value, value);
      edit.close();
      const broken = AppDb.open({ storeDir: dir });
      const item = broken.sharedContents.listSharedContents().find((entry) => entry.id === "a");
      assert.deepEqual([item?.releasedPaths, item?.autoExcluded], [null, null], value);
      broken.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// v27 までの shared_contents には公開元の種類が無く、すべて配下ディレクトリの公開だった。
// 移行で足す列は既存行を directory で埋め、新規行は書き込んだ値を再オープン後も読む。
test("migrates a v27 db additively and round-trips shared_contents.sourceKind", () => {
  const dir = tempStoreDir();
  try {
    AppDb.open({ storeDir: dir }).close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw
      .prepare(
        `INSERT INTO shared_contents
           (id, sessionId, name, sourcePath, sourceKind, provider, providerAccount, remoteId, status, createdAt,
            updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("old", "0123456789", "old", "projects/app/dist", "directory", "cloudflare", "acc-a", null, "failed", 1, 1);
    // v27 相当へ戻す (列を落とし、版を下げる)
    raw.exec("ALTER TABLE shared_contents DROP COLUMN sourceKind");
    raw.exec("PRAGMA user_version = 27");
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    assert.equal(db.sharedContents.getSharedContent("old")?.sourceKind, "directory", "移行前からある行は directory");
    db.sharedContents.insertSharedContent({
      id: "root",
      sessionId: "0123456789",
      name: "root",
      sourcePath: ".u7agent/sessions/0123456789",
      sourceKind: "session-root",
      provider: "cloudflare",
      providerAccount: "acc-a",
      remoteId: "u7s-root",
      publicUrl: "https://u7s-root.demo.workers.dev/",
      status: "published",
      createdAt: 2,
      updatedAt: 2,
      publishedAt: 2,
      stoppedAt: null,
      lastError: null,
    });
    // 省略時は列の既定 (directory) で入る
    db.sharedContents.insertSharedContent({
      id: "default",
      sessionId: "0123456789",
      name: "default",
      sourcePath: "projects/app/site",
      provider: "cloudflare",
      providerAccount: "acc-a",
      remoteId: "u7s-default",
      publicUrl: "https://u7s-default.demo.workers.dev/",
      status: "failed",
      createdAt: 3,
      updatedAt: 3,
      publishedAt: null,
      stoppedAt: null,
      lastError: null,
    });
    db.close();

    const reopened = AppDb.open({ storeDir: dir });
    const byId = new Map(reopened.sharedContents.listSharedContents().map((row) => [row.id, row.sourceKind]));
    assert.deepEqual(
      [...byId].sort(([a], [b]) => a.localeCompare(b)),
      [
        ["default", "directory"],
        ["old", "directory"],
        ["root", "session-root"],
      ],
    );
    reopened.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.ok(columnNames(check, "shared_contents").includes("sourceKind"));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shared_contents と cloudflare_settings は未知の版での作り直しでも残す", () => {
  const dir = tempStoreDir();
  try {
    AppDb.open({ storeDir: dir }).close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw
      .prepare(
        `INSERT INTO shared_contents
           (id, sessionId, name, sourcePath, provider, providerAccount, remoteId, publicUrl, status, createdAt, updatedAt, publishedAt, stoppedAt, lastError)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "sc1",
        "0123456789",
        "ミニゲーム",
        "dist",
        "cloudflare",
        "acc-a",
        "u7s-0123456789",
        "https://example.invalid/",
        "published",
        1,
        2,
        2,
        null,
        null,
      );
    raw
      .prepare(
        "INSERT INTO cloudflare_settings (id, accountId, ciphertext, nonce, keyVersion, updatedAt) VALUES (1, ?, ?, ?, 1, ?)",
      )
      .run("acc", Buffer.from([1, 2, 3]), Buffer.from([4, 5, 6]), 3);
    raw.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION + 1}`);
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    // 未知の版の作り直しでは seed しない (= 他のアプリ所有テーブルは落ちている)
    assert.deepEqual(db.listAgents(), []);
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(tableNames(check).includes("shared_contents"), true);
    assert.equal(tableNames(check).includes("cloudflare_settings"), true);
    const shared = check
      .prepare(
        `SELECT id, sessionId, name, sourcePath, provider, providerAccount, remoteId, publicUrl, status,
                createdAt, updatedAt, publishedAt, stoppedAt, lastError
           FROM shared_contents`,
      )
      .get() as Record<string, unknown>;
    // null プロトタイプの行を普通の object として全列比較する (値を 1 つでも落とさない)
    assert.deepEqual(
      { ...shared },
      {
        id: "sc1",
        sessionId: "0123456789",
        name: "ミニゲーム",
        sourcePath: "dist",
        provider: "cloudflare",
        providerAccount: "acc-a",
        remoteId: "u7s-0123456789",
        publicUrl: "https://example.invalid/",
        status: "published",
        createdAt: 1,
        updatedAt: 2,
        publishedAt: 2,
        stoppedAt: null,
        lastError: null,
      },
    );
    const settings = check
      .prepare("SELECT accountId, ciphertext, nonce, keyVersion, updatedAt FROM cloudflare_settings WHERE id = 1")
      .get() as Record<string, unknown>;
    assert.equal(settings?.accountId, "acc");
    assert.deepEqual(Buffer.from(settings?.ciphertext as Uint8Array), Buffer.from([1, 2, 3]));
    assert.deepEqual(Buffer.from(settings?.nonce as Uint8Array), Buffer.from([4, 5, 6]));
    assert.equal(settings?.keyVersion, 1);
    assert.equal(settings?.updatedAt, 3);
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** v30 相当のスキーマ。APIキー / Webhook URL が平文の列にある最後の版 */
const V30_TABLES = `
CREATE TABLE provider_credentials (
  provider TEXT PRIMARY KEY,
  apiKey TEXT NOT NULL,
  updatedAt INTEGER
);
CREATE TABLE content_settings (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  provider    TEXT NOT NULL,
  imageModel  TEXT NOT NULL,
  speechModel TEXT,
  speechVoice TEXT,
  enabled     INTEGER NOT NULL DEFAULT 1,
  apiKey      TEXT NOT NULL
);
CREATE TABLE web_search_provider_keys (
  provider TEXT PRIMARY KEY,
  apiKey   TEXT NOT NULL
);
CREATE TABLE notification_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL,
  askUser INTEGER NOT NULL DEFAULT 1,
  webhookUrl TEXT,
  baseUrl TEXT,
  mention TEXT NOT NULL,
  lastResult TEXT
);
`;

test("migrates a v30 db by discarding plaintext keys and keeping the non-key columns", () => {
  const dir = tempStoreDir();
  const plainKey = "sk-image-plain-0123456789abcdef";
  try {
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(V30_TABLES);
    raw.exec("PRAGMA user_version = 30");
    raw
      .prepare("INSERT INTO provider_credentials (provider, apiKey, updatedAt) VALUES (?, ?, ?)")
      .run("anthropic", "sk-ant-plain-0123456789", 1);
    raw
      .prepare(
        `INSERT INTO content_settings (id, provider, imageModel, speechModel, speechVoice, enabled, apiKey)
         VALUES (1, ?, ?, ?, ?, 0, ?)`,
      )
      .run("openrouter", "openai/gpt-image-2", plainKey, "Kore", plainKey);
    raw.prepare("INSERT INTO web_search_provider_keys (provider, apiKey) VALUES (?, ?)").run("tavily", "tvly-plain");
    raw
      .prepare(
        `INSERT INTO notification_settings (id, enabled, askUser, webhookUrl, baseUrl, mention, lastResult)
         VALUES (1, 0, 0, ?, ?, 'none', ?)`,
      )
      .run(
        "https://discord.com/api/webhooks/1/plain-token",
        "http://127.0.0.1:5173",
        JSON.stringify({ ok: false, status: 404, latencyMs: 10, at: 1 }),
      );
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    // 平文のキー / Webhook URL は移行で破棄する (再入力で復旧する)
    assert.deepEqual(db.listProviderCredentials(), []);
    assert.equal(db.readWebSearchProviderKey("tavily"), undefined);
    // キー以外の列は残す。旧キーを含む音声の値だけは NULL にする
    assert.deepEqual(db.readContentSettings(), {
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: null,
      speechVoice: "Kore",
      imageParams: null,
      enabled: false,
      ciphertext: null,
      nonce: null,
      keyVersion: null,
    });
    assert.deepEqual(db.getNotificationSettings(), {
      enabled: false,
      askUser: false,
      webhook: null,
      baseUrl: "http://127.0.0.1:5173",
      lastResult: { ok: false, status: 404, latencyMs: 10, at: 1 },
    });
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(columnNames(check, "provider_credentials").includes("apiKey"), false);
    assert.equal(columnNames(check, "content_settings").includes("apiKey"), false);
    assert.equal(columnNames(check, "web_search_provider_keys").includes("apiKey"), false);
    assert.equal(columnNames(check, "notification_settings").includes("webhookUrl"), false);
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();

    // 暗号化して保存した行は、移行の再実行で消さない (判定は平文列の有無)
    const saved = AppDb.open({ storeDir: dir });
    saved.saveProviderCredential("anthropic", storedSecret(1), 2);
    saved.saveContentSettings({
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ciphertext: storedSecret(2).ciphertext,
      nonce: storedSecret(2).nonce,
      keyVersion: 2,
    });
    saved.close();

    const rerun = new DatabaseSync(join(dir, APP_DB_FILENAME));
    rerun.exec("PRAGMA user_version = 30");
    rerun.close();

    const again = AppDb.open({ storeDir: dir });
    assert.deepEqual(again.getProviderCredential("anthropic")?.ciphertext, storedSecret(1).ciphertext);
    assert.deepEqual(again.readContentSettings()?.ciphertext, storedSecret(2).ciphertext);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cloudflare_settings の読み書き・削除と、別アカウントの共有物の判定", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    assert.equal(db.readCloudflareSettings(), undefined);

    const row = {
      accountId: "acc-a",
      ciphertext: new Uint8Array([1, 2, 3]),
      nonce: new Uint8Array([4, 5, 6]),
      keyVersion: 1,
      updatedAt: 10,
    };
    db.saveCloudflareSettings(row);
    assert.deepEqual(db.readCloudflareSettings(), row);
    assert.equal(db.sharedContents.hasSharedContentsForOtherAccount("acc-a"), false);

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw
      .prepare(
        `INSERT INTO shared_contents
           (id, sessionId, name, sourcePath, provider, providerAccount, remoteId, status, createdAt, updatedAt)
         VALUES ('sc1', '0123456789', 'ミニゲーム', 'dist', 'cloudflare', 'acc-a', 'u7s-0123456789', 'published', 1, 1)`,
      )
      .run();
    raw
      .prepare(
        `INSERT INTO shared_contents
           (id, sessionId, name, sourcePath, provider, providerAccount, remoteId, status, createdAt, updatedAt)
         VALUES ('sc2', '0123456789', '未公開', 'dist', 'cloudflare', NULL, NULL, 'failed', 1, 1)`,
      )
      .run();
    raw.close();

    // 同じアカウントと未受付 (NULL) は切替を止めない。別アカウントが混ざったときだけ拒否する
    assert.equal(db.sharedContents.hasSharedContentsForOtherAccount("acc-a"), false);
    assert.equal(db.sharedContents.hasSharedContentsForOtherAccount("acc-b"), true);

    // 壊れた行は未登録と読み違えない
    const corrupt = new DatabaseSync(join(dir, APP_DB_FILENAME));
    corrupt.prepare("UPDATE cloudflare_settings SET accountId = '' WHERE id = 1").run();
    corrupt.close();
    assert.throws(() => db.readCloudflareSettings(), /incomplete/);

    // 削除は壊れた行からでも通る
    assert.equal(db.deleteCloudflareSettings(), true);
    assert.equal(db.readCloudflareSettings(), undefined);
    assert.equal(db.deleteCloudflareSettings(), false);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const customRow = (provider: string, fill = 1): CustomProviderRow => ({
  provider,
  name: `name-${provider}`,
  baseUrl: `https://${provider}.example.test/v1`,
  modelId: "qwen2.5-coder:7b",
  contextWindow: 32768,
  maxTokens: 8192,
  reasoningMode: null,
  reasoningLevels: null,
  ...storedSecret(fill),
});

test("a new db creates custom_providers with the ciphertext columns and keeps the insert order", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    assert.deepEqual(db.listCustomProviders(), [], "行が無い = カスタムプロバイダーなし");
    db.saveCustomProvider(customRow("local-llm", 1));
    db.saveCustomProvider(customRow("lab", 2));
    // 同じ provider への保存は上書き (行を増やさない)
    db.saveCustomProvider(customRow("local-llm", 3));
    assert.deepEqual(
      db.listCustomProviders().map((row) => row.provider),
      ["local-llm", "lab"],
      "追加順 (rowid) を保つ",
    );
    assert.deepEqual(db.getCustomProvider("local-llm"), customRow("local-llm", 3));
    assert.equal(db.getCustomProvider("ghost"), undefined);
    db.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.getCustomProvider("lab"), customRow("lab", 2));
    assert.equal(reopened.deleteCustomProvider("lab"), true);
    assert.equal(reopened.deleteCustomProvider("lab"), false, "無い行の削除は false");
    reopened.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.deepEqual(columnNames(check, "custom_providers"), [
      "provider",
      "name",
      "baseUrl",
      "modelId",
      "contextWindow",
      "maxTokens",
      "ciphertext",
      "nonce",
      "keyVersion",
      "reasoningMode",
      "reasoningLevels",
    ]);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrates a v31 db additively by adding custom_providers and keeping the existing rows", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent(agent("a1"));
    first.saveProviderCredential("anthropic", storedSecret(4), 400);
    first.close();

    // v31 相当にする (custom_providers を持たない最后の版)
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE custom_providers");
    raw.exec("PRAGMA user_version = 31");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.deepEqual(migrated.listCustomProviders(), [], "新しいテーブルは空で始まる");
    assert.ok(
      migrated.listAgents().some((entry) => entry.id === "a1"),
      "移行でエージェントを消さない",
    );
    assert.deepEqual(migrated.getProviderCredential("anthropic"), {
      provider: "anthropic",
      ...storedSecret(4),
      updatedAt: 400,
    });
    migrated.saveCustomProvider(customRow("local-llm"));
    migrated.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.getCustomProvider("local-llm"), customRow("local-llm"));
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recreating the schema drops custom_providers along with the other app-owned tables", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveCustomProvider(customRow("local-llm"));
    first.close();

    // 未知の新しい版を開くと #recreate(false) でアプリ所有のテーブルだけを作り直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("PRAGMA user_version = 999");
    raw.close();

    const recreated = AppDb.open({ storeDir: dir });
    assert.deepEqual(recreated.listCustomProviders(), [], "作り直しで行は残さない");
    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(tableNames(check).includes("custom_providers"), true);
    check.close();
    recreated.saveCustomProvider(customRow("lab"));
    recreated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hand-edited invalid definition is read structurally so other rows and delete still work", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    db.saveCustomProvider(customRow("broken", 1));
    db.saveCustomProvider(customRow("lab", 2));
    db.close();

    // contextWindow = 0 はサービス側の検証で弾く。DB の行読取は構造だけを見て例外にしない
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.prepare("UPDATE custom_providers SET contextWindow = 0 WHERE provider = ?").run("broken");
    raw.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(
      reopened.listCustomProviders().map((row) => row.provider),
      ["broken", "lab"],
      "不正な 1 行で一覧全体を止めない",
    );
    assert.equal(reopened.getCustomProvider("broken")?.contextWindow, 0);
    assert.equal(reopened.deleteCustomProvider("broken"), true);
    assert.deepEqual(
      reopened.listCustomProviders().map((row) => row.provider),
      ["lab"],
    );
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- 応答メトリクス (assistant_metrics) ---

function metricsRow(overrides: Partial<AssistantMetricsRow> = {}): AssistantMetricsRow {
  return {
    sessionId: "0123456789",
    assistantId: "run-1:1",
    at: 1_700_000_000_000,
    provider: "anthropic",
    model: "claude-3-5-sonnet",
    durationMs: 1800,
    ttftMs: 900,
    inputTokens: 1234,
    outputTokens: 56,
    cacheRead: 789,
    cacheWrite: 12,
    reasoningTokens: 21,
    costUsd: 0.0034,
    stopReason: "stop",
    ...overrides,
  };
}

test("a new db creates assistant_metrics and round-trips the numeric rows", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    assert.deepEqual(db.loadAssistantMetrics("0123456789"), [], "行が無い = 実測なし");

    db.recordAssistantMetrics(metricsRow());
    // 同じ応答の再保存は行を増やさず上書きする (再試行の取り直し)
    db.recordAssistantMetrics(metricsRow({ durationMs: 1500, stopReason: "aborted" }));
    // usage を報告しないプロバイダは NULL のままにする (0 を書かない)
    db.recordAssistantMetrics(
      metricsRow({
        assistantId: "run-1:2",
        at: 1_700_000_001_000,
        durationMs: 2400,
        ttftMs: null,
        inputTokens: null,
        outputTokens: null,
        cacheRead: null,
        cacheWrite: null,
        reasoningTokens: null,
        costUsd: null,
        stopReason: null,
      }),
    );
    // 別セッションの行は混ざらない
    db.recordAssistantMetrics(metricsRow({ sessionId: "9876543210" }));
    db.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.loadAssistantMetrics("0123456789"), [
      metricsRow({ durationMs: 1500, stopReason: "aborted" }),
      metricsRow({
        assistantId: "run-1:2",
        at: 1_700_000_001_000,
        durationMs: 2400,
        ttftMs: null,
        inputTokens: null,
        outputTokens: null,
        cacheRead: null,
        cacheWrite: null,
        reasoningTokens: null,
        costUsd: null,
        stopReason: null,
      }),
    ]);
    reopened.deleteAssistantMetrics("0123456789");
    assert.deepEqual(reopened.loadAssistantMetrics("0123456789"), []);
    assert.equal(reopened.loadAssistantMetrics("9876543210").length, 1, "別セッションの行は残す");
    reopened.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.deepEqual(columnNames(check, "assistant_metrics"), [
      "session_id",
      "assistant_id",
      "at",
      "provider",
      "model",
      "duration_ms",
      "ttft_ms",
      "input_tokens",
      "output_tokens",
      "cache_read",
      "cache_write",
      "reasoning_tokens",
      "cost_usd",
      "stop_reason",
    ]);
    const indexes = (check.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[])
      .map((row) => row.name)
      .filter((name) => name.startsWith("assistant_metrics_"));
    assert.deepEqual(indexes.sort(), ["assistant_metrics_at", "assistant_metrics_model"]);
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrates a v32 db additively by adding assistant_metrics and keeping the existing rows", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent(agent("a1"));
    first.recordAssistantMetrics(metricsRow());
    first.close();

    // v32 相当にする (assistant_metrics を持たない最後の版)
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE assistant_metrics");
    raw.exec("PRAGMA user_version = 32");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.deepEqual(migrated.loadAssistantMetrics("0123456789"), [], "新しいテーブルは空で始まる");
    assert.ok(
      migrated.listAgents().some((entry) => entry.id === "a1"),
      "移行でエージェントを消さない",
    );
    migrated.recordAssistantMetrics(metricsRow({ assistantId: "run-2:1" }));
    migrated.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    check.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(
      reopened.loadAssistantMetrics("0123456789").map((row) => row.assistantId),
      ["run-2:1"],
    );
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recreating the schema drops assistant_metrics along with the other app-owned tables", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.recordAssistantMetrics(metricsRow());
    first.close();

    // 未知の新しい版を開くと #recreate(false) でアプリ所有のテーブルだけを作り直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("PRAGMA user_version = 999");
    raw.close();

    const recreated = AppDb.open({ storeDir: dir });
    assert.deepEqual(recreated.loadAssistantMetrics("0123456789"), [], "派生データは作り直しで残さない");
    recreated.recordAssistantMetrics(metricsRow({ assistantId: "run-2:1" }));
    recreated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("assistant_metrics の失敗は status() を落とさず、呼び出し側へも例外を出さない", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    // テーブルを外から消して、書き込み / 読み取り / 削除を失敗させる
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE assistant_metrics");
    raw.close();

    db.recordAssistantMetrics(metricsRow());
    assert.deepEqual(db.loadAssistantMetrics("0123456789"), []);
    db.deleteAssistantMetrics("0123456789");
    assert.deepEqual(db.status(), { path: join(dir, APP_DB_FILENAME), ok: true }, "メタの失敗で 503 へ倒さない");
    db.close();

    // 開けていない DB でも同じ (会話は開けるがメタだけ出ない)
    const unavailable = AppDb.unavailable({ storeDir: null, error: "boom" });
    unavailable.recordAssistantMetrics(metricsRow());
    assert.deepEqual(unavailable.loadAssistantMetrics("0123456789"), []);
    unavailable.deleteAssistantMetrics("0123456789");
    assert.deepEqual(unavailable.status(), { path: null, ok: false, error: "boom" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- 実行の記録 (run_metrics, v56 -> v57) ---

function runMetricsRow(overrides: Partial<RunMetricsRow> = {}): RunMetricsRow {
  return {
    sessionId: "0123456789",
    runId: "run-1",
    initialSendId: "send-1",
    sentAt: 1_000,
    startedAt: 1_500,
    endedAt: 9_000,
    waitMs: 2_000,
    outcome: "completed",
    copied: false,
    ...overrides,
  };
}

test("実行の記録は同じ実行の行を終了時の値へ更新し、会話ごとに読み書きする", () => {
  const db = AppDb.open({ storeDir: null });
  db.recordRunMetrics(runMetricsRow({ endedAt: null, waitMs: null, outcome: null }));
  db.recordRunMetrics(runMetricsRow());
  db.recordRunMetrics(runMetricsRow({ sessionId: "other", copied: true }));
  assert.deepEqual(db.loadRunMetrics("0123456789"), [runMetricsRow()]);

  db.deleteRunMetrics("0123456789");
  assert.deepEqual(db.loadRunMetrics("0123456789"), []);
  assert.deepEqual(db.loadRunMetrics("other"), [runMetricsRow({ sessionId: "other", copied: true })]);
  db.deleteConversationData({ selector: { kind: "all" }, deleteAllMetrics: true, spaceIds: [] });
  assert.deepEqual(db.loadRunMetrics("other"), []);
  db.close();
});

test("v56 の DB に run_metrics を足し、未知の版の作り直しでも行を残す", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.recordAssistantMetrics(metricsRow());
    first.close();
    const old = new DatabaseSync(join(dir, APP_DB_FILENAME));
    old.exec("DROP TABLE run_metrics; PRAGMA user_version = 56");
    old.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.equal(migrated.loadAssistantMetrics("0123456789").length, 1, "既存の行は消さない");
    migrated.recordRunMetrics(runMetricsRow());
    migrated.close();

    const future = new DatabaseSync(join(dir, APP_DB_FILENAME));
    future.exec("PRAGMA user_version = 999");
    future.close();
    const recreated = AppDb.open({ storeDir: dir });
    assert.deepEqual(recreated.loadRunMetrics("0123456789"), [runMetricsRow()]);
    recreated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- content trials / key epoch (v37 -> v38) ---

/** 試行の保存行。終端は finishContentTrial で書くので、ここでは running だけを作る */
function runningTrial(id: string, overrides: Partial<ContentTrialRow> = {}): ContentTrialRow {
  return {
    id,
    kind: "image",
    provider: "openrouter",
    model: "openrouter/openai/gpt-image-2",
    prompt: "a cat",
    voice: null,
    instructions: null,
    speed: null,
    parameters: null,
    state: "running",
    keyEpoch: 0,
    artifactState: "none",
    charged: false,
    artifact: null,
    failureCode: null,
    failureMessage: null,
    startedAt: 1_000,
    finishedAt: null,
    durationMs: null,
    ...overrides,
  };
}

test("キー世代は行が無ければ 0 で、進めるたびに 1 つ増える", () => {
  const db = AppDb.open({ storeDir: null });
  assert.equal(db.readContentKeyEpoch(), 0);
  assert.equal(db.advanceContentKeyEpoch(), 1);
  assert.equal(db.advanceContentKeyEpoch(), 2);
  assert.equal(db.readContentKeyEpoch(), 2);
  db.close();
});

test("試行は running で保存し、終端への更新は running の行だけを対象にする", () => {
  const db = AppDb.open({ storeDir: null });
  db.saveContentTrial(runningTrial("trial-1"));
  assert.equal(db.readContentTrial("trial-1")?.state, "running");

  assert.equal(
    db.finishContentTrial({
      id: "trial-1",
      state: "succeeded",
      failureCode: null,
      failureMessage: null,
      finishedAt: 2_000,
      durationMs: 1_000,
      charged: true,
      artifact: null,
    }),
    true,
  );
  // 終端状態から別の状態へは進まない（遅れて届いた結果で状態を戻さない）
  assert.equal(
    db.finishContentTrial({
      id: "trial-1",
      state: "canceled",
      failureCode: "aborted",
      failureMessage: null,
      finishedAt: 3_000,
      durationMs: 2_000,
      charged: false,
      artifact: null,
    }),
    false,
  );
  const row = db.readContentTrial("trial-1");
  assert.equal(row?.state, "succeeded");
  assert.equal(row?.durationMs, 1_000);
  assert.equal(db.readContentTrial("trial-missing"), undefined);
  db.close();
});

test("試行の一覧は新しい順で、全削除は終端だけを消し、running を残す", () => {
  const db = AppDb.open({ storeDir: null });
  db.saveContentTrial(runningTrial("trial-old", { startedAt: 1_000 }));
  db.saveContentTrial(runningTrial("trial-new", { startedAt: 2_000, kind: "bgm" }));
  db.finishContentTrial({
    id: "trial-old",
    state: "failed",
    failureCode: "rate_limited",
    failureMessage: "混雑",
    finishedAt: 3_000,
    durationMs: 2_000,
    charged: false,
    artifact: null,
  });
  assert.deepEqual(
    db.listContentTrials().map((row) => row.id),
    ["trial-new", "trial-old"],
  );
  assert.deepEqual(
    db.listContentTrials("image").map((row) => row.id),
    ["trial-old"],
  );

  assert.equal(db.deleteTerminalContentTrials(), 1);
  assert.deepEqual(
    db.listContentTrials().map((row) => row.id),
    ["trial-new"],
  );
  assert.equal(db.deleteContentTrial("trial-new"), true);
  assert.equal(db.deleteContentTrial("trial-new"), false);
  db.close();
});

test("起動時の再照合で running は interrupted になり、終了時刻だけが入る", () => {
  const db = AppDb.open({ storeDir: null });
  db.saveContentTrial(runningTrial("trial-1"));
  assert.equal(db.interruptRunningContentTrials(5_000), 1);
  const row = db.readContentTrial("trial-1");
  assert.equal(row?.state, "interrupted");
  assert.equal(row?.finishedAt, 5_000);
  assert.equal(row?.durationMs, null);
  // 2 回目は倒す行が無い
  assert.equal(db.interruptRunningContentTrials(6_000), 0);
  db.close();
});

test("一覧のページは開始時刻と rowid の降順で、同じ時刻の行もカーソルで欠けない", () => {
  const db = AppDb.open({ storeDir: null });
  db.saveContentTrial(runningTrial("trial-a", { startedAt: 3_000 }));
  db.saveContentTrial(runningTrial("trial-b", { startedAt: 2_000 }));
  db.saveContentTrial(runningTrial("trial-c", { startedAt: 2_000 }));
  db.saveContentTrial(runningTrial("trial-d", { startedAt: 1_000 }));

  const first = db.listContentTrialPage({ limit: 2 });
  assert.deepEqual(
    first.map((row) => row.id),
    ["trial-a", "trial-c"],
    "同じ startedAt は後から入れた行が先（rowid の降順）",
  );
  const cursor = first[first.length - 1];
  const second = db.listContentTrialPage({
    limit: 2,
    before: { startedAt: cursor?.startedAt ?? 0, seq: cursor?.seq ?? 0 },
  });
  assert.deepEqual(
    second.map((row) => row.id),
    ["trial-b", "trial-d"],
    "同じ時刻の残りと古い行が続く",
  );
  assert.deepEqual(
    db.listContentTrials().map((row) => row.id),
    ["trial-a", "trial-c", "trial-b", "trial-d"],
  );
  db.close();
});

test("実行中の一覧は running の行だけを返し、種別で絞れる", () => {
  const db = AppDb.open({ storeDir: null });
  db.saveContentTrial(runningTrial("trial-run", { startedAt: 2_000 }));
  db.saveContentTrial(runningTrial("trial-speech", { kind: "speech", startedAt: 1_000 }));
  db.saveContentTrial(runningTrial("trial-done", { state: "succeeded", startedAt: 3_000 }));
  assert.deepEqual(
    db.listRunningContentTrials().map((row) => row.id),
    ["trial-run", "trial-speech"],
  );
  assert.deepEqual(
    db.listRunningContentTrials("image").map((row) => row.id),
    ["trial-run"],
  );
  db.close();
});

test("試行の履歴とキー世代は、未知の新しい版を開いたときの作り直しで残る (not in DROP_TABLES)", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveContentTrial(runningTrial("trial-1"));
    first.advanceContentKeyEpoch();
    first.close();

    // 古いビルド (このテーブルを知らない) が開いて作り直す経路を再現する
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION + 1}`);
    raw.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.equal(reopened.readContentTrial("trial-1")?.prompt, "a cat");
    assert.equal(reopened.readContentKeyEpoch(), 1);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v37 の DB を開くと試行のテーブルとキー世代が足され、既存の行は変わらない", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent(agent("a1"));
    first.close();

    // v37 相当 (試行のテーブルを持たない版) へ落として開き直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE content_trials");
    raw.exec("DROP TABLE content_key_epoch");
    raw.exec("PRAGMA user_version = 37");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.equal(migrated.readContentKeyEpoch(), 0);
    migrated.saveContentTrial(runningTrial("trial-1"));
    assert.equal(migrated.readContentTrial("trial-1")?.state, "running");
    // 既存のエージェントは移行で消えない
    assert.deepEqual(
      migrated
        .listAgents()
        .map((entry) => entry.id)
        .sort(),
      ["a1"],
    );
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("成果物のメタデータは状態と 1 文で書き、容量は succeeded + stored だけを合計する", () => {
  const db = AppDb.open({ storeDir: null });
  const id = "trial-0123456789abcdef01234567";
  db.saveContentTrial(runningTrial(id));
  assert.deepEqual(db.readContentTrialArtifactUsage(), { count: 0, bytes: 0 });

  assert.equal(
    db.finishContentTrial({
      id,
      state: "succeeded",
      failureCode: null,
      failureMessage: null,
      finishedAt: 2_000,
      durationMs: 1_000,
      charged: true,
      artifact: { path: `${id}.png`, bytes: 1_024, format: "png", width: 640, height: 480 },
    }),
    true,
  );
  const row = db.readContentTrial(id);
  assert.equal(row?.artifactState, "stored");
  assert.equal(row?.charged, true);
  assert.deepEqual(row?.artifact, { path: `${id}.png`, bytes: 1_024, format: "png", width: 640, height: 480 });
  assert.deepEqual(db.readContentTrialArtifactUsage(), { count: 1, bytes: 1_024 });

  // 同じ入力の保存済み成功だけを再利用の対象にする
  const reuseBase = {
    kind: "image",
    provider: row?.provider ?? "openrouter",
    model: row?.model ?? "",
    voice: null,
    instructions: null,
    speed: null,
    parameters: null,
    keyEpoch: row?.keyEpoch ?? 0,
  };
  assert.equal(db.findReusableContentTrial({ ...reuseBase, prompt: "a cat" })?.id, id);
  assert.equal(db.findReusableContentTrial({ ...reuseBase, prompt: "a dog" }), undefined);
  // 音声のパラメーターが違う入力は再利用しない（NULL 同士は一致させる）
  assert.equal(db.findReusableContentTrial({ ...reuseBase, prompt: "a cat", voice: "Aoede" }), undefined);

  // 失敗（保存できなかった成功）は容量に数えない
  const failed = "trial-0123456789abcdef01234568";
  db.saveContentTrial(runningTrial(failed, { prompt: "a dog" }));
  db.finishContentTrial({
    id: failed,
    state: "failed",
    failureCode: "storage",
    failureMessage: "保存できない",
    finishedAt: 3_000,
    durationMs: 1_000,
    charged: true,
    artifact: null,
  });
  assert.deepEqual(db.readContentTrialArtifactUsage(), { count: 1, bytes: 1_024 });
  assert.equal(db.findReusableContentTrial({ ...reuseBase, prompt: "a dog" }), undefined);
  db.close();
});

test("v38 の DB を開くと成果物の列が足され、既存の行は課金なし・成果物なしで読める", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveContentTrial(runningTrial("trial-1"));
    first.close();

    // v38 相当（成果物の列を持たない版）へ落として開き直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    for (const column of [
      "charged",
      "artifactPath",
      "artifactBytes",
      "artifactFormat",
      "artifactWidth",
      "artifactHeight",
    ]) {
      raw.exec(`ALTER TABLE content_trials DROP COLUMN ${column}`);
    }
    raw.exec("PRAGMA user_version = 38");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    const row = migrated.readContentTrial("trial-1");
    assert.equal(row?.state, "running");
    assert.equal(row?.charged, false);
    assert.equal(row?.artifactState, "none");
    assert.equal(row?.artifact, null);
    assert.deepEqual(migrated.readContentTrialArtifactUsage(), { count: 0, bytes: 0 });
    // 移行後の行にも成果物を書ける
    assert.equal(
      migrated.finishContentTrial({
        id: "trial-1",
        state: "succeeded",
        failureCode: null,
        failureMessage: null,
        finishedAt: 2_000,
        durationMs: 1_000,
        charged: true,
        artifact: { path: "trial-1.png", bytes: 10, format: "png", width: 1, height: 1 },
      }),
      true,
    );
    assert.equal(migrated.readContentTrial("trial-1")?.artifact?.bytes, 10);
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v39 の DB を開くと音声の列が足され、既存の行は null のスナップショットで読める", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveContentTrial(runningTrial("trial-1"));
    first.close();

    // v39 相当（voice / instructions / speed を持たない版）へ落として開き直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    for (const column of ["voice", "instructions", "speed"]) {
      raw.exec(`ALTER TABLE content_trials DROP COLUMN ${column}`);
    }
    raw.exec("PRAGMA user_version = 39");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    const row = migrated.readContentTrial("trial-1");
    assert.equal(row?.voice, null);
    assert.equal(row?.instructions, null);
    assert.equal(row?.speed, null);
    // 移行後の行には音声のスナップショットを書き、同じ入力の照合に使える
    const id = "trial-0123456789abcdef01234567";
    migrated.saveContentTrial(
      runningTrial(id, { kind: "speech", model: "google/gemini-3.8-flash-tts", voice: "Aoede", speed: 1.1 }),
    );
    migrated.finishContentTrial({
      id,
      state: "succeeded",
      failureCode: null,
      failureMessage: null,
      finishedAt: 2_000,
      durationMs: 1_000,
      charged: true,
      artifact: { path: `${id}.mp3`, bytes: 10, format: "mp3", width: null, height: null },
    });
    const speech = migrated.readContentTrial(id);
    assert.equal(speech?.voice, "Aoede");
    assert.equal(speech?.speed, 1.1);
    assert.equal(
      migrated.findReusableContentTrial({
        kind: "speech",
        provider: "openrouter",
        model: "google/gemini-3.8-flash-tts",
        prompt: "a cat",
        voice: "Aoede",
        instructions: null,
        speed: 1.1,
        parameters: null,
        keyEpoch: speech?.keyEpoch ?? 0,
      })?.id,
      id,
    );
    assert.equal(
      migrated.findReusableContentTrial({
        kind: "speech",
        provider: "openrouter",
        model: "google/gemini-3.8-flash-tts",
        prompt: "a cat",
        voice: "Aoede",
        instructions: null,
        speed: 1.2,
        parameters: null,
        keyEpoch: speech?.keyEpoch ?? 0,
      }),
      undefined,
    );
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v40 の DB を開くと形式メモのテーブルが足され、既存の行は書き換えない", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent(agent("a1"));
    first.saveSpeechFormat("google/gemini-3.8-flash-tts", "pcm");
    first.close();

    // v40 相当（speech_formats を持たない版）へ落として開き直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE speech_formats");
    raw.exec("PRAGMA user_version = 40");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    // 加算移行だけなので既存の行は残り、形式メモは未学習（行なし）から始まる
    assert.deepEqual(
      migrated.listAgents().map((entry) => entry.id),
      ["a1"],
    );
    assert.equal(migrated.readSpeechFormat("google/gemini-3.8-flash-tts"), undefined);
    migrated.saveSpeechFormat("google/gemini-3.8-flash-tts", "pcm");
    assert.equal(migrated.readSpeechFormat("google/gemini-3.8-flash-tts"), "pcm");
    // 同じモデルの再学習は行を増やさず上書きする
    migrated.saveSpeechFormat("google/gemini-3.8-flash-tts", "mp3");
    assert.equal(migrated.readSpeechFormat("google/gemini-3.8-flash-tts"), "mp3");
    migrated.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    assert.deepEqual(
      (check.prepare("SELECT model, format FROM speech_formats").all() as { model: string; format: string }[]).map(
        (row) => [row.model, row.format],
      ),
      [["google/gemini-3.8-flash-tts", "mp3"]],
    );
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("形式メモの壊れた行は未学習として読み、health を落とさない", () => {
  const dir = tempStoreDir();
  try {
    AppDb.open({ storeDir: dir }).close();
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw
      .prepare("INSERT INTO speech_formats (model, format, updatedAt) VALUES (?, ?, ?)")
      .run("google/gemini-3.8-flash-tts", "flac", 1);
    raw.close();

    const db = AppDb.open({ storeDir: dir });
    assert.equal(db.readSpeechFormat("google/gemini-3.8-flash-tts"), undefined);
    assert.equal(db.status().ok, true, "派生データの壊れで health を落としている");
    // 次の学習が行を上書きして直る
    db.saveSpeechFormat("google/gemini-3.8-flash-tts", "pcm");
    assert.equal(db.readSpeechFormat("google/gemini-3.8-flash-tts"), "pcm");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- v41 -> v42: 画像の生成元（別テーブル）と試行の生成元の列 ---

test("v41 の DB を開くと image_settings と content_trials.provider が足され、既存の行は残る", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent(agent("a1"));
    first.saveContentSettings({
      provider: "openrouter",
      imageModel: "openai/gpt-image-2",
      speechModel: null,
      speechVoice: null,
      imageParams: null,
      enabled: true,
      ...storedSecret(1),
    });
    first.saveContentTrial(runningTrial("trial-provider"));
    first.close();

    // v41 相当（image_settings と content_trials.provider を持たない版）へ落として開き直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE image_settings");
    raw.exec("ALTER TABLE content_trials DROP COLUMN provider");
    raw.exec("PRAGMA user_version = 41");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.deepEqual(
      migrated.listAgents().map((entry) => entry.id),
      ["a1"],
    );
    // 行が無い = 既定 (openrouter)。キー削除で消えないよう content_settings とは別の行に持つ
    assert.equal(migrated.readImageSettings(), undefined);
    migrated.saveImageSettings({ provider: "codex", codexParams: null });
    assert.deepEqual(migrated.readImageSettings(), { provider: "codex", codexParams: null });
    // 試行の既存行は NULL = openrouter として読める
    assert.equal(migrated.readContentTrial("trial-provider")?.provider, "openrouter");
    migrated.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    assert.deepEqual(
      (check.prepare("SELECT provider FROM image_settings").all() as { provider: string }[]).map((row) => row.provider),
      ["codex"],
    );
    assert.equal(
      (check.prepare("SELECT provider FROM content_trials WHERE id = 'trial-provider'").get() as { provider: string })
        .provider,
      null,
      "既存の試行の行は書き換えない",
    );
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v42 の DB を開くと content_trials.imageParams が足され、既存の行は未指定として読める", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveContentTrial(runningTrial("trial-params"));
    first.close();

    // v42 相当（imageParams を持たない版）へ落として開き直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("ALTER TABLE content_trials DROP COLUMN imageParams");
    raw.exec("PRAGMA user_version = 42");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.equal(migrated.readContentTrial("trial-params")?.parameters, null, "既存行は NULL = 未指定");
    migrated.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    assert.equal(
      (
        check.prepare("SELECT imageParams FROM content_trials WHERE id = 'trial-params'").get() as {
          imageParams: string | null;
        }
      ).imageParams,
      null,
      "既存の試行の行は書き換えない",
    );
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("画像のパラメータは正規化した JSON で往復し、同じ入力だけを再利用する", () => {
  const db = AppDb.open({ storeDir: null });
  const id = "trial-0123456789abcdef01234567";
  // キーの順序が違うだけの入力が同じ保存値になるように、保存側でキー順を固定する
  db.saveContentTrial(runningTrial(id, { parameters: { seed: 42, aspect_ratio: "1:1" } }));
  db.finishContentTrial({
    id,
    state: "succeeded",
    failureCode: null,
    failureMessage: null,
    finishedAt: 2_000,
    durationMs: 1_000,
    charged: true,
    artifact: { path: `${id}.png`, bytes: 10, format: "png", width: 1, height: 1 },
  });
  assert.deepEqual(db.readContentTrial(id)?.parameters, { aspect_ratio: "1:1", seed: 42 });

  const reuse = (parameters: { aspect_ratio?: string; seed?: number } | null) =>
    db.findReusableContentTrial({
      kind: "image",
      provider: "openrouter",
      model: "openrouter/openai/gpt-image-2",
      prompt: "a cat",
      voice: null,
      instructions: null,
      speed: null,
      parameters,
      keyEpoch: 0,
    })?.id;
  assert.equal(reuse({ aspect_ratio: "1:1", seed: 42 }), id, "キーの順序が違っても同じ入力");
  assert.equal(reuse({ aspect_ratio: "1:1" }), undefined, "パラメータが違えば再利用しない");
  assert.equal(reuse(null), undefined, "未指定の入力はパラメータ付きの実績を再利用しない");

  // 未指定同士（NULL）は一致として再利用できる
  const none = "trial-0123456789abcdef01234568";
  db.saveContentTrial(runningTrial(none, { prompt: "a dog" }));
  db.finishContentTrial({
    id: none,
    state: "succeeded",
    failureCode: null,
    failureMessage: null,
    finishedAt: 3_000,
    durationMs: 1_000,
    charged: true,
    artifact: { path: `${none}.png`, bytes: 10, format: "png", width: 1, height: 1 },
  });
  assert.equal(
    db.findReusableContentTrial({
      kind: "image",
      provider: "openrouter",
      model: "openrouter/openai/gpt-image-2",
      prompt: "a dog",
      voice: null,
      instructions: null,
      speed: null,
      parameters: null,
      keyEpoch: 0,
    })?.id,
    none,
  );
  db.close();
});

test("壊れた imageParams は未指定へ落とさず、行の破損として例外にする", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveContentTrial(runningTrial("trial-broken"));
    first.saveContentTrial(runningTrial("trial-shape"));
    first.close();

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    for (const [value, id] of [
      ["{not json", "trial-broken"],
      ['{"seed":"42"}', "trial-shape"],
    ] as const) {
      raw.prepare("UPDATE content_trials SET imageParams = ? WHERE id = ?").run(value, id);
    }
    raw.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.throws(() => reopened.readContentTrial("trial-broken"), /content_trials\.imageParams is not valid JSON/);
    assert.throws(
      () => reopened.readContentTrial("trial-shape"),
      /content_trials\.imageParams is not a valid parameters object/,
    );
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_settings は 1 行の upsert で、codexParams をそのまま往復する", () => {
  const db = AppDb.open({ storeDir: null });
  db.saveImageSettings({ provider: "codex", codexParams: '{"quality":"low"}' });
  assert.deepEqual(db.readImageSettings(), { provider: "codex", codexParams: '{"quality":"low"}' });
  db.saveImageSettings({ provider: "openrouter", codexParams: '{"quality":"low"}' });
  assert.deepEqual(db.readImageSettings(), { provider: "openrouter", codexParams: '{"quality":"low"}' });
  db.saveImageSettings({ provider: "openrouter", codexParams: null });
  assert.deepEqual(db.readImageSettings(), { provider: "openrouter", codexParams: null });
  db.close();
});

/** 既定を持つ content_settings の行。他の列は往復の検査に要る最小だけを埋める */
function contentRow(overrides: Partial<ContentSettingsRow> = {}): ContentSettingsRow {
  return {
    provider: "openrouter",
    imageModel: "openai/gpt-image-2",
    speechModel: null,
    speechVoice: null,
    enabled: true,
    imageParams: null,
    ...storedSecret(1),
    ...overrides,
  };
}

test("v43 の DB を開くと content_settings.imageParams が足され、既存行は既定なしのまま読める", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveContentSettings(contentRow());
    first.close();

    // v43 相当（content_settings.imageParams を持たない版）へ落として開き直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("ALTER TABLE content_settings DROP COLUMN imageParams");
    raw.exec("PRAGMA user_version = 43");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.equal(migrated.readContentSettings()?.imageParams, null, "既存行は NULL = 既定なし");
    migrated.saveContentSettings(
      contentRow({ imageParams: { "openai/gpt-image-2": { aspect_ratio: "16:9", seed: 7 } } }),
    );
    migrated.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    assert.equal(
      (
        check.prepare("SELECT imageParams FROM content_settings WHERE id = 1").get() as {
          imageParams: string | null;
        }
      ).imageParams,
      '{"openai/gpt-image-2":{"aspect_ratio":"16:9","seed":7}}',
    );
    check.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.readContentSettings()?.imageParams, {
      "openai/gpt-image-2": { aspect_ratio: "16:9", seed: 7 },
    });
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v44 の DB を開くと git_settings が足され、初期 identity から保存できる", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.close();

    // v44 相当（git_settings を持たない版）へ落として開き直す
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE git_settings");
    raw.exec("PRAGMA user_version = 44");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.deepEqual(migrated.readGitSettings(), {
      userName: "u7agent",
      userEmail: "u7agent@example.com",
    });
    migrated.saveGitSettings({ userName: "u7agent2", userEmail: "u7agent2@example.com" });
    migrated.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    assert.ok(tableNames(check).includes("git_settings"));
    check.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.deepEqual(reopened.readGitSettings(), { userName: "u7agent2", userEmail: "u7agent2@example.com" });
    // 明示的に消した行は再起動で戻らない (初期値は移行時の 1 回だけ)
    reopened.clearGitSettings();
    reopened.close();
    const cleared = AppDb.open({ storeDir: dir });
    assert.equal(cleared.readGitSettings(), undefined);
    cleared.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v45 の DB は既存の git identity を初期値で上書きしない", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveGitSettings({ userName: "custom", userEmail: "custom@example.com" });
    first.close();

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("PRAGMA user_version = 45");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.deepEqual(migrated.readGitSettings(), { userName: "custom", userEmail: "custom@example.com" });
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("画像パラメータの既定はモデルごとに往復し、空の map と NULL を区別する", () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    // 未設定は NULL。保存し直しても消えない
    db.saveContentSettings(contentRow());
    assert.equal(db.readContentSettings()?.imageParams, null);

    db.saveContentSettings(
      contentRow({
        imageParams: {
          "openai/gpt-image-2": { aspect_ratio: "16:9", seed: 7 },
          "black-forest-labs/flux.2-max": { quality: "high" },
        },
      }),
    );
    assert.deepEqual(db.readContentSettings()?.imageParams, {
      "openai/gpt-image-2": { aspect_ratio: "16:9", seed: 7 },
      "black-forest-labs/flux.2-max": { quality: "high" },
    });
    // 別の列の更新（キーの上書き）でも既定を消さない
    db.saveContentSettings(
      contentRow({ imageParams: db.readContentSettings()?.imageParams ?? null, ...storedSecret(2) }),
    );
    assert.deepEqual(Object.keys(db.readContentSettings()?.imageParams ?? {}), [
      "openai/gpt-image-2",
      "black-forest-labs/flux.2-max",
    ]);

    // 全モデルの既定を消した状態（空の map）は `{}` として保存し、NULL と区別する
    db.saveContentSettings(contentRow({ imageParams: {} }));
    assert.deepEqual(db.readContentSettings()?.imageParams, {});
    db.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(
      (
        check.prepare("SELECT imageParams FROM content_settings WHERE id = 1").get() as {
          imageParams: string | null;
        }
      ).imageParams,
      "{}",
    );
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("壊れた content_settings.imageParams は既定なしへ落とさず、行の破損として例外にする", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveContentSettings(contentRow());
    first.close();

    for (const value of [
      "{not json",
      '["1:1"]',
      '{"openai/gpt-image-2":"16:9"}',
      '{"openai/gpt-image-2":{"seed":"42"}}',
    ]) {
      const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
      raw.prepare("UPDATE content_settings SET imageParams = ? WHERE id = 1").run(value);
      raw.close();
      const reopened = AppDb.open({ storeDir: dir });
      // 行の破損は理由を固定文言にして 503 へ寄せる（保存値の断片を例外文言へ出さない）
      assert.throws(
        () => reopened.readContentSettings(),
        (error: Error) => error.message.endsWith("app secret query failed"),
        value,
      );
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new db has the voice input settings table and keeps the key across reopen", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    const saved = encryptedSecret("voice_input_settings", "apiKey", "sk-voice-dummy-key-0123456789");
    first.saveVoiceInputSettings(saved);
    assertSameSecret(first.readVoiceInputSettings(), saved);
    first.close();

    const second = AppDb.open({ storeDir: dir });
    const stored = second.readVoiceInputSettings();
    assert.ok(stored);
    assert.equal(testAppCipher().decrypt("voice_input_settings", "apiKey", stored), "sk-voice-dummy-key-0123456789");
    // 削除は冪等（未設定でも false を返すだけで失敗しない）
    assert.equal(second.deleteVoiceInputSettings(), true);
    assert.equal(second.readVoiceInputSettings(), undefined);
    assert.equal(second.deleteVoiceInputSettings(), false);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the v48 -> v49 migration creates only the voice input settings table", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent(agent("a1"));
    first.close();

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE voice_input_settings");
    raw.exec("PRAGMA user_version = 48");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    const saved = encryptedSecret("voice_input_settings", "apiKey", "sk-voice-dummy-key-0123456789");
    migrated.saveVoiceInputSettings(saved);
    assertSameSecret(migrated.readVoiceInputSettings(), saved);
    assert.deepEqual(migrated.listAgents(), [agent("a1")], "既存の行を増減させない");
    assert.deepEqual(migrated.readGitSettings(), { userName: "u7agent", userEmail: "u7agent@example.com" });
    migrated.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    assert.ok(tableNames(check).includes("voice_input_settings"));
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the v48 -> v49 migration does not revive a git identity deleted at v48", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    // 設定 → Git の DELETE で行を消した v48 の DB を再現する
    first.clearGitSettings();
    first.close();

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE voice_input_settings");
    raw.exec("PRAGMA user_version = 48");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.equal(migrated.readGitSettings(), undefined, "v48 で削除した行を移行で復活させない");
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrating a pre-v46 db still seeds the default git identity", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.clearGitSettings();
    first.close();

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE voice_input_settings");
    raw.exec("PRAGMA user_version = 45");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.deepEqual(migrated.readGitSettings(), { userName: "u7agent", userEmail: "u7agent@example.com" });
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opening a newer schema recreates the app tables without dropping the voice input key", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    const saved = encryptedSecret("voice_input_settings", "apiKey", "sk-voice-dummy-key-0123456789");
    first.saveVoiceInputSettings(saved);
    first.close();

    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION + 1}`);
    raw.close();

    const recreated = AppDb.open({ storeDir: dir });
    // 新しい版を開いた #recreate(false) でも、DROP_TABLES に入れていないテーブルは残る
    assertSameSecret(recreated.readVoiceInputSettings(), saved);
    recreated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an undecryptable voice input row reads as stored but unusable and keeps health ok", async () => {
  const dir = tempStoreDir();
  try {
    const db = AppDb.open({ storeDir: dir });
    db.saveVoiceInputSettings(storedSecret(99));
    const retained: string[] = [];
    const service = new VoiceInputSettingsService({
      db,
      runtimeAvailable: true,
      retainSecret: (value) => retained.push(value),
      maskError: (text) => text,
      appCipher: testAppCipher(),
    });
    await service.applyStored();
    const settings = service.settings();
    assert.equal(settings.keyStored, true);
    assert.equal(settings.keyAvailable, false);
    assert.equal(settings.keyEvaluated, true);
    assert.equal(settings.keyErrorMessage, APP_SECRET_DECRYPT_FAILED_MESSAGE);
    assert.deepEqual(retained, [], "復号できなかった値をマスカーへ足さない");
    // 行の破損は health を落とさない（再登録の案内で回復できる）
    assert.deepEqual(db.status(), { path: join(dir, APP_DB_FILENAME), ok: true });
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the v51 -> v52 migration imports existing uploaded agent icons into agent_icons once", () => {
  const dir = tempStoreDir();
  const makeWebp = (byte: number) => {
    const body = Buffer.alloc(32, byte);
    body.write("RIFF", 0, "latin1");
    body.write("WEBP", 8, "latin1");
    return `data:image/webp;base64,${body.toString("base64")}`;
  };
  const iconA = makeWebp(1);
  const iconB = makeWebp(2);
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent({ id: "a1", name: "A1", description: "", systemPrompt: "", icon: iconA });
    first.saveAgent({ id: "a2", name: "A2", description: "", systemPrompt: "", icon: iconA });
    first.saveAgent({ id: "a3", name: "A3", description: "", systemPrompt: "", icon: iconB });
    first.saveAgent({ id: "a4", name: "A4", description: "", systemPrompt: "", icon: "preset:lantern-explorer" });
    first.saveAgent({ id: "a5", name: "A5", description: "", systemPrompt: "", icon: "data:image/webp;base64,AAAA" });
    first.saveAgent({ id: "a6", name: "A6", description: "", systemPrompt: "" });
    first.close();

    // v51 相当の状態を再現してから再オープンする
    const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
    raw.exec("DROP TABLE agent_icons");
    raw.exec("PRAGMA user_version = 51");
    raw.close();

    const migrated = AppDb.open({ storeDir: dir });
    const icons = migrated.listAgentIcons();
    assert.equal(icons.length, 2, "有効なアップロード画像だけを重複排除して取り込む");
    assert.deepEqual(new Set(icons.map((row) => row.dataUrl)), new Set([iconA, iconB]));

    // v52 以降に削除したストックは再オープンしても復活しない
    assert.equal(migrated.deleteAgentIcon(icons[0]!.id), true);
    migrated.close();

    const reopened = AppDb.open({ storeDir: dir });
    assert.equal(reopened.listAgentIcons().length, 1);
    reopened.close();

    const check = new DatabaseSync(join(dir, APP_DB_FILENAME));
    assert.equal(Number(check.prepare("PRAGMA user_version").get()?.user_version), APP_DB_SCHEMA_VERSION);
    assert.ok(tableNames(check).includes("agent_icons"));
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v57 の DB に通信モードの列を足し、既存のエージェントは確認のまま読む", () => {
  const dir = tempStoreDir();
  try {
    const first = AppDb.open({ storeDir: dir });
    first.saveAgent({ id: "a1", name: "a", description: "", systemPrompt: "" });
    first.close();
    const old = new DatabaseSync(join(dir, APP_DB_FILENAME));
    old.exec("ALTER TABLE agents DROP COLUMN networkApproval; PRAGMA user_version = 57");
    old.close();

    const migrated = AppDb.open({ storeDir: dir });
    assert.equal(migrated.getAgent("a1")?.networkApproval, undefined);
    migrated.saveAgent({ id: "a1", name: "a", description: "", systemPrompt: "", networkApproval: "auto" });
    assert.equal(migrated.getAgent("a1")?.networkApproval, "auto");
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

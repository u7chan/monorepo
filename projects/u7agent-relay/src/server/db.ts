import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AssetKind, RunAsset } from "./assets";
import type { ConnectionTarget } from "./targets";

export type ConnectionRecord = {
  id: string;
  name: string;
  origin: string;
  sessionId: string;
  spaceId: string;
  createdAt: number;
  updatedAt: number;
};

export type ApiKeyRecord = {
  id: string;
  connectionId: string;
  name: string;
  prefix: string;
  /** 照合にだけ使う。管理 API の KeyView には載せない。 */
  hash: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
  /** 画像本体は載せない。一覧のたびに全キー分を読まないため、本体は getKeyIcon で取る。 */
  icon: KeyIconState | null;
};

export type KeyIconState = {
  updatedAt: number;
  /** 最後の反映が成功したか。まだ試していないときは false で、lastError は null。 */
  uploaded: boolean;
  lastError: string | null;
};

export type RunStatus = "running" | "awaiting_answer" | "completed" | "stopped" | "error";

export type RunRecord = {
  runId: string;
  connectionId: string;
  keyId: string;
  status: RunStatus;
  text: string | null;
  error: string | null;
  sessionUrl: string;
  createdAt: number;
  updatedAt: number;
};

/** 管理 API の表示用。接続先 URL は返さない。 */
export type RunView = {
  runId: string;
  connectionId: string;
  keyId: string;
  status: RunStatus;
  text: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  keyName: string | null;
};

/** 最後に使った時刻の書き込みは、この間隔より細かくしない。読み取りのたびに書くと WAL が太る。 */
const TOUCH_INTERVAL_MS = 60_000;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS connections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    origin TEXT NOT NULL,
    session_id TEXT NOT NULL,
    space_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (origin, session_id, space_id)
  );

  CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS api_keys_connection ON api_keys (connection_id);

  CREATE TABLE IF NOT EXISTS key_icons (
    key_id TEXT PRIMARY KEY REFERENCES api_keys (id) ON DELETE CASCADE,
    icon TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    last_attempt_ok INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
  );

  CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    key_id TEXT NOT NULL,
    status TEXT NOT NULL,
    text TEXT,
    error TEXT,
    session_url TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS runs_connection ON runs (connection_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS run_assets (
    run_id TEXT NOT NULL REFERENCES runs (run_id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    kind TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    PRIMARY KEY (run_id, path)
  );

  CREATE INDEX IF NOT EXISTS run_assets_run ON run_assets (run_id, ordinal);
`;

type ConnectionRow = {
  id: string;
  name: string;
  origin: string;
  session_id: string;
  space_id: string;
  created_at: number;
  updated_at: number;
};

type KeyRow = {
  id: string;
  connection_id: string;
  name: string;
  prefix: string;
  hash: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
  icon_updated_at: number | null;
  icon_attempt_ok: number | null;
  icon_error: string | null;
};

type RunRow = {
  run_id: string;
  connection_id: string;
  key_id: string;
  status: string;
  text: string | null;
  error: string | null;
  session_url: string;
  created_at: number;
  updated_at: number;
};

type RunAssetRow = {
  path: string;
  kind: string;
};

const KEY_SELECT = `
  SELECT api_keys.*, key_icons.updated_at AS icon_updated_at,
         key_icons.last_attempt_ok AS icon_attempt_ok, key_icons.last_error AS icon_error
  FROM api_keys LEFT JOIN key_icons ON key_icons.key_id = api_keys.id`;

const RUN_STATUSES = new Set<RunStatus>(["running", "awaiting_answer", "completed", "stopped", "error"]);
const ASSET_KINDS = new Set<AssetKind>(["image", "audio", "html", "text"]);

function toConnection(row: ConnectionRow): ConnectionRecord {
  return {
    id: row.id,
    name: row.name,
    origin: row.origin,
    sessionId: row.session_id,
    spaceId: row.space_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toKey(row: KeyRow): ApiKeyRecord {
  return {
    id: row.id,
    connectionId: row.connection_id,
    name: row.name,
    prefix: row.prefix,
    hash: row.hash,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    icon:
      row.icon_updated_at === null
        ? null
        : { updatedAt: row.icon_updated_at, uploaded: row.icon_attempt_ok === 1, lastError: row.icon_error },
  };
}

function toRun(row: RunRow): RunRecord {
  return {
    runId: row.run_id,
    connectionId: row.connection_id,
    keyId: row.key_id,
    status: RUN_STATUSES.has(row.status as RunStatus) ? (row.status as RunStatus) : "error",
    text: row.text,
    error: row.error,
    sessionUrl: row.session_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function openDatabase(dataDir: string): Database {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  const database = new Database(join(dataDir, "relay.sqlite"), { create: true });

  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA foreign_keys = ON");
  database.exec(SCHEMA);

  return database;
}

export function createStore(database: Database) {
  const listConnectionsQuery = database.query<ConnectionRow, []>("SELECT * FROM connections ORDER BY created_at DESC");
  const getConnectionQuery = database.query<ConnectionRow, [string]>("SELECT * FROM connections WHERE id = ?");
  const findConnectionQuery = database.query<ConnectionRow, [string, string, string]>(
    "SELECT * FROM connections WHERE origin = ? AND session_id = ? AND space_id = ?",
  );
  const insertConnectionQuery = database.query(
    `INSERT INTO connections (id, name, origin, session_id, space_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateConnectionQuery = database.query(
    "UPDATE connections SET name = ?, origin = ?, session_id = ?, space_id = ?, updated_at = ? WHERE id = ?",
  );
  const deleteConnectionQuery = database.query("DELETE FROM connections WHERE id = ?");

  const listKeysQuery = database.query<KeyRow, []>(`${KEY_SELECT} ORDER BY api_keys.created_at DESC`);
  const getKeyQuery = database.query<KeyRow, [string]>(`${KEY_SELECT} WHERE api_keys.id = ?`);
  const findKeyQuery = database.query<KeyRow, [string]>(`${KEY_SELECT} WHERE api_keys.hash = ?`);
  const isActiveKeyQuery = database.query<{ ok: number }, [string, string]>(
    "SELECT 1 AS ok FROM api_keys WHERE id = ? AND connection_id = ? AND revoked_at IS NULL",
  );
  const findActiveKeyQuery = database.query<KeyRow, [string]>(
    `${KEY_SELECT} WHERE api_keys.hash = ? AND api_keys.revoked_at IS NULL`,
  );
  const insertKeyQuery = database.query(
    `INSERT INTO api_keys (id, connection_id, name, prefix, hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const touchKeyQuery = database.query("UPDATE api_keys SET last_used_at = ? WHERE id = ?");
  const revokeKeyQuery = database.query("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL");
  const deleteKeyQuery = database.query("DELETE FROM api_keys WHERE id = ?");
  const countKeysQuery = database.query<{ count: number }, [string]>(
    "SELECT COUNT(*) AS count FROM api_keys WHERE connection_id = ?",
  );

  const getKeyIconQuery = database.query<{ icon: string }, [string]>("SELECT icon FROM key_icons WHERE key_id = ?");
  const setKeyIconQuery = database.query(
    `INSERT INTO key_icons (key_id, icon, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key_id) DO UPDATE SET
       icon = excluded.icon, updated_at = excluded.updated_at, last_attempt_ok = 0, last_error = NULL`,
  );
  const deleteKeyIconQuery = database.query("DELETE FROM key_icons WHERE key_id = ?");
  // 送信中に差し替えられた画像へ、古い画像の結果を書かない。
  const recordKeyIconAttemptQuery = database.query(
    "UPDATE key_icons SET last_attempt_ok = ?, last_error = ? WHERE key_id = ? AND icon = ?",
  );

  const insertRunQuery = database.query(
    `INSERT INTO runs (run_id, connection_id, key_id, status, text, error, session_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const getRunQuery = database.query<RunRow, [string]>("SELECT * FROM runs WHERE run_id = ?");
  const updateRunQuery = database.query(
    "UPDATE runs SET status = ?, text = ?, error = ?, updated_at = ? WHERE run_id = ?",
  );
  // 非同期の照会結果を書き戻すとき、その間に返信 API が終端状態を保存していたら上書きしない。
  const updatePendingRunQuery = database.query(
    `UPDATE runs SET status = ?, text = ?, error = ?, updated_at = ?
     WHERE run_id = ? AND status IN ('running', 'awaiting_answer')`,
  );
  const getRunAssetsQuery = database.query<RunAssetRow, [string]>(
    "SELECT path, kind FROM run_assets WHERE run_id = ? ORDER BY ordinal ASC",
  );
  const deleteRunAssetsQuery = database.query("DELETE FROM run_assets WHERE run_id = ?");
  const insertRunAssetQuery = database.query(
    "INSERT OR IGNORE INTO run_assets (run_id, path, kind, ordinal) VALUES (?, ?, ?, ?)",
  );
  // 状態更新と assets の置き換えを 1 トランザクションに閉じる。更新が 0 行なら assets も書かない。
  const completeRunTx = database.transaction(
    (
      runId: string,
      status: RunStatus,
      text: string | null,
      error: string | null,
      assets: RunAsset[],
      at: number,
    ): boolean => {
      const changes = updatePendingRunQuery.run(status, text, error, at, runId).changes;

      if (changes === 0) {
        return false;
      }

      deleteRunAssetsQuery.run(runId);

      for (const [ordinal, asset] of assets.entries()) {
        insertRunAssetQuery.run(runId, asset.path, asset.kind, ordinal);
      }

      return true;
    },
  );
  // 一覧に本文を全部載せない。GUI のプレビューに必要な先頭だけを返し、応答サイズを抑える。
  const listRunsQuery = database.query<Omit<RunRow, "session_url"> & { key_name: string | null }, [number]>(
    `SELECT runs.run_id, runs.connection_id, runs.key_id, runs.status,
            substr(runs.text, 1, 200) AS text, runs.error,
            runs.created_at, runs.updated_at, api_keys.name AS key_name
     FROM runs LEFT JOIN api_keys ON api_keys.id = runs.key_id
     ORDER BY runs.created_at DESC LIMIT ?`,
  );
  const deleteRunsByConnectionQuery = database.query("DELETE FROM runs WHERE connection_id = ?");
  const pruneRunsQuery = database.query("DELETE FROM runs WHERE created_at < ?");
  const listPendingRunsQuery = database.query<RunRow, []>(
    `SELECT * FROM runs
     WHERE status IN ('running', 'awaiting_answer')
     ORDER BY created_at ASC`,
  );
  const listPendingRunsForConnectionQuery = database.query<RunRow, [string]>(
    `SELECT * FROM runs
     WHERE connection_id = ? AND status IN ('running', 'awaiting_answer')
     ORDER BY created_at ASC`,
  );
  const connectionExistsQuery = database.query<{ ok: number }, [string]>(
    "SELECT 1 AS ok FROM connections WHERE id = ?",
  );

  const deleteConnectionTx = database.transaction((id: string) => {
    deleteRunsByConnectionQuery.run(id);
    // api_keys は ON DELETE CASCADE。runs は鍵を消しても履歴を読めるよう、接続単位でだけ消す。
    deleteConnectionQuery.run(id);
  });

  return {
    close: () => database.close(),

    listConnections(): ConnectionRecord[] {
      return listConnectionsQuery.all().map(toConnection);
    },

    getConnection(id: string): ConnectionRecord | null {
      const row = getConnectionQuery.get(id);

      return row ? toConnection(row) : null;
    },

    findConnection(target: ConnectionTarget): ConnectionRecord | null {
      const row = findConnectionQuery.get(target.origin, target.sessionId, target.spaceId);

      return row ? toConnection(row) : null;
    },

    insertConnection(record: ConnectionRecord): void {
      insertConnectionQuery.run(
        record.id,
        record.name,
        record.origin,
        record.sessionId,
        record.spaceId,
        record.createdAt,
        record.updatedAt,
      );
    },

    updateConnection(id: string, name: string, target: ConnectionTarget, now: number): void {
      updateConnectionQuery.run(name, target.origin, target.sessionId, target.spaceId, now, id);
    },

    deleteConnection(id: string): void {
      deleteConnectionTx(id);
    },

    listKeys(): ApiKeyRecord[] {
      return listKeysQuery.all().map(toKey);
    },

    getKey(id: string): ApiKeyRecord | null {
      const row = getKeyQuery.get(id);

      return row ? toKey(row) : null;
    },

    /** ハッシュは token から作る。revoked の行も返し、呼び出し側が状態を区別できるようにする。 */
    findKeyByHash(hash: string): ApiKeyRecord | null {
      const row = findKeyQuery.get(hash);

      return row ? toKey(row) : null;
    },

    findActiveKeyByHash(hash: string): ApiKeyRecord | null {
      const row = findActiveKeyQuery.get(hash);

      return row ? toKey(row) : null;
    },

    insertKey(record: Omit<ApiKeyRecord, "lastUsedAt" | "revokedAt" | "icon">): void {
      insertKeyQuery.run(record.id, record.connectionId, record.name, record.prefix, record.hash, record.createdAt);
    },

    touchKey(id: string, now: number): void {
      const row = getKeyQuery.get(id);

      if (!row || (row.last_used_at !== null && now - row.last_used_at < TOUCH_INTERVAL_MS)) {
        return;
      }

      touchKeyQuery.run(now, id);
    },

    revokeKey(id: string, now: number): boolean {
      return revokeKeyQuery.run(now, id).changes > 0;
    },

    deleteKey(id: string): boolean {
      return deleteKeyQuery.run(id).changes > 0;
    },

    getKeyIcon(keyId: string): string | null {
      return getKeyIconQuery.get(keyId)?.icon ?? null;
    },

    setKeyIcon(keyId: string, icon: string, now: number): void {
      setKeyIconQuery.run(keyId, icon, now);
    },

    deleteKeyIcon(keyId: string): void {
      deleteKeyIconQuery.run(keyId);
    },

    recordKeyIconAttempt(keyId: string, icon: string, error: string | null): void {
      recordKeyIconAttemptQuery.run(error === null ? 1 : 0, error, keyId, icon);
    },

    countKeys(connectionId: string): number {
      return countKeysQuery.get(connectionId)?.count ?? 0;
    },

    /** 接続先がすでに消えていれば挿入しない。上流の応答待ちの間に削除された場合の取りこぼしを防ぐ。 */
    insertRun(record: Omit<RunRecord, "text" | "error">): boolean {
      if (!connectionExistsQuery.get(record.connectionId)) {
        return false;
      }

      insertRunQuery.run(
        record.runId,
        record.connectionId,
        record.keyId,
        record.status,
        null,
        null,
        record.sessionUrl,
        record.createdAt,
        record.updatedAt,
      );

      return true;
    },

    getRun(runId: string): RunRecord | null {
      const row = getRunQuery.get(runId);

      return row ? toRun(row) : null;
    },

    updateRun(runId: string, status: RunStatus, text: string | null, error: string | null, now: number): void {
      updateRunQuery.run(status, text, error, now, runId);
    },

    /** 非終端の行だけを更新する。照会中に返信 API が保存した結果を壊さないため。 */
    updatePendingRun(
      runId: string,
      status: RunStatus,
      text: string | null,
      error: string | null,
      now: number,
    ): boolean {
      return updatePendingRunQuery.run(status, text, error, now, runId).changes > 0;
    },

    /** 状態更新と assets の置き換えを 1 トランザクションで行う。既に終端なら false。 */
    completeRun(
      runId: string,
      status: RunStatus,
      text: string | null,
      error: string | null,
      assets: RunAsset[],
      now: number,
    ): boolean {
      return completeRunTx(runId, status, text, error, assets, now);
    },

    getRunAssets(runId: string): RunAsset[] {
      return getRunAssetsQuery.all(runId).flatMap((row) => {
        const kind = row.kind as AssetKind;

        return ASSET_KINDS.has(kind) ? [{ path: row.path, kind }] : [];
      });
    },

    listRuns(limit: number): RunView[] {
      return listRunsQuery.all(limit).map((row) => ({
        runId: row.run_id,
        connectionId: row.connection_id,
        keyId: row.key_id,
        status: RUN_STATUSES.has(row.status as RunStatus) ? (row.status as RunStatus) : "error",
        text: row.text,
        error: row.error,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        keyName: row.key_name,
      }));
    },

    listPendingRuns(): RunRecord[] {
      return listPendingRunsQuery.all().map(toRun);
    },

    listPendingRunsForConnection(connectionId: string): RunRecord[] {
      return listPendingRunsForConnectionQuery.all(connectionId).map(toRun);
    },

    isKeyActiveForConnection(keyId: string, connectionId: string): boolean {
      return isActiveKeyQuery.get(keyId, connectionId) !== null;
    },

    /** 実行履歴は監査用に残すが、無期限には増やさない。起動時に古い行だけ消す。 */
    pruneRuns(before: number): number {
      return pruneRunsQuery.run(before).changes;
    },
  };
}

export type Store = ReturnType<typeof createStore>;

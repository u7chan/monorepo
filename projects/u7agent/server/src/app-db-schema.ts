/**
 * `u7agent.db` のテーブル定義と移行 (DDL と移行 SQL のみ、docs/persistence.md)。
 * 接続・トランザクション境界・エラー扱い (503 / 文言マスク / 保存値エラー) は `AppDb` が持つ。
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isValidUploadedIconDataUrl } from "./agent-icon";
import { jsonArrayColumn, text, type Row } from "./db-values";
import { DEFAULT_GIT_IDENTITY } from "./git-identity";
import { AGENT_PROMPT_LIMIT, AGENT_UPLOADED_ICONS_MAX, PROMPT_LABEL_MAX, PROMPT_TEXT_MAX } from "./schema";

/** テーブル定義を変えたら上げる。新規作成と加算移行はこの版へ揃え、未知の版は作り直す */
export const APP_DB_SCHEMA_VERSION = 62;

// 既存 DB のテーブル再構築を避けるため旧 mention 列は残し、現行アプリからは参照しない。
/**
 * `IF NOT EXISTS` で定義を 1 つに保ち、新規作成と加算移行の両方から使う
 * (加算移行では既存の agents / skills を消さない)。
 */
const NOTIFICATION_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS notification_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL,
  askUser INTEGER NOT NULL DEFAULT 1,
  webhookCiphertext BLOB,
  webhookNonce BLOB,
  webhookKeyVersion INTEGER,
  baseUrl TEXT,
  mention TEXT NOT NULL,
  lastResult TEXT
);
`;

/** Web 通知の署名鍵 (1 行)。秘密鍵だけを暗号化する。作り直すと既存の購読は使えなくなる */
const PUSH_KEYS_TABLE = `
CREATE TABLE IF NOT EXISTS push_keys (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  publicKey  TEXT NOT NULL,
  ciphertext BLOB NOT NULL,
  nonce      BLOB NOT NULL,
  keyVersion INTEGER NOT NULL
);
`;

/** Web 通知を受け取る端末。id は endpoint のハッシュで、endpoint と鍵は暗号文だけを持つ */
const PUSH_SUBSCRIPTIONS_TABLE = `
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL,
  nonce      BLOB NOT NULL,
  keyVersion INTEGER NOT NULL,
  updatedAt  INTEGER NOT NULL,
  lastResult TEXT
);
`;

/**
 * 除外名は JSON 配列テキストで、**行が無い = 未設定**（実効値は既定）。
 * 明示空（`[]`）と区別するため、既定へ戻すときは行ごと消す。
 */
const ARCHIVE_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS archive_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  excludeNames TEXT NOT NULL
);
`;

/**
 * プロバイダー API キー (1 行 1 provider)。値は AEAD 暗号文のみで平文列を持たない。
 * SQL 文字列へ埋め込まず必ずバインドして渡す。
 */
const PROVIDER_CREDENTIALS_TABLE = `
CREATE TABLE IF NOT EXISTS provider_credentials (
  provider   TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL,
  nonce      BLOB NOT NULL,
  keyVersion INTEGER NOT NULL,
  updatedAt  INTEGER NOT NULL
);
`;

/**
 * 利用可能なモデルは JSON 配列テキストで、**行が無い = 未設定**。
 * 空配列も未設定 (制限なし) へ正規化するため、両方が null の保存は行ごと消す。
 */
const MODEL_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS model_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  allowedModels TEXT,
  defaultModel TEXT,
  defaultThinkingLevel TEXT
);
`;

/**
 * provider に紐づく人間用メモで、**行が無い = 未設定**。
 * credential とは別テーブルにし、キーの登録有無 (managed) とメモを混ぜない。
 */
const PROVIDER_MEMOS_TABLE = `
CREATE TABLE IF NOT EXISTS provider_memos (
  provider TEXT PRIMARY KEY,
  memo     TEXT NOT NULL
);
`;

/**
 * カスタムプロバイダー (1 行 1 provider / 1 model、行なし = 未登録)。定義と暗号文を同居し、`reasoningMode` NULL = 指定なし (`reasoningLevels` は段階指定時のみ)。
 * `DROP_TABLES` 対象だが、加算移行では他テーブルの行を消さずに `CREATE TABLE IF NOT EXISTS` で合流させる。
 */
const CUSTOM_PROVIDERS_TABLE = `
CREATE TABLE IF NOT EXISTS custom_providers (
  provider      TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  baseUrl       TEXT NOT NULL,
  modelId       TEXT NOT NULL,
  contextWindow INTEGER NOT NULL,
  maxTokens     INTEGER NOT NULL,
  ciphertext    BLOB NOT NULL,
  nonce         BLOB NOT NULL,
  keyVersion    INTEGER NOT NULL,
  reasoningMode   TEXT,
  reasoningLevels TEXT
);
`;

/**
 * コンテンツ生成の設定 (1 行 / 行なし = 未設定)。キー流用を防ぐため `provider_credentials` と分離 (docs/image-generation.md)。
 * 暗号文 3 列 NULL = キー未設定、`speechModel`/`speechVoice` NULL = 既定 (docs/speech-generation.md)、`imageParams` NULL = 既定なし (空 map と区別)。
 */
const CONTENT_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS content_settings (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  provider    TEXT NOT NULL,
  imageModel  TEXT NOT NULL,
  speechModel TEXT,
  speechVoice TEXT,
  enabled     INTEGER NOT NULL DEFAULT 1,
  ciphertext  BLOB,
  nonce       BLOB,
  keyVersion  INTEGER,
  imageParams TEXT
);
`;

/**
 * 試行ジョブ履歴 (自動削除なし / `state` 終端は不変で `running` からのみ遷移: docs/api-settings.md)。キーは持たず `keyEpoch` のみ。
 * 実体は `<storeDir>/trials` (容量は `succeeded` & `stored` の合計)、音声照合は 3 列 (画像は NULL)、`provider` NULL = openrouter、`DROP_TABLES` 非対象 (migrate で合流)。
 */
const CONTENT_TRIALS_TABLE = `
CREATE TABLE IF NOT EXISTS content_trials (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL,
  model          TEXT NOT NULL,
  prompt         TEXT NOT NULL,
  voice          TEXT,
  instructions   TEXT,
  speed          REAL,
  imageParams    TEXT,
  state          TEXT NOT NULL,
  keyEpoch       INTEGER NOT NULL,
  artifactState  TEXT NOT NULL,
  charged        INTEGER NOT NULL DEFAULT 0,
  artifactPath   TEXT,
  artifactBytes  INTEGER,
  artifactFormat TEXT,
  artifactWidth  INTEGER,
  artifactHeight INTEGER,
  failureCode    TEXT,
  failureMessage TEXT,
  startedAt      INTEGER NOT NULL,
  finishedAt     INTEGER,
  durationMs     INTEGER,
  provider       TEXT
);
CREATE INDEX IF NOT EXISTS content_trials_started ON content_trials (startedAt);
`;

/**
 * コンテンツ生成 API キーの世代 (行なし = 0)。`content_settings` はキー削除で行ごと消えるため分離する。
 * 世代が戻ると旧キー実績が現在の証拠に見えるため `DROP_TABLES` 非対象。
 */
const CONTENT_KEY_EPOCH_TABLE = `
CREATE TABLE IF NOT EXISTS content_key_epoch (
  id    INTEGER PRIMARY KEY CHECK (id = 1),
  epoch INTEGER NOT NULL
);
`;

/**
 * 取得に失敗した起動でも前回の一覧を出せるように、最後に成功した live カタログを 1 行だけ残す
 * (docs/image-generation.md)。
 */
const IMAGE_CATALOG_TABLE = `
CREATE TABLE IF NOT EXISTS image_catalog (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  fetchedAt INTEGER NOT NULL,
  models    TEXT NOT NULL
);
`;

/**
 * `image_catalog` と同型で、音声モデルの live 一覧を 1 行だけ残す
 * （item の JSON は `voices` を含むため違う。docs/speech-generation.md）。
 */
const SPEECH_CATALOG_TABLE = `
CREATE TABLE IF NOT EXISTS speech_catalog (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  fetchedAt INTEGER NOT NULL,
  models    TEXT NOT NULL
);
`;

/**
 * コストマスタの接続先 (1 行 / 行なし = 未設定)。キー削除で行が消える `content_settings` と分離する。
 * 失ってはいけない値を持たず戻すと未設定になるだけなので `DROP_TABLES` 対象。
 */
const CONTENT_COST_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS content_cost_settings (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL,
  url     TEXT NOT NULL
);
`;

/**
 * 取得に成功した価格スナップショットを 1 行だけ残す
 * （`image_catalog` と同じ派生キャッシュ。docs/persistence.md）。取得失敗時は行を消さず前回値を使う。
 */
const CONTENT_COST_CATALOG_TABLE = `
CREATE TABLE IF NOT EXISTS content_cost_catalog (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  fetchedAt INTEGER NOT NULL,
  sourceUrl TEXT NOT NULL,
  version   INTEGER,
  models    TEXT NOT NULL
);
`;

/**
 * モデルごとの応答形式 (mp3 / pcm) の学習結果 (1 行 1 model / 行なし = 未学習で mp3 から試行)。
 * 400 と応答から学ぶ派生データなので、読めない行は未学習として扱い health を落とさない (docs/speech-generation.md)。
 */
const SPEECH_FORMATS_TABLE = `
CREATE TABLE IF NOT EXISTS speech_formats (
  model     TEXT PRIMARY KEY,
  format    TEXT NOT NULL,
  updatedAt INTEGER NOT NULL
);
`;

/**
 * serve の起動に成功したコマンドを作業ディレクトリ単位で持つ
 * (**行が無い = 実績なし**)。稼働記録 (サンドボックスの作業領域) とは別物で、こちらは実績の再利用だけに使う。
 */
const SERVE_COMMANDS_TABLE = `
CREATE TABLE IF NOT EXISTS serve_commands (
  cwd       TEXT PRIMARY KEY,
  command   TEXT NOT NULL,
  updatedAt INTEGER NOT NULL
);
`;

/**
 * 作業フォルダ単位の環境変数 (`serve_commands` と同じキー空間)。**列追加だけの加算移行が恒久ルール** (削除・改名・作り直し禁止)。
 * 秘密を失う移行を許さないため `DROP_TABLES` 非対象 (recreate で放置され、migrate の `IF NOT EXISTS` で合流)。
 */
const SECRETS_TABLE = `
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

/**
 * `web_search` の有効 / 無効と既定 provider (1 行 / 行なし = 無効・exa)。
 * 行があるときは `enabled` と `provider` が正 (docs/web-search.md)。
 */
const WEB_SEARCH_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS web_search_settings (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  enabled  INTEGER NOT NULL,
  provider TEXT NOT NULL DEFAULT 'exa'
);
`;

/**
 * provider ごとの API キー (1 行 1 provider / 行なし = 未設定、AEAD 暗号文のみ・平文列なし)。
 * provider が増えた際にキーの所有者を区別できるよう 1 列にまとめない。
 */
const WEB_SEARCH_PROVIDER_KEYS_TABLE = `
CREATE TABLE IF NOT EXISTS web_search_provider_keys (
  provider   TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL,
  nonce      BLOB NOT NULL,
  keyVersion INTEGER NOT NULL
);
`;

/**
 * 音声入力の OpenAI Platform キー (1 行 / 行なし = 未設定)。キー削除や照合規則を混ぜないよう `content_settings` と分離する。
 * キーを失う経路を増やさないため `DROP_TABLES` 非対象 (`secrets` と同じく recreate で放置→migrate で合流)。
 */
const VOICE_INPUT_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS voice_input_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  ciphertext BLOB NOT NULL,
  nonce      BLOB NOT NULL,
  keyVersion INTEGER NOT NULL
);
`;

/**
 * 設定 → GitHub の App の登録と承認用の PIN。片方だけを持てるよう、どちらの列も NULL を許す。
 * PIN が消えると誰でも決め直せるので、`DROP_TABLES` に入れない。
 */
const GITHUB_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS github_settings (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  pinHash        BLOB,
  pinSalt        BLOB,
  appId          TEXT,
  appSlug        TEXT,
  ciphertext     BLOB,
  nonce          BLOB,
  keyVersion     INTEGER,
  publishEnabled INTEGER NOT NULL DEFAULT 0
);
`;

/** 応答 1 件分の実測を派生データとして持つ (docs/persistence.md) */
const ASSISTANT_METRICS_TABLE = `
CREATE TABLE IF NOT EXISTS assistant_metrics (
  session_id      TEXT NOT NULL,
  assistant_id    TEXT NOT NULL,
  at              INTEGER NOT NULL,
  provider        TEXT NOT NULL,
  model           TEXT NOT NULL,
  duration_ms     INTEGER NOT NULL,
  ttft_ms         INTEGER,
  input_tokens    INTEGER,
  output_tokens   INTEGER,
  cache_read      INTEGER,
  cache_write     INTEGER,
  reasoning_tokens INTEGER,
  cost_usd        REAL,
  stop_reason     TEXT,
  PRIMARY KEY (session_id, assistant_id)
);
CREATE INDEX IF NOT EXISTS assistant_metrics_model ON assistant_metrics (provider, model, at);
CREATE INDEX IF NOT EXISTS assistant_metrics_at ON assistant_metrics (at);
`;

/**
 * 実行 1 回分の時刻・回答待ち・結末。`ended_at` が NULL の行は、実行中か途中で BFF が落ちた実行。
 * JSONL から引き直せないため `DROP_TABLES` に入れない。
 */
const RUN_METRICS_TABLE = `
CREATE TABLE IF NOT EXISTS run_metrics (
  session_id      TEXT NOT NULL,
  run_id          TEXT NOT NULL,
  initial_send_id TEXT NOT NULL,
  sent_at         INTEGER NOT NULL,
  started_at      INTEGER NOT NULL,
  ended_at        INTEGER,
  wait_ms         INTEGER,
  outcome         TEXT,
  copied          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, run_id)
);
`;

/**
 * 会話タイトルの AI 要約の設定を 1 行だけ持つ。
 * **行が無い = 既定 (Off / モデル未選択 / 既定の定義)**。本会話のモデルや compaction の要約とは別の設定。
 */
const TITLE_SUMMARY_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS title_summary_settings (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  enabled       INTEGER NOT NULL,
  model         TEXT,
  thinkingLevel TEXT,
  definition    TEXT NOT NULL
);
`;

/**
 * Git のグローバル identity を 1 行だけ持つ。既定の identity はマイグレーションが入れ、
 * 行が無ければ未設定として読む (両方揃っているときだけ有効)。
 */
const GIT_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS git_settings (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  userName  TEXT NOT NULL,
  userEmail TEXT NOT NULL
);
`;

const SPACES_TABLE = `CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, createdAt INTEGER NOT NULL, sortOrder INTEGER
);`;

/**
 * Cloudflare の公開物 (1 行 1 共有物)。削除・改名なしの加算移行とし `DROP_TABLES` 非対象 (消えると追跡・停止・削除不能、migrate で合流)。
 * `providerAccount` は資格情報入替後も既存行の追跡先を変えないため保持する。
 */
const SHARED_CONTENTS_TABLE = `
CREATE TABLE IF NOT EXISTS shared_contents (
  id          TEXT PRIMARY KEY,
  sessionId   TEXT NOT NULL,
  name        TEXT NOT NULL,
  sourcePath  TEXT NOT NULL,
  sourceKind  TEXT NOT NULL DEFAULT 'directory',
  provider    TEXT NOT NULL,
  providerAccount TEXT,
  remoteId    TEXT,
  publicUrl   TEXT,
  status      TEXT NOT NULL,
  createdAt   INTEGER NOT NULL,
  updatedAt   INTEGER NOT NULL,
  publishedAt INTEGER,
  stoppedAt   INTEGER,
  lastError   TEXT,
  thumbnailUpdatedAt INTEGER,
  thumbnailWidth INTEGER,
  thumbnailHeight INTEGER,
  thumbnailBytes INTEGER,
  thumbnailCapture TEXT,
  extraExcludeNames TEXT,
  releasedPaths TEXT,
  autoExcluded TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS shared_contents_remote ON shared_contents (provider, providerAccount, remoteId);
`;

/**
 * Cloudflare の資格情報を 1 行だけ持ち、**行が無い = 未登録**。
 * `secrets` と同じく `DROP_TABLES` に入れない (暗号文を移行経路で失わない)。
 */
const CLOUDFLARE_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS cloudflare_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  accountId  TEXT NOT NULL,
  ciphertext BLOB NOT NULL,
  nonce      BLOB NOT NULL,
  keyVersion INTEGER NOT NULL,
  updatedAt  INTEGER NOT NULL
);
`;

/**
 * 共有の除外名 (JSON 配列 / 行なし = 未設定で既定値)。明示空 `[]` と区別するため既定戻しは行削除。
 * 行が消えると除外が既定へ戻り公開範囲が変わり得るため `DROP_TABLES` 非対象 (`shared_contents` と同様に合流)。
 */
const SHARED_CONTENT_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS shared_content_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  excludeNames TEXT NOT NULL
);
`;

/**
 * 定型プロンプトのマスタ (`kind` は `builtin` / `custom`、旧版の `builtin` は起動時に `removeBuiltinPrompts()` で撤去)。
 * 本文・ラベルに一意制約は付けない。`sortOrder` は自作の表示順で、組み込みは NULL のまま先頭固定。
 */
const PROMPTS_TABLE = `CREATE TABLE IF NOT EXISTS prompts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('builtin', 'custom')),
  label TEXT NOT NULL,
  prompt TEXT NOT NULL,
  sortOrder INTEGER
);`;

/**
 * エージェント→マスタの順序付き参照 (`RESTRICT` で使用中削除を防止、`CASCADE` で紐づけのみ削除)。
 * SQLite の `INTEGER` 宣言だけでは REAL を受けるため、位置 1..6 の整数型を CHECK で縛る (重複禁止)。
 */
const AGENT_PROMPTS_TABLE = `CREATE TABLE IF NOT EXISTS agent_prompts (
  agentId TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  promptId TEXT NOT NULL REFERENCES prompts(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK (typeof(position) = 'integer' AND position BETWEEN 1 AND 6),
  PRIMARY KEY (agentId, promptId),
  UNIQUE (agentId, position)
);`;

/** 投稿の送信元のアイコン (docs/source-icons.md)。消えても送信元が自動で再登録しないため `DROP_TABLES` に入れない */
const SOURCE_ICONS_TABLE = `
CREATE TABLE IF NOT EXISTS source_icons (
  id        TEXT PRIMARY KEY,
  label     TEXT,
  mime      TEXT NOT NULL,
  data      BLOB NOT NULL,
  updatedAt INTEGER NOT NULL
);
`;

/**
 * エージェント設定でアップロードしたアイコンのアプリ共通ストック。
 * エージェント側の `agents.icon` は独立したコピーを持つため、ストックを削除しても既存エージェントは壊れない。
 */
const AGENT_ICONS_TABLE = `CREATE TABLE IF NOT EXISTS agent_icons (
  id TEXT PRIMARY KEY,
  dataUrl TEXT NOT NULL UNIQUE,
  createdAt INTEGER NOT NULL
);`;

/**
 * 画像の生成元 (1 行 / 行なし = 既定)。OpenRouter キー削除 (`content_settings` 行削除) で Codex 選択が消えないよう分離。
 * 失ってはいけない値を持たないため `DROP_TABLES` 対象 (戻すと openrouter)。
 */
const IMAGE_SETTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS image_settings (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  provider    TEXT NOT NULL,
  codexParams TEXT
);
`;

const CREATE_TABLES = `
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
  allowNaturalInvocationBuiltin INTEGER,
  allowNaturalInvocationFile INTEGER,
  networkApproval TEXT,
  sortOrder INTEGER
);
${PROMPTS_TABLE}
${AGENT_PROMPTS_TABLE}
${AGENT_ICONS_TABLE}
${SOURCE_ICONS_TABLE}
${NOTIFICATION_SETTINGS_TABLE}
${PUSH_KEYS_TABLE}
${PUSH_SUBSCRIPTIONS_TABLE}
${ARCHIVE_SETTINGS_TABLE}
${PROVIDER_CREDENTIALS_TABLE}
${MODEL_SETTINGS_TABLE}
${PROVIDER_MEMOS_TABLE}
${CUSTOM_PROVIDERS_TABLE}
${CONTENT_SETTINGS_TABLE}
${IMAGE_SETTINGS_TABLE}
${CONTENT_KEY_EPOCH_TABLE}
${CONTENT_TRIALS_TABLE}
${IMAGE_CATALOG_TABLE}
${SPEECH_CATALOG_TABLE}
${CONTENT_COST_SETTINGS_TABLE}
${CONTENT_COST_CATALOG_TABLE}
${SPEECH_FORMATS_TABLE}
${SERVE_COMMANDS_TABLE}
${WEB_SEARCH_SETTINGS_TABLE}
${WEB_SEARCH_PROVIDER_KEYS_TABLE}
${VOICE_INPUT_SETTINGS_TABLE}
${GITHUB_SETTINGS_TABLE}
${TITLE_SUMMARY_SETTINGS_TABLE}
${GIT_SETTINGS_TABLE}
${SECRETS_TABLE}
${SHARED_CONTENTS_TABLE}
${CLOUDFLARE_SETTINGS_TABLE}
${SHARED_CONTENT_SETTINGS_TABLE}
${SPACES_TABLE}
${ASSISTANT_METRICS_TABLE}
${RUN_METRICS_TABLE}`;

/** アプリ所有のテーブルだけを落とす (同じ DB に足した別機能のテーブルを巻き込まない) */
const DROP_TABLES = `
DROP TABLE IF EXISTS agent_prompts;
DROP TABLE IF EXISTS agent_icons;
DROP TABLE IF EXISTS prompts;
DROP TABLE IF EXISTS agents;
DROP TABLE IF EXISTS skills;
DROP TABLE IF EXISTS projects;
DROP TABLE IF EXISTS notification_settings;
DROP TABLE IF EXISTS push_keys;
DROP TABLE IF EXISTS push_subscriptions;
DROP TABLE IF EXISTS archive_settings;
DROP TABLE IF EXISTS provider_credentials;
DROP TABLE IF EXISTS model_settings;
DROP TABLE IF EXISTS provider_memos;
DROP TABLE IF EXISTS custom_providers;
DROP TABLE IF EXISTS content_settings;
DROP TABLE IF EXISTS image_settings;
DROP TABLE IF EXISTS image_catalog;
DROP TABLE IF EXISTS speech_catalog;
DROP TABLE IF EXISTS content_cost_settings;
DROP TABLE IF EXISTS content_cost_catalog;
DROP TABLE IF EXISTS speech_formats;
DROP TABLE IF EXISTS serve_commands;
DROP TABLE IF EXISTS web_search_settings;
DROP TABLE IF EXISTS web_search_provider_keys;
DROP TABLE IF EXISTS title_summary_settings;
DROP TABLE IF EXISTS git_settings;
DROP TABLE IF EXISTS assistant_metrics;
`;
// source_icons / content_trials / content_key_epoch / secrets / voice_input_settings / github_settings / run_metrics / spaces / shared_contents / cloudflare_settings / shared_content_settings は非対象 (docs/secrets.md / docs/static-sharing-design.md)。
// assistant_metrics (JSONL から再構築可) と speech_formats (形式違い 400 が 1 往復増えるだけ) は派生データなので含む。列追加は migrate() のみで既存行を書き換えない。

/** 接続の入口。`AppDb` が持つ 1 本の接続・トランザクション・秘密値の境界を借りる */
export interface AppDbSchemaDb {
  query<T>(fn: (db: DatabaseSync) => T, storedValueKey?: string): T;
  /** 暗号文に触る文を、ログ・health・503 へ渡す前に固定文言へ置き換える境界 (`#migrateAppSecrets` 用) */
  secretQuery<T>(fn: (db: DatabaseSync) => T): T;
  transaction<T>(fn: () => T): T;
}

/**
 * テーブルの作成・加算移行・作り直しと、廃止した行の掃除。`AppDb.open()` だけが順序を決める。
 */
export class AppDbSchema {
  readonly #db: AppDbSchemaDb;

  constructor(db: AppDbSchemaDb) {
    this.#db = db;
  }

  /**
   * SQLite に `ADD COLUMN IF NOT EXISTS` が無く PRAGMA はパラメータ化不可のため、定数だけを渡す。
   * 同名列を別テーブルへ足すときに壊れるため、キャッシュせず毎回 PRAGMA を引く。
   */
  #addColumnIfMissing(table: string, column: string, definition: string): void {
    this.#db.query((db) => {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
      if (columns.some((row) => row.name === column)) return;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    });
  }

  /**
   * v14 -> v15 の改名。`CREATE TABLE IF NOT EXISTS` を先に走らせると空テーブルができて RENAME が
   * 失敗するため、CREATE より先に通す。両方あるときは移行先を正として触らない（行は移行先だけが持つ）。
   */
  #renameTableIfNeeded(from: string, to: string): void {
    this.#db.query((db) => {
      if (!this.#tableExists(from) || this.#tableExists(to)) return;
      db.exec(`ALTER TABLE ${from} RENAME TO ${to}`);
    });
  }

  /**
   * 列の削除。存在確認は `#addColumnIfMissing` と同じ理由で毎回 PRAGMA を引く
   * (`DROP COLUMN IF EXISTS` は SQLite に無く、呼び出し元の版判定だけに任せると再実行で壊れる)。
   */
  #dropColumnIfExists(table: string, column: string): void {
    this.#db.query((db) => {
      if (!this.#tableExists(table)) return;
      const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
      if (!columns.some((row) => row.name === column)) return;
      db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    });
  }

  /** テーブルの削除。`IF EXISTS` に頼らず sqlite_master で確かめる (再実行しても同じ結果になる) */
  #dropTableIfExists(table: string): void {
    if (this.#tableExists(table)) this.#db.query((db) => db.exec(`DROP TABLE ${table}`));
  }

  /** 列の改名。存在確認は `#addColumnIfMissing` と同じ理由で毎回 PRAGMA を引く */
  #renameColumnIfNeeded(table: string, from: string, to: string): void {
    this.#db.query((db) => {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
      const names = columns.map((row) => row.name);
      if (!names.includes(from) || names.includes(to)) return;
      db.exec(`ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`);
    });
  }

  /** 列の存在確認。SQLite に `IF EXISTS` が無いため、テーブル名と同じくコード側の定数だけを渡す */
  #hasColumn(db: DatabaseSync, table: string, column: string): boolean {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (!exists) return false;
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
    return columns.some((row) => row.name === column);
  }

  /** テーブル名は sqlite_master で確かめる (PRAGMA と違い、値はバインドで渡せる) */
  #tableExists(table: string): boolean {
    return Boolean(
      this.#db.query((db) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)),
    );
  }

  /**
   * v30 -> v31: 平文キー / Webhook URL を破棄し暗号文列だけにする。再実行で暗号化済みを消さないよう判定は**平文列の有無**。
   * 例外文言へ値の断片が漏れないよう、値に触る文はすべて `secretQuery` 境界内で実行する。
   */
  #migrateAppSecrets(): void {
    this.#db.secretQuery((db) => {
      // キー専用テーブルは平文列があるときだけ作り直す (行はすべて破棄する)
      if (this.#hasColumn(db, "provider_credentials", "apiKey")) {
        db.exec("DROP TABLE provider_credentials");
        db.exec(PROVIDER_CREDENTIALS_TABLE);
      }
      if (this.#hasColumn(db, "web_search_provider_keys", "apiKey")) {
        db.exec("DROP TABLE web_search_provider_keys");
        db.exec(WEB_SEARCH_PROVIDER_KEYS_TABLE);
      }
      // content_settings は設定行と非キーの列を残し、キーだけを暗号文の列へ移す
      if (this.#hasColumn(db, "content_settings", "apiKey")) {
        db.exec("ALTER TABLE content_settings ADD COLUMN ciphertext BLOB");
        db.exec("ALTER TABLE content_settings ADD COLUMN nonce BLOB");
        db.exec("ALTER TABLE content_settings ADD COLUMN keyVersion INTEGER");
        // 旧キーと一致・包含する音声の値は、キー破棄後も応答へ出さないため NULL にする
        db.exec(
          `UPDATE content_settings
              SET speechModel = CASE WHEN instr(speechModel, apiKey) > 0 THEN NULL ELSE speechModel END,
                  speechVoice = CASE WHEN instr(speechVoice, apiKey) > 0 THEN NULL ELSE speechVoice END
            WHERE apiKey IS NOT NULL AND apiKey <> ''`,
        );
        db.exec("ALTER TABLE content_settings DROP COLUMN apiKey");
      }
      // notification_settings も設定行と非 Webhook の列を残し、URL だけを暗号文の列へ移す
      if (this.#hasColumn(db, "notification_settings", "webhookUrl")) {
        db.exec("ALTER TABLE notification_settings ADD COLUMN webhookCiphertext BLOB");
        db.exec("ALTER TABLE notification_settings ADD COLUMN webhookNonce BLOB");
        db.exec("ALTER TABLE notification_settings ADD COLUMN webhookKeyVersion INTEGER");
        db.exec("ALTER TABLE notification_settings DROP COLUMN webhookUrl");
      }
    });
  }

  /**
   * v34 -> v35: 旧 `INTEGER` 宣言は REAL を受け付けたため整数 CHECK 付きへ組み替える。
   * 行は保持し、範囲外の値があれば手編集として黙って捨てず失敗させる。
   */
  #tightenAgentPrompts(): void {
    this.#db.query((db) => {
      if (!this.#tableExists("agent_prompts")) return;
      const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get("agent_prompts") as
        | Row
        | undefined;
      // 整数型の検査が入った定義なら何もしない (新規作成・移行済みの DB)
      if (text(row?.sql).includes("typeof(position)")) return;
      db.exec("ALTER TABLE agent_prompts RENAME TO agent_prompts_legacy");
      db.exec(AGENT_PROMPTS_TABLE);
      db.exec(
        `INSERT INTO agent_prompts (agentId, promptId, position)
         SELECT agentId, promptId, position FROM agent_prompts_legacy
          WHERE typeof(position) = 'integer' AND position BETWEEN 1 AND 6
          ORDER BY agentId, position`,
      );
      const legacy = db.prepare("SELECT COUNT(*) AS count FROM agent_prompts_legacy").get() as Row;
      const kept = db.prepare("SELECT COUNT(*) AS count FROM agent_prompts").get() as Row;
      if (Number(legacy.count) !== Number(kept.count)) {
        throw new Error("agent_prompts has rows outside the allowed positions");
      }
      db.exec("DROP TABLE agent_prompts_legacy");
    });
  }

  /**
   * v33 -> v34: `agents.suggestions` を独立の自作マスタと紐づけへ変換 (同文でも統合しない、変換後のみ旧列削除)。
   * 不正な保存値は黙って捨てず、例外でトランザクションごと巻き戻す。
   */
  #migrateAgentSuggestions(): void {
    this.#db.query((db) => {
      // 列の有無で判定する (後続の版で移行が再実行されても、変換済みのデータを二重に作らない)
      if (!this.#hasColumn(db, "agents", "suggestions")) return;
      // 古い版では sortOrder が無いため、作成順 (rowid) だけを頼りにする
      const rows = db.prepare("SELECT id, suggestions FROM agents ORDER BY rowid").all() as Row[];
      const insertPrompt = db.prepare("INSERT INTO prompts (id, kind, label, prompt) VALUES (?, 'custom', ?, ?)");
      const link = db.prepare("INSERT INTO agent_prompts (agentId, promptId, position) VALUES (?, ?, ?)");
      for (const row of rows) {
        const value = row.suggestions;
        if (value === null || value === undefined) continue;
        const items = jsonArrayColumn<unknown>("agents", "suggestions", value);
        if (!items) throw new Error("agents.suggestions is not a JSON array");
        if (items.length > AGENT_PROMPT_LIMIT) throw new Error("agents.suggestions has too many items");
        const agentId = text(row.id);
        items.forEach((item, index) => {
          const record = item as { label?: unknown; prompt?: unknown } | null;
          const label = typeof record?.label === "string" ? record.label : "";
          const prompt = typeof record?.prompt === "string" ? record.prompt : "";
          // 旧保存経路は空要素を落としていたため、ここに来る空値は壊れた行として扱う
          if (!label.trim() || !prompt.trim()) throw new Error("agents.suggestions has an invalid item");
          if (label.length > PROMPT_LABEL_MAX || prompt.length > PROMPT_TEXT_MAX) {
            throw new Error("agents.suggestions has an oversized item");
          }
          const id = `prompt-${randomUUID()}`;
          insertPrompt.run(id, label, prompt);
          link.run(agentId, id, index + 1);
        });
      }
      db.exec("ALTER TABLE agents DROP COLUMN suggestions");
    });
  }

  /**
   * v36 -> v37: v29 -> v30 の 1 本フラグのうち `0` だけ両列の `0` に写し、同一トランザクションで旧列削除。
   * 旧列が無い版では何もしない (全部既定 ON)。
   */
  #migrateNaturalInvocationByScope(): void {
    this.#db.query((db) => {
      if (!this.#hasColumn(db, "agents", "allowNaturalInvocation")) return;
      // 移行元が 1 (理論上は書き込まない値) のときは既定の NULL に倒す (true を保存の形へ持ち込まない)
      db.exec(
        "UPDATE agents SET allowNaturalInvocationBuiltin = 0, allowNaturalInvocationFile = 0 WHERE allowNaturalInvocation = 0",
      );
      db.exec("ALTER TABLE agents DROP COLUMN allowNaturalInvocation");
    });
  }

  /**
   * v51 -> v52: 既存エージェントに保存済みのアップロード画像をストックへ自動取り込みする。
   * v52 以降に利用者がストックから消した画像を復活させないよう、fromVersion < 52 の移行だけで呼ぶ。
   */
  #migrateAgentUploadedIcons(): void {
    this.#db.query((db) => {
      if (!this.#tableExists("agents")) return;
      const existingCount = Number(
        (db.prepare("SELECT COUNT(*) AS count FROM agent_icons").get() as Row | undefined)?.count ?? 0,
      );
      if (existingCount >= AGENT_UPLOADED_ICONS_MAX) return;
      const rows = db
        .prepare("SELECT icon FROM agents WHERE icon LIKE 'data:image/%' ORDER BY sortOrder, rowid")
        .all() as Row[];
      const insert = db.prepare("INSERT OR IGNORE INTO agent_icons (id, dataUrl, createdAt) VALUES (?, ?, ?)");
      const baseNow = Date.now();
      let inserted = existingCount;
      let offset = 0;
      for (const row of rows) {
        if (inserted >= AGENT_UPLOADED_ICONS_MAX) break;
        const dataUrl = text(row.icon);
        if (!isValidUploadedIconDataUrl(dataUrl)) continue;
        const result = insert.run(`icon-${randomUUID()}`, dataUrl, baseNow + offset);
        offset += 1;
        if (result.changes > 0) inserted += 1;
      }
    });
  }

  /** DROP → CREATE → user_version → (新規なら) 初期値を 1 トランザクションで行う */
  recreate(fresh: boolean): void {
    this.#db.query((db) => db.exec("BEGIN"));
    try {
      this.#db.query((db) => db.exec(DROP_TABLES));
      this.#db.query((db) => db.exec(CREATE_TABLES));
      // PRAGMA はパラメータ化できない (値はコード側の定数)
      this.#db.query((db) => db.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION}`));
      if (fresh) this.#insertDefaultGitIdentity();
      this.#db.query((db) => db.exec("COMMIT"));
      // 既存 DB の作り直しはデータが消える経路なので警告として出す
      if (fresh) console.log(`[u7agent] app db created (schema ${APP_DB_SCHEMA_VERSION})`);
      else console.error(`[u7agent] app db recreated without defaults (schema ${APP_DB_SCHEMA_VERSION})`);
    } catch (error) {
      try {
        this.#db.query((db) => db.exec("ROLLBACK"));
      } catch {
        // 元の例外を優先する
      }
      throw error;
    }
  }

  /** 初期 identity。行が既にある DB は上書きしない (利用者が消した行を再挿入しない) */
  #insertDefaultGitIdentity(): void {
    this.#db.query((db) =>
      db
        .prepare(
          `INSERT INTO git_settings (id, userName, userEmail)
           SELECT 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM git_settings WHERE id = 1)`,
        )
        .run(DEFAULT_GIT_IDENTITY.userName, DEFAULT_GIT_IDENTITY.userEmail),
    );
  }

  /**
   * アプリ同梱の組み込みプロンプトを廃止したため、旧版が残した行と、その参照を消す。
   * 新規 DB・移行後・再起動のどの経路でも通るよう `open()` から呼ぶ。
   */
  removeBuiltinPrompts(): void {
    this.#db.transaction(() => {
      this.#db.query((db) => {
        // 壊れた旧 DB は agents を持たないことがある。参照表が無ければ行も無いので、マスタだけ消す
        if (this.#tableExists("agents") && this.#tableExists("agent_prompts")) {
          db.exec("DELETE FROM agent_prompts WHERE promptId IN (SELECT id FROM prompts WHERE kind = 'builtin')");
        }
        db.exec("DELETE FROM prompts WHERE kind = 'builtin'");
      });
    });
  }

  /**
   * 改名 (v14 -> v15) は `CREATE TABLE IF NOT EXISTS` より先、削除 (v22 -> v23) は加算更新後に同一 Tx で実行 (スキルは退避なし: docs/persistence.md)。
   * `fromVersion` は `v46` 未満 (初期 Git identity) と `v52` 未満 (`#migrateAgentUploadedIcons`) にのみ使う。
   */
  migrate(fromVersion: number): void {
    this.#db.query((db) => db.exec("BEGIN"));
    try {
      this.#db.query((db) => db.exec(NOTIFICATION_SETTINGS_TABLE));
      // v55 -> v56: Web 通知の署名鍵と端末。行が無い = どの端末でも無効
      this.#db.query((db) => db.exec(PUSH_KEYS_TABLE));
      this.#db.query((db) => db.exec(PUSH_SUBSCRIPTIONS_TABLE));
      this.#db.query((db) => db.exec(ARCHIVE_SETTINGS_TABLE));
      this.#db.query((db) => db.exec(PROVIDER_CREDENTIALS_TABLE));
      this.#db.query((db) => db.exec(MODEL_SETTINGS_TABLE));
      // v49 -> v50: アプリ既定の Effort。既存行は NULL = 未設定 (PI_THINKING → medium へ落ちる)
      this.#addColumnIfMissing("model_settings", "defaultThinkingLevel", "TEXT");
      this.#db.query((db) => db.exec(PROVIDER_MEMOS_TABLE));
      this.#db.query((db) => db.exec(CUSTOM_PROVIDERS_TABLE));
      // v50 -> v51: カスタムモデルの推論の指定。既存行は NULL = 指定なし (登録内容は変わらない)
      this.#addColumnIfMissing("custom_providers", "reasoningMode", "TEXT");
      this.#addColumnIfMissing("custom_providers", "reasoningLevels", "TEXT");
      // 改名は CREATE より先。順序を逆にすると v14 の DB で RENAME が失敗し、DB を使えないまま起動する
      this.#renameTableIfNeeded("image_settings", "content_settings");
      this.#renameColumnIfNeeded("content_settings", "model", "imageModel");
      this.#db.query((db) => db.exec(CONTENT_SETTINGS_TABLE));
      // v41 -> v42: 画像の生成元を持つ別テーブル（content_settings の行と分ける）
      this.#db.query((db) => db.exec(IMAGE_SETTINGS_TABLE));
      // v37 -> v38: 試行ジョブの履歴と、キー削除でも消えないキー世代
      this.#db.query((db) => db.exec(CONTENT_KEY_EPOCH_TABLE));
      this.#db.query((db) => db.exec(CONTENT_TRIALS_TABLE));
      this.#db.query((db) => db.exec(SOURCE_ICONS_TABLE));
      // v41 -> v42: 試行の生成元。既存行は NULL で、読むときに openrouter へ寄せる
      this.#addColumnIfMissing("content_trials", "provider", "TEXT");
      // v38 -> v39: 試行の成果物のメタデータ。既存行は `charged = 0` / 成果物なしで読む
      this.#addColumnIfMissing("content_trials", "charged", "INTEGER NOT NULL DEFAULT 0");
      this.#addColumnIfMissing("content_trials", "artifactPath", "TEXT");
      this.#addColumnIfMissing("content_trials", "artifactBytes", "INTEGER");
      this.#addColumnIfMissing("content_trials", "artifactFormat", "TEXT");
      this.#addColumnIfMissing("content_trials", "artifactWidth", "INTEGER");
      this.#addColumnIfMissing("content_trials", "artifactHeight", "INTEGER");
      // v39 -> v40: 音声の試行の入力スナップショット（画像の行は NULL のまま）
      this.#addColumnIfMissing("content_trials", "voice", "TEXT");
      this.#addColumnIfMissing("content_trials", "instructions", "TEXT");
      this.#addColumnIfMissing("content_trials", "speed", "REAL");
      // v42 -> v43: 画像の試行の入力スナップショット。既存行は NULL（未指定）のまま読む
      this.#addColumnIfMissing("content_trials", "imageParams", "TEXT");
      this.#db.query((db) => db.exec(IMAGE_CATALOG_TABLE));
      this.#db.query((db) => db.exec(SPEECH_CATALOG_TABLE));
      // v47 -> v48: 任意のコストマスタの接続先と、取得に成功した価格スナップショット
      this.#db.query((db) => db.exec(CONTENT_COST_SETTINGS_TABLE));
      this.#db.query((db) => db.exec(CONTENT_COST_CATALOG_TABLE));
      // v40 -> v41: 形式の学習結果。既存行を書き換えず、未学習 (行なし) から始まる
      this.#db.query((db) => db.exec(SPEECH_FORMATS_TABLE));
      this.#db.query((db) => db.exec(SERVE_COMMANDS_TABLE));
      this.#db.query((db) => db.exec(WEB_SEARCH_SETTINGS_TABLE));
      this.#db.query((db) => db.exec(WEB_SEARCH_PROVIDER_KEYS_TABLE));
      // v48 -> v49: 音声入力のキー。行が無い = 未設定で、既存行は書き換えない
      this.#db.query((db) => db.exec(VOICE_INPUT_SETTINGS_TABLE));
      // v58 -> v59: GitHub App の登録と承認用の PIN。行が無い = どちらも未設定
      this.#db.query((db) => db.exec(GITHUB_SETTINGS_TABLE));
      // v59 -> v60: 会話からの PR 作成を許すか。既存の登録もオフから始める
      this.#addColumnIfMissing("github_settings", "publishEnabled", "INTEGER NOT NULL DEFAULT 0");
      this.#db.query((db) => db.exec(TITLE_SUMMARY_SETTINGS_TABLE));
      // v44 -> v45: Git のグローバル identity。v45 -> v46 で初期 identity を入れる
      this.#db.query((db) => db.exec(GIT_SETTINGS_TABLE));
      // 初期値は「行が無い」を未設定として読む v46 以降の意味を壊さないよう、新規 DB と v46 未満からの
      // 移行だけで入れる (v46 以降に DELETE した行を、後の版の移行で復活させない)
      if (fromVersion < 46) this.#insertDefaultGitIdentity();
      this.#db.query((db) => db.exec(SECRETS_TABLE));
      this.#db.query((db) => db.exec(SHARED_CONTENTS_TABLE));
      this.#db.query((db) => db.exec(CLOUDFLARE_SETTINGS_TABLE));
      this.#db.query((db) => db.exec(SHARED_CONTENT_SETTINGS_TABLE));
      this.#db.query((db) => db.exec(SPACES_TABLE));
      this.#db.query((db) => db.exec(ASSISTANT_METRICS_TABLE));
      // v56 -> v57: 実行ごとの所要時間と結末。導入前の実行は行を持たない
      this.#db.query((db) => db.exec(RUN_METRICS_TABLE));
      // v33 -> v34: 定型プロンプトのマスタと、エージェントからの参照
      this.#db.query((db) => db.exec(PROMPTS_TABLE));
      this.#db.query((db) => db.exec(AGENT_PROMPTS_TABLE));
      // v51 -> v52: アップロード済みエージェントアイコンのアプリ共通ストック
      this.#db.query((db) => db.exec(AGENT_ICONS_TABLE));
      // v35 -> v36: 自作マスタの表示順。既存行は NULL のままで、listPrompts の rowid タイブレークが
      // そのまま作成順になる (移行で既存行を書き換えない)
      this.#addColumnIfMissing("prompts", "sortOrder", "INTEGER");
      // v34 -> v35: 位置を整数に限る CHECK が無い版のテーブルを作り直す
      this.#tightenAgentPrompts();
      // 列追加は CREATE TABLE IF NOT EXISTS の後 (既存テーブルでは CREATE が何もしないため)。DDL も
      // トランザクション対象なので、途中失敗で列だけが残らない
      this.#addColumnIfMissing("provider_credentials", "updatedAt", "INTEGER");
      // v12 以前の web_search_settings は id と enabled だけ。既存行は既定 (exa) で埋める
      this.#addColumnIfMissing("web_search_settings", "provider", "TEXT NOT NULL DEFAULT 'exa'");
      // v28 以前の title_summary_settings に無い Effort。既存行は NULL = 未指定として読む
      this.#addColumnIfMissing("title_summary_settings", "thinkingLevel", "TEXT");
      // v15 以前の content_settings に無い音声の 2 列。既存行は NULL = 既定へのフォールバック
      this.#addColumnIfMissing("content_settings", "speechModel", "TEXT");
      this.#addColumnIfMissing("content_settings", "speechVoice", "TEXT");
      // v25 以前に無い有効 / 無効。既存行は ON で埋める (キーがあるのに止まって見えないように)
      this.#addColumnIfMissing("content_settings", "enabled", "INTEGER NOT NULL DEFAULT 1");
      // v43 -> v44: 画像の生成パラメータの既定（モデル id → 値の map）。既存行は NULL（既定なし）のまま読む
      this.#addColumnIfMissing("content_settings", "imageParams", "TEXT");
      // v16 以前の agents に無い列。NULL = 未指定 (全可視) として読む。`migrate()` は agents を
      // 作らないため、テーブルを持たない壊れた DB では列追加を飛ばす (ALTER で起動できなくしない)
      if (this.#tableExists("agents")) this.#addColumnIfMissing("agents", "commonSkillNames", "TEXT");
      // v17 以前に無い列 (組み込みスキルの許可リスト)。既存行は NULL = 全部 ON として読む
      if (this.#tableExists("agents")) this.#addColumnIfMissing("agents", "builtinSkillNames", "TEXT");
      // v18 以前に無い列 (ツールの許可リスト)。既存行は NULL = 未指定 (全部 ON) として読む
      if (this.#tableExists("agents")) this.#addColumnIfMissing("agents", "toolNames", "TEXT");
      // v36 -> v37: 自然文発火をスコープ別の 2 列へ分ける。旧列のコピーと drop は加算更新の後に行う
      if (this.#tableExists("agents")) {
        this.#addColumnIfMissing("agents", "allowNaturalInvocationBuiltin", "INTEGER");
        this.#addColumnIfMissing("agents", "allowNaturalInvocationFile", "INTEGER");
      }
      // v57 -> v58: 新しい会話の通信モード。既存行は NULL = 確認として読む
      if (this.#tableExists("agents")) this.#addColumnIfMissing("agents", "networkApproval", "TEXT");
      // v20 以前に無い列 (表示順)。既存行は NULL のままで、listAgents の rowid タイブレークが
      // そのまま作成順になる (移行で既存行を書き換えない)
      if (this.#tableExists("agents")) this.#addColumnIfMissing("agents", "sortOrder", "INTEGER");
      // v21 以前に無い列 (表示順)。agents と同じく既存行は NULL のままで、listSpaces の rowid
      // タイブレークがそのまま作成順になる
      this.#addColumnIfMissing("spaces", "sortOrder", "INTEGER");
      // v27 以前の共有物に無い列 (公開元の種類)。既存行は配下ディレクトリの公開として埋める
      this.#addColumnIfMissing("shared_contents", "sourceKind", "TEXT NOT NULL DEFAULT 'directory'");
      // v46 -> v47: サムネイルのメタ。既存行は 4 列とも NULL = 未設定として読む
      this.#addColumnIfMissing("shared_contents", "thumbnailUpdatedAt", "INTEGER");
      this.#addColumnIfMissing("shared_contents", "thumbnailWidth", "INTEGER");
      this.#addColumnIfMissing("shared_contents", "thumbnailHeight", "INTEGER");
      this.#addColumnIfMissing("shared_contents", "thumbnailBytes", "INTEGER");
      // v60 -> v61: 自動で撮った画像の印。既存の画像と、外した状態は NULL = 利用者の設定として読む
      this.#addColumnIfMissing("shared_contents", "thumbnailCapture", "TEXT");
      // v52 -> v53: 共有物ごとの追加除外 (JSON 配列)。既存行は NULL = 追加なしとして読む
      this.#addColumnIfMissing("shared_contents", "extraExcludeNames", "TEXT");
      // v53 -> v54: 危険ファイルの検出。既存行は NULL = 解除なし / 検出の記録なしとして読む
      this.#addColumnIfMissing("shared_contents", "releasedPaths", "TEXT");
      this.#addColumnIfMissing("shared_contents", "autoExcluded", "TEXT");
      // v19 以前に無い列 (質問通知)。既存行は既定 (ON) で埋める
      this.#addColumnIfMissing("notification_settings", "askUser", "INTEGER NOT NULL DEFAULT 1");
      // v30 -> v31: 平文の APIキー / Webhook URL を落とし、暗号文の列だけを持つ形へ移す
      this.#migrateAppSecrets();
      // v22 -> v23: DB カタログの撤去。加算更新を通した後にだけ限定して消す
      this.#dropTableIfExists("skills");
      this.#dropColumnIfExists("agents", "skillIds");
      // v54 -> v55: プロジェクトの登録の撤去。登録していたディレクトリには触れない
      this.#dropTableIfExists("projects");
      // v33 -> v34: 既存の定型プロンプトを変換してから旧列を外す。他の列追加が済んだ後に置く
      // (途中で失敗したら列も中身も版も残るので、開き直して再試行できる)
      this.#migrateAgentSuggestions();
      // v36 -> v37: 1 本の自然文発火フラグを 2 列へ移してから旧列を外す。他の列追加が済んだ後に置く
      // (途中で失敗したら旧列も値も残るので、開き直して再試行できる)
      this.#migrateNaturalInvocationByScope();
      // v51 -> v52: 既存のアップロード済みアイコンをストックへ取り込む (sortOrder 追加後に実行)
      if (fromVersion < 52) this.#migrateAgentUploadedIcons();
      // PRAGMA はパラメータ化できない (値はコード側の定数)
      this.#db.query((db) => db.exec(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION}`));
      this.#db.query((db) => db.exec("COMMIT"));
      console.log(`[u7agent] app db migrated (schema ${APP_DB_SCHEMA_VERSION})`);
    } catch (error) {
      try {
        this.#db.query((db) => db.exec("ROLLBACK"));
      } catch {
        // 元の例外を優先する
      }
      throw error;
    }
  }
}

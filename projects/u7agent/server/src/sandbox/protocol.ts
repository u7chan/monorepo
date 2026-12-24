/**
 * BFF ⇄ サンドボックスのツール実行 API のワイヤ形式。応答の契約は docs/sandbox-api.md / docs/sandbox-api-files.md /
 * docs/sandbox-api-skills.md / docs/sandbox-api-runtime.md を正とし、ここには型から読めない不変条件と Why not だけを書く。
 * BFF 側 client とサンドボックス側 service の両方が import するため、pi SDK の型には依存せず payload を unknown で受ける。
 */
import { fileExtension } from "../path-strings";
import type { DangerousFile } from "../shared-content-detection";

/** 実行開始。executionId はサンドボックスが払い出し、cancel で使う。 */
export interface SandboxStartEvent {
  type: "start";
  executionId: string;
}

/** 途中出力。SDK ツールの onUpdate (累積スナップショット) をそのまま relay する。 */
export interface SandboxUpdateEvent {
  type: "update";
  payload: { content?: unknown; details?: unknown };
}

/** 正常終了。SDK ツールの AgentToolResult 相当。 */
export interface SandboxResultEvent {
  type: "result";
  payload: { content: unknown; details?: unknown };
}

/** 異常終了。message は BFF 側で Error として再送出される。 */
export interface SandboxErrorEvent {
  type: "error";
  message: string;
}

export type SandboxEvent = SandboxStartEvent | SandboxUpdateEvent | SandboxResultEvent | SandboxErrorEvent;

/** サンドボックス ツール実行 API の既定ポート (契約値) */
export const SANDBOX_DEFAULT_PORT = 9418;

/** write ツールのファイル内容などを想定したリクエストボディの上限。 */
export const SANDBOX_MAX_BODY_BYTES = 8 * 1024 * 1024;

/**
 * 実行の書き込み許可 root の 1 件。BFF が組み立てる (モデルはツール引数から指定できない)。
 * エージェントの bash では省略でき、その場合は要求 cwd から導出する。
 */
export interface SandboxWriteScopeEntry {
  /** rootCwd 相対のディレクトリ */
  path: string;
  /** 実在しなければ mkdir -p してから許可する。既存の作業ディレクトリでは付けない */
  create?: boolean;
}

export interface SandboxExecuteRequestBody {
  /** BFF 側 SDK のツール呼び出し ID (出力対応付け用)。省略時は払い出す。 */
  toolCallId?: string;
  /** ツール引数。SDK 側でスキーマ検証済みの値が届く。 */
  params?: Record<string, unknown>;
  /** 実行する作業ディレクトリ (rootCwd 相対)。省略・空文字は root */
  cwd?: string;
  writeScope?: SandboxWriteScopeEntry[];
  /**
   * この実行の子プロセスへ足す環境変数 (作業フォルダの変数 / serve 起動時の変数 + シークレット)。
   * 名前は isInjectableEnvName() を通るものだけを受け付け、値は子プロセスの env にだけ置く
   * (params やコマンド文字列には入れない)。
   */
  env?: Record<string, string>;
  /**
   * この実行だけの Git identity。`null` は「identity なし」で、`useConfigOnly` だけの global config を
   * 使う。省略は旧 BFF 互換 (剥がしも GIT_CONFIG_* の注入もしない)。
   */
  gitConfig?: SandboxGitConfig | null;
  /**
   * この実行の子プロセスが 443 を connect してよいか。`false` のとき許可ポートから 443 を外す
   * (8080 / 18000-18099 / 18100-18199 は残す)。省略は旧 BFF 互換で、443 を含む従来の許可ポート。
   */
  networkAccess?: boolean;
}

export interface SandboxCreateDirRequestBody {
  path: string;
}

export interface SandboxCreateDirResult {
  path: string;
}

/** POST /v1/dirs/copy。root 相対のディレクトリを別の親へ複製する */
export interface SandboxCopyDirRequestBody {
  from: string;
  to: string;
}

export interface SandboxCopyDirResult {
  path: string;
}

/**
 * GET /v1/runtime/info の応答。サンドボックス自身の実行環境と、allowlist のうち実在したコマンド。
 * 環境依存で取れない項目は "不明"、存在は確認できたがバージョンを取れないコマンドは version: null にする。
 */
export interface SandboxRuntimeEnvironment {
  os: string;
  arch: string;
  user: string;
  isRoot: boolean;
  workspace: string;
}

export interface SandboxRuntimeCommand {
  name: string;
  /** 検出したバージョン。取得できなかったときは null (存在は確認済み) */
  version: string | null;
}

/**
 * bash の子プロセスへ適用する Landlock の状態。`enabled` 以外では bash を実行しない (fail-closed)。
 * カーネルの対応可否・ラッパーの実体・ABI を 1 回の診断にまとめ、UI は分類だけを出す。
 */
export interface SandboxLandlockStatus {
  state: "enabled" | "unavailable";
  /** カーネルが対応する Landlock ABI。取得できなければ null */
  abi: number | null;
  /** 実行に要求する最低 ABI。ABI 4 未満では外向きの TCP を制限できない */
  minAbi: number;
  /** `unavailable` のときだけ入る理由分類 */
  reason?: "wrapper_missing" | "unsupported" | "abi_unsupported" | "probe_failed";
}

/** GET /v1/runtime/info の応答。検出できなかったコマンドは commands に含めない。 */
export interface SandboxRuntimeInfo {
  environment: SandboxRuntimeEnvironment;
  commands: SandboxRuntimeCommand[];
  landlock: SandboxLandlockStatus;
  /** このサンドボックスが実装している機能 (BFF が旧版との差を警告する)。docs/sandbox-api-runtime.md を正とする */
  capabilities: string[];
  /** アプリの global gitconfig の準備結果。失敗しても read / write / serve は動く */
  gitConfig: SandboxGitConfigStatus;
}

/** アプリが管理する global gitconfig の capability 名。旧 sandbox はこれを返さない */
export const SANDBOX_GIT_CONFIG_CAPABILITY = "git-config-v1";

/**
 * exec ごとの `networkAccess` を受け付ける capability 名。旧 sandbox はこれを返さず、`networkAccess` を
 * 無視して常に 443 を開く (BFF は診断で「未対応」と出し、bash は止めない)。
 */
export const SANDBOX_EGRESS_POLICY_CAPABILITY = "egress-policy-v1";

/**
 * `noFollowParents` query を受け付ける capability 名。`.u7agent` 配下の削除・ダウンロードが、親セグメントの
 * symlink を辿らないことをサンドボックスが保証する。旧 sandbox は query を無視して親の symlink を辿るため、
 * BFF はこの capability が無いサンドボックスへ `.u7agent` 配下の削除・ダウンロードを送らない (fail-closed)。
 */
export const SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY = "no-follow-parents-v1";

/**
 * `POST /v1/dirs/copy` を受け付ける capability 名。旧 sandbox は存在せず、BFF は分岐の
 * 複製に失敗する前にこの機能を確かめる (古い sandbox へ複製を送らない)
 */
export const SANDBOX_COPY_DIR_CAPABILITY = "copy-dir-v1";

/**
 * 共有の危険ファイルを走査中に検出できる capability 名 (`detectDangerous` / `release` query)。版は検出ルールの版で、
 * ルール (`server/src/shared-content-detection.ts`) を変えたら上げる。BFF は一致するときだけ検出を頼む。
 */
export const SANDBOX_DANGEROUS_FILES_CAPABILITY = "dangerous-files-v1";

/** サンドボックスが返す capability の全体。`/healthz` と `/v1/runtime/info` が同じ一覧を返す */
export const SANDBOX_CAPABILITIES: readonly string[] = [
  SANDBOX_GIT_CONFIG_CAPABILITY,
  SANDBOX_EGRESS_POLICY_CAPABILITY,
  SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY,
  SANDBOX_COPY_DIR_CAPABILITY,
  SANDBOX_DANGEROUS_FILES_CAPABILITY,
];

/** bash 実行ごとに受け取る identity。両方揃っているものだけを受け付ける */
export interface SandboxGitConfig {
  userName: string;
  userEmail: string;
}

/**
 * アプリの global gitconfig (`~/.config/u7agent/gitconfig`) の準備結果。
 * `failed` でも read / write / serve は動かし、gitConfig 付きの bash だけを fail-closed にする。
 */
export interface SandboxGitConfigStatus {
  state: "ready" | "failed";
  /** 解決した絶対パス。利用者が権限を直せるよう、失敗時も返す */
  path: string;
  /** `failed` のときだけ入る理由分類 */
  reason?: "home_unavailable" | "inside_workspace" | "symlink" | "write_failed";
  /** dubious ownership を検出した root 相対の cwd（cwd ごとに 1 回だけ調べる。上限あり） */
  ownershipWarnings?: { cwd: string }[];
}

/**
 * 待受ソケットを持つプロセス。serve の所有者照合に使う。
 * bash 実行は Landlock の ptrace 制限で他ドメインの `/proc/<pid>/fd` を読めないため、
 * この観測は制限の外にいる service 本体が行う (GET /v1/procs/listeners)。
 */
export interface SandboxListenerProcess {
  pid: number;
  /** `/proc/<pid>/stat` の起動時刻 (epoch ms)。PID 再利用の照合に使う。0 は不明 */
  startedAt: number;
  inodes: number[];
  /** 自身から親をたどった PID (自身を含む) */
  ancestors: number[];
}

/** レンジ走査で 1 度に問い合わせられるポート数の上限。状態表示のポーリングを軽く保つ */
export const SANDBOX_MAX_LISTENER_RANGE_PORTS = 100;

/**
 * 待受アドレスの種別。`loopback` は 127.0.0.0/8 と `::1`、`any` は `0.0.0.0` と `::`。
 * v4-mapped (`::ffff:a.b.c.d`) は IPv4 へ正規化してから判定する。
 */
export type SandboxListenerAddressScope = "loopback" | "any" | "other";

/** GET /v1/procs/listeners の応答。scan が false のときは inode とアドレス種別だけを返し、PID は探さない。 */
export interface SandboxListenerScan {
  inodes: number[];
  addressScopes: SandboxListenerAddressScope[];
  /** scan=true のときだけ特定する。特定できなければ null */
  listener: SandboxListenerProcess | null;
}

/** レンジ走査の 1 ポート分。待受のあったポートだけを返す */
export interface SandboxListenerPort {
  port: number;
  inodes: number[];
}

/** GET /v1/procs/listeners?from=&to= の応答。待受の無いポートは含めず、所有 PID は探さない。 */
export interface SandboxListenerRangeScan {
  ports: SandboxListenerPort[];
}

export interface SandboxRenameRequestBody {
  path: string;
  name: string;
}

export interface SandboxRenameResult {
  path: string;
  name: string;
}

export interface SandboxMoveRequestBody {
  from: string;
  to: string;
}

export interface SandboxMoveResult {
  path: string;
}

/** DELETE /v1/dirs の `recursive` query の解釈結果。省略は false で、不正値と重複は ok: false になる */
export type RecursiveQuery = { ok: true; recursive: boolean } | { ok: false };

/** `true` の完全一致だけを true とする query の解釈結果。省略は false で、他の値と重複は ok: false になる */
export type TrueOnlyQuery = { ok: true; value: boolean } | { ok: false };

/**
 * `recursive` / `dryRun` のように「`true` の完全一致だけを有効」とする query を読み、
 * 省略を false、他の値と重複を不正として分ける (片方だけ緩いと排他の検証が崩れる)。
 */
export function parseTrueOnlyQuery(values: string[] | undefined): TrueOnlyQuery {
  if (!values || values.length === 0) return { ok: true, value: false };
  if (values.length === 1 && values[0] === "true") return { ok: true, value: true };
  return { ok: false };
}

/**
 * `recursive` query は正確に文字列 `"true"` のときだけ再帰。省略時は空ディレクトリだけを消す。
 * それ以外の値と重複値は「再帰しない」ではなく不正 (400) にする必要があるため、BFF とサンドボックスでこの関数を共有する。
 */
export function parseRecursiveQuery(values: string[] | undefined): RecursiveQuery {
  const parsed = parseTrueOnlyQuery(values);
  return parsed.ok ? { ok: true, recursive: parsed.value } : { ok: false };
}

/** 不正な `noFollowParents` の説明。親 symlink の拒否を暗黙に無効へ倒さない */
export const NO_FOLLOW_PARENTS_QUERY_ERROR = 'noFollowParents must be exactly "true" when present';

/** 不正な `recursive` の説明。BFF とサンドボックスで同じ本文を返す */
export const RECURSIVE_QUERY_ERROR = 'recursive must be exactly "true" when present';

/** 不正な `dryRun` の説明。取り込みの mode を暗黙に apply へ倒さない */
export const DRY_RUN_QUERY_ERROR = 'dryRun must be exactly "true" when present';

/** 1 つの除外設定に保存できる件数の上限 (ダウンロードの除外・公開の共通の除外・共有物ごとの追加除外で共通) */
export const ARCHIVE_EXCLUDE_MAX_NAMES = 100;

/** 1 要求で受ける除外名の上限。公開は共通の除外と追加除外の和集合を渡すため、設定 2 つ分を受ける */
export const SANDBOX_EXCLUDE_QUERY_MAX_NAMES = ARCHIVE_EXCLUDE_MAX_NAMES * 2;

/** 要求行を含むヘッダの上限。除外名と解除するパスは query で届き、件数・長さの上限まで使うと Node の既定 (16 KiB) を超える */
export const SANDBOX_MAX_HEADER_BYTES = 1536 * 1024;

/** 除外名の件数超過の本文の先頭。BFF は上限の小さい旧サンドボックスの拒否もこの文言で見分ける */
export const ARCHIVE_EXCLUDE_TOO_MANY_ERROR = "Too many archive exclude names";

/**
 * `exclude` query の解釈結果。省略 (undefined / 空配列) は「BFF が指定していない」= 既定を使う意図で、
 * 空値だけの指定は「除外なし」を表す (未設定と明示空を区別するマーカー)。
 */
export type ArchiveExcludeQuery = { ok: true; names?: string[] } | { ok: false; message: string };

/**
 * `exclude` は繰り返しで受ける。省略は既定、値があるときは空値を落として 1 セグメント名と件数だけを見る
 * (規則の判断は BFF の設定が持ち、サンドボックスは渡された一覧をそのまま使う)。
 */
export function parseArchiveExcludeQuery(values: string[] | undefined): ArchiveExcludeQuery {
  if (!values || values.length === 0) return { ok: true };
  const names = [...new Set(values.filter((name) => name.length > 0))];
  if (names.length > SANDBOX_EXCLUDE_QUERY_MAX_NAMES) {
    return { ok: false, message: `${ARCHIVE_EXCLUDE_TOO_MANY_ERROR} (max ${SANDBOX_EXCLUDE_QUERY_MAX_NAMES})` };
  }
  const invalid = names.find((name) => !isValidEntryName(name));
  if (invalid !== undefined) return { ok: false, message: `Invalid archive exclude name: ${invalid}` };
  return { ok: true, names };
}

/**
 * 一覧の 1 エントリ。type は symlink を辿った実体の種別で、ディレクトリ以外は file に寄せる。
 * size は実体を stat できたファイルに、mtime は実体を stat できたエントリに付ける (ディレクトリにも付く)。
 */
export interface SandboxFileEntry {
  name: string;
  type: "file" | "dir";
  /** lstat が symlink のとき true (type は辿った先の種別) */
  symlink?: boolean;
  /** stat できたファイルだけ。ディレクトリの size はファイルの内容量を表さないため付けない */
  size?: number;
  /** epoch ms。壊れた symlink には付けない */
  mtime?: number;
}

/**
 * GET /v1/files の応答。path は一覧した実ディレクトリの root 相対の正規化パス (root は ".") で、
 * symlink を経由した要求では辿った先のパスになる (type と同じく実体で表す)。
 */
export interface SandboxFileListing {
  path: string;
  entries: SandboxFileEntry[];
  truncated: boolean;
}

/** 1 ディレクトリあたりの上限 (SDK の ls ツールの既定上限に揃える) */
export const SANDBOX_MAX_FILE_ENTRIES = 500;

/**
 * GET /v1/files/find の 1 件。path は検索したディレクトリを基準にした `/` 区切りの相対パス。
 * type は symlink を辿った実体の種別で、ディレクトリ以外は file に寄せる (一覧と同じ)。
 */
export interface SandboxFileFindMatch {
  path: string;
  name: string;
  type: "file" | "dir";
  /** lstat が symlink のとき true (type は辿った先の種別)。symlink は走査で辿らない */
  symlink?: boolean;
}

/**
 * GET /v1/files/find の応答。path は検索した実ディレクトリの root 相対パス (一覧と同じ規則)。
 * matches は検索したディレクトリの直下から幅優先で、同じ階層は名前順に並ぶ。
 */
export interface SandboxFileFindResult {
  path: string;
  matches: SandboxFileFindMatch[];
  truncated: boolean;
}

/** 名前検索の結果上限。超えたら truncated: true で打ち切る */
export const SANDBOX_MAX_FIND_RESULTS = 200;
/** 名前検索が走査するエントリ数の上限。大きな依存ツリーがあっても応答を返し切る */
export const SANDBOX_MAX_FIND_VISITED = 20_000;
/** 名前検索の照合語の長さ上限 (1 セグメント名の上限に合わせる) */
export const SANDBOX_MAX_FIND_QUERY_LENGTH = 200;

export interface SandboxFileStat {
  path: string;
}

/**
 * GET /v1/files/git の応答。branch は HEAD が指すブランチ名で、detached HEAD では短縮 SHA。
 * repo の外・git が無い環境では null (一覧やツリーの表示を止めるエラーではない)。
 */
export interface SandboxGitInfo {
  branch: string | null;
}

/**
 * GET /v1/skills の 1 件。走査規則 (hidden / node_modules / ignore ファイル / frontmatter 検証) は
 * SDK の loadSkillsFromDir に委譲し、ここでは SKILL.md だけを返す。
 * path は realpath (= root 内の絶対パス) で、symlink を解決した実体を指す (read 時の内容と一致させる)。
 */
export interface SandboxSkillEntry {
  name: string;
  description: string;
  path: string;
  disableModelInvocation: boolean;
}

/** GET /v1/skills の応答。同じ実体へ解決する重複 (symlink / 循環リンク) は path ごとに 1 件へ畳む */
export interface SandboxSkillsResponse {
  skills: SandboxSkillEntry[];
}

export interface SandboxSkillFileDetail {
  name: string;
  description: string;
  body: string;
  relativePath: string;
  /** 元ファイルのバイト列の SHA-256 (hex)。保存はこの値の一致を要求する */
  fileVersion: string;
  /** SKILL.md の mtime (epoch ms)。画面に出す目安で、保存の照合には使わない */
  mtime: number;
  editable: boolean;
  reason?: string;
}

/** POST /v1/skills/file の要求。new path はサンドボックス側で組み立てる */
export interface SandboxSkillCreateBody {
  name: string;
  description: string;
  body: string;
}

export interface SandboxSkillCreateResult {
  relativePath: string;
  fileVersion: string;
}

/** PATCH /v1/skills/file の要求。name の変更は受け付けない */
export interface SandboxSkillSaveBody {
  relativePath: string;
  fileVersion: string;
  description: string;
  body: string;
}

export interface SandboxSkillSaveResult {
  relativePath: string;
  fileVersion: string;
}

export interface SandboxSkillDeletePreview {
  relativePath: string;
  name: string;
  dir: string;
  /** フォルダ全体のダイジェスト。エントリ種別・内容ハッシュ・symlink のリンク文字列を含む */
  treeVersion: string;
  entries: number;
  bytes: number;
  files: string[];
}

/** スキル取り込みの plan が返す 1 件の分類。`invalid` のときだけ理由が入る */
export type SandboxSkillImportStatus = "new" | "identical" | "conflict" | "invalid";

export interface SandboxSkillImportPlanEntry {
  name: string;
  status: SandboxSkillImportStatus;
  reason?: string;
  /** 同名を持つ GitHub 同期元 (`owner/repo`)。この行は `conflict` で、置き換えの指定でも取り込まない */
  syncedSource?: string;
}

/** POST /v1/skills/import の dry run の応答。何も変更しない */
export interface SandboxSkillsImportPlan {
  skills: SandboxSkillImportPlanEntry[];
  entries: number;
  bytes: number;
}

/** 取り込んだ (置き換えた) スキル 1 件。fileVersion は取り込んだ SKILL.md のバイト列の SHA-256 */
export interface SandboxSkillImportApplied {
  name: string;
  relativePath: string;
  fileVersion: string;
  replaced: boolean;
}

export interface SandboxSkillImportSkipped {
  name: string;
  reason: string;
}

export interface SandboxSkillsImportApply {
  applied: SandboxSkillImportApplied[];
  skipped: SandboxSkillImportSkipped[];
  entries: number;
  bytes: number;
}

/** 取り込みの応答は mode で形が違う (plan は skills、apply は applied / skipped) */
export type SandboxSkillsImportResult = SandboxSkillsImportPlan | SandboxSkillsImportApply;

/** 同期元 1 件の登録情報と、そこから発見できるスキル。`revision` は反映のたびに変わる */
export interface SandboxSkillSource {
  repoId: number;
  owner: string;
  repo: string;
  url: string;
  commit: string;
  /** 最後に反映に成功した時刻 (epoch ms) */
  syncedAt: number;
  revision: string;
  skills: SandboxSkillEntry[];
}

export interface SandboxSkillSourcesResponse {
  sources: SandboxSkillSource[];
}

export type SandboxSkillSourceChange = "added" | "updated" | "unchanged" | "removed";

export interface SandboxSkillSourcePreviewEntry {
  name: string;
  description: string;
  change: SandboxSkillSourceChange;
}

/** 反映前の確認。`token` は 1 回だけ使え、確認時の登録状態が変わると無効になる */
export interface SandboxSkillSourcePreview {
  token: string;
  mode: "new" | "sync";
  repoId: number;
  owner: string;
  repo: string;
  url: string;
  commit: string;
  /** 反映中のコミット (`sync` のときだけ) */
  currentCommit?: string;
  skills: SandboxSkillSourcePreviewEntry[];
}

/**
 * GUI から保存できる SKILL.md のサイズ。保存の要求は BFF の bodyGuard (64 KiB) を通るため、
 * これを超えるファイルは閲覧だけができる (値の正は server/src/http.ts の MAX_BODY_BYTES)。
 */
export const SANDBOX_MAX_SKILL_SAVE_BYTES = 64 * 1024;

export interface SandboxFilePreview {
  text: string;
}

export interface SandboxDownloadPlanFile {
  name: string;
  size: number;
}

/**
 * GET /v1/files/download/plan の応答。check と同じ走査に、公開前プレビューが使う一覧を足したもの。
 * `files` / `links` / `oversizeFiles` は上限で打ち切り、全体の `entries` / `bytes` は常に走査した値。
 */
export interface SandboxDownloadPlan {
  kind: "file" | "archive";
  name: string;
  entries: number;
  bytes: number;
  files: SandboxDownloadPlanFile[];
  truncated: boolean;
  /** symlink / 特殊ファイルのパス。公開されないので一覧と分けて返す */
  links: string[];
  linksTruncated: boolean;
  /** `maxFileBytes` を超えたファイルのパス。全体の上限とは別で、公開は失敗する */
  oversizeFiles: string[];
  oversizeTruncated: boolean;
  /** 最上位の `index.html` を走査中に見たか (一覧の打ち切りと無関係) */
  hasIndexHtml: boolean;
  /** 除外規則で落とした名前 (重複なし・規則の順) */
  skipped: string[];
  /** 検出を頼まれたときだけ付ける。件数・サイズ・一覧は、検出したファイルを含めず解除済みを含める */
  dangerous?: SandboxDangerousFiles;
}

/** 走査で見つけた危険ファイル */
export interface SandboxDangerousFiles {
  /** 自動除外するファイル (先頭だけ) */
  files: DangerousFile[];
  truncated: boolean;
  /** 解除済みで、この走査に実在したファイル */
  released: DangerousFile[];
}

/** GET /v1/files/download/check の応答。download と同じ走査 (除外 / symlink / 上限) の結果を返す */
export interface SandboxDownloadCheck {
  kind: "file" | "archive";
  name: string;
  /** 含まれるファイルの合計サイズ（単体ファイルはそのサイズ）。単体ファイルも ZIP と同じ上限で拒否する */
  bytes: number;
  entries: number;
  /** 除外規則で落とした名前（重複なし・規則の順） */
  skipped: string[];
}

/**
 * プレビューで読むファイルサイズの上限 (これより大きいと 400)。
 * 値の理由と変更手順は docs/file-preview.md の「上限」を参照する。
 */
export const SANDBOX_MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

/**
 * 引き継ぎメモ (HANDOFF.md) の読み取り上限。既存のプレビューの上限とは別に持ち、
 * 引き継ぎだけがこの値で拒否する (プレビューの上限を変えても引き継ぎの契約は動かさない)。
 */
export const SANDBOX_MAX_HANDOFF_BYTES = 2 * 1024 * 1024;

export interface SandboxHandoffRead {
  text: string;
}

/**
 * POST /v1/files/handoff の応答。`written` は追記したか (先頭行のハッシュが同じときは false)、
 * `created` はこの要求がファイルを作ったか (新規作成の rollback の判定に使う)。
 */
export interface SandboxHandoffWrite {
  path: string;
  written: boolean;
  created: boolean;
}

/**
 * POST /v1/files/handoff/rollback の応答。`deleted` は内容が `expected` と一致して実際に消したか
 * (背後で他の追記が入っていた / 既に無いときは false。他の追記を巻き戻さない)。
 */
export interface SandboxHandoffRollback {
  deleted: boolean;
}

/**
 * アップロード / 生配信の 1 ファイル上限 (100 MiB)。クライアントの申告サイズは信用せず、ここで数える。
 */
export const SANDBOX_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/**
 * ダウンロードの合計サイズ上限。Zip64 を書かないため、ZIP も単体ファイルも同じ値で抑える
 * (アップロード / 生配信の上限と同値。4 GiB 未満の通常の ZIP フィールドに収める)。
 */
export const SANDBOX_MAX_ARCHIVE_BYTES = SANDBOX_MAX_UPLOAD_BYTES;

/** ZIP のエントリ数上限。EOCD の件数は 16bit (65,535) なので余裕をもって抑える */
export const SANDBOX_MAX_ARCHIVE_ENTRIES = 10_000;

/**
 * 計画 (plan) が応答に載せるファイル数の上限。一覧 API の `SANDBOX_MAX_FILE_ENTRIES` とは用途が違う
 * (こちらは ZIP 全量の先頭をプレビューへ見せるための値) ため、別の定数として持つ。
 */
export const SANDBOX_MAX_PLAN_FILES = 500;

/** 計画が載せるパス一覧 (links / oversizeFiles / 検出した危険ファイル) の上限 */
export const SANDBOX_MAX_PLAN_PATHS = 100;

/**
 * GET /v1/files/download/plan の `maxFileBytes` の解釈結果。省略は「個別サイズを見ない」で、
 * 0・負数・非整数・`SANDBOX_MAX_ARCHIVE_BYTES` 超は不正 (400)。
 */
export type MaxFileBytesQuery = { ok: true; value?: number } | { ok: false; message: string };

export function maxFileBytesQueryError(): string {
  return `maxFileBytes must be a positive integer up to ${SANDBOX_MAX_ARCHIVE_BYTES}`;
}

export function parseMaxFileBytesQuery(values: string[] | undefined): MaxFileBytesQuery {
  if (!values || values.length === 0) return { ok: true };
  if (values.length !== 1) return { ok: false, message: maxFileBytesQueryError() };
  const raw = values[0];
  if (!/^[0-9]+$/.test(raw)) return { ok: false, message: maxFileBytesQueryError() };
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0 || value > SANDBOX_MAX_ARCHIVE_BYTES) {
    return { ok: false, message: maxFileBytesQueryError() };
  }
  return { ok: true, value };
}

/** 1 セグメントの名前の上限 (文字数)。アップロードの保存名とリネーム先に使う。 */
export const SANDBOX_MAX_ENTRY_NAME_LENGTH = 200;

/**
 * `GET /v1/files/image-input` の許可範囲 (scope) の数。BFF はセッション cwd と添付置き場を送るため、
 * 直叩きで範囲を増やせないよう上限を置く。
 */
export const SANDBOX_MAX_IMAGE_INPUT_SCOPES = 8;

/**
 * GET /v1/files/raw が配信する画像の拡張子と Content-Type。SVG / HTML は同一オリジンでスクリプトが動くため載せない。
 */
export const RAW_IMAGE_CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

/**
 * 同じく音声の拡張子と Content-Type。動画 / フォントは載せず、公開 raw と HTML プレビューのアセット経路が
 * 画像と同じ allowlist として見る (BFF とサンドボックスの両方で判定する。docs/api-files.md#画像配信raw)。
 */
export const RAW_MEDIA_CONTENT_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
};

function contentTypeFor(allowlist: Record<string, string>, path: string): string | undefined {
  const extension = fileExtension(path);
  // `Object.prototype` の名前 (`.constructor` など) を拡張子に使われても allowlist を通過させない
  if (!extension || !Object.hasOwn(allowlist, extension)) return undefined;
  return allowlist[extension];
}

export function rawImageContentType(path: string): string | undefined {
  return contentTypeFor(RAW_IMAGE_CONTENT_TYPES, path);
}

export function rawMediaContentType(path: string): string | undefined {
  return contentTypeFor(RAW_MEDIA_CONTENT_TYPES, path);
}

/** 画像 / 音声の配信用 Content-Type。公開 raw とサンドボックスの raw が同じ許可範囲を引く。 */
export function rawContentType(path: string): string | undefined {
  return rawImageContentType(path) ?? rawMediaContentType(path);
}

/**
 * 1 セグメントの名前 (アップロードの保存名 / リネーム先)。保存先や親は呼び出し側が担うため、
 * 名前からディレクトリを動かせてはならない。
 */
export function isValidEntryName(name: string): boolean {
  if (!name || name.length > SANDBOX_MAX_ENTRY_NAME_LENGTH) return false;
  if (name === "." || name === "..") return false;
  if (name.includes("/") || name.includes("\\")) return false;
  // oxlint-disable-next-line no-control-regex -- ファイル名の制御文字を弾くための検出。
  return !/[\u0000-\u001f\u007f]/.test(name);
}

export interface SandboxFileUpload {
  path: string;
  /** 実際に保存された名前。同名があった場合は連番つきになる */
  name: string;
  renamed: boolean;
  size: number;
}

/** 1 イベント = 1 行。 */
export function encodeSandboxEvent(event: SandboxEvent): string {
  return `${JSON.stringify(event)}\n`;
}

/** 壊れた行は例外にする。 */
export function decodeSandboxEvent(line: string): SandboxEvent {
  const parsed = JSON.parse(line) as SandboxEvent;
  if (!parsed || typeof parsed !== "object" || typeof (parsed as { type?: unknown }).type !== "string") {
    throw new Error("Malformed sandbox event");
  }
  return parsed;
}

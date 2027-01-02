/**
 * BFF からサンドボックス ツール実行 API を呼ぶクライアント。NDJSON を execute() の契約
 * (onUpdate / result / abort) に写し替え、abort は cancel エンドポイントと接続切断の両方で伝播させる。
 */
import { declaredBodyTooLarge, readBodyBytes } from "../bounded-body";
import { messageFor } from "../errors";
import { IMAGE_INPUT_MAX_BYTES } from "../image-format";
import { startRequestDeadline } from "../request-deadline";
import {
  decodeSandboxEvent,
  type SandboxCopyDirResult,
  type SandboxCreateDirResult,
  type SandboxDownloadCheck,
  type SandboxDownloadPlan,
  type SandboxEvent,
  type SandboxFileFindResult,
  type SandboxFileListing,
  type SandboxFilePreview,
  type SandboxFileStat,
  type SandboxFileUpload,
  type SandboxGitConfig,
  type SandboxGitInfo,
  type SandboxHandoffRead,
  type SandboxHandoffRollback,
  type SandboxHandoffWrite,
  type SandboxListenerRangeScan,
  type SandboxListenerScan,
  type SandboxMoveResult,
  type SandboxRenameResult,
  type SandboxRuntimeInfo,
  type SandboxSkillCreateBody,
  type SandboxSkillCreateResult,
  type SandboxSkillDeletePreview,
  type SandboxSkillFileDetail,
  type SandboxSkillSaveBody,
  type SandboxSkillSaveResult,
  type SandboxSkillsImportResult,
  type SandboxSkillSource,
  type SandboxSkillSourcePreview,
  type SandboxSkillSourcesResponse,
  type SandboxSkillsResponse,
  type SandboxWriteScopeEntry,
  SANDBOX_EXTERNAL_BLOCKED_HEADER,
} from "./protocol";

export interface SandboxToolClientOptions {
  baseUrl: string;
  token: string;
  /** テストで差し替える fetch 実装 */
  fetchImpl?: typeof fetch;
  /** テストで短くできる診断専用の期限 (既定 8s) */
  runtimeInfoTimeoutMs?: number;
  /** テストで短くできる待受観測の期限 (既定 5s) */
  listenerScanTimeoutMs?: number;
}

/**
 * 実行環境の診断専用インターフェース。workspace 操作 (`SandboxWorkspaceClient`) と混ぜずに
 * bootstrap から注入し、既存の workspace テストスタブに診断メソッドを要求しない。
 */
export interface SandboxRuntimeDiagnostics {
  /** 認証付きの実行環境 API。本文の受信完了まで診断専用の期限を適用する */
  getRuntimeInfo(): Promise<SandboxRuntimeInfo>;
}

/** 診断 API の失敗分類。BFF の公開 DTO の state にそのまま写す。 */
export type SandboxRuntimeFailure = "unreachable" | "unauthorized" | "timeout" | "probe_failed";

/** 生のエラー文言はサーバーログにだけ出し、クライアントへは failure の分類だけを返す。 */
export class SandboxRuntimeError extends Error {
  constructor(
    message: string,
    readonly failure: SandboxRuntimeFailure,
  ) {
    super(message);
    this.name = "SandboxRuntimeError";
  }
}

/**
 * BFF → サンドボックスの診断専用 HTTP の期限。既存のファイル操作 / ツール実行のタイムアウト契約は変えず、
 * この経路だけ接続待ちと本文受信の両方に適用する (本文が止まっても UI を待たせない)。
 */
export const SANDBOX_RUNTIME_INFO_TIMEOUT_MS = 8000;

/**
 * 待受観測 (`GET /v1/procs/listeners`) の期限。実測 0.06〜0.08 秒で、停止・起動確認がサンドボックス側の
 * 停止で待ち続けないようにする (serve の操作は直列化されており、待ちは後続の操作を詰まらせる)。
 */
export const SANDBOX_LISTENER_SCAN_TIMEOUT_MS = 5000;

/**
 * 参照画像を 1 枚読み切るまでの期限。作業領域内の読み取りなので短く、超えたら接続を捨てる
 * （ユーザー中断は別に signal で伝播する）。
 */
export const SANDBOX_IMAGE_INPUT_TIMEOUT_MS = 30_000;

export interface SandboxExecuteInput {
  toolCallId?: string;
  params: unknown;
  cwd?: string;
  /**
   * この実行だけの書き込み許可 root (root 相対)。BFF 内部実行 (serve) が指定する。
   * 省略時はエージェントの bash として要求 cwd から導出される。
   */
  writeScope?: SandboxWriteScopeEntry[];
  /**
   * この実行の子プロセスへ足す環境変数。作業フォルダの「変数」と、serve 起動時の「変数 + シークレット」が届く。
   * 値は params (ツール引数) やコマンド文字列には混ぜず、リクエストの別フィールドとして送る。
   */
  env?: Record<string, string>;
  /**
   * この実行だけの Git identity。`null` は「identity なし」(useConfigOnly だけ) で、省略は旧 sandbox 互換。
   * bash のときだけ送る (BFF の serve 起動 env には付けない)。
   */
  gitConfig?: SandboxGitConfig | null;
  /**
   * この実行の子プロセスが 443 を connect してよいか。bash のときだけ送る。省略は旧 BFF 互換
   * (旧 sandbox は無視して常に 443 を開く)。
   */
  networkAccess?: boolean;
  signal?: AbortSignal | undefined;
  onUpdate?: ((partial: { content: unknown; details?: unknown }) => void) | undefined;
}

export interface SandboxExecuteResult {
  content: unknown;
  details?: unknown;
}

/** raw 配信の応答。BFF は status / ヘッダを付け直してストリームをそのまま流す。 */
export interface SandboxRawFile {
  /** 200 (全体) / 206 (部分) / 416 (範囲を満たせない)。416 も `Content-Range` を中継するため例外にしない */
  status: number;
  contentType: string;
  contentLength?: number;
  contentRange?: string;
  acceptRanges?: string;
  body: ReadableStream<Uint8Array> | null;
}

/** raw 配信へ中継する要求条件。range は BFF が受けた `Range` ヘッダをそのまま渡す。 */
export interface SandboxRawFileOptions {
  range?: string;
}

/** ダウンロードの応答。ファイル名はサンドボックスが決め、BFF は Content-Disposition ごと中継する。 */
export interface SandboxDownloadFile {
  contentType: string;
  contentDisposition: string;
  contentLength?: number;
  body: ReadableStream<Uint8Array> | null;
}

/**
 * 削除・ダウンロード・見積りの共通オプション。`timeoutMs` は削除と見積りでは応答の完了まで、
 * ダウンロードでは応答ヘッダまで (本文は `signal` だけで止める) に適用する。
 */
export interface SandboxEntryOptions {
  /** 親セグメントの symlink を辿らない。`.u7agent` 配下を対象にするときに指定する */
  noFollowParents?: boolean;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
}

/** 共有の危険ファイルの検出。`SANDBOX_DANGEROUS_FILES_CAPABILITY` を確かめてから渡す */
export interface SandboxDetectionOptions {
  /** 検出を解除するパス (対象ディレクトリからの相対)。空配列は「解除なしで検出する」 */
  releasedPaths?: readonly string[];
}

export interface SandboxUploadInput {
  /** root 相対の保存先ディレクトリ (アップロードの場合は `uploads` など) */
  dir: string;
  /** 保存名 (basename)。同名があればサンドボックスが連番を振る */
  name: string;
  body: ReadableStream<Uint8Array> | null;
  signal?: AbortSignal | undefined;
}

/**
 * スキルインポートの要求。`dryRun` / `replace` は受信した query の生の値・一覧をそのまま渡し、
 * 解釈と検証はサンドボックスに任せる (BFF は raw を中継するだけ)。
 */
export interface SandboxSkillsImportInput {
  body: ReadableStream<Uint8Array> | null;
  /** query の生の値。undefined は param なし (apply) */
  dryRun: readonly string[];
  replace: readonly string[];
  signal?: AbortSignal | undefined;
}

/** 未設定時は undefined を返し、起動はできるがセッション作成は 503 になる。 */
export function createSandboxToolClientFromEnv(
  env: NodeJS.ProcessEnv,
  fetchImpl?: typeof fetch,
): ReturnType<typeof createSandboxToolClient> | undefined {
  const baseUrl = env.PI_SANDBOX_URL?.trim();
  const token = env.PI_SANDBOX_TOKEN?.trim();
  if (!baseUrl || !token) return undefined;
  return createSandboxToolClient({ baseUrl, token, fetchImpl });
}

export interface SandboxToolClient extends SandboxRuntimeDiagnostics {
  previewFile(path: string): Promise<SandboxFilePreview>;
  execute(toolName: string, input: SandboxExecuteInput): Promise<SandboxExecuteResult>;
  listFiles(path: string): Promise<SandboxFileListing>;
  /** root 相対のディレクトリから名前を再帰検索する。中身は読まず、`.git` と symlink の先は辿らない */
  findFiles(path: string, query: string): Promise<SandboxFileFindResult>;
  /**
   * root 相対の参照が通常ファイルとして実在するかの確認。本文は取得しない (存在確認だけに使う)。
   * 実在は 200、不存在は 404、不正・root 外・通常ファイル以外 (ディレクトリ等) は 400。
   */
  statFile(path: string): Promise<SandboxFileStat>;
  /** root 相対のディレクトリが属する repo のブランチ。repo の外・git が無い環境は branch: null */
  getGitInfo(path: string): Promise<SandboxGitInfo>;
  /** `.agents/skills` 配下の発見 (dir は root 相対)。不存在の dir は 404 */
  listSkills(dir: string): Promise<SandboxSkillsResponse>;
  /**
   * 共通スキル 1 件の編集内容。name / description は SDK の発見結果、body は frontmatter を除いた原文で
   * trim しない。不存在は 404、置き場の外・SKILL.md 以外は 400。
   */
  getSkillFile(relativePath: string): Promise<SandboxSkillFileDetail>;
  /** 共通スキルの新規作成 (既存ディレクトリ / 同名は 409、SDK 検証の失敗は 400) */
  createSkillFile(input: SandboxSkillCreateBody): Promise<SandboxSkillCreateResult>;
  /** 共通スキルの保存。版の不一致は 409、安全に差し替えられない frontmatter は 400 */
  saveSkillFile(input: SandboxSkillSaveBody): Promise<SandboxSkillSaveResult>;
  /** 削除する専用フォルダと treeVersion を取る。取消のために何も変更しない */
  previewSkillDelete(relativePath: string): Promise<SandboxSkillDeletePreview>;
  /** 専用フォルダを配下ごと削除する。treeVersion の不一致は 409 */
  deleteSkillFolder(relativePath: string, treeVersion: string): Promise<void>;
  /**
   * `.agents/skills` の ZIP エクスポート。保存名と `Content-Disposition` はサンドボックスが決める。
   * `relativePath` (直下のスキルの SKILL.md) を渡すと、そのスキル 1 つだけを入れる。
   */
  exportSkills(relativePath?: string): Promise<SandboxDownloadFile>;
  /** エクスポートの見積り (件数 / 合計サイズ / `.git` の除外)。上限超過は 413 */
  checkSkillsExport(relativePath?: string): Promise<SandboxDownloadCheck>;
  /** `.agents/skills` の ZIP インポート。plan / apply で応答の形が違い、両方の検証を通す */
  importSkills(input: SandboxSkillsImportInput): Promise<SandboxSkillsImportResult>;
  listSkillSources(): Promise<SandboxSkillSourcesResponse>;
  /** 固定コミットの ZIP を渡し、展開と検証まで行う。反映は applySkillSource */
  previewSkillSource(input: SandboxSkillSourcePreviewRequest): Promise<SandboxSkillSourcePreview>;
  applySkillSource(token: string): Promise<SandboxSkillSource>;
  removeSkillSource(repoId: number, revision: string): Promise<void>;
  createDir(path: string): Promise<SandboxCreateDirResult>;
  /** root 相対のディレクトリを別の親へ複製する (親の symlink は辿らない) */
  copyDirectory(from: string, to: string, options?: SandboxEntryOptions): Promise<SandboxCopyDirResult>;
  /**
   * root 相対の引き継ぎメモ (HANDOFF.md) を読む。専用の上限 (2 MiB) / UTF-8 / バイナリの判定を持ち、
   * 実在しない / 不正パスは 404、上限や形式の違反は 400。プレビューの上限を流用しない。
   */
  readHandoff(path: string): Promise<SandboxHandoffRead>;
  /**
   * root 相対の引き継ぎメモを原子的に先頭追記する。同じ実パスへの並行要求はサンドボックス内で直列化し、
   * 先頭行に `dedupeKey` があれば追記しない (`written: false`)。既存の中身は解釈せずそのまま残す。
   */
  writeHandoff(input: { path: string; section: string; dedupeKey: string }): Promise<SandboxHandoffWrite>;
  /**
   * 新規作成した引き継ぎメモの取り消し。内容が `expected` と一致するときだけ削除し、
   * 照合から削除までを追記と同じ実パス排他の中で行う (背後で進んだ他の追記を巻き戻さない)。
   */
  rollbackHandoff(input: { path: string; expected: string }): Promise<SandboxHandoffRollback>;
  /** root 相対のエントリ (ファイル / ディレクトリ) の名前を変える。同名はサンドボックスが 409 で拒む */
  renameEntry(path: string, name: string): Promise<SandboxRenameResult>;
  /** root 相対のエントリを別の親へ移す。移動先の親は実在が必要で、既存の移動先は 409 で拒む */
  moveEntry(from: string, to: string): Promise<SandboxMoveResult>;
  deleteFile(path: string): Promise<void>;
  /**
   * 配下ごとのディレクトリ削除 (recursive はサンドボックスが true 固定で受ける)。
   * `noFollowParents` は親セグメントの symlink を拒否する (`no-follow-parents-v1` が要る)。
   */
  deleteDirectory(path: string, options?: SandboxEntryOptions): Promise<void>;
  uploadFile(input: SandboxUploadInput): Promise<SandboxFileUpload>;
  rawFile(path: string, options?: SandboxRawFileOptions): Promise<SandboxRawFile>;
  /**
   * 参照画像を読む (実パスが BFF 指定の `scope` 内のときのみ返却)。
   * 形式判定は BFF が実バイトで行うため、206 や途中切断を通さず上限付きで本文を読み切る。
   */
  readImageInput(path: string, scope: readonly string[], signal?: AbortSignal | undefined): Promise<Uint8Array>;
  /** 通常ファイルは生配信、ディレクトリは ZIP。保存名と `Content-Disposition` はサンドボックスが決める */
  downloadEntry(
    path: string,
    excludeNames: readonly string[],
    options?: SandboxEntryOptions & SandboxDetectionOptions,
  ): Promise<SandboxDownloadFile>;
  /** 成果物の ZIP を一時展開して撮る。失敗の status はサンドボックスの値をそのまま持つ */
  capturePage(body: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<SandboxPageCaptureResult>;
  /** download と同じ走査の見積り（除外名 / 合計サイズ / エントリ数）。上限超過は 413 で拒否される */
  checkDownload(
    path: string,
    excludeNames: readonly string[],
    options?: SandboxEntryOptions,
  ): Promise<SandboxDownloadCheck>;
  /**
   * サンドボックスの capability 一覧 (`GET /healthz`)。重い診断 (`getRuntimeInfo`) を避けて機能の有無だけを確かめる。
   * 旧 sandbox は返さないので空配列になる。
   */
  getCapabilities(options?: { signal?: AbortSignal | undefined }): Promise<readonly string[]>;
  /**
   * download と同じ走査に、プレビュー用の一覧を足した計画。`maxFileBytes` は個別サイズの申告だけで、
   * 合計 / 件数の上限超過は check と同じく 413 で拒否される。
   */
  planDownload(
    path: string,
    excludeNames: readonly string[],
    maxFileBytes?: number,
    options?: SandboxDetectionOptions,
  ): Promise<SandboxDownloadPlan>;
  /**
   * 指定ポートの待受 inode と、`scan: true` のときだけ所有 PID を返す。serve の所有者照合が使う。
   * bash 実行は Landlock の ptrace 制限で他ドメインの `/proc/<pid>/fd` を読めないため、service 本体が走査する。
   */
  scanListeners(port: number, options: { scan: boolean }): Promise<SandboxListenerScan>;
  /**
   * `from`..`to` の待受ポート一覧。待受の無いポートは返らず、所有 PID の fd 走査もしないため、
   * 状態表示のポーリングに使える。
   */
  scanListenerRange(from: number, to: number): Promise<SandboxListenerRangeScan>;
}

/** /api/files とアップロードが使うサンドボックス機能 (テストはこれを stub に差し替える)。 */ export type SandboxWorkspaceClient =
  Pick<
    SandboxToolClient,
    | "listFiles"
    | "findFiles"
    | "statFile"
    | "getGitInfo"
    | "listSkills"
    | "createDir"
    | "renameEntry"
    | "deleteFile"
    | "deleteDirectory"
    | "previewFile"
    | "uploadFile"
    | "rawFile"
    | "downloadEntry"
    | "checkDownload"
  > &
    // 同期スキルを持たない stub を許し、無ければ同期元なしとして扱う
    Partial<Pick<SandboxToolClient, "listSkillSources">>;

export type SandboxSkillSourceClient = Pick<
  SandboxToolClient,
  "listSkillSources" | "previewSkillSource" | "applySkillSource" | "removeSkillSource"
>;

export interface SandboxSkillSourcePreviewRequest {
  repoId: number;
  owner: string;
  repo: string;
  commit: string;
  body: ReadableStream<Uint8Array>;
  signal?: AbortSignal;
}

export interface SandboxPageCaptureResult {
  image: Uint8Array;
  /** ページの外部への通信を拒否した。公開先とは見た目が違うことがある */
  externalBlocked: boolean;
}

/** 共有物の撮影だけが使うサンドボックス機能。本文は撮影する成果物の ZIP */
export type SandboxPageCaptureClient = Pick<SandboxToolClient, "capturePage">;

/** capability の確認だけが使うサンドボックス機能 (workspace のスタブを広げないよう型を分ける) */
export type SandboxCapabilityClient = Pick<SandboxToolClient, "getCapabilities">;

/**
 * 共通スキル (`.agents/skills`) の GUI CRUD が使うサンドボックス機能。一覧 (listSkills) は既存の
 * workspace の狭い IF が担うためここには含めず、CRUD を使わない既存の stub へ必須メソッドを足さない。
 */
export type SandboxSkillFileClient = Pick<
  SandboxToolClient,
  "getSkillFile" | "createSkillFile" | "saveSkillFile" | "previewSkillDelete" | "deleteSkillFolder"
>;

/**
 * 共有のプレビュー (plan) が使うサンドボックス機能。workspace の狭い IF を広げないよう型を分ける
 * (preview を使わない既存のスタブへ planDownload を要求しない)。
 */
export type SandboxDownloadPlanClient = Pick<SandboxToolClient, "planDownload">;

/**
 * スキルのエクスポート / インポートが使うサンドボックス機能。GUI CRUD の stub を広げないよう型を分ける
 * (インポートは raw body を中継するため、bodyGuard より前のルートからだけ使う)。
 */
export type SandboxSkillArchiveClient = Pick<SandboxToolClient, "exportSkills" | "checkSkillsExport" | "importSkills">;

/**
 * セッションの引っ越し (作業フォルダ / 添付の移動) が使うサンドボックス機能。workspace のスタブを
 * 広げないよう型を分ける (親ディレクトリの作成は workspace 側の createDir を使う)。
 */
export type SandboxMoveClient = Pick<SandboxToolClient, "moveEntry">;

/** 分岐で作業フォルダ / 添付を複製するサンドボックス機能。move のスタブを広げないよう型を分ける */
export type SandboxCopyClient = Pick<SandboxToolClient, "copyDirectory">;

/**
 * 引き継ぎのメモ (HANDOFF.md) の読み取りと書込みが使うサンドボックス機能。
 * 移動のスタブを広げないよう型を分ける。
 */
export type SandboxHandoffClient = Pick<SandboxToolClient, "readHandoff" | "writeHandoff" | "rollbackHandoff">;

/**
 * serve の記録の読み書きと起動・停止が使うサンドボックス機能。workspace のスタブへ execute を
 * 要求しないよう型を分ける。使うのは既存のツール実行と、待受プロセスの観測だけ。
 */
export type SandboxExecClient = Pick<SandboxToolClient, "execute">;

/** 待受プロセスの観測 (serve の所有者照合と空きポートの採番) が使うサンドボックス機能 */
export type SandboxProcessScanClient = Pick<SandboxToolClient, "scanListeners" | "scanListenerRange">;

/** serve が使うサンドボックス機能。実行と観測の両方を満たすものを注入する */
export type SandboxServeClient = SandboxExecClient & SandboxProcessScanClient;

/**
 * status は BFF がそのまま応答に使うステータス。サンドボックス由来の 4xx (不正パス・不存在) は透過し、
 * 接続失敗・認証失敗・サンドボックス側障害は 502 に寄せる。
 */
export class SandboxRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "SandboxRequestError";
  }
}

type SandboxRequestInit = Omit<RequestInit, "headers"> & {
  headers?: Record<string, string>;
  acceptJson?: boolean;
  duplex?: "half";
};

export function createSandboxToolClient(options: SandboxToolClientOptions): SandboxToolClient {
  const baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
  const token = options.token.trim();
  const fetchImpl = options.fetchImpl ?? fetch;
  const runtimeInfoTimeoutMs = options.runtimeInfoTimeoutMs ?? SANDBOX_RUNTIME_INFO_TIMEOUT_MS;
  const listenerScanTimeoutMs = options.listenerScanTimeoutMs ?? SANDBOX_LISTENER_SCAN_TIMEOUT_MS;
  if (!baseUrl || !token) {
    throw new Error("Sandbox tool client requires baseUrl and token");
  }

  function request(path: string, { headers, acceptJson = true, ...init }: SandboxRequestInit = {}): Promise<Response> {
    return fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(acceptJson ? { Accept: "application/json" } : {}),
        ...headers,
      },
    });
  }

  function connectionFailureMessage(error: unknown): string {
    return `サンドボックス (${baseUrl}) に接続できません: ${messageFor(error)}`;
  }

  async function fetchResponse(path: string, init?: SandboxRequestInit): Promise<Response> {
    try {
      return await request(path, init);
    } catch (error) {
      throw new SandboxRequestError(connectionFailureMessage(error), 502);
    }
  }

  async function expectOk(
    path: string,
    label: string,
    mapError: typeof jsonError,
    init?: SandboxRequestInit,
  ): Promise<Response> {
    const response = await fetchResponse(path, init);
    if (!response.ok) throw await mapError(response, label);
    return response;
  }

  async function readJson<T>(
    path: string,
    label: string,
    mapError: typeof jsonError,
    init?: SandboxRequestInit,
  ): Promise<T> {
    const response = await expectOk(path, label, mapError, init);
    return (await response.json()) as T;
  }

  async function sendJson<T>(
    path: string,
    method: "POST" | "PATCH",
    body: unknown,
    label: string,
    mapError: typeof jsonError,
  ): Promise<T> {
    return readJson<T>(path, label, mapError, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function deleteWithoutBody(
    path: string,
    label: string,
    mapError: typeof jsonError,
    signal?: AbortSignal,
  ): Promise<void> {
    // 削除の成功は 204 で、解釈する JSON 本文がない。
    await expectOk(path, label, mapError, { method: "DELETE", ...(signal ? { signal } : {}) });
  }

  async function requestListenerScan<T>(query: URLSearchParams): Promise<T> {
    const controller = new AbortController();
    let rejectTimeout: ((error: Error) => void) | undefined;
    // fetch や本文読み取りが signal を無視する実装でも期限で抜ける。
    const timeout = new Promise<never>((_resolve, reject) => {
      rejectTimeout = reject;
    });
    const timer = setTimeout(() => {
      controller.abort();
      rejectTimeout?.(new Error("サンドボックスの待受観測がタイムアウトしました"));
    }, listenerScanTimeoutMs);
    try {
      const response = await Promise.race([
        fetchResponse(`/v1/procs/listeners?${query.toString()}`, { signal: controller.signal }),
        timeout,
      ]);
      if (!response.ok) {
        throw await Promise.race([jsonError(response, "待受プロセスの観測に失敗しました"), timeout]);
      }
      return await Promise.race([response.json() as Promise<T>, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function getRuntimeInfo(): Promise<SandboxRuntimeInfo> {
    const controller = new AbortController();
    let rejectTimeout: ((error: SandboxRuntimeError) => void) | undefined;
    // fetch / 本文読み取りが signal を無視しても期限で抜けられるよう、拒否を race で重ねる
    const timeout = new Promise<never>((_resolve, reject) => {
      rejectTimeout = reject;
    });
    const timer = setTimeout(() => {
      controller.abort();
      rejectTimeout?.(new SandboxRuntimeError("サンドボックスの実行環境診断がタイムアウトしました", "timeout"));
    }, runtimeInfoTimeoutMs);

    try {
      let response: Response;
      try {
        response = await Promise.race([request("/v1/runtime/info", { signal: controller.signal }), timeout]);
      } catch (error) {
        if (error instanceof SandboxRuntimeError) throw error;
        throw new SandboxRuntimeError(connectionFailureMessage(error), "unreachable");
      }
      if (response.status === 401 || response.status === 403) {
        cancelBody(response);
        throw new SandboxRuntimeError(
          "サンドボックスの認証に失敗しました (PI_SANDBOX_TOKEN を確認してください)",
          "unauthorized",
        );
      }
      if (!response.ok) {
        cancelBody(response);
        throw new SandboxRuntimeError(
          `サンドボックスの実行環境情報を取得できませんでした (HTTP ${response.status})`,
          "probe_failed",
        );
      }
      try {
        return await Promise.race([response.json() as Promise<SandboxRuntimeInfo>, timeout]);
      } catch (error) {
        if (error instanceof SandboxRuntimeError) throw error;
        throw new SandboxRuntimeError("サンドボックスの実行環境の応答が不正です", "probe_failed");
      } finally {
        cancelBody(response);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async function readImageInput(path: string, scope: readonly string[], signal?: AbortSignal): Promise<Uint8Array> {
    const deadline = startRequestDeadline(SANDBOX_IMAGE_INPUT_TIMEOUT_MS, signal);
    try {
      return await readImageInputWithSignal(path, scope, deadline.signal, () => deadline.timedOut);
    } finally {
      deadline.clear();
    }
  }

  async function readImageInputWithSignal(
    path: string,
    scope: readonly string[],
    signal: AbortSignal,
    timedOut: () => boolean,
  ): Promise<Uint8Array> {
    const params = new URLSearchParams({ path });
    for (const dir of scope) params.append("scope", dir);
    let response: Response;
    try {
      response = await fetchResponse(`/v1/files/image-input?${params.toString()}`, { signal });
    } catch (error) {
      if (timedOut()) throw new SandboxRequestError("参照画像の読み取りがタイムアウトしました", 504);
      throw error;
    }
    if (response.status !== 200) {
      // 206 / 416 の部分応答は完成画像ではない。本文を捨てて、provider を呼ぶ前に拒否する
      if (response.status === 206 || response.status === 416) {
        await response.body?.cancel().catch(() => {});
        throw new SandboxRequestError(`参照画像は全体応答だけを受け付けます (HTTP ${response.status})`, 502);
      }
      if (!response.ok) throw await rawError(response, "参照画像を読み取れませんでした");
    }
    const tooLarge = (): SandboxRequestError =>
      new SandboxRequestError(`参照画像が大きすぎます（上限 ${IMAGE_INPUT_MAX_BYTES} バイト）`, 413);
    const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    if (declaredBodyTooLarge(contentLength, IMAGE_INPUT_MAX_BYTES)) {
      await response.body?.cancel().catch(() => {});
      throw tooLarge();
    }
    const reader = response.body?.getReader();
    if (!reader) throw new SandboxRequestError("参照画像の応答に本文がありません", 502);
    let bytes: Uint8Array;
    try {
      const result = await readBodyBytes(reader, IMAGE_INPUT_MAX_BYTES);
      if (result === undefined) throw tooLarge();
      bytes = result;
    } catch (error) {
      if (timedOut()) throw new SandboxRequestError("参照画像の読み取りがタイムアウトしました", 504);
      throw error;
    } finally {
      reader.releaseLock();
    }
    // Content-Length と異なる本文は完成画像として扱わない。
    if (Number.isFinite(contentLength) && bytes.byteLength !== contentLength) {
      throw new SandboxRequestError("参照画像の受信が途中で終わりました", 502);
    }
    if (bytes.byteLength === 0) throw new SandboxRequestError("参照画像が空です", 400);
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  async function execute(toolName: string, input: SandboxExecuteInput): Promise<SandboxExecuteResult> {
    if (input.signal?.aborted) {
      throw new Error("Operation aborted");
    }
    const controller = new AbortController();
    let executionId: string | undefined;
    const onOuterAbort = () => {
      // start 前は実行 ID が無く cancel を送れないため、接続切断に任せる。
      // controller.signal はこの直後に abort されるので、cancel は専用のタイムアウトで送る。
      if (executionId) {
        void request(`/v1/executions/${encodeURIComponent(executionId)}/cancel`, {
          method: "POST",
          acceptJson: false,
          signal: AbortSignal.timeout(SANDBOX_CANCEL_TIMEOUT_MS),
        }).catch(() => {});
      }
      controller.abort();
    };
    input.signal?.addEventListener("abort", onOuterAbort, { once: true });

    try {
      let response: Response;
      try {
        response = await request(`/v1/tools/${encodeURIComponent(toolName)}/execute`, {
          method: "POST",
          acceptJson: false,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/x-ndjson",
          },
          body: JSON.stringify({
            toolCallId: input.toolCallId,
            params: input.params,
            cwd: input.cwd,
            writeScope: input.writeScope,
            env: input.env,
            gitConfig: input.gitConfig,
            networkAccess: input.networkAccess,
          }),
          signal: controller.signal,
        });
      } catch (error) {
        if (input.signal?.aborted) throw new Error("Operation aborted");
        throw new Error(connectionFailureMessage(error));
      }

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        if (response.status === 401 || response.status === 403) {
          throw new Error("サンドボックスの認証に失敗しました (PI_SANDBOX_TOKEN を確認してください)");
        }
        if (response.status === 404) {
          throw new Error(`サンドボックスにツールがありません: ${toolName}`);
        }
        throw new Error(
          `サンドボックスのツール実行が失敗しました (HTTP ${response.status})${detail ? `: ${detail}` : ""}`,
        );
      }
      if (!response.body) {
        throw new Error("サンドボックスがストリームを返しませんでした");
      }

      return await consumeStream(response.body, input, {
        setExecutionId: (id) => {
          executionId = id;
        },
        isOuterAborted: () => Boolean(input.signal?.aborted),
      });
    } finally {
      input.signal?.removeEventListener("abort", onOuterAbort);
    }
  }

  return {
    execute,
    getRuntimeInfo,
    listFiles: async (path) =>
      readJson(`/v1/files?path=${encodeURIComponent(path)}`, "ファイル一覧を取得できませんでした", jsonError),
    findFiles: async (path, query) =>
      readJson(
        `/v1/files/find?path=${encodeURIComponent(path)}&q=${encodeURIComponent(query)}`,
        "ファイル検索を実行できませんでした",
        jsonError,
      ),
    // 存在確認にテキスト固有の 400 を混ぜない。
    statFile: async (path) =>
      readJson(`/v1/files/stat?path=${encodeURIComponent(path)}`, "ファイルを確認できませんでした", jsonError),
    getGitInfo: async (path) =>
      readJson(`/v1/files/git?path=${encodeURIComponent(path)}`, "git 情報を取得できませんでした", jsonError),
    async listSkills(dir) {
      const response = await expectOk(
        `/v1/skills?dir=${encodeURIComponent(dir)}`,
        "スキル一覧を取得できませんでした",
        jsonError,
      );
      // 200 の契約外の本文（切断・プロキシの HTML など）を、呼び出し側の内部エラー (500) と混同しない。
      try {
        return (await response.json()) as SandboxSkillsResponse;
      } catch (error) {
        throw new SandboxRequestError(`スキル一覧の応答が不正です: ${messageFor(error)}`, 502);
      }
    },
    // relativePath は一覧と同じ root 相対。保存できない内容は editable: false と reason で返る。
    getSkillFile: async (relativePath) =>
      readJson(
        `/v1/skills/file?relativePath=${encodeURIComponent(relativePath)}`,
        "スキルの内容を取得できませんでした",
        jsonError,
      ),
    createSkillFile: (input) => sendJson("/v1/skills/file", "POST", input, "スキルを作成できませんでした", jsonError),
    saveSkillFile: (input) => sendJson("/v1/skills/file", "PATCH", input, "スキルを保存できませんでした", jsonError),
    previewSkillDelete: async (relativePath) =>
      readJson(
        `/v1/skills/file/delete-preview?relativePath=${encodeURIComponent(relativePath)}`,
        "削除する内容を確認できませんでした",
        jsonError,
      ),
    async deleteSkillFolder(relativePath, treeVersion) {
      // 他の DELETE と同じく、body ではなくクエリだけで渡す。
      const query = new URLSearchParams({ relativePath, treeVersion });
      return deleteWithoutBody(`/v1/skills/file?${query.toString()}`, "スキルを削除できませんでした", jsonError);
    },
    previewFile: async (path) =>
      readJson(`/v1/files/preview?path=${encodeURIComponent(path)}`, "プレビューを取得できませんでした", jsonError),
    createDir: (path) => sendJson("/v1/dirs", "POST", { path }, "ディレクトリを作成できませんでした", jsonError),
    copyDirectory: async (from, to, entryOptions) =>
      withEntryDeadline(entryOptions, "ディレクトリのコピーがタイムアウトしました", (signal) =>
        readJson("/v1/dirs/copy", "ディレクトリをコピーできませんでした", jsonError, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from, to }),
          ...(signal ? { signal } : {}),
        }),
      ),
    readHandoff: async (path) =>
      readJson(`/v1/files/handoff?path=${encodeURIComponent(path)}`, "引き継ぎメモを読めませんでした", jsonError),
    writeHandoff: (input) => sendJson("/v1/files/handoff", "POST", input, "引き継ぎメモを書けませんでした", jsonError),
    rollbackHandoff: (input) =>
      sendJson("/v1/files/handoff/rollback", "POST", input, "引き継ぎメモを取り消せませんでした", jsonError),
    renameEntry: (path, name) =>
      sendJson("/v1/files/rename", "POST", { path, name }, "名前を変更できませんでした", jsonError),
    moveEntry: (from, to) => sendJson("/v1/files/move", "POST", { from, to }, "移動できませんでした", jsonError),
    deleteFile: async (path) =>
      deleteWithoutBody(`/v1/files?path=${encodeURIComponent(path)}`, "ファイルを削除できませんでした", jsonError),
    deleteDirectory: async (path, entryOptions) =>
      withEntryDeadline(entryOptions, "ディレクトリの削除がタイムアウトしました", (signal) =>
        deleteWithoutBody(
          `/v1/dirs?path=${encodeURIComponent(path)}&recursive=true${noFollowParentsQuery(entryOptions)}`,
          "ディレクトリを削除できませんでした",
          jsonError,
          signal,
        ),
      ),
    async uploadFile(input) {
      return readJson(
        `/v1/files/upload?dir=${encodeURIComponent(input.dir)}&name=${encodeURIComponent(input.name)}`,
        "アップロードに失敗しました",
        rawError,
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: input.body,
          // Node の fetch はストリーム body に duplex: "half" を要求する
          duplex: "half",
          signal: input.signal,
        },
      );
    },
    async exportSkills(relativePath) {
      const response = await expectOk(
        `/v1/skills/export${skillExportQuery(relativePath)}`,
        "スキルをエクスポートできませんでした",
        rawError,
      );
      const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
      return {
        contentType: response.headers.get("content-type") ?? "application/zip",
        contentDisposition: response.headers.get("content-disposition") ?? "attachment",
        ...(Number.isFinite(contentLength) ? { contentLength } : {}),
        body: response.body,
      };
    },
    checkSkillsExport: (relativePath) =>
      readJson(
        `/v1/skills/export/check${skillExportQuery(relativePath)}`,
        "エクスポートの確認ができませんでした",
        rawError,
      ),
    async importSkills(input) {
      const params = new URLSearchParams();
      for (const value of input.dryRun) params.append("dryRun", value);
      for (const name of input.replace) params.append("replace", name);
      const query = params.toString();
      return readJson(`/v1/skills/import${query ? `?${query}` : ""}`, "スキルをインポートできませんでした", rawError, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: input.body,
        // Node の fetch はストリーム body に duplex: "half" を要求する
        duplex: "half",
        signal: input.signal,
      });
    },
    listSkillSources: () => readJson("/v1/skill-sources", "同期元を取得できませんでした", skillSourceError),
    previewSkillSource({ repoId, owner, repo, commit, body, signal }) {
      const query = new URLSearchParams({ repoId: String(repoId), owner, repo, commit });
      return readJson(`/v1/skill-sources/preview?${query}`, "同期の確認に失敗しました", skillSourceError, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body,
        duplex: "half",
        signal,
      });
    },
    applySkillSource: (token) =>
      sendJson("/v1/skill-sources/apply", "POST", { token }, "同期の反映に失敗しました", skillSourceError),
    async removeSkillSource(repoId, revision) {
      const query = new URLSearchParams({ repoId: String(repoId), revision });
      await deleteWithoutBody(`/v1/skill-sources?${query}`, "同期元を解除できませんでした", skillSourceError);
    },
    async rawFile(path, options) {
      const response = await fetchResponse(`/v1/files/raw?path=${encodeURIComponent(path)}`, {
        headers: options?.range === undefined ? {} : { Range: options.range },
      });
      // 416 は Content-Range を中継するため例外にしない。
      if (!response.ok && response.status !== 416) throw await rawError(response, "ファイルを配信できませんでした");
      const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
      const contentRange = response.headers.get("content-range");
      const acceptRanges = response.headers.get("accept-ranges");
      return {
        status: response.status,
        contentType: response.headers.get("content-type") ?? "application/octet-stream",
        ...(Number.isFinite(contentLength) ? { contentLength } : {}),
        ...(contentRange === null ? {} : { contentRange }),
        ...(acceptRanges === null ? {} : { acceptRanges }),
        body: response.body,
      };
    },
    readImageInput,
    async capturePage(body, signal) {
      const response = await expectOk("/v1/pages/capture", "ページを撮影できませんでした", statusError, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body,
        duplex: "half",
        ...(signal ? { signal } : {}),
      });
      return {
        image: new Uint8Array(await response.arrayBuffer()),
        externalBlocked: response.headers.get(SANDBOX_EXTERNAL_BLOCKED_HEADER) === "true",
      };
    },
    async downloadEntry(path, excludeNames, entryOptions) {
      // 期限は応答ヘッダまで。本文は大きくなり得るので、受信中は利用者の中断だけで止める
      const deadline = startHeaderDeadline(entryOptions?.timeoutMs, entryOptions?.signal);
      let response: Response;
      try {
        response = await expectOk(
          `/v1/files/download?path=${encodeURIComponent(path)}&${archiveExcludeQuery(excludeNames)}${noFollowParentsQuery(entryOptions)}${detectionQuery(entryOptions)}`,
          "ファイルをダウンロードできませんでした",
          rawError,
          { signal: deadline.signal },
        );
      } catch (error) {
        deadline.dispose();
        if (deadline.timedOut) throw new SandboxRequestError("ファイルのダウンロードがタイムアウトしました", 504);
        throw error;
      }
      deadline.clearTimer();
      const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
      return {
        contentType: response.headers.get("content-type") ?? "application/octet-stream",
        // 名前を落とすと日本語名が化けるため、ヘッダはそのまま中継する
        contentDisposition: response.headers.get("content-disposition") ?? "attachment",
        ...(Number.isFinite(contentLength) ? { contentLength } : {}),
        body: response.body,
      };
    },
    checkDownload: async (path, excludeNames, entryOptions) =>
      withEntryDeadline(entryOptions, "ダウンロードの確認がタイムアウトしました", (signal) =>
        readJson(
          `/v1/files/download/check?path=${encodeURIComponent(path)}&${archiveExcludeQuery(excludeNames)}${noFollowParentsQuery(entryOptions)}`,
          "ダウンロードの確認ができませんでした",
          rawError,
          { signal },
        ),
      ),
    async getCapabilities(capabilityOptions) {
      const body = await withEntryDeadline(
        { ...capabilityOptions, timeoutMs: SANDBOX_CAPABILITY_TIMEOUT_MS },
        "サンドボックスの機能確認がタイムアウトしました",
        (signal) =>
          readJson<{ capabilities?: unknown }>("/healthz", "機能を確認できませんでした", jsonError, { signal }),
      );
      return Array.isArray(body.capabilities)
        ? body.capabilities.filter((item): item is string => typeof item === "string")
        : [];
    },
    async planDownload(path, excludeNames, maxFileBytes, options) {
      // パラメータなしをサンドボックスは「個別サイズを見ない」と解釈する。
      const maxFileBytesQuery = maxFileBytes === undefined ? "" : `&maxFileBytes=${maxFileBytes}`;
      return readJson(
        `/v1/files/download/plan?path=${encodeURIComponent(path)}&${archiveExcludeQuery(excludeNames)}${maxFileBytesQuery}${detectionQuery(options)}`,
        "公開される内容を確認できませんでした",
        rawError,
      );
    },
    async scanListeners(port, options) {
      // 重い fd 走査が必要な停止・起動の確認だけが scan=true を使う。
      const query = new URLSearchParams({ port: String(port), scan: String(options.scan) });
      return requestListenerScan(query);
    },
    async scanListenerRange(from, to) {
      const query = new URLSearchParams({ from: String(from), to: String(to) });
      return requestListenerScan(query);
    },
  };
}

/** 通常の JSON API では 409 は透過するが、raw と同じようには 413 を透過しない。 */
async function jsonError(response: Response, label: string): Promise<SandboxRequestError> {
  const detail = errorDetailOf(await response.text().catch(() => ""));
  if (response.status === 401 || response.status === 403) {
    return new SandboxRequestError("サンドボックスの認証に失敗しました (PI_SANDBOX_TOKEN を確認してください)", 502);
  }
  if (response.status === 400 || response.status === 404 || response.status === 409) {
    return new SandboxRequestError(detail || `${label} (HTTP ${response.status})`, response.status);
  }
  return new SandboxRequestError(
    `サンドボックスの${label} (HTTP ${response.status})${detail ? `: ${detail}` : ""}`,
    502,
  );
}

/** アップロードや ZIP の見積りでは、応答が JSON でも転送上限の 413 と、除外名が長すぎるときの 431 を透過する。 */
async function rawError(response: Response, label: string): Promise<SandboxRequestError> {
  const detail = errorDetailOf(await response.text().catch(() => ""));
  if (response.status === 401 || response.status === 403) {
    return new SandboxRequestError("サンドボックスの認証に失敗しました (PI_SANDBOX_TOKEN を確認してください)", 502);
  }
  if ([400, 404, 413, 431].includes(response.status)) {
    return new SandboxRequestError(detail || `${label} (HTTP ${response.status})`, response.status);
  }
  return new SandboxRequestError(
    `サンドボックスの${label} (HTTP ${response.status})${detail ? `: ${detail}` : ""}`,
    502,
  );
}

async function statusError(response: Response, label: string): Promise<SandboxRequestError> {
  const detail = errorDetailOf(await response.text().catch(() => ""));
  return new SandboxRequestError(detail || label, response.status);
}

/** 同期元の操作は、競合 (409) と転送上限 (413) の両方を画面へ返す */
function skillSourceError(response: Response, label: string): Promise<SandboxRequestError> {
  return response.status === 409 ? jsonError(response, label) : rawError(response, label);
}

/** `noFollowParents=true` を query に足す断片。指定が無いときは何も足さない (旧 sandbox との互換) */
function noFollowParentsQuery(options: SandboxEntryOptions | undefined): string {
  return options?.noFollowParents ? "&noFollowParents=true" : "";
}

/** capability の確認 (`GET /healthz`) の期限。軽量な応答なので短く、停止したサンドボックスで待たせない */
export const SANDBOX_CAPABILITY_TIMEOUT_MS = 3000;

/**
 * 応答ヘッダまでの期限。受信後は `clearTimer` で期限だけを外し、本文は利用者の中断 `signal` で止める。
 * 外した後も中断の連動は残すため、リスナーは `dispose` まで外さない。
 */
function startHeaderDeadline(timeoutMs: number | undefined, userSignal: AbortSignal | undefined) {
  const controller = new AbortController();
  let timedOut = false;
  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);
  const onUserAbort = () => controller.abort();
  userSignal?.addEventListener("abort", onUserAbort, { once: true });
  if (userSignal?.aborted) onUserAbort();
  return {
    signal: controller.signal,
    get timedOut() {
      return timedOut;
    },
    clearTimer() {
      if (timer) clearTimeout(timer);
    },
    dispose() {
      if (timer) clearTimeout(timer);
      userSignal?.removeEventListener("abort", onUserAbort);
    },
  };
}

/** 完了までの期限と利用者の中断を 1 つの signal に束ね、期限切れだけを 504 に写す (中断はそのまま投げ直す) */
async function withEntryDeadline<T>(
  options: Pick<SandboxEntryOptions, "signal" | "timeoutMs"> | undefined,
  timeoutMessage: string,
  run: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  if (options?.timeoutMs === undefined) return run(options?.signal);
  const deadline = startRequestDeadline(options.timeoutMs, options.signal);
  try {
    return await run(deadline.signal);
  } catch (error) {
    if (deadline.timedOut) throw new SandboxRequestError(timeoutMessage, 504);
    throw error;
  } finally {
    deadline.clear();
  }
}

/** 空リストでも `exclude=` を送る。サンドボックスではパラメータなしは「BFF 未指定」（既定）になる。 */
function archiveExcludeQuery(excludeNames: readonly string[]): string {
  const params = new URLSearchParams();
  if (excludeNames.length === 0) params.append("exclude", "");
  else for (const name of excludeNames) params.append("exclude", name);
  return params.toString();
}

/** 検出を頼まないときは何も送らない (capability の無いサンドボックスは未知の query を無視する) */
function detectionQuery(options: SandboxDetectionOptions | undefined): string {
  if (options?.releasedPaths === undefined) return "";
  const params = new URLSearchParams({ detectDangerous: "true" });
  for (const path of options.releasedPaths) params.append("release", path);
  return `&${params.toString()}`;
}

/** 空文字も送る。省略 (全体) と取り違えて、不正な指定を全体エクスポートにしない */
function skillExportQuery(relativePath: string | undefined): string {
  return relativePath === undefined ? "" : `?relativePath=${encodeURIComponent(relativePath)}`;
}

/** 停滞した本文の cancel を待つと、期限で中断しても画面に失敗分類を返せない。 */
function cancelBody(response: Response): void {
  const body = response.body;
  if (!body) return;
  void body.cancel().catch(() => {});
}

/** サンドボックスの本文は { error } を返す契約。読めなければ生テキストをそのまま使う。 */
function errorDetailOf(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed) as { error?: unknown };
    if (parsed && typeof parsed.error === "string") return parsed.error;
  } catch {
    // 生テキストを使う
  }
  return trimmed;
}

/** cancel 要求自身が伝搬経路を塞がないよう、独立した短いタイムアウトで送る。 */
const SANDBOX_CANCEL_TIMEOUT_MS = 5000;

async function consumeStream(
  body: ReadableStream<Uint8Array>,
  input: SandboxExecuteInput,
  hooks: {
    setExecutionId: (id: string) => void;
    isOuterAborted: () => boolean;
  },
): Promise<SandboxExecuteResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawResult: SandboxExecuteResult | undefined;

  const handle = (event: SandboxEvent): void => {
    switch (event.type) {
      case "start":
        hooks.setExecutionId(event.executionId);
        break;
      case "update":
        input.onUpdate?.({ content: event.payload?.content, details: event.payload?.details });
        break;
      case "result":
        sawResult = { content: event.payload?.content ?? [], details: event.payload?.details };
        break;
      case "error":
        throw new Error(event.message);
      default:
        break;
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) handle(decodeSandboxEvent(line));
        if (sawResult) return sawResult;
        newline = buffer.indexOf("\n");
      }
    }
    const tail = buffer.trim();
    if (tail && !sawResult) handle(decodeSandboxEvent(tail));
  } catch (error) {
    if (hooks.isOuterAborted()) throw new Error("Operation aborted");
    if (error instanceof Error && /aborted/i.test(error.message)) {
      throw input.signal?.aborted ? new Error("Operation aborted") : error;
    }
    throw error;
  } finally {
    reader.cancel().catch(() => {});
  }

  if (hooks.isOuterAborted()) throw new Error("Operation aborted");
  if (sawResult) return sawResult;
  throw new Error("サンドボックスが結果を返さずに切断しました");
}

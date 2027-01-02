/**
 * 静的成果物の共有。sandbox の ZIP を全量取得して検証し、Cloudflare の静的アセットとして公開する。
 * 資格情報は BFF だけが扱い、状態は `shared_contents` へ記録する。契約は docs/static-sharing-api.md を正とする。
 */
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { basename, dirname, join, posix } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  SHARED_CONTENT_NO_CREDENTIALS,
  type CloudflareCredential,
  type CloudflareSettingsService,
} from "./cloudflare-settings";
import {
  CloudflareApiError,
  SHARED_CONTENT_NO_SUBDOMAIN,
  cloudflareAssetHash,
  type CloudflareAsset,
  type CloudflareAssetsApi,
} from "./cloudflare-api";
import { httpError, messageFor, statusCodeOf } from "./http";
import type {
  SandboxCapabilityClient,
  SandboxDetectionOptions,
  SandboxDownloadPlanClient,
  SandboxPageCaptureClient,
  SandboxPageCaptureResult,
  SandboxWorkspaceClient,
} from "./sandbox/client";
import {
  ARCHIVE_EXCLUDE_TOO_MANY_ERROR,
  SANDBOX_DANGEROUS_FILES_CAPABILITY,
  SANDBOX_PAGE_CAPTURE_CAPABILITY,
  SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY,
  type SandboxDownloadPlan,
} from "./sandbox/protocol";
import { extractZipEntry, readZipArchive, type ZipReadEntry } from "./sandbox/zip-read";
import {
  AUTO_EXCLUDED_MAX_FILES,
  detectDangerousFile,
  hasControlChars,
  isValidAssetPath,
  SHARED_CONTENT_MAX_PATH_LENGTH,
  validateReleasedPaths,
  type AutoExcludedFiles,
  type AutoExcludedRecord,
  type DangerousFile,
} from "./shared-content-detection";
import type { SharedContentExclusions } from "./shared-content-exclusions";
import type { SharedContentRow, SharedContentSourceKind, SharedContentStatus } from "./shared-content-repository";
import {
  SHARED_THUMBNAIL_MAX_BYTES,
  inspectSharedThumbnailPng,
  type SharedThumbnailEntry,
  type SharedThumbnailStore,
} from "./shared-thumbnails";
import { contentTypeFor } from "./static-asset-types";
import { createZipStream } from "./sandbox/zip";
import {
  effectiveSharedContentExcludeNames,
  layerSharedContentExcludeNames,
  normalizeSharedContentExcludeNames,
  validateSharedContentExcludeNames,
  type SharedContentExcludeLayers,
} from "./shared-content-rules";
import type {
  CreateSharedContentBody,
  PreviewSharedContentBody,
  PublishApproval,
  PublishApprovalResult,
  PublishSharedContentBody,
  RenameSharedContentBody,
  SharedContentMutationResponse,
  SharedContentPreviewResponse,
  SharedContentResponse,
  SharedContentStopResponse,
  SharedContentThumbnail,
} from "./schema";

/** Cloudflare の上限と u7agent の ZIP 上限の厳しいほう */
export const SHARED_CONTENT_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const SHARED_CONTENT_MAX_ENTRIES = 10_000;
export const SHARED_CONTENT_MAX_BYTES = 100 * 1024 * 1024;
export const SHARED_CONTENT_MAX_NAME_LENGTH = 100;

const SHARED_CONTENT_TOO_MANY_FILES = `公開するファイルが多すぎます（最大 ${SHARED_CONTENT_MAX_ENTRIES.toLocaleString("en-US")} 件）`;

const PROVIDER = "cloudflare";
const SCRIPT_PREFIX = "u7s-";

export const SHARED_CONTENT_ACCOUNT_MISMATCH =
  "公開先の Cloudflare アカウントが現在の接続と一致しません。設定 → 共有 → 接続 を確認してください";
export const SHARED_CONTENT_SESSION_REQUIRED = "会話が削除されているため、この共有物は更新できません";
export const SHARED_CONTENT_SOURCE_REQUIRED = "公開するディレクトリが見つかりません";
export const SHARED_CONTENT_SANDBOX_UNAVAILABLE = "サンドボックスが利用できないため公開できません";
/** 公開の検証とプレビューの problems が同じ文言を使う (SPA の入口はルートの index.html だけ) */
export const SHARED_CONTENT_NO_INDEX_HTML = "公開するディレクトリに index.html がありません";
export const SHARED_CONTENT_NOT_DIRECTORY = "公開するディレクトリではありません";
export const SHARED_CONTENT_BUSY = "公開処理中です。完了してから操作してください";
/**
 * 実行中の公開を断る理由。live 読取の ZIP で新版/旧版が混ざり得るため
 * (成果物を読まない停止・再公開・削除は実行中も通す)。
 */
export const SHARED_CONTENT_RUNNING = "会話の実行中は公開できません。実行が終わってから共有してください";
/** エージェントの公開で、呼び出した会話だけを例外にしたときの理由 */
export const SHARED_CONTENT_OTHER_RUNNING =
  "同じ作業フォルダを使う別の会話が実行中のため公開できません。その会話が終わってからやり直してください";
export const SHARED_CONTENT_OTHER_SESSION = "別の会話で作った共有物は、この会話から更新できません";
export const SHARED_CONTENT_SHARE_NOT_FOUND = "指定された共有物が見つかりません";
export const SHARED_CONTENT_SOURCE_MISMATCH =
  "directory と shareId が別の公開元を指しています。どちらか一方を指定してください";
export const SHARED_CONTENT_TARGET_REQUIRED = "directory か shareId のどちらかを指定してください";
export const SHARED_CONTENT_SYMLINK_SOURCE =
  "公開元のパスにシンボリックリンクが含まれているか、フォルダではありません。実際のフォルダのパスを指定してください";
export const SHARED_CONTENT_SANDBOX_OUTDATED =
  "サンドボックスが古いか機能を確認できないため、エージェントからは公開できません";
export const SHARED_CONTENT_CHANGED_SETTINGS =
  "承認を待っている間に、除外の設定か共有物の状態が変わりました。公開していません";
export const SHARED_CONTENT_NOT_UPDATABLE = "この状態からは公開できません";
export const SHARED_CONTENT_NOT_STOPPABLE = "この状態からは停止できません";
export const SHARED_CONTENT_NOT_RESUMABLE = "停止中の共有物だけを再公開できます";
/** 再公開は subdomain を有効にするだけで deployment を伴わないため、公開実績を代理指標にする */
export const SHARED_CONTENT_RESUME_UNPUBLISHED = "公開の実績がないため再公開できません。更新で公開し直してください";
export const SHARED_CONTENT_STOP_UNPUBLISHED = "公開の実績がないため失敗として記録しました。更新で公開し直してください";
export const SHARED_CONTENT_DELETE_ERROR = "Cloudflare の公開物を削除できませんでした。時間をおいて再試行してください";
/** 結果不明のまま放置された行。削除の前に停止で状態を確定させる */
export const SHARED_CONTENT_DELETE_UNSETTLED = "公開の状態が確定していません。停止してから削除してください";
export const SHARED_CONTENT_RECONCILE_FAILED = "公開の結果を確認できませんでした。Cloudflare の状態を確認してください";
export const SHARED_CONTENT_STORE_ERROR = "共有コンテンツを保存できませんでした";
export const SHARED_CONTENT_READ_ERROR = "共有コンテンツを読み取れません";
/** 改名で空欄を送ったとき。作成と違い、ディレクトリ名へ黙って落とさない */
export const SHARED_CONTENT_NAME_REQUIRED = "表示名を入力してください";
/** 追加なしとして扱うと、除外したファイルが公開される。設定し直すまで更新とプレビューを止める */
export const SHARED_CONTENT_EXTRA_EXCLUDES_BROKEN =
  "この公開物の除外を読み取れません。会話の共有ダイアログで設定し直してください";
/** 解除なしへ倒すと、公開に含めると決めたファイルが黙って消える。追加除外と同じく設定し直してもらう */
export const SHARED_CONTENT_RELEASED_PATHS_BROKEN =
  "危険なファイルの除外を解除した記録を読み取れません。会話の共有ダイアログで設定し直してください";
/** 件数・長さの上限が小さい旧サンドボックスが、共通と追加の合計を受けられなかったとき */
export const SHARED_CONTENT_EXCLUDES_OVER_SANDBOX_LIMIT =
  "除外名の合計がサンドボックスの上限を超えています。サンドボックスを更新するか、除外名を減らしてください";
export const SHARED_CONTENT_PREVIEW_MISMATCH = "プレビューの対象が、指定した共有物の公開元と一致しません";
/** サムネイルは公開の状態と独立して差し替える。進行中の排他は共有物の削除との取り違えを防ぐだけ */
export const SHARED_CONTENT_THUMBNAIL_BUSY = "サムネイルを保存中です。完了してから操作してください";
export const SHARED_CONTENT_THUMBNAIL_INVALID = "画像を読み取れませんでした。別の画像を選んでください";
export const SHARED_CONTENT_THUMBNAIL_TOO_LARGE = "画像が大きすぎます。2 MiB 以下の画像を選んでください";
export const SHARED_CONTENT_THUMBNAIL_NONE = "サムネイルが設定されていません";
/** 配信に失敗したとき。再読み込みで直る一過性の失敗と、実体の不在を区別しない */
export const SHARED_CONTENT_THUMBNAIL_READ_ERROR = "サムネイルを読み取れませんでした";
export const SHARED_CONTENT_THUMBNAIL_STORE_ERROR = "サムネイルを保存できませんでした";

/** ブラウザの枠が空かないときに、自動撮影を諦めるまでの回数 */
const AUTO_CAPTURE_ATTEMPTS = 6;
/** サンドボックスが応答しなくなっても、後の撮影を塞がない */
const AUTO_CAPTURE_TIMEOUT_MS = 90_000;

export const SHARED_CONTENT_CAPTURE_BUSY = "別の撮影か、ブラウザの処理が進行中です。少し待ってからやり直してください";
export const SHARED_CONTENT_CAPTURE_OUTDATED =
  "サンドボックスが古いか機能を確認できないため、撮影できません。サンドボックスを更新してください";
export const SHARED_CONTENT_CAPTURE_SESSION_REQUIRED =
  "公開元の会話が見つからないため撮影できません。画像を選んでください";
export const SHARED_CONTENT_CAPTURE_LEFT_SITE =
  "ページが別の場所へ移動したため撮影できませんでした。画像を選んでください";
export const SHARED_CONTENT_CAPTURE_TIMEOUT = "撮影が時間内に終わりませんでした。やり直すか、画像を選んでください";
export const SHARED_CONTENT_CAPTURE_FAILED = "公開元を撮影できませんでした。やり直すか、画像を選んでください";

/** ソースの検証・取得で止まったことを表す。message は利用者向けの固定文言だけ */
class SharedContentSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SharedContentSourceError";
  }
}

/**
 * この要求で行を保存したうえでの失敗。応答に `state: "not_stored"` を付けない根拠になる。
 * 同じ 502 でも保存しない経路があるため、保存の有無は HTTP ステータスからは決められない。
 */
export class SharedContentStoredFailure extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "SharedContentStoredFailure";
  }
}

/**
 * 共有物 id 単位の排他。全共有物を 1 本のロックで直列化しない。
 * 待たせずに断るのは、二重操作を 409 で返す契約だから (待つと応答が provider の所要時間に引きずられる)。
 */
class SharedContentLock {
  #busy = new Set<string>();

  /** 同じ id の操作が進行中なら null。進行中でなければ占有して実行する */
  tryRun<T>(id: string, task: () => Promise<T>): Promise<T> | null {
    if (this.#busy.has(id)) return null;
    this.#busy.add(id);
    return Promise.resolve()
      .then(task)
      .finally(() => {
        this.#busy.delete(id);
      });
  }
}

export interface SharedContentStore {
  insertSharedContent(row: SharedContentRow): void;
  updateSharedContentState(
    id: string,
    patch: {
      status: SharedContentStatus;
      updatedAt: number;
      publishedAt: number | null;
      stoppedAt: number | null;
      lastError: string | null;
      /** 渡したときだけ、状態と同じ 1 つの書き込みで置き換える */
      extraExcludeNames?: readonly string[];
      releasedPaths?: readonly string[];
      autoExcluded?: AutoExcludedRecord;
    },
  ): void;
  updateSharedContentAutoExcluded(id: string, record: AutoExcludedRecord): void;
  getSharedContent(id: string): SharedContentRow | undefined;
  /** `sessionId` を渡すと、その会話で作った共有物だけを返す (GUI の「この会話の共有物」) */
  listSharedContents(sessionId?: string): SharedContentRow[];
  listPublishingSharedContents(): SharedContentRow[];
  /** 表示名だけを変える。状態と時刻 (`updatedAt` / `publishedAt` / `stoppedAt`) は変えない */
  updateSharedContentName(id: string, name: string): void;
  /**
   * サムネイルのメタだけを変える。行が既に無ければ false（削除との競合を呼び出し側が検出する）。
   * 公開ライフサイクルの時刻 (`updatedAt`) は変えない
   */
  updateSharedContentThumbnail(id: string, thumbnail: SharedContentThumbnail | null): boolean;
  /**
   * 実体が見つからなかったときの未設定化。読んだ後に差し替えられていたら何もしない
   * （古い GET の不在補正が新しい版を消さないため、版が一致する行だけを消す）
   */
  clearSharedContentThumbnail(id: string, expectedUpdatedAt: number): boolean;
  /** provider 側の削除が成功したあとにだけ呼ぶ */
  deleteSharedContent(id: string): void;
}

/** 状態と同じ 1 つの書き込みで変える値。省略した項目は行の値を保つ */
interface StatePatch {
  publishedAt?: number | null;
  stoppedAt?: number | null;
  extraExcludeNames?: readonly string[];
  releasedPaths?: readonly string[];
}

/** 受付時に確定し、ジョブが読み直さない公開範囲 */
interface PublishScope {
  excludeNames: readonly string[];
  releasedPaths: readonly string[];
}

/** 公開するファイルのパス -> サイズと中身のハッシュ。`_headers` / `_redirects` も含む */
type ArtifactManifest = ReadonlyMap<string, { size: number; sha256: string }>;

/** 取得と検証を終えた成果物。BFF の一時領域にあり、サンドボックスからは書き換えられない */
interface StagedArtifact {
  assets: CloudflareAsset[];
  config: { headers?: string; redirects?: string };
  autoExcluded: AutoExcludedFiles;
  manifest: ArtifactManifest;
  dispose(): Promise<void>;
}

interface StageOptions {
  /** 親の symlink を辿らない。別名のパスで、拒否した公開元のカードをもう一度出させないために使う */
  noFollowParents?: boolean;
  signal?: AbortSignal | undefined;
}

/** エージェントの公開ツールの入力。会話はモデルに申告させず、定義が束縛した id を渡す */
export interface AgentPublishInput {
  sessionId: string;
  directory?: string;
  shareId?: string;
  /** 新規のときだけ使う表示名 (整形済み) */
  name?: string;
  /** 追加で除外する名前。保存済みの分との和集合にし、減らす表現は持たない */
  excludeNames: readonly string[];
}

/** 引数と保存値から決まる公開の対象と範囲。承認の前後で同じかを比べる */
export interface AgentPublishTarget {
  sourcePath: string;
  sessionCwd: string;
  /** null は新規 */
  row: SharedContentRow | null;
  credential: CloudflareCredential;
  layers: SharedContentExcludeLayers;
  savedExcludeNames: readonly string[];
  extraExcludeNames: readonly string[];
  releasedPaths: readonly string[];
}

/** 承認カードに出した内容。待機に期限が無いため、成果物ではなく一覧だけを持つ */
export interface AgentPublishPlan {
  input: AgentPublishInput;
  target: AgentPublishTarget;
  manifest: ArtifactManifest;
  facts: Omit<PublishApproval, "agent" | "result">;
}

/** 承認した内容と公開する内容が違った。共有物の行に触れる前に投げる */
export class SharedContentChangedError extends Error {}

/** 受付の前に停止した。共有物の行に触れていない */
export class SharedContentCancelledError extends Error {}

export interface SharedContentsOptions {
  store: SharedContentStore;
  /**
   * `busyInWorkdir` はその作業フォルダを使う会話に実行中 (実行 / キュー待ち / 圧縮) のものがあるか。
   * 旧形式の分岐は同じ cwd を共有するので、公開元の会話だけでなく兄弟会話も見る
   */
  sessions: {
    workdirOfId(id: string): string | undefined;
    busyInWorkdir(workdir: string, exceptSessionId?: string): boolean;
  };
  workspace: SandboxWorkspaceClient | null;
  /**
   * プレビューの計画 (plan) を取るサンドボックス。workspace とは別の狭い IF で注入し、
   * 既存の workspace スタブへ planDownload を要求しない (未設定は 503)。
   */
  planSandbox?: SandboxDownloadPlanClient | null;
  /** 走査中の検出に対応するかの確認に使う。未設定は未対応として扱い、公開時の判定だけで落とす */
  capabilities?: SandboxCapabilityClient | null;
  /** サムネイルの撮影。未設定は撮影だけを 503 にする */
  pageCapture?: SandboxPageCaptureClient | null;
  /** ブラウザの枠が埋まっていた自動撮影をやり直すまでの時間 */
  captureRetryMs?: number;
  credentials: Pick<CloudflareSettingsService, "credential">;
  createCloudflare: (credential: CloudflareCredential) => CloudflareAssetsApi;
  rootCwd: string;
  /** ログのマスク。応答 / lastError へは生の値を入れない */
  maskError: (text: string) => string;
  /** retainSecret が保持する既知の秘密値。成果物との完全一致検査に使う */
  secretValues: () => readonly string[];
  /** 共有の除外名の実効値。プレビューと公開の受付時にだけ読み、ジョブ実行時には読み直さない */
  exclusions: Pick<SharedContentExclusions, "effectiveNames">;
  /**
   * サムネイルの実体の置き場（会話ストア直下の `shared-thumbnails`）。
   * 永続化なしの構成では未設定で、保存・配信・削除は全て 503 になる
   */
  thumbnails?: SharedThumbnailStore | null;
  now?: () => number;
  newId?: () => string;
  tempRoot?: string;
}

/** sandbox の ZIP を全量取得し、検証・展開して Cloudflare へ送る資産一覧を作る */
export class SharedContentsService {
  #store: SharedContentStore;
  #sessions: {
    workdirOfId(id: string): string | undefined;
    busyInWorkdir(workdir: string, exceptSessionId?: string): boolean;
  };
  #workspace: SandboxWorkspaceClient | null;
  #planSandbox: SandboxDownloadPlanClient | null;
  #capabilities: SandboxCapabilityClient | null;
  #pageCapture: SandboxPageCaptureClient | null;
  /** 待機中を含む撮影の数 */
  #captures = 0;
  #captureTail: Promise<void> = Promise.resolve();
  #autoCaptures = new Map<string, AbortController>();
  #captureRetryMs: number;
  #credentials: Pick<CloudflareSettingsService, "credential">;
  #createCloudflare: (credential: CloudflareCredential) => CloudflareAssetsApi;
  #rootCwd: string;
  #maskError: (text: string) => string;
  #secretValues: () => readonly string[];
  #exclusions: Pick<SharedContentExclusions, "effectiveNames">;
  #now: () => number;
  #newId: () => string;
  #tempRoot: string;
  /** 共有物 id 単位の排他。公開ジョブ自体はこのロックの外で走る */
  #lock = new SharedContentLock();
  /** 進行中のジョブ。Promise は、一覧から外れた後に解決する */
  #active = new Map<string, Promise<void>>();
  /** サムネイル専用の排他。公開処理とは独立させる（公開の所要時間に引きずらない） */
  #thumbnailLock = new SharedContentLock();
  #thumbnails: SharedThumbnailStore | null;

  constructor(options: SharedContentsOptions) {
    this.#store = options.store;
    this.#sessions = options.sessions;
    this.#workspace = options.workspace;
    this.#planSandbox = options.planSandbox ?? null;
    this.#capabilities = options.capabilities ?? null;
    this.#pageCapture = options.pageCapture ?? null;
    this.#captureRetryMs = options.captureRetryMs ?? 10_000;
    this.#credentials = options.credentials;
    this.#createCloudflare = options.createCloudflare;
    this.#rootCwd = options.rootCwd;
    this.#maskError = options.maskError;
    this.#secretValues = options.secretValues;
    this.#exclusions = options.exclusions;
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId ?? (() => randomBytes(5).toString("hex"));
    this.#tempRoot = options.tempRoot ?? tmpdir();
    this.#thumbnails = options.thumbnails ?? null;
  }

  list(sessionId?: string): SharedContentResponse[] {
    try {
      return this.#store.listSharedContents(sessionId).map((row) => this.#toResponse(row));
    } catch {
      throw httpError(503, SHARED_CONTENT_READ_ERROR);
    }
  }

  get(id: string): SharedContentResponse {
    let row: SharedContentRow | undefined;
    try {
      row = this.#store.getSharedContent(id);
    } catch {
      throw httpError(503, SHARED_CONTENT_READ_ERROR);
    }
    if (!row) throw httpError(404, "Shared content not found");
    return this.#toResponse(row);
  }

  /**
   * 表示名の変更。URL・状態・成果物に触らないので、状態を問わず受け付け、id 単位のロックにも乗せない
   * (公開ジョブと重なっても、書き込む列が違う)。`updatedAt` も変えない。
   */
  rename(id: string, input: RenameSharedContentBody): SharedContentResponse {
    const row = this.#requireRow(id);
    const name = parseSharedContentName(input.name);
    if (name === row.name) return this.#toResponse(row);
    try {
      this.#store.updateSharedContentName(id, name);
    } catch {
      throw httpError(503, SHARED_CONTENT_STORE_ERROR);
    }
    return this.#toResponse({ ...row, name });
  }

  #toResponse(row: SharedContentRow): SharedContentResponse {
    return toResponse(row, this.#autoCaptures.has(row.id));
  }

  /**
   * サムネイル差替 (公開中でも可)。版は単調増加で別ファイルに書き、
   * 行更新に失敗したら追加版だけを消して既存画像を残す。
   */
  async setThumbnail(
    id: string,
    bytes: Uint8Array,
    auto?: { externalBlocked: boolean; signal: AbortSignal },
  ): Promise<SharedContentThumbnail> {
    return this.#mutateThumbnail(id, async () => {
      const store = this.#requireThumbnails(SHARED_CONTENT_THUMBNAIL_STORE_ERROR);
      const row = this.#requireRow(id);
      if (auto?.signal.aborted) throw new SharedContentCancelledError();
      if (bytes.byteLength > SHARED_THUMBNAIL_MAX_BYTES) throw httpError(413, SHARED_CONTENT_THUMBNAIL_TOO_LARGE);
      const inspected = inspectSharedThumbnailPng(bytes);
      if (!inspected) throw httpError(422, SHARED_CONTENT_THUMBNAIL_INVALID);
      const previous = row.thumbnail ?? null;
      // 時計が同じ値・逆戻りしても版が衝突しない。URL の `?v=` とキャッシュの同一性をここで保証する。
      // 起点は解除しても残る版 (`thumbnailVersion`) にする。解除で 0 に戻すと、同じ版・同じ URL が再利用される
      const updatedAt = Math.max(this.#now(), (row.thumbnailVersion ?? previous?.updatedAt ?? 0) + 1);
      const thumbnail: SharedContentThumbnail = {
        updatedAt,
        width: inspected.width,
        height: inspected.height,
        bytes: bytes.byteLength,
        capture: auto ? (auto.externalBlocked ? "partial" : "full") : null,
      };
      try {
        await store.write(id, updatedAt, bytes);
      } catch {
        throw httpError(503, SHARED_CONTENT_THUMBNAIL_STORE_ERROR);
      }
      // 次の版の公開はこのロックを取らずに取り消すので、書き込みを待つ間にも起きる
      if (auto?.signal.aborted) {
        await store.remove(id, updatedAt).catch(() => {});
        throw new SharedContentCancelledError();
      }
      let stored: boolean;
      try {
        stored = this.#store.updateSharedContentThumbnail(id, thumbnail);
      } catch {
        // 追加した版だけを消す。以前の画像と行は触らない
        await store.remove(id, updatedAt).catch(() => {});
        throw httpError(503, SHARED_CONTENT_STORE_ERROR);
      }
      if (!stored) {
        // 書き込みの間に共有物が消えた。孤児を残さず 404 にする
        await store.remove(id, updatedAt).catch(() => {});
        throw httpError(404, "Shared content not found");
      }
      if (!auto) this.#cancelAutoCapture(id);
      // 行が新しい版を指したので、古い実体を片付ける（失敗しても孤児として再照合が回収する）
      if (previous) await store.remove(id, previous.updatedAt).catch(() => {});
      return thumbnail;
    });
  }

  /**
   * 公開元の今の内容を、公開と同じ除外と検査に通してから撮る。保存はせず、利用者が確かめてから `setThumbnail` で行う。
   * 成果物を外へ出さないので、会話の実行中も受け付ける。
   */
  async captureThumbnail(id: string, signal: AbortSignal): Promise<SandboxPageCaptureResult> {
    const row = this.#requireRow(id);
    const sandbox = this.#pageCapture;
    if (!sandbox) throw httpError(503, SHARED_CONTENT_SANDBOX_UNAVAILABLE);
    const sessionCwd = this.#sessions.workdirOfId(row.sessionId);
    if (!sessionCwd) throw httpError(409, SHARED_CONTENT_CAPTURE_SESSION_REQUIRED);
    this.#assertSourceUnderSession(row.sourcePath, sessionCwd);
    const scope = {
      excludeNames: this.#excludeLayers(row.sourcePath, requireExtraExcludeNames(row)).names,
      releasedPaths: requireReleasedPaths(row),
    };
    if (this.#captures > 0) throw httpError(409, SHARED_CONTENT_CAPTURE_BUSY);
    return this.#enqueueCapture(async () => {
      try {
        if (!(await this.#sandboxCapabilities()).includes(SANDBOX_PAGE_CAPTURE_CAPABILITY)) {
          throw httpError(503, SHARED_CONTENT_CAPTURE_OUTDATED);
        }
        const staged = await this.#stage(row.sourcePath, scope, { signal });
        try {
          return await sandbox.capturePage(zipOf(staged), signal);
        } finally {
          await staged.dispose();
        }
      } catch (error) {
        throw captureErrorFor(error);
      }
    });
  }

  /** サンドボックスが受ける撮影は 1 件ずつなので、自動撮影は順番を待つ */
  #enqueueCapture<T>(task: () => Promise<T>): Promise<T> {
    this.#captures += 1;
    const run = this.#captureTail.then(task).finally(() => {
      this.#captures -= 1;
    });
    this.#captureTail = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  /**
   * 公開に成功した成果物そのものを撮り、サムネイルに保存する。成果物の後始末を引き受けたら true を返す。
   * 公開の結果にも `lastError` にも影響させず、失敗したら以前の画像を残す。
   */
  #startAutoCapture(id: string, staged: StagedArtifact): boolean {
    const sandbox = this.#pageCapture;
    if (!sandbox || !this.#thumbnails) return false;
    try {
      if (!this.#store.getSharedContent(id)?.thumbnailAutoCapture) return false;
    } catch {
      return false;
    }
    this.#cancelAutoCapture(id);
    const controller = new AbortController();
    const { signal } = controller;
    this.#autoCaptures.set(id, controller);
    void this.#enqueueCapture(() => this.#autoCapture(id, staged, sandbox, signal))
      .catch((error) => {
        if (signal.aborted || error instanceof SharedContentCancelledError) return;
        console.warn(`[u7agent] shared content thumbnail capture failed: ${this.#maskError(messageFor(error))}`);
      })
      .finally(async () => {
        if (this.#autoCaptures.get(id) === controller) this.#autoCaptures.delete(id);
        await staged.dispose();
      });
    return true;
  }

  /** 撮っている間に利用者が画像を変えるか次の版を公開したら、古い結果で上書きしない */
  #cancelAutoCapture(id: string): void {
    this.#autoCaptures.get(id)?.abort();
    this.#autoCaptures.delete(id);
  }

  async #autoCapture(
    id: string,
    staged: StagedArtifact,
    sandbox: SandboxPageCaptureClient,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    if (!(await this.#sandboxCapabilities()).includes(SANDBOX_PAGE_CAPTURE_CAPABILITY)) {
      throw new Error(SHARED_CONTENT_CAPTURE_OUTDATED);
    }
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { image, externalBlocked } = await sandbox.capturePage(
          zipOf(staged),
          AbortSignal.any([signal, AbortSignal.timeout(AUTO_CAPTURE_TIMEOUT_MS)]),
        );
        await this.setThumbnail(id, image, { externalBlocked, signal });
        return;
      } catch (error) {
        // 429 は会話が同じブラウザの枠を使っているだけなので、空くのを待つ
        if (errorStatus(error) !== 429 || attempt === AUTO_CAPTURE_ATTEMPTS) throw error;
        await delay(this.#captureRetryMs, undefined, { signal });
      }
    }
  }

  /** 保存済みのサムネイル。行のメタが無い、または実体が無いときは 404 */
  async readThumbnail(id: string): Promise<{ bytes: Uint8Array; thumbnail: SharedContentThumbnail }> {
    const row = this.#requireRow(id);
    const thumbnail = row.thumbnail ?? null;
    if (!thumbnail) throw httpError(404, SHARED_CONTENT_THUMBNAIL_NONE);
    const store = this.#requireThumbnails(SHARED_CONTENT_THUMBNAIL_READ_ERROR);
    let bytes: Uint8Array | undefined;
    try {
      bytes = await store.read(id, thumbnail.updatedAt);
    } catch {
      throw httpError(503, SHARED_CONTENT_THUMBNAIL_READ_ERROR);
    }
    if (!bytes) {
      // 実体が無い行は未設定として扱い、一覧や公開の操作を止めない。
      // 読んでいる間に差し替えられていたら、新しい版には触らない
      try {
        this.#store.clearSharedContentThumbnail(id, thumbnail.updatedAt);
      } catch {
        // 次の再照合でもう一度揃える
      }
      throw httpError(404, SHARED_CONTENT_THUMBNAIL_NONE);
    }
    return { bytes, thumbnail };
  }

  /** サムネイルだけを外す（共有物自体は消さない）。未設定でも成功として扱う */
  async removeThumbnail(id: string): Promise<void> {
    await this.#mutateThumbnail(id, async () => {
      const row = this.#requireRow(id);
      const store = this.#requireThumbnails(SHARED_CONTENT_THUMBNAIL_STORE_ERROR);
      try {
        if (!this.#store.updateSharedContentThumbnail(id, null)) throw httpError(404, "Shared content not found");
      } catch (error) {
        if (statusCodeOf(error) !== undefined) throw error;
        throw httpError(503, SHARED_CONTENT_STORE_ERROR);
      }
      this.#cancelAutoCapture(id);
      // 行は未設定になった。消せなくても孤児として起動時の再照合が回収する
      if (row.thumbnail) await store.remove(id, row.thumbnail.updatedAt).catch(() => {});
    });
  }

  /**
   * 起動時の再照合。行が「存在の正」なので、実体の無い行は未設定に倒し、
   * 行の指さないファイルは消す（削除と書き込みの途中で落ちた場合の後始末）。
   */
  async reconcileThumbnails(): Promise<void> {
    const store = this.#thumbnails;
    if (!store) return;
    let rows: SharedContentRow[];
    try {
      rows = this.#store.listSharedContents();
    } catch {
      return;
    }
    let entries: SharedThumbnailEntry[];
    try {
      entries = await store.listEntries();
    } catch {
      return;
    }
    const present = new Set(entries.map((entry) => `${entry.id}:${entry.version}`));
    for (const row of rows) {
      const thumbnail = row.thumbnail ?? null;
      if (!thumbnail || present.has(`${row.id}:${thumbnail.updatedAt}`)) continue;
      try {
        this.#store.clearSharedContentThumbnail(row.id, thumbnail.updatedAt);
      } catch {
        // 次の起動でもう一度揃える（一覧は未設定として読むので表示は壊れない）
      }
    }
    const referenced = new Set(rows.flatMap((row) => (row.thumbnail ? [`${row.id}:${row.thumbnail.updatedAt}`] : [])));
    for (const entry of entries) {
      if (referenced.has(`${entry.id}:${entry.version}`)) continue;
      await store.remove(entry.id, entry.version).catch(() => {});
    }
  }

  /**
   * 公開前のプレビュー。対象の解決と sandbox の走査は作成と同じ経路を通し、除外は公開時と同じ実効値を渡す。
   * 上限超過 (413) は走査が終わっていないので limited に写す。
   */
  async preview(input: PreviewSharedContentBody): Promise<SharedContentPreviewResponse> {
    const sessionCwd = this.#sessions.workdirOfId(input.sessionId);
    if (!sessionCwd) throw httpError(404, "Session not found");
    const sourcePath = resolveSharedContentSource(this.#rootCwd, sessionCwd, input.directory);
    const sandbox = this.#planSandbox;
    if (!sandbox) throw httpError(503, SHARED_CONTENT_SANDBOX_UNAVAILABLE);
    const { extra, releasedPaths } = this.#previewScope(input, sourcePath);
    const excludes = this.#excludeLayers(sourcePath, extra);
    const detection = await this.#detectionOptions(releasedPaths);
    let plan: SandboxDownloadPlan;
    try {
      plan = await sandbox.planDownload(sourcePath, excludes.names, SHARED_CONTENT_MAX_FILE_BYTES, detection);
    } catch (error) {
      // 413 は上限超過。それ以外はソース確認 (作成時の #requireSource) と同じ分類へ寄せる
      const status = errorStatus(error);
      if (status === 413) return limitedPreview(sourcePath, excludes, messageFor(error));
      if (isExcludeLimitError(error)) throw httpError(409, SHARED_CONTENT_EXCLUDES_OVER_SANDBOX_LIMIT);
      if (status === 404) throw httpError(409, SHARED_CONTENT_SOURCE_REQUIRED);
      if (status === 400) throw httpError(400, "公開するディレクトリを指定できません");
      throw httpError(503, SHARED_CONTENT_SANDBOX_UNAVAILABLE);
    }
    if (plan.kind === "file") throw httpError(409, SHARED_CONTENT_NOT_DIRECTORY);
    const problems: string[] = [];
    if (!plan.hasIndexHtml) problems.push(SHARED_CONTENT_NO_INDEX_HTML);
    if (plan.oversizeFiles.length > 0) {
      problems.push(`1 ファイルの上限（25 MiB）を超えるファイルが ${plan.oversizeFiles.length} 件あります`);
    }
    return {
      sourcePath,
      entries: plan.entries,
      bytes: plan.bytes,
      files: plan.files,
      truncated: plan.truncated,
      links: plan.links,
      linksTruncated: plan.linksTruncated,
      oversizeFiles: plan.oversizeFiles,
      oversizeTruncated: plan.oversizeTruncated,
      hasIndexHtml: plan.hasIndexHtml,
      skipped: plan.skipped,
      ...previewExcludes(excludes),
      dangerous: plan.dangerous === undefined ? DETECTION_UNCHECKED : { checked: true, ...plan.dangerous },
      limited: false,
      problems,
    };
  }

  /** 作成して公開を開始する。URL は受付時に確定し、ジョブの成否で変えない */
  async create(input: CreateSharedContentBody): Promise<SharedContentMutationResponse> {
    const credential = this.#requireCredentials();
    const sessionCwd = this.#sessions.workdirOfId(input.sessionId);
    if (!sessionCwd) throw httpError(404, "Session not found");
    this.#assertWorkdirIdle(sessionCwd);
    const sourcePath = resolveSharedContentSource(this.#rootCwd, sessionCwd, input.directory);
    const name = normalizeSharedContentName(input.name, sourcePath);
    const extraExcludeNames = parseExtraExcludeNames(input.extraExcludeNames ?? []);
    const releasedPaths = parseReleasedPaths(input.releasedPaths ?? []);
    await this.#requireSource(sourcePath);

    const subdomain = await this.#requireSubdomain(credential);
    const row = this.#insertRow({
      sessionId: input.sessionId,
      sessionCwd,
      name,
      sourcePath,
      credential,
      subdomain,
      extraExcludeNames,
      releasedPaths,
    });
    // 除外と解除は受付時に確定してジョブへ渡す（実行中に設定が変わっても、見た目と上がるものをずらさない）
    const scope = { excludeNames: this.#excludeLayers(sourcePath, extraExcludeNames).names, releasedPaths };
    this.#start(row, null, () => this.#stage(sourcePath, scope));
    return { id: row.id, status: "publishing" };
  }

  /** 公開先の URL に使うサブドメイン。未設定のアカウントでは URL を確定できない */
  async #requireSubdomain(credential: CloudflareCredential): Promise<string> {
    let subdomain: string;
    try {
      subdomain = await this.#createCloudflare(credential).getAccountSubdomain();
    } catch (error) {
      throw httpError(502, cloudflareFailureMessage(error));
    }
    if (!subdomain) throw httpError(409, SHARED_CONTENT_NO_SUBDOMAIN);
    return subdomain;
  }

  /** 新規の行を `publishing` で作る。URL と remoteId はここで確定し、以後変えない */
  #insertRow(input: {
    sessionId: string;
    sessionCwd: string;
    name: string;
    sourcePath: string;
    credential: CloudflareCredential;
    subdomain: string;
    extraExcludeNames: readonly string[];
    releasedPaths: readonly string[];
  }): SharedContentRow {
    const id = this.#newId();
    const remoteId = `${SCRIPT_PREFIX}${id}`;
    const now = this.#now();
    const row: SharedContentRow = {
      id,
      sessionId: input.sessionId,
      name: input.name,
      sourcePath: input.sourcePath,
      sourceKind: this.#sourceKindOf(input.sourcePath, input.sessionCwd),
      provider: PROVIDER,
      providerAccount: input.credential.accountId,
      remoteId,
      publicUrl: `https://${remoteId}.${input.subdomain}.workers.dev/`,
      status: "publishing",
      createdAt: now,
      updatedAt: now,
      publishedAt: null,
      stoppedAt: null,
      lastError: null,
      extraExcludeNames: input.extraExcludeNames,
      releasedPaths: input.releasedPaths,
    };
    try {
      this.#store.insertSharedContent(row);
    } catch {
      throw httpError(503, SHARED_CONTENT_STORE_ERROR);
    }
    return row;
  }

  /**
   * エージェントの公開の対象を決める。引数だけで断れる理由はここで全て投げ、取得や照会を始めない。
   * 承認の後にもう一度呼び、同じ対象と範囲に決まることを確かめる。
   */
  resolveAgentPublish(input: AgentPublishInput): AgentPublishTarget {
    const credential = this.#requireCredentials();
    const sessionCwd = this.#sessions.workdirOfId(input.sessionId);
    if (!sessionCwd) throw httpError(404, "会話が見つかりません");
    if (input.directory === undefined && input.shareId === undefined) {
      throw httpError(400, SHARED_CONTENT_TARGET_REQUIRED);
    }
    let directorySource: string | undefined;
    if (input.directory !== undefined) {
      directorySource = resolveSharedContentSource(this.#rootCwd, sessionCwd, input.directory);
    }
    const row = this.#agentPublishRow(input, directorySource);
    const sourcePath = directorySource ?? row?.sourcePath;
    if (sourcePath === undefined) throw httpError(400, SHARED_CONTENT_TARGET_REQUIRED);
    if (row) {
      if (row.status === "publishing") throw httpError(409, SHARED_CONTENT_BUSY);
      this.#assertSourceUnderSession(row.sourcePath, sessionCwd);
      this.#requireRowCredential(row);
    }
    if (this.#sessions.busyInWorkdir(sessionCwd, input.sessionId)) throw httpError(409, SHARED_CONTENT_OTHER_RUNNING);
    const savedExcludeNames = row ? requireExtraExcludeNames(row) : [];
    // 公開元自身の名前は効かないので保存もしない (カードに出ない除外を行へ残さない)
    const added = effectiveSharedContentExcludeNames(
      sourcePath,
      normalizeSharedContentExcludeNames(input.excludeNames),
    );
    const extraExcludeNames = parseExtraExcludeNames([...savedExcludeNames, ...added]);
    return {
      sourcePath,
      sessionCwd,
      row,
      credential,
      layers: this.#excludeLayers(sourcePath, extraExcludeNames),
      savedExcludeNames,
      extraExcludeNames,
      releasedPaths: row ? requireReleasedPaths(row) : [],
    };
  }

  /** 更新する共有物。`shareId` が無ければ、この会話が同じ公開元で作ったものを探す (無ければ null = 新規) */
  #agentPublishRow(input: AgentPublishInput, directorySource: string | undefined): SharedContentRow | null {
    if (input.shareId !== undefined) {
      let row: SharedContentRow | undefined;
      try {
        row = this.#store.getSharedContent(input.shareId);
      } catch {
        throw httpError(503, SHARED_CONTENT_READ_ERROR);
      }
      if (!row) throw httpError(404, SHARED_CONTENT_SHARE_NOT_FOUND);
      if (row.sessionId !== input.sessionId) throw httpError(409, SHARED_CONTENT_OTHER_SESSION);
      if (directorySource !== undefined && directorySource !== row.sourcePath) {
        throw httpError(409, SHARED_CONTENT_SOURCE_MISMATCH);
      }
      return row;
    }
    let rows: SharedContentRow[];
    try {
      rows = this.#store.listSharedContents(input.sessionId);
    } catch {
      throw httpError(503, SHARED_CONTENT_READ_ERROR);
    }
    const candidates = rows.filter((row) => row.sessionId === input.sessionId && row.sourcePath === directorySource);
    if (candidates.length > 1) {
      const lines = candidates.map((row) => `- ${row.id}: ${row.name}（${row.status}）${row.publicUrl ?? ""}`);
      throw httpError(
        409,
        `この公開元の共有物が複数あります。更新するものを shareId で指定してください\n${lines.join("\n")}`,
      );
    }
    return candidates[0] ?? null;
  }

  /** 承認カードの前の取得。公開するファイルの一覧とカードに出す事実だけを残し、成果物は捨てる */
  async prepareAgentPublish(
    input: AgentPublishInput,
    target: AgentPublishTarget,
    signal?: AbortSignal,
  ): Promise<AgentPublishPlan> {
    await this.#requireSource(target.sourcePath);
    if (!target.row) await this.#requireSubdomain(target.credential);
    const staged = await this.#stage(target.sourcePath, agentScope(target), { noFollowParents: true, signal });
    await staged.dispose();
    const { row, sourcePath, savedExcludeNames, layers } = target;
    const saved = new Set(savedExcludeNames);
    return {
      input,
      target,
      manifest: staged.manifest,
      facts: {
        directory: this.#sourceRelativeToSession(sourcePath, target.sessionCwd) || ".",
        sourcePath,
        target: row
          ? { kind: "update", id: row.id, name: row.name, publicUrl: row.publicUrl, status: row.status }
          : { kind: "create" },
        files: staged.manifest.size,
        bytes: [...staged.manifest.values()].reduce((total, file) => total + file.size, 0),
        commonExcludeNames: layers.common,
        savedExcludeNames: layers.extra.filter((name) => saved.has(name)),
        addedExcludeNames: layers.extra.filter((name) => !saved.has(name)),
        autoExcluded: staged.autoExcluded,
        released: releasedFilesIn(staged.manifest),
      },
    };
  }

  /**
   * 承認された内容の受付。取り直した成果物が承認した一覧と一致したときだけ、その成果物をジョブへ渡す。
   * 照合の後は読み直さない。`isActive` は会話がまだ動いているかで、偽なら行に触れる前に中止する。
   */
  async commitAgentPublish(
    plan: AgentPublishPlan,
    { isActive, signal }: { isActive: () => boolean; signal?: AbortSignal | undefined },
  ): Promise<{ id: string }> {
    // 取得や照会の待ちの間にも、設定・共有物・別の会話の状態は変わる。行に触れる直前まで同じ確認を繰り返す
    const confirm = (): AgentPublishTarget => {
      if (signal?.aborted || !isActive()) throw new SharedContentCancelledError();
      const current = this.resolveAgentPublish(plan.input);
      if (!sameAgentTarget(plan.target, current)) throw new SharedContentChangedError(SHARED_CONTENT_CHANGED_SETTINGS);
      return current;
    };
    const scope = agentScope(confirm());
    let staged: StagedArtifact;
    try {
      staged = await this.#stage(plan.target.sourcePath, scope, { noFollowParents: true, signal });
    } catch (error) {
      if (signal?.aborted) throw new SharedContentCancelledError();
      throw error;
    }
    try {
      const changed = changedPaths(plan.manifest, staged.manifest);
      if (changed.length > 0) throw new SharedContentChangedError(changedFilesMessage(changed));
      const { row } = plan.target;
      if (row) {
        return await this.#mutate(row.id, async () => {
          const current = confirm();
          this.#persistState(row, "publishing", null, {
            publishedAt: row.publishedAt,
            stoppedAt: row.stoppedAt,
            extraExcludeNames: current.extraExcludeNames,
          });
          this.#start(row, row.status, async () => staged);
          return { id: row.id };
        });
      }
      const subdomain = await this.#requireSubdomain(plan.target.credential);
      const current = confirm();
      const created = this.#insertRow({
        sessionId: plan.input.sessionId,
        sessionCwd: current.sessionCwd,
        name: normalizeSharedContentName(plan.input.name, current.sourcePath),
        sourcePath: current.sourcePath,
        credential: current.credential,
        subdomain,
        extraExcludeNames: current.extraExcludeNames,
        releasedPaths: [],
      });
      this.#start(created, null, async () => staged);
      return { id: created.id };
    } catch (error) {
      await staged.dispose();
      throw error;
    }
  }

  /** 受け付けた公開の結末を待つ。中断しても公開処理は止めない */
  async agentPublishResult(id: string, signal?: AbortSignal): Promise<PublishApprovalResult> {
    await this.waitForIdle(id, signal);
    if (this.#active.has(id)) return { status: "detached", id };
    let row: SharedContentRow | undefined;
    try {
      row = this.#store.getSharedContent(id);
    } catch {
      // 受け付けた後なので、読めないことを失敗と言い切らない
    }
    if (row?.status === "published" && row.lastError === null) {
      return { status: "published", id, url: row.publicUrl ?? "" };
    }
    const message = row?.lastError ?? SHARED_CONTENT_RECONCILE_FAILED;
    // 公開中・公開処理中のまま残った失敗は、どの版が見えているか分からない
    if (row?.status === "failed" || row?.status === "stopped") return { status: "failed", message };
    return { status: "unconfirmed", id, url: row?.publicUrl ?? null, message };
  }

  /**
   * 更新 / 未公開からの再試行。ソースとセッションが揃っているときだけ受け付ける。
   * 追加除外と検出の解除は、省略なら保存値を維持し、配列なら置き換える（保存値が壊れた行は配列を渡して復旧する）。
   */
  async publish(id: string, input: PublishSharedContentBody = {}): Promise<SharedContentMutationResponse> {
    const replacement = {
      ...(input.extraExcludeNames === undefined
        ? {}
        : { extraExcludeNames: parseExtraExcludeNames(input.extraExcludeNames) }),
      ...(input.releasedPaths === undefined ? {} : { releasedPaths: parseReleasedPaths(input.releasedPaths) }),
    };
    return this.#mutate(id, async () => {
      const row = this.#requireRow(id);
      if (row.status === "publishing") throw httpError(409, SHARED_CONTENT_BUSY);
      if (row.status !== "published" && row.status !== "failed" && row.status !== "stopped") {
        throw httpError(409, SHARED_CONTENT_NOT_UPDATABLE);
      }
      const sessionCwd = this.#sessions.workdirOfId(row.sessionId);
      if (!sessionCwd) throw httpError(409, SHARED_CONTENT_SESSION_REQUIRED);
      this.#assertWorkdirIdle(sessionCwd);
      this.#assertSourceUnderSession(row.sourcePath, sessionCwd);
      const extraExcludeNames = replacement.extraExcludeNames ?? requireExtraExcludeNames(row);
      const releasedPaths = replacement.releasedPaths ?? requireReleasedPaths(row);
      await this.#requireSource(row.sourcePath);
      this.#requireRowCredential(row);

      // 受付で stoppedAt を消すと、更新が確定失敗したときに停止した事実まで失う
      this.#persistState(row, "publishing", null, {
        publishedAt: row.publishedAt,
        stoppedAt: row.stoppedAt,
        ...replacement,
      });
      const scope = { excludeNames: this.#excludeLayers(row.sourcePath, extraExcludeNames).names, releasedPaths };
      this.#start(row, row.status, () => this.#stage(row.sourcePath, scope));
      return { id, status: "publishing" as const };
    });
  }

  /**
   * 停止。workers.dev の subdomain を無効にするだけで、URL と行は残す。
   * provider の呼び出しを伴うが、結果を status で返す契約なので同期で確定させる (200)。
   */
  async stop(id: string): Promise<SharedContentStopResponse> {
    return this.#mutate(id, async () => {
      const row = this.#requireRow(id);
      const startStatus = row.status;
      if (startStatus === "publishing" && row.lastError === null) throw httpError(409, SHARED_CONTENT_BUSY);
      // 結果不明で publishing のまま残った行は、停止が冪等なので安全側に倒せる
      if (startStatus !== "published" && startStatus !== "publishing") {
        throw httpError(409, SHARED_CONTENT_NOT_STOPPABLE);
      }
      if (!row.remoteId) throw httpError(409, SHARED_CONTENT_NOT_STOPPABLE);
      const client = this.#createCloudflare(this.#requireRowCredential(row));
      try {
        await client.setScriptSubdomain(row.remoteId, false);
      } catch (error) {
        const settled = await this.#settleStopFailure(row, startStatus, error);
        if ("response" in settled) return settled.response;
        throw new SharedContentStoredFailure(502, settled.message);
      }
      return { id, status: this.#settleStop(row, null) };
    });
  }

  /** 再公開。停止中だった公開物の subdomain を有効に戻すだけで、成果物は送らない */
  async resume(id: string): Promise<SharedContentMutationResponse> {
    return this.#mutate(id, async () => {
      const row = this.#requireRow(id);
      if (row.status !== "stopped") throw httpError(409, SHARED_CONTENT_NOT_RESUMABLE);
      if (row.publishedAt === null) throw httpError(409, SHARED_CONTENT_RESUME_UNPUBLISHED);
      if (!row.remoteId) throw httpError(409, SHARED_CONTENT_NOT_RESUMABLE);
      this.#requireRowCredential(row);
      this.#persistState(row, "publishing", null, { publishedAt: row.publishedAt, stoppedAt: row.stoppedAt });
      this.#startResume(row);
      return { id, status: "publishing" as const };
    });
  }

  /**
   * 削除。provider 側の削除が成功してから行を消す。
   * provider が「既に無い」(404) を返したときも、外部に公開物が無いので成功として扱う。
   */
  async remove(id: string): Promise<void> {
    await this.#mutate(id, async () => {
      const row = this.#requireRow(id);
      // 公開ジョブや結果不明の provider 操作と重なると、消したはずの script が後から作り直される。
      // 結果不明の間は停止だけを受け付ける契約なので、publishing は一律で断る
      if (row.status === "publishing") {
        throw httpError(409, row.lastError === null ? SHARED_CONTENT_BUSY : SHARED_CONTENT_DELETE_UNSETTLED);
      }
      if (row.remoteId && row.providerAccount) {
        const client = this.#createCloudflare(this.#requireRowCredential(row));
        try {
          await client.deleteScript(row.remoteId);
        } catch (error) {
          if (!(error instanceof CloudflareApiError && error.kind === "not_found")) {
            throw httpError(502, error instanceof CloudflareApiError ? error.message : SHARED_CONTENT_DELETE_ERROR);
          }
        }
      }
      try {
        this.#store.deleteSharedContent(id);
      } catch {
        throw httpError(503, SHARED_CONTENT_STORE_ERROR);
      }
      this.#cancelAutoCapture(id);
      // 行が消えたあとの片付け。失敗しても孤児として起動時の再照合が回収する
      await this.#thumbnails?.removeAll(id).catch(() => {});
    });
  }

  /** サムネイルは公開処理のロックに乗せない（公開の所要時間に引きずられない） */
  async #mutateThumbnail<T>(id: string, task: () => Promise<T>): Promise<T> {
    const run = this.#thumbnailLock.tryRun(id, task);
    if (!run) throw httpError(409, SHARED_CONTENT_THUMBNAIL_BUSY);
    return run;
  }

  #requireThumbnails(message: string): SharedThumbnailStore {
    if (!this.#thumbnails) throw httpError(503, message);
    return this.#thumbnails;
  }

  /** 同じ id の操作を排他する。進行中なら状態を読まずに 409 を返す */
  async #mutate<T>(id: string, task: () => Promise<T>): Promise<T> {
    const run = this.#lock.tryRun(id, task);
    if (!run) throw httpError(409, SHARED_CONTENT_BUSY);
    return run;
  }

  #requireRow(id: string): SharedContentRow {
    let row: SharedContentRow | undefined;
    try {
      row = this.#store.getSharedContent(id);
    } catch {
      throw httpError(503, SHARED_CONTENT_READ_ERROR);
    }
    if (!row) throw httpError(404, "Shared content not found");
    return row;
  }

  #requireRowCredential(row: SharedContentRow): CloudflareCredential {
    const credential = this.#requireCredentials();
    if (row.providerAccount && row.providerAccount !== credential.accountId) {
      throw httpError(409, SHARED_CONTENT_ACCOUNT_MISMATCH);
    }
    return credential;
  }

  /** 状態の保存失敗を 503 にし、provider の操作を成功として返さない */
  #persistState(row: SharedContentRow, status: SharedContentStatus, lastError: string | null, times: StatePatch): void {
    try {
      this.#setState(row, status, lastError, times);
    } catch (error) {
      console.warn(`[u7agent] shared content state save failed: ${this.#maskError(messageFor(error))}`);
      throw httpError(503, SHARED_CONTENT_STORE_ERROR);
    }
  }

  // 公開実績の無い行を stopped にすると、subdomain を有効にするだけの再公開で `publishedAt: null` のまま公開中に戻る
  #settleStop(row: SharedContentRow, lastError: string | null): SharedContentStopResponse["status"] {
    if (row.publishedAt === null) {
      this.#persistState(row, "failed", lastError ?? SHARED_CONTENT_STOP_UNPUBLISHED, {
        publishedAt: null,
        stoppedAt: null,
      });
      return "failed";
    }
    this.#persistState(row, "stopped", lastError, {
      publishedAt: row.publishedAt,
      stoppedAt: row.stoppedAt ?? this.#now(),
    });
    return "stopped";
  }

  /**
   * 起動時に `publishing` のまま残った行を workers.dev の subdomain で照会する。
   * 確認できない行は `publishing` + lastError のまま残し、停止だけを受け付ける状態にする。
   */
  async recoverInterrupted(): Promise<void> {
    const rows = this.#store.listPublishingSharedContents();
    for (const row of rows) {
      if (!row.remoteId) {
        this.#setState(row, "failed", "公開先の情報が欠けているため再公開してください");
        continue;
      }
      const credential = this.#credentialFor(row);
      if (!credential) {
        this.#setState(row, "publishing", SHARED_CONTENT_RECONCILE_FAILED);
        continue;
      }
      try {
        const subdomain = await this.#createCloudflare(credential).getScriptSubdomain(row.remoteId);
        if (subdomain.enabled) {
          this.#setState(row, "published", "公開処理が中断しました。配信中の版は最新とは限りません", {
            publishedAt: row.publishedAt ?? this.#now(),
            stoppedAt: null,
          });
        } else {
          this.#settleStop(row, "公開処理が中断しました");
        }
      } catch (error) {
        if (error instanceof CloudflareApiError && error.kind === "not_found") {
          this.#markScriptMissing(row);
        } else {
          this.#setState(row, "publishing", SHARED_CONTENT_RECONCILE_FAILED);
        }
      }
    }
  }

  /**
   * 進行中のジョブが属する会話の ID。`publishing` のまま結果不明で止まった行は、ジョブが走っていないので含めない
   * (含めると、止められない行が会話データの全削除を恒久的に塞ぐ)。
   */
  activeSessionIds(): Set<string> {
    const ids = new Set<string>();
    for (const id of this.#active.keys()) {
      const row = this.#store.getSharedContent(id);
      if (row) ids.add(row.sessionId);
    }
    return ids;
  }

  /** 進行中のジョブが無ければすぐ解決する。`signal` の中断は待つのをやめるだけで、ジョブは続く */
  async waitForIdle(id: string, signal?: AbortSignal): Promise<void> {
    for (let job = this.#active.get(id); job !== undefined; job = this.#active.get(id)) {
      if (signal?.aborted) return;
      await untilAborted(job, signal);
    }
  }

  #start(
    row: SharedContentRow,
    previousStatus: SharedContentStatus | null,
    artifact: () => Promise<StagedArtifact>,
  ): void {
    this.#track(row.id, "job", this.#run(row, previousStatus, artifact));
  }

  #startResume(row: SharedContentRow): void {
    this.#track(row.id, "resume", this.#runResume(row));
  }

  #track(id: string, label: string, job: Promise<void>): void {
    const tracked = job
      .catch((error) => {
        console.warn(`[u7agent] shared content ${label} failed: ${this.#maskError(messageFor(error))}`);
      })
      .finally(() => {
        this.#active.delete(id);
      });
    this.#active.set(id, tracked);
  }

  /** 再公開は成果物を送らず、subdomain を有効に戻すだけ。版は変えないので publishedAt を進めない */
  async #runResume(row: SharedContentRow): Promise<void> {
    const credential = this.#credentialFor(row);
    if (!credential || !row.remoteId) {
      this.#setState(row, "stopped", SHARED_CONTENT_ACCOUNT_MISMATCH, {
        publishedAt: row.publishedAt,
        stoppedAt: row.stoppedAt ?? this.#now(),
      });
      return;
    }
    try {
      await this.#createCloudflare(credential).setScriptSubdomain(row.remoteId, true);
    } catch (error) {
      await this.#settleResumeFailure(row, error);
      return;
    }
    try {
      this.#setState(row, "published", null, { publishedAt: row.publishedAt, stoppedAt: null });
    } catch (error) {
      // 有効化は成功している。状態を保存できなくても publishing のまま放置せず、照会して結果不明を残す
      console.warn(`[u7agent] shared content state save failed: ${this.#maskError(messageFor(error))}`);
      try {
        await this.#reconcile(row, new SharedContentSourceError("再公開は完了しましたが、状態を保存できませんでした"));
      } catch (reconcileError) {
        console.warn(
          `[u7agent] shared content reconcile after state failure failed: ${this.#maskError(
            messageFor(reconcileError),
          )}`,
        );
      }
    }
  }

  async #run(
    row: SharedContentRow,
    previousStatus: SharedContentStatus | null,
    artifact: () => Promise<StagedArtifact>,
  ): Promise<void> {
    let staged: StagedArtifact | undefined;
    try {
      staged = await artifact();
      const { assets, config, autoExcluded } = staged;
      const credential = this.#credentialFor(row);
      if (!credential) throw new SharedContentSourceError(SHARED_CONTENT_ACCOUNT_MISMATCH);
      this.#recordAutoExcluded(row.id, autoExcluded);
      await this.#createCloudflare(credential).publishAssets(row.remoteId ?? "", assets, config);
      try {
        this.#store.updateSharedContentState(row.id, {
          status: "published",
          updatedAt: this.#now(),
          publishedAt: this.#now(),
          stoppedAt: null,
          lastError: null,
          autoExcluded: { ...autoExcluded, confirmed: true },
        });
        if (this.#startAutoCapture(row.id, staged)) staged = undefined;
      } catch (error) {
        // 公開は成功している。状態を保存できなくても「進行中」のまま放置せず、照会して結果不明を残す
        console.warn(`[u7agent] shared content state save failed: ${this.#maskError(messageFor(error))}`);
        try {
          await this.#reconcile(row, new SharedContentSourceError("公開は完了しましたが、状態を保存できませんでした"));
        } catch (reconcileError) {
          console.warn(
            `[u7agent] shared content reconcile after state failure failed: ${this.#maskError(messageFor(reconcileError))}`,
          );
        }
      }
    } catch (error) {
      try {
        await this.#handleFailure(row, previousStatus, error);
      } catch (stateError) {
        console.warn(`[u7agent] shared content failure state save failed: ${this.#maskError(messageFor(stateError))}`);
      }
    } finally {
      await staged?.dispose();
    }
  }

  /**
   * 送信の直前に残す。送る前の検証で止まった更新は公開中の版に触れないので、前回の記録を書き換えない。
   * 送信の失敗でも前回の記録へは戻さない (デプロイの後の段階で失敗すると、新しい版が公開されている)。
   */
  #recordAutoExcluded(id: string, autoExcluded: AutoExcludedFiles): void {
    try {
      this.#store.updateSharedContentAutoExcluded(id, { ...autoExcluded, confirmed: false });
    } catch (error) {
      // 除外したことを伝えられないまま公開しない
      console.warn(`[u7agent] shared content exclusion record failed: ${this.#maskError(messageFor(error))}`);
      throw new SharedContentSourceError(SHARED_CONTENT_STORE_ERROR);
    }
  }

  /** 成果物の取得と検証。使い終わったら `dispose` で一時領域を消す (失敗したときはここで消す) */
  async #stage(sourcePath: string, scope: PublishScope, options: StageOptions = {}): Promise<StagedArtifact> {
    const tempDir = await mkdtemp(join(this.#tempRoot, "u7agent-shared-"));
    const dispose = () => rm(tempDir, { recursive: true, force: true }).catch(() => {});
    try {
      return { ...(await this.#readAssets(sourcePath, tempDir, scope, options)), dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  async #readAssets(
    sourcePath: string,
    tempDir: string,
    { excludeNames, releasedPaths }: PublishScope,
    { noFollowParents = false, signal }: StageOptions,
  ): Promise<Omit<StagedArtifact, "dispose">> {
    const workspace = this.#workspace;
    if (!workspace) throw new SharedContentSourceError(SHARED_CONTENT_SANDBOX_UNAVAILABLE);
    const zipPath = join(tempDir, "source.zip");
    let download: Awaited<ReturnType<SandboxWorkspaceClient["downloadEntry"]>>;
    try {
      const capabilities = await this.#sandboxCapabilities();
      // 旧版は指定を無視して辿るため、対応を確かめられなければ取得しない
      if (noFollowParents && !capabilities.includes(SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY)) {
        throw new SharedContentSourceError(SHARED_CONTENT_SANDBOX_OUTDATED);
      }
      download = await workspace.downloadEntry(sourcePath, excludeNames, {
        ...detectionOptionsFor(capabilities, releasedPaths),
        ...(noFollowParents ? { noFollowParents: true } : {}),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (error instanceof SharedContentSourceError) throw error;
      if (noFollowParents && errorStatus(error) === 400 && !isExcludeLimitError(error)) {
        throw new SharedContentSourceError(SHARED_CONTENT_SYMLINK_SOURCE);
      }
      throw sourceErrorFor(error);
    }
    if (!download.body) throw new SharedContentSourceError("公開する成果物を取得できませんでした");
    if (download.contentLength !== undefined && download.contentLength > SHARED_CONTENT_MAX_BYTES) {
      throw new SharedContentSourceError("公開するファイルの合計が大きすぎます（最大 100 MiB）");
    }
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > SHARED_CONTENT_MAX_BYTES) {
          callback(new SharedContentSourceError("公開するファイルの合計が大きすぎます（最大 100 MiB）"));
          return;
        }
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(download.body as unknown as Parameters<typeof Readable.fromWeb>[0]),
        limit,
        createWriteStream(zipPath),
      );
    } catch (error) {
      if (error instanceof SharedContentSourceError) throw error;
      throw new SharedContentSourceError("公開する成果物を取得できませんでした");
    }

    let archive;
    try {
      archive = await readZipArchive(zipPath, {
        // 走査中の検出は、落としたファイルを名前だけの空のエントリで伝える。その分は公開の件数に数えない
        maxEntries: SHARED_CONTENT_MAX_ENTRIES + AUTO_EXCLUDED_MAX_FILES + 1,
        maxBytes: SHARED_CONTENT_MAX_BYTES,
      });
    } catch (error) {
      throw zipErrorFor(error);
    }
    const { entries, autoExcluded } = excludeDangerousEntries(archive.entries, releasedPaths);
    if (entries.length > SHARED_CONTENT_MAX_ENTRIES) throw new SharedContentSourceError(SHARED_CONTENT_TOO_MANY_FILES);
    const files = validateSharedAssetEntries(entries);
    const assetsDir = join(tempDir, "assets");
    await mkdir(assetsDir, { recursive: true });
    const assets: CloudflareAsset[] = [];
    const config: { headers?: string; redirects?: string } = {};
    const manifest = new Map<string, { size: number; sha256: string }>();
    const secrets = this.#secretValues();
    for (const entry of files) {
      const target = join(assetsDir, entry.name);
      await mkdir(dirname(target), { recursive: true });
      try {
        await extractZipEntry({ archive: zipPath, entry, target, dataLimit: archive.dataLimit });
      } catch (error) {
        throw zipErrorFor(error);
      }
      const content = await readFile(target).catch(() => {
        throw new SharedContentSourceError("公開する成果物を読み取れませんでした");
      });
      if (content.length > SHARED_CONTENT_MAX_FILE_BYTES) {
        throw new SharedContentSourceError("公開するファイルが大きすぎます（1 ファイル 25 MiB まで）");
      }
      if (containsSecret(content, secrets)) {
        throw new SharedContentSourceError(
          "公開するファイルに秘密値が含まれています。ビルド成果物から値を除いてください",
        );
      }
      manifest.set(entry.name, { size: content.length, sha256: createHash("sha256").update(content).digest("hex") });
      if (entry.name === "_headers" || entry.name === "_redirects") {
        // Cloudflare の特殊ファイルはアセットではなく metadata.assets.config へ渡す
        const text = content.toString("utf8");
        if (entry.name === "_headers") config.headers = text;
        else config.redirects = text;
        continue;
      }
      const contentType = contentTypeFor(entry.name);
      assets.push({
        path: entry.name,
        contentType,
        file: target,
        size: content.length,
        hash: cloudflareAssetHash(content, contentType),
      });
    }
    return { assets, config, autoExcluded, manifest };
  }

  /**
   * 停止失敗の処理。結果不明なら subdomain を照会し、確定不能なら `publishing` + `lastError` に留める (script 不在は終端収束)。
   * 全分岐で保存してから失敗するため 502 生成は `stop` に寄せる (未保存時は `#persistState` が 503)。
   */
  async #settleStopFailure(
    row: SharedContentRow,
    startStatus: SharedContentStatus,
    error: unknown,
  ): Promise<{ response: SharedContentStopResponse } | { message: string }> {
    const message = failureMessageFor(error);
    const unknown = isUnknownResult(error);
    const state = unknown ? await this.#subdomainStateOf(row) : null;
    if (state && "enabled" in state && !state.enabled) {
      return { response: { id: row.id, status: this.#settleStop(row, null) } };
    }
    // 直接の 404 も照会の 404 も「外部に公開物が無い」の確定。結果不明と混ぜない
    if ((state && "missing" in state) || isMissingScript(error)) {
      return { message: this.#markScriptMissing(row) };
    }
    if (unknown && state === null) {
      // 照会できない間は状態を確定させない。停止だけを受け付ける側に倒す
      this.#persistState(row, "publishing", SHARED_CONTENT_RECONCILE_FAILED, {
        publishedAt: row.publishedAt,
        stoppedAt: row.stoppedAt,
      });
      return { message: SHARED_CONTENT_RECONCILE_FAILED };
    }
    if (startStatus === "published" && row.publishedAt === null) {
      // 停止できていない未公開の行を published に戻すと、deployment の無い URL が公開済みとして残る
      this.#settleStop(row, message);
    } else {
      this.#persistState(row, startStatus, message, { publishedAt: row.publishedAt, stoppedAt: row.stoppedAt });
    }
    return { message };
  }

  /**
   * 再公開の失敗。確定失敗は stopped + lastError、結果不明で照会できなければ publishing + lastError。
   * script の不在が確定したときは停止と同じ規則で終端へ収束させる。
   */
  async #settleResumeFailure(row: SharedContentRow, error: unknown): Promise<void> {
    const message = failureMessageFor(error);
    const unknown = isUnknownResult(error);
    const state = unknown ? await this.#subdomainStateOf(row) : null;
    if (state && "enabled" in state && state.enabled) {
      // 照会できたときだけ公開中へ確定する
      this.#setState(row, "published", null, { publishedAt: row.publishedAt, stoppedAt: null });
      return;
    }
    if ((state && "missing" in state) || isMissingScript(error)) {
      this.#markScriptMissing(row);
      return;
    }
    if (unknown && state === null) {
      // 照会できない間は状態を確定させない。停止だけを受け付ける側に倒す
      this.#setState(row, "publishing", SHARED_CONTENT_RECONCILE_FAILED, {
        publishedAt: row.publishedAt,
        stoppedAt: row.stoppedAt,
      });
      return;
    }
    this.#settleStop(row, message);
  }

  /**
   * 結果不明のあと、workers.dev の有効・無効だけを照会する。
   * 照会できなければ null (呼び出し側は状態を確定させない)。
   */
  async #subdomainStateOf(row: SharedContentRow): Promise<{ enabled: boolean } | { missing: true } | null> {
    const credential = this.#credentialFor(row);
    if (!credential || !row.remoteId) return null;
    try {
      const subdomain = await this.#createCloudflare(credential).getScriptSubdomain(row.remoteId);
      return { enabled: subdomain.enabled };
    } catch (error) {
      if (error instanceof CloudflareApiError && error.kind === "not_found") return { missing: true };
      return null;
    }
  }

  async #handleFailure(
    row: SharedContentRow,
    previousStatus: SharedContentStatus | null,
    error: unknown,
  ): Promise<void> {
    const unknown = isUnknownResult(error);
    if (unknown) {
      await this.#reconcile(row, error);
      return;
    }
    const message = failureMessageFor(error);
    if (previousStatus === "published" && row.publishedAt !== null) {
      this.#setState(row, "published", message, {
        publishedAt: row.publishedAt,
        stoppedAt: row.stoppedAt,
      });
      return;
    }
    if (previousStatus === "stopped") {
      this.#settleStop(row, message);
      return;
    }
    this.#setState(row, "failed", message, { publishedAt: null, stoppedAt: null });
  }

  /** 結果不明のときは subdomain を照会して公開中 / 停止 / 不存在へ寄せる */
  async #reconcile(row: SharedContentRow, error: unknown): Promise<void> {
    const credential = this.#credentialFor(row);
    if (!credential || !row.remoteId) {
      this.#setState(row, "publishing", SHARED_CONTENT_RECONCILE_FAILED);
      return;
    }
    try {
      const subdomain = await this.#createCloudflare(credential).getScriptSubdomain(row.remoteId);
      const message = failureMessageFor(error);
      if (subdomain.enabled) {
        this.#setState(row, "published", message, {
          publishedAt: row.publishedAt ?? this.#now(),
          stoppedAt: null,
        });
      } else {
        this.#settleStop(row, message);
      }
    } catch (checkError) {
      if (checkError instanceof CloudflareApiError && checkError.kind === "not_found") {
        this.#markScriptMissing(row);
      } else {
        this.#setState(row, "publishing", SHARED_CONTENT_RECONCILE_FAILED);
      }
    }
  }

  /**
   * 照会した結果 script が無かったときの確定。行に保存した文言を返す。
   * failed は一度も公開できていない行だけにし、公開実績があれば外部から見えない stopped にする。
   */
  #markScriptMissing(row: SharedContentRow): string {
    const message =
      row.publishedAt === null
        ? "Cloudflare に公開物が見つかりません。再公開してください"
        : "Cloudflare に公開物が見つかりません。削除して公開し直してください";
    this.#settleStop(row, message);
    return message;
  }

  #setState(
    row: SharedContentRow,
    status: SharedContentStatus,
    lastError: string | null,
    times: StatePatch = {},
  ): void {
    this.#store.updateSharedContentState(row.id, {
      status,
      updatedAt: this.#now(),
      publishedAt: times.publishedAt !== undefined ? times.publishedAt : row.publishedAt,
      stoppedAt: times.stoppedAt !== undefined ? times.stoppedAt : row.stoppedAt,
      lastError,
      ...(times.extraExcludeNames === undefined ? {} : { extraExcludeNames: times.extraExcludeNames }),
      ...(times.releasedPaths === undefined ? {} : { releasedPaths: times.releasedPaths }),
    });
  }

  #excludeLayers(sourcePath: string, extra: readonly string[]): SharedContentExcludeLayers {
    return layerSharedContentExcludeNames(sourcePath, this.#exclusions.effectiveNames(), extra);
  }

  #previewScope(
    input: PreviewSharedContentBody,
    sourcePath: string,
  ): { extra: readonly string[]; releasedPaths: readonly string[] } {
    const extra = input.extraExcludeNames === undefined ? undefined : parseExtraExcludeNames(input.extraExcludeNames);
    const releasedPaths = input.releasedPaths === undefined ? undefined : parseReleasedPaths(input.releasedPaths);
    if (input.id === undefined) return { extra: extra ?? [], releasedPaths: releasedPaths ?? [] };
    const row = this.#requireRow(input.id);
    if (row.sourcePath !== sourcePath) throw httpError(409, SHARED_CONTENT_PREVIEW_MISMATCH);
    return {
      extra: extra ?? requireExtraExcludeNames(row),
      releasedPaths: releasedPaths ?? requireReleasedPaths(row),
    };
  }

  /** 検出を頼めるときだけ解除パスを渡す。確認できなければ頼まず、公開時の判定に任せる */
  async #detectionOptions(releasedPaths: readonly string[]): Promise<SandboxDetectionOptions> {
    return detectionOptionsFor(await this.#sandboxCapabilities(), releasedPaths);
  }

  /** 確認できないときは「対応しない」として空を返す */
  async #sandboxCapabilities(): Promise<readonly string[]> {
    return (await this.#capabilities?.getCapabilities().catch(() => undefined)) ?? [];
  }

  #credentialFor(row: SharedContentRow): CloudflareCredential | null {
    let credential: CloudflareCredential | null;
    try {
      credential = this.#credentials.credential();
    } catch {
      // 鍵なし / 復号不能 / 破損行。行単位で「照会不能」として扱い、他の行の回収を止めない
      return null;
    }
    if (!credential) return null;
    if (row.providerAccount && row.providerAccount !== credential.accountId) return null;
    return credential;
  }

  #requireCredentials(): CloudflareCredential {
    const credential = this.#credentials.credential();
    if (!credential) throw httpError(409, SHARED_CONTENT_NO_CREDENTIALS);
    return credential;
  }

  async #requireSource(sourcePath: string): Promise<void> {
    if (!this.#workspace) throw httpError(503, SHARED_CONTENT_SANDBOX_UNAVAILABLE);
    try {
      await this.#workspace.listFiles(sourcePath);
    } catch (error) {
      const status = errorStatus(error);
      if (status === 404) throw httpError(409, SHARED_CONTENT_SOURCE_REQUIRED);
      if (status === 400) throw httpError(409, "公開するディレクトリではありません");
      throw httpError(503, "公開するディレクトリを確認できませんでした");
    }
  }

  /**
   * 同じ cwd を使う会話全体 (旧形式分岐は cwd 共有) が実行中なら公開を拒否する。
   * 外部公開は取消不能なため半端な ZIP を防ぐ (`stop` / `resume` / `remove` / `rename` は通す)。
   */
  #assertWorkdirIdle(workdir: string): void {
    if (this.#sessions.busyInWorkdir(workdir)) throw httpError(409, SHARED_CONTENT_RUNNING);
  }

  #assertSourceUnderSession(sourcePath: string, sessionCwd: string): void {
    const relative = this.#sourceRelativeToSession(sourcePath, sessionCwd);
    // 等値 (作業フォルダ自身の公開) は許す。外へ出る指定だけを拒否する
    if (relative.startsWith("..") || posix.isAbsolute(relative)) {
      throw httpError(409, "公開元のディレクトリが会話の作業フォルダ外へ移っています");
    }
  }

  #sourceRelativeToSession(sourcePath: string, sessionCwd: string): string {
    const session = posix.isAbsolute(sessionCwd) ? sessionCwd : posix.join(this.#rootCwd, sessionCwd);
    const source = posix.join(this.#rootCwd, sourcePath);
    return posix.relative(session, source);
  }

  #sourceKindOf(sourcePath: string, sessionCwd: string): SharedContentSourceKind {
    return this.#sourceRelativeToSession(sourcePath, sessionCwd) === "" ? "session-root" : "directory";
  }
}

function detectionOptionsFor(
  capabilities: readonly string[],
  releasedPaths: readonly string[],
): SandboxDetectionOptions {
  return capabilities.includes(SANDBOX_DANGEROUS_FILES_CAPABILITY) ? { releasedPaths } : {};
}

/** `signal` が中断したら `task` の結果を待たずに解決する (`task` は止めない) */
async function untilAborted(task: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return task;
  let onAbort = (): void => {};
  const aborted = new Promise<void>((resolve) => {
    onAbort = resolve;
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([task, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function agentScope(target: AgentPublishTarget): PublishScope {
  return { excludeNames: target.layers.names, releasedPaths: target.releasedPaths };
}

/** 承認の前後で、公開の対象・範囲・公開先が同じか。共有物は、カードに出した状態と URL まで見る */
function sameAgentTarget(before: AgentPublishTarget, after: AgentPublishTarget): boolean {
  const key = ({ sourcePath, row, credential, layers, extraExcludeNames, releasedPaths }: AgentPublishTarget) =>
    JSON.stringify([
      sourcePath,
      row && [row.id, row.name, row.status, row.publicUrl, row.publishedAt, row.stoppedAt],
      credential.accountId,
      [layers.names, extraExcludeNames, releasedPaths].map((names) => [...names].sort()),
    ]);
  return key(before) === key(after);
}

function changedPaths(before: ArtifactManifest, after: ArtifactManifest): string[] {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path)?.sha256 !== after.get(path)?.sha256)
    .sort();
}

const CHANGED_FILES_SHOWN = 5;

function changedFilesMessage(paths: readonly string[]): string {
  const rest = paths.length - CHANGED_FILES_SHOWN;
  const shown = paths.slice(0, CHANGED_FILES_SHOWN).join(", ");
  return `承認を待っている間に、公開するファイルが変わりました（${shown}${rest > 0 ? ` ほか ${rest} 件` : ""}）。公開していません`;
}

/** 一覧にあるのは公開するファイルだけなので、検出に該当するものは全て、ユーザーが以前に解除したもの */
function releasedFilesIn(manifest: ArtifactManifest): DangerousFile[] {
  return [...manifest.keys()].flatMap((path) => {
    const reason = detectDangerousFile(path);
    return reason === undefined ? [] : [{ path, reason }];
  });
}

/** 公開ツールの失敗をモデルとカードへ返す文。利用者向けの固定文言だけを通し、想定外の例外は中身を出さない */
export function sharedContentFailureText(error: unknown): string {
  if (
    error instanceof SharedContentSourceError ||
    error instanceof CloudflareApiError ||
    error instanceof SharedContentChangedError ||
    statusCodeOf(error) !== undefined
  ) {
    return messageFor(error);
  }
  return "公開に失敗しました";
}

/**
 * `directory` がセッションの作業フォルダ自身を指すか。正規化の結果ではなく字面で判定する
 * (`a/..` や `./.` も `.` に正規化されるため、正規化だけで見ると作業フォルダ全体を指せてしまう)。
 */
export function isSessionRootDirectory(raw: string): boolean {
  return raw.trim().replace(/\/+$/, "") === ".";
}

/** session cwd + 入力ディレクトリを workspace root 相対へ解決する。ワークスペース root 自身は公開できない */
export function resolveSharedContentSource(rootCwd: string, sessionCwd: string, raw: string): string {
  const directory = raw.trim();
  if (!directory) throw httpError(400, "公開するディレクトリを指定してください");
  if (directory.includes("\\") || hasControlChars(directory)) {
    throw httpError(400, "公開するディレクトリのパスが不正です");
  }
  if (posix.isAbsolute(directory)) throw httpError(400, "公開するディレクトリは相対パスで指定してください");
  const normalized = posix.normalize(directory).replace(/\/+$/, "");
  if (!normalized || normalized === ".." || normalized.startsWith("../")) {
    throw httpError(400, "公開するディレクトリのパスが不正です");
  }
  // セッションの作業フォルダ自身を指せるのは、字面が `.` のときだけ (`.` と `./`)
  if (normalized === "." && !isSessionRootDirectory(directory)) {
    throw httpError(400, "公開するディレクトリのパスが不正です");
  }
  // SessionStore は作業フォルダを root 相対で返す。絶対パスで来た場合だけ root から落とす
  const sessionRelative = posix.isAbsolute(sessionCwd)
    ? posix.relative(rootCwd, sessionCwd)
    : posix.normalize(sessionCwd).replace(/\/+$/, "");
  if (posix.isAbsolute(sessionRelative) || sessionRelative === ".." || sessionRelative.startsWith("../")) {
    throw httpError(400, "会話の作業フォルダがワークスペース外にあります");
  }
  const combined = posix.normalize(posix.join(sessionRelative, normalized)).replace(/\/+$/, "");
  if (
    !combined ||
    combined === "." ||
    combined.startsWith("../") ||
    posix.isAbsolute(combined) ||
    combined.length > SHARED_CONTENT_MAX_PATH_LENGTH
  ) {
    throw httpError(400, "公開するディレクトリのパスが不正です");
  }
  return combined;
}

export function normalizeSharedContentName(raw: string | undefined, sourcePath: string): string {
  return parseSharedContentName((raw ?? "").trim() || basename(sourcePath) || "共有コンテンツ");
}

/**
 * 利用者が入力した表示名の検証。作成 (空欄はディレクトリ名へ落とす) と改名 (空欄は 400) で
 * 入口だけが違うので、検証そのものはこの 1 箇所に置く。
 */
function parseSharedContentName(raw: string): string {
  const name = raw.trim();
  if (name === "") throw httpError(400, SHARED_CONTENT_NAME_REQUIRED);
  if (name.length > SHARED_CONTENT_MAX_NAME_LENGTH || hasControlChars(name)) {
    throw httpError(400, `表示名は ${SHARED_CONTENT_MAX_NAME_LENGTH} 文字以内で指定してください`);
  }
  return name;
}

/** 受け取った追加除外を保存できる形へ整える。不正な名前・`index.html`・件数超過は 400 */
function parseExtraExcludeNames(names: readonly string[]): string[] {
  const normalized = normalizeSharedContentExcludeNames(names);
  const reason = validateSharedContentExcludeNames(normalized);
  if (reason) throw httpError(400, reason);
  return normalized;
}

function requireExtraExcludeNames(row: SharedContentRow): readonly string[] {
  if (row.extraExcludeNames === null) throw httpError(409, SHARED_CONTENT_EXTRA_EXCLUDES_BROKEN);
  return row.extraExcludeNames ?? [];
}

/** 受け取った解除パスを保存できる形へ整える。パスは字面で効くので、重複だけを畳む */
function parseReleasedPaths(paths: readonly string[]): string[] {
  const unique = [...new Set(paths)];
  const reason = validateReleasedPaths(unique);
  if (reason) throw httpError(400, reason);
  return unique;
}

function requireReleasedPaths(row: SharedContentRow): readonly string[] {
  if (row.releasedPaths === null) throw httpError(409, SHARED_CONTENT_RELEASED_PATHS_BROKEN);
  return row.releasedPaths ?? [];
}

/** 走査を終えていない・検出に対応しないときのプレビュー。「見つからなかった」とは区別する */
const DETECTION_UNCHECKED: SharedContentPreviewResponse["dangerous"] = {
  checked: false,
  files: [],
  truncated: false,
  released: [],
};

function previewExcludes({ names, common, extra }: SharedContentExcludeLayers) {
  return { excludeNames: names, commonExcludeNames: common, extraExcludeNames: extra };
}

/**
 * 413 (上限超過) のプレビュー。走査が終わっていないため件数・サイズ・index.html の有無は判定できず、
 * `index.html` 不在も problems に出さない (判定不能を「問題なし」とも言わない)。
 */
function limitedPreview(
  sourcePath: string,
  excludes: SharedContentExcludeLayers,
  message: string,
): SharedContentPreviewResponse {
  return {
    sourcePath,
    entries: null,
    bytes: null,
    files: [],
    truncated: false,
    links: [],
    linksTruncated: false,
    oversizeFiles: [],
    oversizeTruncated: false,
    hasIndexHtml: null,
    skipped: [],
    ...previewExcludes(excludes),
    dangerous: DETECTION_UNCHECKED,
    limited: true,
    problems: [
      /too many/i.test(message)
        ? SHARED_CONTENT_TOO_MANY_FILES
        : `公開するファイルの合計が大きすぎます（最大 ${SHARED_CONTENT_MAX_BYTES / (1024 * 1024)} MiB）`,
    ],
  };
}

/**
 * 危険ファイルの確定の判定。サイズ・`index.html`・秘密値の検証より先に落とし、公開しないファイルが原因で
 * 公開が失敗しないようにする。サンドボックスの検出には頼らない (旧版は中身ごと送ってくる)。
 */
export function excludeDangerousEntries(
  entries: readonly ZipReadEntry[],
  releasedPaths: readonly string[],
): { entries: ZipReadEntry[]; autoExcluded: AutoExcludedFiles } {
  const released = new Set(releasedPaths);
  const autoExcluded: AutoExcludedFiles = { files: [], truncated: false };
  const kept = entries.filter((entry) => {
    const reason = entry.isDirectory || released.has(entry.name) ? undefined : detectDangerousFile(entry.name);
    if (reason === undefined) return true;
    if (autoExcluded.files.length < AUTO_EXCLUDED_MAX_FILES) autoExcluded.files.push({ path: entry.name, reason });
    else autoExcluded.truncated = true;
    return false;
  });
  return { entries: kept, autoExcluded };
}

/** ZIP のエントリを検証し、公開する通常ファイルだけを返す。ディレクトリと symlink は公開しない */
export function validateSharedAssetEntries(entries: readonly ZipReadEntry[]): ZipReadEntry[] {
  const seen = new Set<string>();
  const files: ZipReadEntry[] = [];
  for (const entry of entries) {
    const name = entry.isDirectory ? entry.name.replace(/\/+$/, "") : entry.name;
    if (!isValidAssetPath(name)) {
      throw new SharedContentSourceError("公開するファイルのパスが不正です");
    }
    if (seen.has(name)) {
      throw new SharedContentSourceError("公開するファイルのパスが重複しています");
    }
    seen.add(name);
    if (entry.unixMode !== undefined) {
      // 一部の ZIP は種別ビットを書かず権限だけを持つ (0)。種別が分かる値だけを検査する
      const kind = entry.unixMode & 0o170000;
      const allowed = entry.isDirectory ? kind === 0 || kind === 0o040000 : kind === 0 || kind === 0o100000;
      if (!allowed) {
        throw new SharedContentSourceError("公開するファイルに symlink または特殊ファイルが含まれています");
      }
    }
    if (entry.isDirectory) continue;
    if (entry.size > SHARED_CONTENT_MAX_FILE_BYTES) {
      throw new SharedContentSourceError("公開するファイルが大きすぎます（1 ファイル 25 MiB まで）");
    }
    files.push(entry);
  }
  if (!files.some((entry) => entry.name === "index.html")) {
    throw new SharedContentSourceError(SHARED_CONTENT_NO_INDEX_HTML);
  }
  return files;
}

function containsSecret(content: Buffer, secrets: readonly string[]): boolean {
  for (const secret of secrets) {
    if (secret && content.indexOf(Buffer.from(secret, "utf8")) !== -1) return true;
  }
  return false;
}

function errorStatus(error: unknown): number | undefined {
  if (!isRecordLike(error)) return undefined;
  if (typeof error.status === "number") return error.status;
  if (typeof error.statusCode === "number") return error.statusCode;
  return undefined;
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 除外名を受けきれなかった失敗。件数は 400 の本文、長さはヘッダの上限 (431) で見分ける */
function isExcludeLimitError(error: unknown): boolean {
  const status = errorStatus(error);
  return status === 431 || (status === 400 && messageFor(error).startsWith(ARCHIVE_EXCLUDE_TOO_MANY_ERROR));
}

function sourceErrorFor(error: unknown): SharedContentSourceError {
  const status = errorStatus(error);
  if (isExcludeLimitError(error)) return new SharedContentSourceError(SHARED_CONTENT_EXCLUDES_OVER_SANDBOX_LIMIT);
  if (status === 404) return new SharedContentSourceError(SHARED_CONTENT_SOURCE_REQUIRED);
  if (status === 413) return new SharedContentSourceError("公開するファイルの合計が大きすぎます（最大 100 MiB）");
  return new SharedContentSourceError("公開する成果物を取得できませんでした");
}

function zipOf(staged: StagedArtifact): ReadableStream<Uint8Array> {
  return createZipStream(staged.assets.map(({ path, file }) => ({ name: path, source: file })));
}

function captureErrorFor(error: unknown): Error {
  if (error instanceof SharedContentSourceError) return httpError(409, error.message);
  if (statusCodeOf(error) !== undefined) return error as Error;
  const status = errorStatus(error);
  if (status === 429) return httpError(409, SHARED_CONTENT_CAPTURE_BUSY);
  if (status === 422) return httpError(422, SHARED_CONTENT_CAPTURE_LEFT_SITE);
  if (status === 504) return httpError(504, SHARED_CONTENT_CAPTURE_TIMEOUT);
  return httpError(502, SHARED_CONTENT_CAPTURE_FAILED);
}

function zipErrorFor(error: unknown): SharedContentSourceError {
  const status = (error as { statusCode?: number }).statusCode;
  const message = error instanceof Error ? error.message : "";
  if (status === 413) {
    return new SharedContentSourceError(
      /too many/i.test(message)
        ? SHARED_CONTENT_TOO_MANY_FILES
        : "公開するファイルの合計が大きすぎます（最大 100 MiB）",
    );
  }
  return new SharedContentSourceError("公開する成果物を読み取れませんでした");
}

function isUnknownResult(error: unknown): boolean {
  return (
    error instanceof CloudflareApiError &&
    (error.kind === "timeout" ||
      error.kind === "network" ||
      error.kind === "transient" ||
      error.kind === "unverifiable")
  );
}

/** script の不在が確定した失敗。結果不明と違って外部公開物が無いことを意味する */
function isMissingScript(error: unknown): boolean {
  return error instanceof CloudflareApiError && error.kind === "not_found";
}

function failureMessageFor(error: unknown): string {
  if (error instanceof SharedContentSourceError || error instanceof CloudflareApiError) return error.message;
  return "公開に失敗しました";
}

function cloudflareFailureMessage(error: unknown): string {
  return error instanceof CloudflareApiError ? error.message : "Cloudflare に接続できませんでした";
}

function toResponse(row: SharedContentRow, thumbnailCapturing: boolean): SharedContentResponse {
  return {
    id: row.id,
    sessionId: row.sessionId,
    name: row.name,
    sourcePath: row.sourcePath,
    // 列が無い時代の行は配下ディレクトリの公開として返す (DTO では必須)
    sourceKind: row.sourceKind ?? "directory",
    provider: row.provider,
    status: row.status,
    publicUrl: row.publicUrl,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    publishedAt: row.publishedAt,
    stoppedAt: row.stoppedAt,
    lastError: row.lastError,
    thumbnail: row.thumbnail ?? null,
    thumbnailCapturing,
    extraExcludeNames: row.extraExcludeNames === null ? null : [...(row.extraExcludeNames ?? [])],
    releasedPaths: row.releasedPaths === null ? null : [...(row.releasedPaths ?? [])],
    autoExcluded: row.autoExcluded ?? null,
  };
}

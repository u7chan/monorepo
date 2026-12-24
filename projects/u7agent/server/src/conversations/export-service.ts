/**
 * 会話と、会話に紐づく作業フォルダ・添付を 1 つの ZIP へ書き出す (一方向。取り込みはしない)。
 * サンドボックスの download を 1 フォルダずつ一時ファイルへ受け、その中身を外側の ZIP へ流し直す
 * (全体をメモリにも一時領域にも溜めない)。契約と非ゴールは docs/conversations-data.md を正とする。
 */
import { createWriteStream } from "node:fs";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { workspaceAbs } from "../app-paths";
import { busyError, httpError, messageFor } from "../http";
import { formatJstDate } from "../jst";
import type { SecretMasker } from "../redact";
import { DEFAULT_ARCHIVE_LIMITS } from "../sandbox/archive";
import type { SandboxCapabilityClient, SandboxWorkspaceClient } from "../sandbox/client";
import { SandboxRequestError } from "../sandbox/client";
import { SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY } from "../sandbox/protocol";
import { createZipStream, type ZipEntry } from "../sandbox/zip";
import { openZipEntryStream, readZipArchive } from "../sandbox/zip-read";
import type { ConversationExportCheck, ConversationExportFolder, Space } from "../schema";
import type { ConversationDataRow, ConversationExportSnapshot } from "../sessions";
import { listSessionIds } from "../session-store";
import { isAppDirPath } from "../app-paths";
import { isValidAssetPath } from "../shared-content-detection";
import type { ConversationDataLock } from "./data-lock";
import { renderConversationExport } from "./export-markdown";
import { composeSegment, relativeHref, stampOf } from "./export-paths";
import {
  DEFAULT_EXPORT_OPTIONS,
  planExport,
  type ExportOptions,
  type ExportPlan,
  type PlanFolder,
  type PlanSession,
} from "./export-plan";

/** 一括エクスポート全体の上限。生成するファイルも合算し、送出中にも数える */
export const CONVERSATION_EXPORT_MAX_BYTES = 512 * 1024 * 1024;
export const CONVERSATION_EXPORT_MAX_ENTRIES = 50_000;

/** `export/check` の同時問い合わせ数と、サンドボックスへの 1 要求の期限 */
const CHECK_CONCURRENCY = 6;
const SANDBOX_REQUEST_TIMEOUT_MS = 30_000;

const MANIFEST_SCHEMA = 1;

/** 実行中・圧縮中・片付け待ち。この状態の会話は、最新の確定内容が揃わない */
function isUnavailable(row: ConversationDataRow): boolean {
  return row.cleanupPending || row.status === "running" || row.status === "queued" || row.status === "compacting";
}

export interface ConversationExportDeps {
  store: {
    conversationDataRows(): ConversationDataRow[];
    exportSnapshot(id: string): Promise<ConversationExportSnapshot | undefined>;
    readonly storeDir: string | null;
    readonly storeError: string | undefined;
    readonly rootCwd: string;
  };
  listSpaces(): Space[];
  workspace: Pick<SandboxWorkspaceClient, "checkDownload" | "downloadEntry"> | null;
  capabilities: SandboxCapabilityClient | null;
  archiveExcludeNames(): string[];
  /** 復号できない秘密があれば 503 を投げる */
  buildMasker(): SecretMasker;
  lock: ConversationDataLock;
  now?: () => Date;
  tmpRoot?: string;
  limits?: { bytes: number; entries: number };
}

export type ExportRequest =
  | { kind: "all"; options: ExportOptions }
  | { kind: "space"; spaceId: string; options: ExportOptions }
  | { kind: "session"; id: string; spaceId: string; options: ExportOptions };

function tooLarge(message: string, folders: ConversationExportFolder[]): Error {
  return Object.assign(httpError(413, message), { folders });
}

/** 有界並列の map。いずれかが失敗したら残りを開始せず、その失敗を返す */
async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  let next = 0;
  let failure: unknown;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        results[index] = await run(items[index] as T);
      } catch (error) {
        failed = true;
        failure = error;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw failure;
  return results;
}

function statusOf(error: unknown): number | undefined {
  return error instanceof SandboxRequestError ? error.status : undefined;
}

export function createConversationExport(deps: ConversationExportDeps) {
  const now = deps.now ?? (() => new Date());
  const limits = deps.limits ?? { bytes: CONVERSATION_EXPORT_MAX_BYTES, entries: CONVERSATION_EXPORT_MAX_ENTRIES };

  function assertReady(): void {
    if (deps.store.storeError) throw httpError(503, `会話ストアを利用できません: ${deps.store.storeError}`);
    if (!deps.store.storeDir) throw httpError(503, "会話のエクスポートには会話ストアが必要です");
  }

  /** 実行が必要な範囲 (`.u7agent` 配下を触る) があるのに未対応のサンドボックスは、fail-closed に 503 で断る */
  async function assertSandbox(plan: ExportPlan, signal?: AbortSignal): Promise<void> {
    if (plan.folders.length === 0) return;
    if (!deps.workspace || !deps.capabilities) {
      throw httpError(503, "サンドボックスが設定されていないため、フォルダを書き出せません");
    }
    if (!plan.folders.some((folder) => isAppDirPath(folder.sourcePath))) return;
    let capabilities: readonly string[];
    try {
      capabilities = await deps.capabilities.getCapabilities({ signal });
    } catch (error) {
      throw httpError(503, `サンドボックスの機能を確認できません: ${messageFor(error)}`);
    }
    if (!capabilities.includes(SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY)) {
      throw httpError(503, "サンドボックスが古く、安全にフォルダを読み出せません。サンドボックスを更新してください");
    }
  }

  /**
   * タイトルは最初の発話から自動で付くため、登録済みの値を含み得る。プロジェクト名・スペース名も同じ経路で
   * フォルダ名・保存名・INDEX・警告へ流れる。出力ごとに伏せると取りこぼすので、出どころで 1 度だけ伏せる。
   */
  function selectRows(request: ExportRequest, masker: SecretMasker): ConversationDataRow[] {
    const rows = deps.store.conversationDataRows().map((row) => ({
      ...row,
      meta: {
        ...row.meta,
        title: masker.mask(row.meta.title),
        ...(row.meta.projectName === undefined ? {} : { projectName: masker.mask(row.meta.projectName) }),
      },
    }));
    if (request.kind === "session") {
      const row = rows.find((candidate) => candidate.id === request.id);
      if (!row) throw httpError(404, "Session not found");
      return [row];
    }
    return rows;
  }

  function validate(request: ExportRequest): void {
    if (
      request.kind !== "all" &&
      request.options.includeProjects &&
      request.kind === "space" &&
      request.spaceId !== "default"
    ) {
      throw httpError(400, "追加スペースではプロジェクトを同梱できません");
    }
  }

  function buildPlan(request: ExportRequest, rows: ConversationDataRow[], masker: SecretMasker): ExportPlan {
    const scope =
      request.kind === "space" ? ({ kind: "space", spaceId: request.spaceId } as const) : ({ kind: "all" } as const);
    return planExport({
      rows,
      spaces: deps.listSpaces().map((space) => ({ ...space, name: masker.mask(space.name) })),
      scope,
      options: request.options,
      layout: request.kind === "session" ? "single" : "bulk",
    });
  }

  function folderOptions(folder: PlanFolder, signal?: AbortSignal) {
    return {
      noFollowParents: isAppDirPath(folder.sourcePath),
      timeoutMs: SANDBOX_REQUEST_TIMEOUT_MS,
      signal,
    };
  }

  /** 作業フォルダ / プロジェクトには除外設定を適用し (対象のベース名だけは外す)、添付には適用しない */
  function excludeNamesFor(folder: PlanFolder): string[] {
    if (folder.kind === "uploads") return [];
    const base = posix.basename(folder.sourcePath);
    return deps.archiveExcludeNames().filter((name) => name !== base);
  }

  function labelOf(plan: ExportPlan, folder: PlanFolder): string {
    const owner = plan.sessions.find((session) => folder.owners.includes(session.id));
    if (folder.kind === "project") return owner?.row.meta.projectName ?? posix.basename(folder.sourcePath);
    const title = owner?.row.meta.title || "(無題)";
    return folder.owners.length > 1 ? `${title} ほか ${folder.owners.length - 1} 件` : title;
  }

  function fileNameOf(request: ExportRequest, plan: ExportPlan): string {
    if (request.kind === "session") {
      const session = plan.sessions[0];
      if (!session) return "conversation.zip";
      const stem = composeSegment(stampOf(session.row.meta.createdAt), session.row.meta.title, session.id);
      return `${stem}.zip`;
    }
    return `u7agent-conversations-${formatJstDate(now().getTime())}.zip`;
  }

  /**
   * 事前の見積り。排他は取らず (全削除の実行中だけ 409)、重複を除いたフォルダだけを有界並列で問い合わせる。
   * 上限を超えるときは、どのフォルダが大きいかを内訳に付けて 413 にする。
   */
  async function check(request: ExportRequest, signal?: AbortSignal): Promise<ConversationExportCheck> {
    if (deps.lock.resetting) throw busyError("会話データを削除しています");
    validate(request);
    assertReady();
    const masker = deps.buildMasker();
    const rows = selectRows(request, masker);
    assertExportable(request, rows);
    const plan = buildPlan(request, rows, masker);
    await assertSandbox(plan, signal);
    return measure(request, plan, signal);
  }

  /** 単一会話は、実行中・圧縮中・片付け中だと最新の確定内容が揃わないので断る */
  function assertExportable(request: ExportRequest, rows: ConversationDataRow[]): void {
    if (request.kind === "session" && isUnavailable(rows[0] as ConversationDataRow)) {
      throw busyError("実行中・圧縮中・片付け中の会話はエクスポートできません");
    }
  }

  /** 計画したフォルダの大きさを問い合わせ、上限を超えるなら内訳つきの 413 にする。見積りと送出が同じ計画を使う */
  async function measure(
    request: ExportRequest,
    plan: ExportPlan,
    signal?: AbortSignal,
  ): Promise<ConversationExportCheck> {
    const warnings: string[] = [];
    const unavailable = plan.sessions.filter((session) => isUnavailable(session.row)).length;
    if (unavailable > 0 && request.kind !== "session") {
      warnings.push(`${unavailable} 件の会話は実行中・圧縮中・片付け待ちのため、直近に確定した内容で書き出します`);
    }
    const folders: ConversationExportFolder[] = [];
    const sizes = await mapLimit(plan.folders, CHECK_CONCURRENCY, async (folder) => {
      try {
        const result = await deps.workspace?.checkDownload(
          folder.sourcePath,
          excludeNamesFor(folder),
          folderOptions(folder, signal),
        );
        if (!result || result.kind !== "archive") return { bytes: 0, entries: 0, skippedKind: true, missing: false };
        return { bytes: result.bytes, entries: result.entries + 1, skippedKind: false, missing: false };
      } catch (error) {
        const status = statusOf(error);
        // 実在しないフォルダは空として扱う。大きすぎるフォルダは内訳つきの 413 にするため、ここでは握りつぶさない
        if (status === 404) return { bytes: 0, entries: 0, skippedKind: false, missing: true };
        if (status === 400) return { bytes: 0, entries: 0, skippedKind: true, missing: false };
        if (status === 413) {
          throw tooLarge(`${labelOf(plan, folder)} が大きすぎます: ${messageFor(error)}`, [
            {
              label: labelOf(plan, folder),
              kind: folder.kind,
              bytes: 0,
              entries: 0,
              conversations: folder.owners.length,
            },
          ]);
        }
        throw error;
      }
    });
    let bytes = 0;
    let entries = plan.sessions.length * 3 + plan.spaces.length + 8;
    plan.folders.forEach((folder, index) => {
      const size = sizes[index] as { bytes: number; entries: number; skippedKind: boolean; missing: boolean };
      // 実在しないフォルダは出力にも現れないので、見積りの内訳にも載せない
      if (size.missing) return;
      bytes += size.bytes;
      entries += size.entries;
      if (size.skippedKind) warnings.push(`${labelOf(plan, folder)} は書き出せないため、同梱しません`);
      folders.push({
        label: labelOf(plan, folder),
        kind: folder.kind,
        bytes: size.bytes,
        entries: size.entries,
        conversations: folder.owners.length,
      });
    });
    if (bytes > limits.bytes || entries > limits.entries) {
      throw tooLarge(
        `エクスポートが上限を超えています (最大 ${Math.floor(limits.bytes / (1024 * 1024))} MiB / ${limits.entries} 件)`,
        [...folders].sort((a, b) => b.bytes - a.bytes),
      );
    }
    return {
      conversations: plan.sessions.length,
      unavailable,
      folders,
      bytes,
      entries,
      limits: { bytes: limits.bytes, entries: limits.entries },
      fileName: fileNameOf(request, plan),
      warnings,
    };
  }

  /**
   * ストアを走査して見つかった履歴フォルダのうち、会話として読み出せなかったもの。一括だけが残存を知らせる。
   * 走査を先に行い、その後で会話の一覧を読む (走査の後に作られた会話を、読めない会話と取り違えない)。
   */
  async function unreadableHistoryIds(): Promise<string[]> {
    if (!deps.store.storeDir) return [];
    const ids = await listSessionIds(deps.store.storeDir);
    const known = new Set(deps.store.conversationDataRows().map((row) => row.id));
    return ids.filter((id) => !known.has(id));
  }

  /** 1 フォルダを一時ファイルへ受け、検証しながら外側の ZIP のエントリとして流す */
  async function* folderEntries(
    folder: PlanFolder,
    context: {
      warnings: string[];
      files: Map<PlanFolder, Set<string>>;
      label: string;
      signal: AbortSignal;
      tmpRoot: string;
    },
  ): AsyncGenerator<ZipEntry> {
    const files = new Set<string>();
    let download;
    try {
      download = await deps.workspace?.downloadEntry(
        folder.sourcePath,
        excludeNamesFor(folder),
        folderOptions(folder, context.signal),
      );
    } catch (error) {
      const status = statusOf(error);
      if (status === 404) return;
      if (status === 400) {
        context.warnings.push(`${context.label}: フォルダを書き出せませんでした (${messageFor(error)})`);
        return;
      }
      throw error;
    }
    if (!download) return;
    if (download.contentType !== "application/zip" || !download.body) {
      await download.body?.cancel().catch(() => {});
      context.warnings.push(`${context.label}: フォルダではないため同梱しませんでした`);
      return;
    }
    const dir = await mkdtemp(join(context.tmpRoot, "u7agent-export-"));
    try {
      await chmod(dir, 0o700);
      const inner = join(dir, "folder.zip");
      await pipeline(
        Readable.fromWeb(download.body as Parameters<typeof Readable.fromWeb>[0]),
        createWriteStream(inner, { mode: 0o600 }),
        { signal: context.signal },
      );
      const archive = await readZipArchive(inner, DEFAULT_ARCHIVE_LIMITS);
      context.files.set(folder, files);
      yield { name: `${folder.zipDir}/` };
      const seen = new Set<string>();
      for (const entry of archive.entries) {
        const name = entry.isDirectory ? entry.name.replace(/\/+$/, "") : entry.name;
        if (!isValidAssetPath(name) || seen.has(name)) {
          context.warnings.push(`${context.label}: 不正なパスのエントリを除きました`);
          continue;
        }
        seen.add(name);
        if (entry.unixMode !== undefined) {
          // 種別ビットが無い (0) 書き手もある。分かる値だけを検査する
          const kind = entry.unixMode & 0o170000;
          const allowed = entry.isDirectory ? kind === 0 || kind === 0o040000 : kind === 0 || kind === 0o100000;
          if (!allowed) {
            context.warnings.push(`${context.label}: シンボリックリンクなどを除きました`);
            continue;
          }
        }
        const target = `${folder.zipDir}/${name}`;
        if (entry.isDirectory) {
          yield { name: `${target}/`, ...(entry.mtime ? { mtime: entry.mtime } : {}) };
        } else {
          files.add(name);
          yield {
            name: target,
            ...(entry.mtime ? { mtime: entry.mtime } : {}),
            stream: () => openZipEntryStream({ archive: inner, entry, dataLimit: archive.dataLimit }),
          };
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  function indexMarkdown(plan: ExportPlan, request: ExportRequest, exportedAt: Date): string {
    const lines = [
      `# u7agent 会話エクスポート`,
      "",
      `- 書き出し: ${exportedAt.toISOString()}`,
      `- 会話: ${plan.sessions.length} 件`,
      "",
    ];
    for (const space of plan.spaces) {
      lines.push(`## ${space.id === "default" ? "既定スペース" : space.name}`, "");
      const inSpace = plan.sessions.filter((session) => session.spaceId === space.id);
      const groups = new Map<string, PlanSession[]>();
      for (const session of inSpace) {
        const key = session.row.meta.projectName ?? "";
        groups.set(key, [...(groups.get(key) ?? []), session]);
      }
      for (const [project, sessions] of groups) {
        if (project !== "") lines.push(`### プロジェクト: ${project}`, "");
        for (const session of sessions) {
          const title = session.row.meta.title || "(無題)";
          const folders = [session.workspace, session.uploads, session.project]
            .filter((folder): folder is PlanFolder => folder !== undefined)
            .map((folder) => `[${folder.kind}](${relativeHref("INDEX.md", folder.zipDir)}/)`);
          lines.push(
            `- [${title.replace(/[[\]]/g, "")}](${relativeHref("INDEX.md", session.conversationPath)})${folders.length ? ` — ${folders.join(" · ")}` : ""}`,
          );
        }
        lines.push("");
      }
    }
    void request;
    return `${lines.join("\n")}\n`;
  }

  async function* zipEntries(
    request: ExportRequest,
    plan: ExportPlan,
    context: {
      masker: SecretMasker;
      signal: AbortSignal;
      exportedAt: Date;
      tmpRoot: string;
      unavailableIds: Set<string>;
    },
  ): AsyncGenerator<ZipEntry> {
    const warnings: string[] = [];
    const sessionWarnings = new Map<string, string[]>();
    const files = new Map<PlanFolder, Set<string>>();
    const encoder = new TextEncoder();
    const json = (value: unknown) => encoder.encode(`${JSON.stringify(value, null, 2)}\n`);
    const at = context.exportedAt;
    if (request.kind !== "session")
      yield { name: "INDEX.md", data: encoder.encode(indexMarkdown(plan, request, at)), mtime: at };

    const warn = (id: string | undefined, message: string) => {
      if (id === undefined) warnings.push(message);
      else sessionWarnings.set(id, [...(sessionWarnings.get(id) ?? []), message]);
    };
    const stored = new Set<PlanFolder>();
    async function* storeFolder(folder: PlanFolder, ownerId: string | undefined): AsyncGenerator<ZipEntry> {
      if (stored.has(folder)) return;
      stored.add(folder);
      const local: string[] = [];
      yield* folderEntries(folder, {
        warnings: local,
        files,
        label: labelOf(plan, folder),
        signal: context.signal,
        tmpRoot: context.tmpRoot,
      });
      for (const message of local) warn(folder.sole ? ownerId : undefined, message);
    }
    for (const folder of plan.folders) {
      if (!folder.sole) yield* storeFolder(folder, undefined);
    }
    for (const session of plan.sessions) {
      for (const folder of [session.workspace, session.uploads]) {
        if (folder?.sole) yield* storeFolder(folder, session.id);
      }
      const snapshot = await deps.store.exportSnapshot(session.id);
      if (!snapshot) {
        warn(undefined, `会話 ${session.id} は削除されたため出力できませんでした`);
        continue;
      }
      if (context.unavailableIds.has(session.id)) {
        warn(session.id, "実行中・圧縮中・片付け待ちのため、直近に確定した内容で出力しました");
      }
      const uploadsAbs = workspaceAbs(deps.store.rootCwd, session.row.uploads);
      const uploadsFiles = session.uploads ? files.get(session.uploads) : undefined;
      const folderLinks = [session.workspace, session.project, session.uploads]
        .filter((folder): folder is PlanFolder => folder !== undefined && files.has(folder))
        .map((folder) => ({
          label:
            folder.kind === "uploads" ? "添付ファイル" : folder.kind === "project" ? "プロジェクト" : "作業フォルダ",
          href: `${relativeHref(session.conversationPath, folder.zipDir)}/`,
        }));
      const rendered = renderConversationExport({
        meta: snapshot.meta,
        entries: snapshot.entries,
        ...(snapshot.damagedReason === undefined ? {} : { damagedReason: snapshot.damagedReason }),
        ...(snapshot.historySuppressed ? { historySuppressed: true } : {}),
        unsent: snapshot.unsent,
        masker: context.masker,
        cwd: workspaceAbs(deps.store.rootCwd, session.row.workdir),
        folderLinks,
        attachments: {
          resolve(path) {
            // 本文の注記は絶対パス。同梱した実ファイルだけをリンクにする (OFF・不在はファイル名のみ)
            const rest = path.startsWith(`${uploadsAbs}/`)
              ? path.slice(uploadsAbs.length + 1)
              : path.startsWith(`${session.row.uploads}/`)
                ? path.slice(session.row.uploads.length + 1)
                : undefined;
            if (rest === undefined || !session.uploads || !uploadsFiles?.has(rest)) return undefined;
            return { href: relativeHref(session.conversationPath, `${session.uploads.zipDir}/${rest}`) };
          },
        },
        notes: sessionWarnings.get(session.id) ?? [],
      });
      const messages = [...(sessionWarnings.get(session.id) ?? []), ...rendered.warnings];
      if (request.kind !== "session") {
        for (const message of rendered.warnings) warn(undefined, `${session.id}: ${message}`);
        for (const message of sessionWarnings.get(session.id) ?? []) warnings.push(`${session.id}: ${message}`);
      }
      const meta = messages.length > 0 ? { ...rendered.meta, exportWarnings: messages } : rendered.meta;
      const mtime = new Date(snapshot.meta.lastUsedAt);
      yield { name: session.conversationPath, data: encoder.encode(rendered.markdown), mtime };
      yield { name: session.metaPath, data: json(meta), mtime };
    }
    if (request.kind !== "session") {
      const unreadable = await unreadableHistoryIds();
      if (unreadable.length > 0) {
        warnings.push(
          `読み出せない履歴フォルダが ${unreadable.length} 件あり、含めていません: ${unreadable.join(", ")}`,
        );
      }
      yield {
        name: "manifest.json",
        data: json({
          app: "u7agent",
          schema: MANIFEST_SCHEMA,
          kind: "conversations",
          exportedAt: at.toISOString(),
          scope: request.kind === "space" ? "space" : "all",
          ...(request.kind === "space" ? { spaceId: request.spaceId } : {}),
          options: request.options,
          counts: { conversations: plan.sessions.length, folders: plan.folders.length },
          warnings,
        }),
        mtime: at,
      };
    }
  }

  /**
   * 排他を取り、送出が終わる (完了・失敗・切断) まで保持する ZIP を返す。本文を返す前の失敗は呼び出し側へ例外で返す。
   */
  async function exportZip(
    request: ExportRequest,
    signal: AbortSignal,
  ): Promise<{ body: ReadableStream<Uint8Array>; fileName: string }> {
    validate(request);
    assertReady();
    const release = deps.lock.tryAcquire("export");
    if (!release) throw busyError("別の会話データ操作を実行中です");
    let tmpRoot = "";
    try {
      const masker = deps.buildMasker();
      const rows = selectRows(request, masker);
      assertExportable(request, rows);
      const plan = buildPlan(request, rows, masker);
      await assertSandbox(plan, signal);
      // 事前超過は本文を返す前に 413 にする (送出中の打ち切りは壊れた zip になるため)
      const checked = await measure(request, plan, signal);
      tmpRoot = deps.tmpRoot ?? tmpdir();
      const exportedAt = now();
      const unavailableIds = new Set(
        plan.sessions.filter((session) => isUnavailable(session.row)).map((session) => session.id),
      );
      const entries = zipEntries(request, plan, { masker, signal, exportedAt, tmpRoot, unavailableIds });
      const zip = createZipStream(entries, { maxBytes: limits.bytes, maxEntries: limits.entries });
      return { body: releaseWhenSettled(zip, release, signal), fileName: checked.fileName };
    } catch (error) {
      release();
      throw error;
    }
  }

  return { check, exportZip };
}

export type ConversationExport = ReturnType<typeof createConversationExport>;

/** 本文の送出が終わる・失敗する・読み手が切断するまで排他を保持し、いずれでも 1 回だけ解放する */
function releaseWhenSettled(
  source: ReadableStream<Uint8Array>,
  release: () => void,
  signal: AbortSignal,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  const onAbort = () => void reader.cancel(signal.reason).finally(finish);
  const finish = () => {
    signal.removeEventListener("abort", onAbort);
    release();
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) {
          controller.close();
          finish();
          return;
        }
        controller.enqueue(result.value);
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        finish();
      }
    },
  });
}

export { DEFAULT_EXPORT_OPTIONS };

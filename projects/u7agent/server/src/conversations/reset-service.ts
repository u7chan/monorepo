/**
 * 会話データの全削除。会話 (履歴) → 作業フォルダ・添付 (サンドボックス) → アプリデータ (SQLite) の順に進め、
 * 途中で失敗しても再実行で残りだけを回収できるようにする。消す範囲と消さない範囲は docs/conversations-data.md を正とする
 * (プロジェクトの実ディレクトリ・共有コンテンツ・設定・API キーには触れない)。
 */
import { SESSION_DIR_REL, SPACES_DIR_REL, UPLOADS_DIR_REL, spaceDirRel } from "../app-paths";
import type { ConversationCwdSelector } from "../app-db";
import { busyError, httpError, messageFor } from "../http";
import { SandboxRequestError } from "../sandbox/client";
import type { SandboxCapabilityClient, SandboxWorkspaceClient } from "../sandbox/client";
import type { ConversationResetCheck, ConversationResetResult, Space } from "../schema";
import type { ConversationDataRow } from "../sessions";
import { listStoreRemnants, removeStoreRemnant } from "../session-store";
import { isSpaceId } from "../spaces";
import type { ConversationDataLock } from "./data-lock";
import { assertNoFollowParentsSandbox, deleteAppDirectory } from "./sandbox-guard";

export interface ResetRequest {
  scope: "all" | "space";
  spaceId?: string | undefined;
  deleteSpaces?: boolean | undefined;
}

/** 検証済みの要求。`spaceId` は scope=space のときだけ持つ */
interface ResetPlan {
  scope: "all" | "space";
  spaceId: string | undefined;
  deleteSpaces: boolean;
}

export interface ConversationResetDeps {
  store: {
    readonly storeDir: string | null;
    readonly storeError: string | undefined;
    conversationDataRows(): ConversationDataRow[];
    deleteSession(id: string, options?: { expectSpaceId?: string }): Promise<boolean>;
    beginReset(): () => void;
    settleOperations(): Promise<void>;
  };
  spaces: { beginReset(): () => void; require(value: unknown): string };
  db: {
    listSpaces(): Space[];
    listProjects(): { cwd: string }[];
    countConversationCwdRows(selector: ConversationCwdSelector): { variables: number };
    deleteConversationData(input: {
      selector: ConversationCwdSelector;
      deleteProjects: boolean;
      deleteAllMetrics: boolean;
      spaceIds: readonly string[];
    }): { projects: number; variables: number; spaces: number };
    sharedContents: { listSharedContents(): { sessionId: string }[] };
  };
  /** 進行中の公開ジョブが属する会話。結果不明で止まった行は含まない */
  sharedContents: { activeSessionIds(): ReadonlySet<string> };
  workspace: Pick<SandboxWorkspaceClient, "deleteDirectory" | "listFiles"> | null;
  capabilities: SandboxCapabilityClient | null;
  serve: {
    runtimeStatus(options?: { fresh?: boolean }): Promise<{ reachable: boolean; owner?: { spaceId?: string } | null }>;
    startingSessionIds(): readonly string[];
    discardDebug(sessionId: string): Promise<void>;
    debugServers(): Promise<{ servers: unknown[] }>;
  };
  lock: ConversationDataLock;
}

const FAILED_REASON = "削除できませんでした。しばらくしてから、もう一度お試しください";

function isRunning(row: ConversationDataRow): boolean {
  return row.status === "running" || row.status === "queued" || row.status === "compacting";
}

function missing(error: unknown): boolean {
  return error instanceof SandboxRequestError && error.status === 404;
}

export function createConversationReset(deps: ConversationResetDeps) {
  /** 要求の検証。ロックより前に行い、不正な要求が排他を握らないようにする (400 / 404) */
  function normalize(request: ResetRequest): ResetPlan {
    const deleteSpaces = request.deleteSpaces === true;
    if (request.scope === "all") {
      if (request.spaceId !== undefined) throw httpError(400, "scope=all では spaceId を指定できません");
      return { scope: "all", spaceId: undefined, deleteSpaces };
    }
    if (request.scope !== "space") throw httpError(400, "scope は all または space で指定してください");
    if (request.spaceId === undefined) throw httpError(400, "scope=space では spaceId が必要です");
    const spaceId = deps.spaces.require(request.spaceId);
    if (spaceId === "default" && deleteSpaces) throw httpError(400, "既定スペースは削除できません");
    return { scope: "space", spaceId, deleteSpaces };
  }

  /** 対象に含まれる追加スペースの ID (既定は含めない) */
  function extraSpaceIds(plan: ResetPlan): string[] {
    if (plan.scope === "space") return plan.spaceId === "default" || plan.spaceId === undefined ? [] : [plan.spaceId];
    return deps.db.listSpaces().map((space) => space.id);
  }

  function includesDefault(plan: ResetPlan): boolean {
    return plan.scope === "all" || plan.spaceId === "default";
  }

  function inScope(plan: ResetPlan, row: ConversationDataRow): boolean {
    return plan.scope === "all" || (row.meta.spaceId ?? "default") === plan.spaceId;
  }

  /** プロジェクトは既定スペースにだけ属する。範囲に既定が入るときだけ登録を外す */
  function deletesProjects(plan: ResetPlan): boolean {
    return includesDefault(plan);
  }

  /** 公開中 / 起動中の会話が範囲に入るか。行を持たない会話は範囲を判定できないので、入るものとして扱う */
  function touchesScope(
    plan: ResetPlan,
    sessionIds: Iterable<string>,
    rows: ReadonlyMap<string, ConversationDataRow>,
  ): boolean {
    for (const id of sessionIds) {
      const row = rows.get(id);
      if (plan.scope === "all" || row === undefined || inScope(plan, row)) return true;
    }
    return false;
  }

  /** サンドボックスに実在する追加スペースの ID。DB に無い孤児スペースも拾う。一覧できなければ例外 (404 は無し) */
  async function spaceIdsOnDisk(workspace: NonNullable<ConversationResetDeps["workspace"]>): Promise<string[]> {
    try {
      const listing = await workspace.listFiles(SPACES_DIR_REL);
      return listing.entries
        .filter((entry) => entry.type === "dir" && entry.symlink !== true && isSpaceId(entry.name))
        .map((entry) => entry.name)
        .filter((name) => name !== "default");
    } catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  }

  /** 範囲の追加スペース。DB の分に、scope=all では実在するディレクトリを足す (`listed` が false なら DB の分だけ) */
  async function targetSpaceIds(
    workspace: NonNullable<ConversationResetDeps["workspace"]>,
    plan: ResetPlan,
  ): Promise<{ ids: string[]; onDisk: string[]; listed: boolean }> {
    const known = extraSpaceIds(plan);
    if (plan.scope !== "all") return { ids: known, onDisk: [], listed: true };
    try {
      const onDisk = await spaceIdsOnDisk(workspace);
      return { ids: [...new Set([...known, ...onDisk])], onDisk, listed: true };
    } catch (error) {
      console.warn(`[u7agent] conversation reset could not list the spaces folder: ${messageFor(error)}`);
      return { ids: known, onDisk: [], listed: false };
    }
  }

  /**
   * サンドボックスで消す `.u7agent` 配下のディレクトリ。これ以外 (serve のログなど) には触れない。
   * スペースの行を残す削除では、行の無い孤児スペースの sessions / uploads も範囲に入れる。
   */
  async function sandboxDirs(
    workspace: NonNullable<ConversationResetDeps["workspace"]>,
    plan: ResetPlan,
  ): Promise<{ dirs: string[]; listed: boolean }> {
    const dirs: string[] = [];
    if (includesDefault(plan)) dirs.push(SESSION_DIR_REL, UPLOADS_DIR_REL);
    if (plan.scope === "all" && plan.deleteSpaces) return { dirs: [...dirs, SPACES_DIR_REL], listed: true };
    const { ids, listed } = await targetSpaceIds(workspace, plan);
    for (const id of ids) {
      const root = spaceDirRel(id);
      if (plan.deleteSpaces) dirs.push(root);
      else dirs.push(`${root}/sessions`, `${root}/uploads`);
    }
    return { dirs, listed };
  }

  function cwdSelector(plan: ResetPlan): ConversationCwdSelector {
    if (plan.scope === "all") return { kind: "all" };
    return plan.spaceId === "default" || plan.spaceId === undefined
      ? { kind: "outsideSpaces" }
      : { kind: "withinSpace", spaceId: plan.spaceId };
  }

  function assertStoreReady(): string {
    if (deps.store.storeError) throw httpError(503, `会話ストアを利用できません: ${deps.store.storeError}`);
    if (!deps.store.storeDir) throw httpError(503, "会話の全削除には会話ストアが必要です");
    return deps.store.storeDir;
  }

  async function assertSandboxReady(): Promise<NonNullable<ConversationResetDeps["workspace"]>> {
    if (!deps.workspace) throw httpError(503, "サンドボックスが設定されていないため、作業フォルダを削除できません");
    await assertNoFollowParentsSandbox(deps.capabilities);
    return deps.workspace;
  }

  /** 公開中のサービスがあれば止めない。範囲外のスペースが起動したものは巻き込まない */
  async function assertNoPublicService(plan: ResetPlan, rows: ReadonlyMap<string, ConversationDataRow>): Promise<void> {
    // `runtimeStatus` は起動の完了を待たないため、受け付け済みで未完了の起動は到達不可に見える
    if (touchesScope(plan, deps.serve.startingSessionIds(), rows)) {
      throw Object.assign(httpError(409, "公開サービスを起動しています。完了してから削除してください"), {
        code: "serve_running",
      });
    }
    let runtime: Awaited<ReturnType<ConversationResetDeps["serve"]["runtimeStatus"]>>;
    try {
      runtime = await deps.serve.runtimeStatus({ fresh: true });
    } catch (error) {
      throw httpError(503, `公開中のサービスの状態を確認できません: ${messageFor(error)}`);
    }
    if (!runtime.reachable) return;
    const owner = runtime.owner?.spaceId;
    const ownedOutside = plan.scope === "space" && owner !== undefined && owner !== plan.spaceId;
    if (!ownedOutside) {
      throw Object.assign(
        httpError(409, "公開中のサービスがあります。設定 → ランタイムから停止してから削除してください"),
        { code: "serve_running" },
      );
    }
  }

  function assertNoPublishing(plan: ResetPlan, rows: ReadonlyMap<string, ConversationDataRow>): void {
    if (touchesScope(plan, deps.sharedContents.activeSessionIds(), rows)) {
      throw Object.assign(httpError(409, "共有コンテンツの公開処理が進行中です。完了してから削除してください"), {
        code: "publish_running",
      });
    }
  }

  async function sandboxOrphans(
    workspace: NonNullable<ConversationResetDeps["workspace"]>,
    plan: ResetPlan,
    rows: readonly ConversationDataRow[],
  ): Promise<boolean> {
    const referenced = new Set(rows.flatMap((row) => [row.workdir, row.uploads]));
    const { ids, onDisk } = await targetSpaceIds(workspace, plan);
    // 行の無いスペースのディレクトリは、スペースごと消す削除では残骸になる
    if (plan.deleteSpaces && onDisk.some((id) => !extraSpaceIds(plan).includes(id))) return true;
    const dirs: string[] = [];
    if (includesDefault(plan)) dirs.push(SESSION_DIR_REL, UPLOADS_DIR_REL);
    for (const id of ids) dirs.push(`${spaceDirRel(id)}/sessions`, `${spaceDirRel(id)}/uploads`);
    for (const dir of dirs) {
      try {
        const listing = await workspace.listFiles(dir);
        if (listing.entries.some((entry) => !referenced.has(`${dir}/${entry.name}`))) return true;
      } catch (error) {
        if (missing(error)) continue;
        // 一覧できないときは「残骸あり」と断定しない (確認の失敗で画面を止めない)
        console.warn(`[u7agent] conversation reset check could not list a folder: ${messageFor(error)}`);
      }
    }
    return false;
  }

  /** 事前の見積り。排他は取らない (全削除の実行中だけ、結果が変わるため 409 にする) */
  async function check(request: ResetRequest): Promise<ConversationResetCheck> {
    const plan = normalize(request);
    if (deps.lock.resetting) throw busyError("会話データを削除しています");
    const storeDir = assertStoreReady();
    const rows = deps.store.conversationDataRows();
    const scoped = rows.filter((row) => inScope(plan, row));
    const ids = new Set(scoped.map((row) => row.id));
    const { variables } = deps.db.countConversationCwdRows(cwdSelector(plan));
    const projects = deletesProjects(plan) ? deps.db.listProjects().length : 0;
    const sharedContents = deps.db.sharedContents.listSharedContents().filter((item) => ids.has(item.sessionId)).length;
    let debugServers = 0;
    try {
      debugServers = (await deps.serve.debugServers()).servers.length;
    } catch {
      // 一覧できないとき (サンドボックス未設定など) は 0 として扱い、確認そのものは続ける
    }
    let orphans = false;
    if (plan.scope === "all") {
      const remnants = await listStoreRemnants(storeDir);
      orphans = remnants.some((name) => !ids.has(name));
    }
    if (!orphans && deps.workspace) orphans = await sandboxOrphans(deps.workspace, plan, rows);
    const spaces = extraSpaceIds(plan).length;
    const sessions = scoped.length;
    return {
      sessions,
      running: scoped.filter(isRunning).length,
      projects,
      variables,
      spaces,
      sharedContents,
      debugServers,
      orphans,
      deletable: sessions > 0 || projects > 0 || variables > 0 || orphans || (plan.deleteSpaces && spaces > 0),
    };
  }

  /** 範囲の会話を消す。所属を再確認し、引っ越し済みの会話は消さない。消した件数と失敗を返す */
  async function deleteSessions(plan: ResetPlan, failed: ConversationResetResult["failed"]): Promise<number> {
    let deleted = 0;
    for (const row of deps.store.conversationDataRows()) {
      if (!inScope(plan, row)) continue;
      try {
        if (!(await deps.store.deleteSession(row.id, { expectSpaceId: row.meta.spaceId ?? "default" }))) continue;
        deleted += 1;
        // デバッグ用 serve の回収は削除の成否を変えない (失敗は warn だけ)
        await deps.serve.discardDebug(row.id);
      } catch (error) {
        console.warn(`[u7agent] conversation reset could not delete a session: ${messageFor(error)}`);
        if (!failed.some((item) => item.target === "会話")) failed.push({ target: "会話", reason: FAILED_REASON });
      }
    }
    return deleted;
  }

  async function removeDirectories(
    workspace: NonNullable<ConversationResetDeps["workspace"]>,
    plan: ResetPlan,
    failed: ConversationResetResult["failed"],
  ): Promise<boolean> {
    const { dirs, listed } = await sandboxDirs(workspace, plan);
    let ok = listed;
    for (const dir of dirs) {
      try {
        await deleteAppDirectory(workspace, dir);
      } catch (error) {
        console.warn(`[u7agent] conversation reset could not delete a folder: ${messageFor(error)}`);
        ok = false;
      }
    }
    if (!ok) failed.push({ target: "作業フォルダ・添付", reason: FAILED_REASON });
    return ok;
  }

  /**
   * 全削除。検証 (400 / 404) → 排他 (409) → 前提 (409 / 503) までは例外で返し、消し始めた後の失敗は
   * `complete: false` の 200 で、消せたものと残ったものを返す (再実行で残りだけを回収できる)。
   */
  async function reset(request: ResetRequest): Promise<ConversationResetResult> {
    const plan = normalize(request);
    const releaseLock = deps.lock.tryAcquire("reset");
    if (!releaseLock) throw busyError("別の会話データ操作を実行中です");
    const releases: (() => void)[] = [releaseLock];
    try {
      releases.push(deps.store.beginReset());
      releases.push(deps.spaces.beginReset());
      // 受け付け済みの作成・分岐・履歴クリア・移動・アップロードは、完了してから消し始める
      await deps.store.settleOperations();
      const rows = new Map(deps.store.conversationDataRows().map((row) => [row.id, row]));
      assertNoPublishing(plan, rows);
      const storeDir = assertStoreReady();
      const workspace = await assertSandboxReady();
      await assertNoPublicService(plan, rows);

      const failed: ConversationResetResult["failed"] = [];
      const deleted = { sessions: 0, projects: 0, variables: 0, spaces: 0 };
      deleted.sessions += await deleteSessions(plan, failed);
      // 再走査。最初の走査の後に完了した作成・引っ越しを取りこぼさない
      await deps.store.settleOperations();
      deleted.sessions += await deleteSessions(plan, failed);

      // 会話を消せなかったときは、その作業フォルダ・DB の行も残す (会話が参照を失ったまま実体だけが消えるのを避ける)
      if (failed.length > 0) return { complete: false, deleted, failed };

      if (plan.scope === "all") {
        for (const name of await listStoreRemnants(storeDir)) {
          try {
            await removeStoreRemnant(storeDir, name);
          } catch (error) {
            console.warn(`[u7agent] conversation reset could not delete a store remnant: ${messageFor(error)}`);
            if (!failed.some((item) => item.target === "履歴の残骸"))
              failed.push({ target: "履歴の残骸", reason: FAILED_REASON });
          }
        }
      }
      const directoriesRemoved = await removeDirectories(workspace, plan, failed);
      try {
        const removed = deps.db.deleteConversationData({
          selector: cwdSelector(plan),
          deleteProjects: deletesProjects(plan),
          deleteAllMetrics: plan.scope === "all",
          // スペースの行は、サンドボックスの削除が済んだときだけ消す (行を消すと再試行の足がかりを失う)
          spaceIds: plan.deleteSpaces && directoriesRemoved ? extraSpaceIds(plan) : [],
        });
        deleted.projects = removed.projects;
        deleted.variables = removed.variables;
        deleted.spaces = removed.spaces;
      } catch (error) {
        console.warn(`[u7agent] conversation reset could not update app data: ${messageFor(error)}`);
        failed.push({ target: "アプリデータ", reason: FAILED_REASON });
      }
      if (plan.deleteSpaces && !directoriesRemoved && extraSpaceIds(plan).length > 0) {
        failed.push({ target: "スペース", reason: FAILED_REASON });
      }
      return { complete: failed.length === 0, deleted, failed };
    } finally {
      for (const release of releases.reverse()) release();
    }
  }

  return { check, reset };
}

export type ConversationReset = ReturnType<typeof createConversationReset>;

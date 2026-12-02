/**
 * `.u7agent` 配下をサンドボックスへ消させる共通の口。全削除 (reset-service) とスペースの削除 (space-delete) が
 * 同じ前提と同じ削除を通る。ここを通らない削除は、親の symlink 越しにプロジェクトの実ディレクトリへ波及し得る。
 */
import { APP_DIR_REL } from "../app-paths";
import { httpError, messageFor } from "../http";
import { SandboxRequestError } from "../sandbox/client";
import type { SandboxCapabilityClient, SandboxWorkspaceClient } from "../sandbox/client";
import { SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY } from "../sandbox/protocol";

/** 親の symlink を辿らない実装のサンドボックスだけを相手にする (確認できないときも 503 で止める) */
export async function assertNoFollowParentsSandbox(capabilities: SandboxCapabilityClient | null): Promise<void> {
  if (!capabilities) throw httpError(503, "サンドボックスの機能を確認できないため、作業フォルダを削除できません");
  let supported: readonly string[];
  try {
    supported = await capabilities.getCapabilities();
  } catch (error) {
    throw httpError(503, `サンドボックスの機能を確認できません: ${messageFor(error)}`);
  }
  if (!supported.includes(SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY)) {
    throw httpError(503, "サンドボックスが古く、安全にフォルダを削除できません。サンドボックスを更新してください");
  }
}

/** 対象が無い 404 は成功 (再実行を冪等にする)。`.u7agent` の外は消さない (組み立ての誤りで実プロジェクトを消さない) */
export async function deleteAppDirectory(
  workspace: Pick<SandboxWorkspaceClient, "deleteDirectory">,
  dir: string,
): Promise<void> {
  if (!dir.startsWith(`${APP_DIR_REL}/`)) throw new Error("Refusing to delete outside the app dir");
  try {
    await workspace.deleteDirectory(dir, { noFollowParents: true });
  } catch (error) {
    if (error instanceof SandboxRequestError && error.status === 404) return;
    throw error;
  }
}

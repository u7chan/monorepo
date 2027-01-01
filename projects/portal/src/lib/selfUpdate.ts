// portal 自身の更新ステータスとセルフデプロイの経過判定。
// コンテナ再作成中は API が一時的に 502 / 通信断になるため、復帰後の
// コンテナ ID と稼働中タグの変化で反映完了を判断する。

import type { SelfStatusResponse, SelfUpdateInfo } from "../types/container";
import { DEPLOY_STALL_MS, type DeployPhase } from "./deployTracking";

export interface SelfDeployState {
  tag: string;
  workflowUrl: string | null;
  /** デプロイ開始時点のコンテナ ID。作り直されると変わる */
  previousContainerId: string;
  startedAt: number;
  finishedAt?: number;
}

export type SelfDeployPhase = DeployPhase;

function parseSelfUpdateInfo(value: unknown): SelfUpdateInfo | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const record = value as Record<string, unknown>;
  if (typeof record.latestTag !== "string" || typeof record.isNewer !== "boolean") {
    return null;
  }
  if (record.createdAt !== undefined && typeof record.createdAt !== "string") {
    return null;
  }

  return {
    latestTag: record.latestTag,
    ...(record.createdAt !== undefined ? { createdAt: record.createdAt } : {}),
    isNewer: record.isNewer,
  };
}

export function parseSelfStatus(body: unknown): SelfStatusResponse | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }

  const record = body as Record<string, unknown>;
  if (typeof record.canDeploy !== "boolean") {
    return null;
  }
  if (record.containerId !== null && typeof record.containerId !== "string") {
    return null;
  }
  if (record.currentTag !== null && typeof record.currentTag !== "string") {
    return null;
  }
  if (record.update !== null && parseSelfUpdateInfo(record.update) === null) {
    return null;
  }

  return {
    canDeploy: record.canDeploy,
    containerId: record.containerId,
    currentTag: record.currentTag,
    update: record.update === null ? null : parseSelfUpdateInfo(record.update),
    timestamp: typeof record.timestamp === "string" ? record.timestamp : "",
  };
}

export function isSelfDeployApplied(deploy: SelfDeployState, status: SelfStatusResponse): boolean {
  return (
    status.containerId !== null &&
    status.containerId !== deploy.previousContainerId &&
    status.currentTag === deploy.tag
  );
}

export function getSelfDeployPhase(deploy: SelfDeployState, now: number): SelfDeployPhase {
  if (deploy.finishedAt !== undefined) {
    return "done";
  }

  return now - deploy.startedAt >= DEPLOY_STALL_MS ? "stalled" : "running";
}

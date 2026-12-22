// 起動したデプロイが、実際にコンテナへ反映されたかの判定。
// portal は Actions の結果を受け取らないため、一覧に出るコンテナの入れ替わりで判断する。

import type { Container } from "../types/container";
import { parseImageReference } from "./image";

export interface TrackedDeploy {
  tag: string;
  workflowUrl: string | null;
  /** 起動した時点のコンテナ ID。作り直されると変わる */
  containerId: string;
  startedAt: number;
  finishedAt?: number;
}

export type DeployPhase = "running" | "stalled" | "done";

/** これを過ぎても入れ替わらなければ、失敗と断定せずに Actions の確認を促す */
export const DEPLOY_STALL_MS = 5 * 60 * 1000;

/**
 * 選んだタグの新しいコンテナが動き出したか。
 * ID が変わっただけでは、起動に失敗したコンテナや別のデプロイの結果も含んでしまう。
 */
export function isDeployApplied(deploy: TrackedDeploy, container: Container): boolean {
  return (
    container.id !== deploy.containerId &&
    container.state === "running" &&
    parseImageReference(container.image).tag === deploy.tag
  );
}

export function getDeployPhase(deploy: TrackedDeploy, now: number): DeployPhase {
  if (deploy.finishedAt !== undefined) {
    return "done";
  }

  return now - deploy.startedAt >= DEPLOY_STALL_MS ? "stalled" : "running";
}

/** 作り直しても変わらない識別子。ID はデプロイのたびに変わる */
export function containerKey(container: Container): string {
  return container.name || container.id;
}

// portal 自身の更新ステータスとセルフデプロイの経過判定。
// コンテナ再作成中は API が一時的に 502 / 通信断になるため、復帰後の
// コンテナ ID と稼働中タグの変化で反映完了を判断する。

import type { SelfStatusResponse, SelfUpdateInfo } from "../types/container";
import { DEPLOY_STALL_MS, type DeployPhase } from "./deployTracking";

export const SELF_FETCH_TIMEOUT_MS = 10_000;

export interface SelfDeployState {
  tag: string;
  workflowUrl: string | null;
  /** デプロイ開始時点のコンテナ ID。作り直されると変わる */
  previousContainerId: string;
  startedAt: number;
  finishedAt?: number;
}

export type SelfDeployPhase = DeployPhase;

export interface TimerScheduler {
  setTimeout: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
}

const DEFAULT_TIMERS: TimerScheduler = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timer) => clearTimeout(timer),
};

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

export interface SelfStatusPollerOptions {
  fetchStatus: (signal: AbortSignal) => Promise<SelfStatusResponse | null>;
  intervalMs: number;
  timeoutMs?: number;
  onStatus: (status: SelfStatusResponse) => void;
  onError?: (error: unknown) => void;
  timers?: TimerScheduler;
}

function runWithAbort<T>(
  signal: AbortSignal,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Request aborted"));
    if (signal.aborted) {
      onAbort();
      return;
    }

    signal.addEventListener("abort", onAbort, { once: true });

    let pending: Promise<T>;
    try {
      pending = task(signal);
    } catch (error) {
      signal.removeEventListener("abort", onAbort);
      reject(error);
      return;
    }

    pending.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * 1 回の取得が終わってから次の取得を予約する逐次ポーリング。
 *
 * Why not: setInterval は応答時間がポーリング間隔を超えると後続リクエストと重なり、
 * 最新以外の応答を破棄する制御だとすべての応答が捨てられ続ける。タイムアウト付きで
 * 完了を待ってから次を予約することで、遅延応答でも無応答でも復帰を検知できる。
 */
export function startSelfStatusPolling({
  fetchStatus,
  intervalMs,
  timeoutMs = SELF_FETCH_TIMEOUT_MS,
  onStatus,
  onError,
  timers = DEFAULT_TIMERS,
}: SelfStatusPollerOptions): () => void {
  let stopped = false;
  let nextTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const scheduleNext = () => {
    if (stopped || intervalMs <= 0) {
      return;
    }
    nextTimer = timers.setTimeout(() => {
      nextTimer = null;
      void run();
    }, intervalMs);
  };

  const run = async () => {
    if (stopped) {
      return;
    }

    const controller = new AbortController();
    activeController = controller;
    const timeoutId =
      timeoutMs > 0
        ? timers.setTimeout(() => {
            controller.abort(new Error("Self status request timed out"));
          }, timeoutMs)
        : null;

    try {
      const status = await runWithAbort(controller.signal, fetchStatus);
      if (!stopped && status) {
        onStatus(status);
      }
    } catch (error) {
      if (!stopped) {
        onError?.(error);
      }
    } finally {
      if (timeoutId !== null) {
        timers.clearTimeout(timeoutId);
      }
      if (activeController === controller) {
        activeController = null;
      }
      scheduleNext();
    }
  };

  void run();

  return () => {
    stopped = true;
    if (nextTimer !== null) {
      timers.clearTimeout(nextTimer);
      nextTimer = null;
    }
    if (activeController) {
      activeController.abort(new Error("Self status polling stopped"));
      activeController = null;
    }
  };
}

/**
 * 通信の成否や応答時間と独立して、DEPLOY_STALL_MS 経過時の再評価を予約する。
 */
export function scheduleSelfDeployStall(
  deploy: SelfDeployState,
  onStall: (now: number) => void,
  now: () => number = Date.now,
  timers: TimerScheduler = DEFAULT_TIMERS,
): () => void {
  if (deploy.finishedAt !== undefined) {
    return () => {};
  }

  const remaining = Math.max(0, deploy.startedAt + DEPLOY_STALL_MS - now());
  const timer = timers.setTimeout(() => {
    onStall(now());
  }, remaining);

  return () => timers.clearTimeout(timer);
}

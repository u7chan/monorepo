// portal 自身の新着確認とワンタップ更新のライフサイクル管理。
// Settings シートを閉じても経過と完了時の自動リロードを失わないよう、App 側で保持する。

import { useCallback, useEffect, useRef, useState } from "react";
import { readJsonBody, requestJson } from "../lib/apiClient";
import {
  getSelfDeployPhase,
  isSelfDeployApplied,
  parseSelfStatus,
  type SelfDeployPhase,
  type SelfDeployState,
} from "../lib/selfUpdate";
import type { DeployResponse, SelfStatusResponse } from "../types/container";

const DEFAULT_REFRESH_INTERVAL_MS = 30_000;
const SELF_DEPLOY_POLL_MS = 5_000;
// 完了表示を一瞬見せてから新ビルドのフロントエンドへ切り替える。
const RELOAD_DELAY_MS = 1_500;

export interface SelfUpdateController {
  status: SelfStatusResponse | null;
  deploy: SelfDeployState | null;
  phase: SelfDeployPhase | null;
  pending: boolean;
  error: string | null;
  /** ヘッダーの通知ドットを出すべきか（新着確定かつ未実行のときだけ） */
  hasNewUpdate: boolean;
  isUpdating: boolean;
  startUpdate: () => Promise<void>;
  dismissDeploy: () => void;
  reloadNow: () => void;
}

export function useSelfUpdate(refreshInterval = DEFAULT_REFRESH_INTERVAL_MS): SelfUpdateController {
  const [status, setStatus] = useState<SelfStatusResponse | null>(null);
  const [deploy, setDeploy] = useState<SelfDeployState | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const requestId = useRef(0);
  const deployRef = useRef<SelfDeployState | null>(null);
  deployRef.current = deploy;

  const waiting = deploy !== null && deploy.finishedAt === undefined;
  const pollInterval =
    waiting && refreshInterval > 0
      ? Math.min(SELF_DEPLOY_POLL_MS, refreshInterval)
      : refreshInterval;

  const refresh = useCallback(async () => {
    const id = requestId.current + 1;
    requestId.current = id;

    try {
      const body = await requestJson(
        "/api/self",
        (statusCode) => `HTTP error! status: ${statusCode}`,
        { parseOk: readJsonBody },
      );

      if (id !== requestId.current) {
        return;
      }

      const parsed = parseSelfStatus(body);
      if (!parsed) {
        return;
      }

      setStatus(parsed);
      const currentDeploy = deployRef.current;
      if (
        currentDeploy &&
        currentDeploy.finishedAt === undefined &&
        isSelfDeployApplied(currentDeploy, parsed)
      ) {
        const finishedAt = Date.now();
        setDeploy({ ...currentDeploy, finishedAt });
        setNow(finishedAt);
      }
    } catch (fetchError) {
      // セルフデプロイによる再作成中は 502 や通信断が想定内。エラー表示せず次回ポーリングで復帰を待つ。
      if (id === requestId.current && !deployRef.current) {
        console.warn("Failed to fetch self status:", fetchError);
      }
    } finally {
      if (id === requestId.current && deployRef.current) {
        setNow(Date.now());
      }
    }
  }, []);

  useEffect(() => {
    void refresh();

    if (pollInterval > 0) {
      const timer = window.setInterval(() => void refresh(), pollInterval);
      return () => window.clearInterval(timer);
    }
  }, [refresh, pollInterval]);

  const reloadNow = useCallback(() => {
    window.location.reload();
  }, []);

  const finished = deploy?.finishedAt !== undefined;
  useEffect(() => {
    if (!finished) {
      return;
    }

    const timer = window.setTimeout(reloadNow, RELOAD_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [finished, reloadNow]);

  const startUpdate = useCallback(async () => {
    const targetTag = status?.update?.latestTag;
    const containerId = status?.containerId;
    if (!status?.canDeploy || !containerId || !targetTag || pending || deployRef.current) {
      return;
    }

    setPending(true);
    setError(null);

    try {
      const body = await requestJson(
        "/api/self/deployments",
        (statusCode) => `Update request failed (${statusCode})`,
        {
          init: {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tag: targetTag }),
          },
          parseOk: readJsonBody,
        },
      );

      const data = body as Partial<DeployResponse> | null;
      const startedAt = Date.now();
      setNow(startedAt);
      setDeploy({
        tag: targetTag,
        workflowUrl: typeof data?.workflowUrl === "string" ? data.workflowUrl : null,
        previousContainerId: containerId,
        startedAt,
      });
    } catch (deployError) {
      setError(deployError instanceof Error ? deployError.message : "Update request failed");
    } finally {
      setPending(false);
    }
  }, [pending, status]);

  const dismissDeploy = useCallback(() => {
    setDeploy(null);
    setError(null);
  }, []);

  const phase = deploy ? getSelfDeployPhase(deploy, now) : null;
  const hasNewUpdate = Boolean(status?.canDeploy && status.update?.isNewer && !deploy);
  const isUpdating = pending || phase === "running";

  return {
    status,
    deploy,
    phase,
    pending,
    error,
    hasNewUpdate,
    isUpdating,
    startUpdate,
    dismissDeploy,
    reloadNow,
  };
}

import { containerGroup } from "../lib/containerState";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  containerKey,
  getDeployPhase,
  isDeployApplied,
  type TrackedDeploy,
} from "../lib/deployTracking";
import type { Container } from "../types/container";

/** 完了の表示を残す時間。欄が先に閉じ (DeployPanel)、そのあとボタンが元に戻る */
const DONE_VISIBLE_MS = 6000;

type PositionedDeploy = TrackedDeploy & { initialGroup: ReturnType<typeof containerGroup> };

export interface DeployTracking {
  deploys: ReadonlyMap<string, PositionedDeploy>;
  /** 入れ替わりを待っているデプロイがあるか */
  waiting: boolean;
  start: (container: Container, tag: string, workflowUrl: string | null) => void;
  dismiss: (container: Container) => void;
}

/**
 * デプロイの経過をカードの外で持つ。作り直しの途中はコンテナが一覧から消えることがあり、
 * カードの中に持つと、そこで経過が失われる。
 */
export function useDeployTracking(containers: readonly Container[]): DeployTracking {
  const [deploys, setDeploys] = useState<ReadonlyMap<string, PositionedDeploy>>(() => new Map());
  const timers = useRef(new Set<number>());

  const update = useCallback((key: string, next: PositionedDeploy | undefined) => {
    setDeploys((previous) => {
      const map = new Map(previous);
      if (next) {
        map.set(key, next);
      } else {
        map.delete(key);
      }
      return map;
    });
  }, []);

  const start = useCallback(
    (container: Container, tag: string, workflowUrl: string | null) => {
      update(containerKey(container), {
        tag,
        workflowUrl,
        containerId: container.id,
        startedAt: Date.now(),
        initialGroup: containerGroup(container),
      });
    },
    [update],
  );

  const dismiss = useCallback(
    (container: Container) => update(containerKey(container), undefined),
    [update],
  );

  useEffect(() => {
    for (const container of containers) {
      const key = containerKey(container);
      const deploy = deploys.get(key);
      if (!deploy || deploy.finishedAt !== undefined || !isDeployApplied(deploy, container)) {
        continue;
      }

      const finished = { ...deploy, finishedAt: Date.now() };
      update(key, finished);

      const timer = window.setTimeout(() => {
        timers.current.delete(timer);
        // 完了表示の間に次のデプロイが始まっていたら、そちらを消さない。
        setDeploys((previous) => {
          if (previous.get(key) !== finished) {
            return previous;
          }
          const map = new Map(previous);
          map.delete(key);
          return map;
        });
      }, DONE_VISIBLE_MS);
      timers.current.add(timer);
    }
  }, [containers, deploys, update]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) {
        window.clearTimeout(timer);
      }
    };
  }, []);

  const now = Date.now();
  const waiting = [...deploys.values()].some((deploy) => getDeployPhase(deploy, now) === "running");

  return { deploys, waiting, start, dismiss };
}

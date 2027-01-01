import { describe, expect, test } from "bun:test";
import type { SelfStatusResponse } from "../types/container";
import { DEPLOY_STALL_MS } from "./deployTracking";
import {
  getSelfDeployPhase,
  isSelfDeployApplied,
  parseSelfStatus,
  scheduleSelfDeployStall,
  startSelfStatusPolling,
  type SelfDeployState,
  type TimerScheduler,
} from "./selfUpdate";

interface ScheduledTask {
  id: number;
  runAt: number;
  callback: () => void;
}

function createFakeClock(initialNow = 0) {
  let currentTime = initialNow;
  let nextId = 1;
  const tasks = new Map<number, ScheduledTask>();

  const timers: TimerScheduler = {
    setTimeout(callback, delayMs) {
      const id = nextId++;
      tasks.set(id, { id, runAt: currentTime + Math.max(0, delayMs), callback });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout(timer) {
      tasks.delete(timer as unknown as number);
    },
  };

  const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }
  };

  const advanceBy = async (ms: number) => {
    const target = currentTime + ms;
    while (true) {
      let nextTask: ScheduledTask | undefined;
      for (const task of tasks.values()) {
        if (task.runAt <= target && (!nextTask || task.runAt < nextTask.runAt)) {
          nextTask = task;
        }
      }
      if (!nextTask) {
        break;
      }
      tasks.delete(nextTask.id);
      currentTime = nextTask.runAt;
      nextTask.callback();
      await flushMicrotasks();
    }
    currentTime = target;
    await flushMicrotasks();
  };

  return {
    now: () => currentTime,
    timers,
    advanceBy,
    pendingCount: () => tasks.size,
  };
}

function status(overrides: Partial<SelfStatusResponse> = {}): SelfStatusResponse {
  return {
    canDeploy: true,
    containerId: "old-id",
    currentTag: "sha-old",
    update: null,
    timestamp: "",
    ...overrides,
  };
}

describe("parseSelfStatus", () => {
  test("正常なレスポンスをパースする", () => {
    expect(
      parseSelfStatus({
        canDeploy: true,
        containerId: "000portal123456",
        currentTag: "sha-old",
        update: {
          latestTag: "sha-new",
          createdAt: "2026-11-13T13:06:22Z",
          isNewer: true,
        },
        timestamp: "2026-11-13T13:10:00Z",
      }),
    ).toEqual({
      canDeploy: true,
      containerId: "000portal123456",
      currentTag: "sha-old",
      update: {
        latestTag: "sha-new",
        createdAt: "2026-11-13T13:06:22Z",
        isNewer: true,
      },
      timestamp: "2026-11-13T13:10:00Z",
    });
  });

  test("update が null のレスポンスも受け付ける", () => {
    expect(
      parseSelfStatus({
        canDeploy: false,
        containerId: null,
        currentTag: null,
        update: null,
        timestamp: "",
      }),
    ).toEqual({
      canDeploy: false,
      containerId: null,
      currentTag: null,
      update: null,
      timestamp: "",
    });
  });

  test("形が壊れているときは null を返す", () => {
    expect(parseSelfStatus(null)).toBeNull();
    expect(parseSelfStatus({ canDeploy: "yes" })).toBeNull();
    expect(
      parseSelfStatus({
        canDeploy: true,
        containerId: "abc",
        currentTag: "sha-old",
        update: { latestTag: "sha-new" },
      }),
    ).toBeNull();
  });
});

describe("isSelfDeployApplied", () => {
  const deploy: SelfDeployState = {
    tag: "sha-new",
    workflowUrl: null,
    previousContainerId: "old-id",
    startedAt: 1000,
  };

  test("コンテナ ID が変わり稼働タグが一致したら適用済みとみなす", () => {
    expect(
      isSelfDeployApplied(deploy, status({ containerId: "new-id", currentTag: "sha-new" })),
    ).toBe(true);
  });

  test("コンテナ ID が同じままなら未完了", () => {
    expect(
      isSelfDeployApplied(deploy, status({ containerId: "old-id", currentTag: "sha-new" })),
    ).toBe(false);
  });

  test("タグが違えば未完了", () => {
    expect(
      isSelfDeployApplied(deploy, status({ containerId: "new-id", currentTag: "sha-old" })),
    ).toBe(false);
  });
});

describe("getSelfDeployPhase", () => {
  const deploy: SelfDeployState = {
    tag: "sha-new",
    workflowUrl: null,
    previousContainerId: "old-id",
    startedAt: 1000,
  };

  test("タイムアウト前なら running", () => {
    expect(getSelfDeployPhase(deploy, 1000 + DEPLOY_STALL_MS - 1)).toBe("running");
  });

  test("タイムアウトを超えたら stalled", () => {
    expect(getSelfDeployPhase(deploy, 1000 + DEPLOY_STALL_MS)).toBe("stalled");
  });

  test("finishedAt があれば done", () => {
    expect(getSelfDeployPhase({ ...deploy, finishedAt: 2000 }, 1000 + DEPLOY_STALL_MS * 2)).toBe(
      "done",
    );
  });
});

describe("startSelfStatusPolling / scheduleSelfDeployStall", () => {
  test("応答がポーリング間隔（5秒）より遅い6秒かかっても破棄されず、完了後に次を予約して適用を検知する", async () => {
    const clock = createFakeClock(1000);
    const deploy: SelfDeployState = {
      tag: "sha-new",
      workflowUrl: null,
      previousContainerId: "old-id",
      startedAt: 1000,
    };
    const responses = [
      status({ containerId: "old-id", currentTag: "sha-old" }),
      status({ containerId: "new-id", currentTag: "sha-new" }),
    ];
    let fetchCount = 0;
    const received: SelfStatusResponse[] = [];
    let applied = false;

    const stop = startSelfStatusPolling({
      intervalMs: 5_000,
      timeoutMs: 10_000,
      timers: clock.timers,
      fetchStatus: () => {
        const current = responses[fetchCount++] ?? null;
        return new Promise((resolve) => {
          clock.timers.setTimeout(() => resolve(current), 6_000);
        });
      },
      onStatus: (next) => {
        received.push(next);
        if (isSelfDeployApplied(deploy, next)) {
          applied = true;
        }
      },
    });

    // 5 秒時点では 1 回目がまだ進行中のため、2 回目は開始されない。
    await clock.advanceBy(5_000);
    expect(fetchCount).toBe(1);
    expect(received).toHaveLength(0);

    // 6 秒時点で 1 回目の遅延応答が破棄されずに届く。
    await clock.advanceBy(1_000);
    expect(received).toHaveLength(1);
    expect(applied).toBe(false);

    // 前回の完了から 5 秒後（通算 11 秒）に 2 回目が開始され、その 6 秒後（通算 17 秒）に完了検知する。
    await clock.advanceBy(4_999);
    expect(fetchCount).toBe(1);
    await clock.advanceBy(1);
    expect(fetchCount).toBe(2);

    await clock.advanceBy(6_000);
    expect(received).toHaveLength(2);
    expect(applied).toBe(true);

    stop();
  });

  test("無応答が続いてタイムアウトしても次の取得を再試行し、通信と独立したタイマーで5分後に stalled になる", async () => {
    const clock = createFakeClock(1000);
    const deploy: SelfDeployState = {
      tag: "sha-new",
      workflowUrl: null,
      previousContainerId: "old-id",
      startedAt: 1000,
    };
    const abortedSignals: boolean[] = [];
    const errors: unknown[] = [];
    const stalledAts: number[] = [];

    const stopPolling = startSelfStatusPolling({
      intervalMs: 5_000,
      timeoutMs: 10_000,
      timers: clock.timers,
      fetchStatus: (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              abortedSignals.push(true);
              reject(signal.reason);
            },
            { once: true },
          );
        }),
      onStatus: () => {},
      onError: (error) => {
        errors.push(error);
      },
    });

    const cancelStall = scheduleSelfDeployStall(
      deploy,
      (now) => {
        stalledAts.push(now);
      },
      clock.now,
      clock.timers,
    );

    // 1 回目が 10 秒でタイムアウトして abort され、5 秒後（15 秒時点）に 2 回目が再試行される。
    await clock.advanceBy(10_000);
    expect(abortedSignals).toHaveLength(1);
    expect(errors).toHaveLength(1);

    await clock.advanceBy(15_000);
    expect(abortedSignals).toHaveLength(2);
    expect(errors).toHaveLength(2);
    expect(stalledAts).toEqual([]);

    // 通信がずっと無応答のままでも、開始からちょうど DEPLOY_STALL_MS（5 分）で stalled になる。
    await clock.advanceBy(DEPLOY_STALL_MS - 25_000 - 1);
    expect(stalledAts).toEqual([]);

    await clock.advanceBy(1);
    expect(stalledAts).toEqual([1000 + DEPLOY_STALL_MS]);
    expect(getSelfDeployPhase(deploy, stalledAts[0]!)).toBe("stalled");

    cancelStall();
    stopPolling();
  });

  test("stop を呼ぶと進行中リクエストを abort して以降の再予約を止める", async () => {
    const clock = createFakeClock(0);
    let aborted = false;
    let calls = 0;

    const stop = startSelfStatusPolling({
      intervalMs: 5_000,
      timeoutMs: 10_000,
      timers: clock.timers,
      fetchStatus: (signal) => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(signal.reason);
            },
            { once: true },
          );
        });
      },
      onStatus: () => {},
    });

    expect(calls).toBe(1);
    stop();
    await clock.advanceBy(30_000);

    expect(aborted).toBe(true);
    expect(calls).toBe(1);
    expect(clock.pendingCount()).toBe(0);
  });
});

import { describe, expect, test } from "bun:test";
import { DEPLOY_STALL_MS } from "./deployTracking";
import {
  getSelfDeployPhase,
  isSelfDeployApplied,
  parseSelfStatus,
  type SelfDeployState,
} from "./selfUpdate";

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
      isSelfDeployApplied(deploy, {
        canDeploy: true,
        containerId: "new-id",
        currentTag: "sha-new",
        update: null,
        timestamp: "",
      }),
    ).toBe(true);
  });

  test("コンテナ ID が同じままなら未完了", () => {
    expect(
      isSelfDeployApplied(deploy, {
        canDeploy: true,
        containerId: "old-id",
        currentTag: "sha-new",
        update: null,
        timestamp: "",
      }),
    ).toBe(false);
  });

  test("タグが違えば未完了", () => {
    expect(
      isSelfDeployApplied(deploy, {
        canDeploy: true,
        containerId: "new-id",
        currentTag: "sha-old",
        update: null,
        timestamp: "",
      }),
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

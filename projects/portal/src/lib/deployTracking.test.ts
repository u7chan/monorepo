import { describe, expect, test } from "bun:test";
import type { Container } from "../types/container";
import {
  containerKey,
  DEPLOY_STALL_MS,
  getDeployPhase,
  isDeployApplied,
  type TrackedDeploy,
} from "./deployTracking";

const DEPLOY: TrackedDeploy = {
  tag: "sha-new",
  workflowUrl: null,
  containerId: "old",
  startedAt: 1_000,
};

function container(overrides: Partial<Container> = {}): Container {
  return {
    id: "new",
    name: "app",
    image: "ghcr.io/u7chan/monorepo/app:sha-new",
    state: "running",
    status: "Up 1 second",
    ports: [],
    ...overrides,
  };
}

describe("isDeployApplied", () => {
  test("選んだタグの新しいコンテナが起動していれば反映済み", () => {
    expect(isDeployApplied(DEPLOY, container())).toBe(true);
  });

  test("コンテナが作り直されていなければ、同じタグでも反映済みにしない", () => {
    expect(isDeployApplied(DEPLOY, container({ id: "old" }))).toBe(false);
  });

  test("作り直されても起動していなければ反映済みにしない", () => {
    expect(isDeployApplied(DEPLOY, container({ state: "exited" }))).toBe(false);
    expect(isDeployApplied(DEPLOY, container({ state: "restarting" }))).toBe(false);
  });

  test("別のタグで作り直されたものは反映済みにしない", () => {
    expect(
      isDeployApplied(DEPLOY, container({ image: "ghcr.io/u7chan/monorepo/app:sha-other" })),
    ).toBe(false);
  });
});

describe("getDeployPhase", () => {
  test("起動直後は running", () => {
    expect(getDeployPhase(DEPLOY, DEPLOY.startedAt + DEPLOY_STALL_MS - 1)).toBe("running");
  });

  test("一定時間を過ぎたら stalled", () => {
    expect(getDeployPhase(DEPLOY, DEPLOY.startedAt + DEPLOY_STALL_MS)).toBe("stalled");
  });

  test("反映されていれば、時間が過ぎていても done", () => {
    expect(
      getDeployPhase({ ...DEPLOY, finishedAt: 2_000 }, DEPLOY.startedAt + DEPLOY_STALL_MS),
    ).toBe("done");
  });
});

describe("containerKey", () => {
  test("作り直されて ID が変わっても同じ値になる", () => {
    expect(containerKey(container({ id: "old" }))).toBe(containerKey(container({ id: "new" })));
  });

  test("名前が無ければ ID を使う", () => {
    expect(containerKey(container({ name: "" }))).toBe("new");
  });
});

import { describe, expect, test } from "bun:test";
import { applyMockDeploys, MOCK_DEPLOY_MS, mockContainers } from "./mockData";

const DEPLOYS = new Map([["agent", { name: "agent", tag: "sha-0ff5c144", startedAt: 1_000 }]]);

function agentAt(now: number) {
  return applyMockDeploys(mockContainers, now, DEPLOYS).find((item) => item.name === "agent");
}

describe("applyMockDeploys", () => {
  const original = mockContainers.find((item) => item.name === "agent");

  test("反映されるまでは元のコンテナを返す", () => {
    expect(agentAt(1_000 + MOCK_DEPLOY_MS - 1)).toBe(original);
  });

  test("反映後は別の ID と選んだタグのコンテナを返す", () => {
    const deployed = agentAt(1_000 + MOCK_DEPLOY_MS);

    expect(deployed?.id).not.toBe(original?.id);
    expect(deployed?.image).toBe("ghcr.io/u7chan/monorepo/u7agent:sha-0ff5c144");
    expect(deployed?.state).toBe("running");
  });
});

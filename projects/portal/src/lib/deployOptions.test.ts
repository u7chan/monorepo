import { describe, expect, test } from "bun:test";
import type { ImageTagOption } from "../types/container";
import {
  type DeployOptions,
  type DeployOptionsEvent,
  EMPTY_DEPLOY_OPTIONS,
  hasOptionsFor,
  needsOptionsFor,
  reduceDeployOptions,
} from "./deployOptions";
import { describeDeployAction } from "./deployPlan";

const TAGS: ImageTagOption[] = [
  { tag: "sha-b", createdAt: "2026-11-13T00:00:00Z" },
  { tag: "sha-a", createdAt: "2026-11-12T00:00:00Z" },
];

function run(events: DeployOptionsEvent[], state: DeployOptions = EMPTY_DEPLOY_OPTIONS) {
  return events.reduce(reduceDeployOptions, state);
}

function actionOf(state: DeployOptions) {
  return describeDeployAction(state.tags, state.currentTag, state.selectedTag);
}

describe("欄を開いたまま同じ名前のコンテナが作り直されたとき", () => {
  const opened = run([
    { type: "requested", id: 1, containerId: "old" },
    { type: "loaded", id: 1, tags: TAGS, currentTag: "sha-a" },
    { type: "selected", tag: "sha-a" },
  ]);

  test("入れ替わる前は、稼働中のタグの選択は redeploy", () => {
    expect(hasOptionsFor(opened, "old")).toBe(true);
    expect(actionOf(opened)).toBe("redeploy");
  });

  test("新しい ID に対しては候補が無い扱いにし、取り直しを求める", () => {
    expect(hasOptionsFor(opened, "new")).toBe(false);
    expect(needsOptionsFor(opened, "new")).toBe(true);
  });

  test("取り直しを始めたら選択を消し、二重には求めない", () => {
    const reloading = run([{ type: "requested", id: 2, containerId: "new" }], opened);

    expect(reloading.selectedTag).toBe("");
    expect(hasOptionsFor(reloading, "new")).toBe(false);
    expect(needsOptionsFor(reloading, "new")).toBe(false);
  });

  test("取り直した後に元のタグを選ぶと rollback になる", () => {
    const reloaded = run(
      [
        { type: "requested", id: 2, containerId: "new" },
        { type: "loaded", id: 2, tags: TAGS, currentTag: "sha-b" },
        { type: "selected", tag: "sha-a" },
      ],
      opened,
    );

    expect(hasOptionsFor(reloaded, "new")).toBe(true);
    expect(actionOf(reloaded)).toBe("rollback");
  });
});

describe("遅れて届いた古い応答", () => {
  const superseded: DeployOptionsEvent[] = [
    { type: "requested", id: 1, containerId: "old" },
    { type: "requested", id: 2, containerId: "new" },
  ];

  test("新しい取得の後に届いた候補を捨てる", () => {
    const state = run([
      ...superseded,
      { type: "loaded", id: 2, tags: TAGS, currentTag: "sha-b" },
      { type: "loaded", id: 1, tags: TAGS, currentTag: "sha-a" },
    ]);

    expect(state.currentTag).toBe("sha-b");
    expect(hasOptionsFor(state, "new")).toBe(true);
  });

  test("新しい取得を待つ間に届いた失敗を捨てる", () => {
    const state = run([...superseded, { type: "failed", id: 1, error: "Container not found" }]);

    expect(state.error).toBeNull();
    expect(hasOptionsFor(state, "new")).toBe(false);
  });
});

test("取得の失敗は、読み込み中のままにせずエラーとして残す", () => {
  const state = run([
    { type: "requested", id: 1, containerId: "old" },
    { type: "failed", id: 1, error: "GitHub API is unreachable" },
  ]);

  expect(state.error).toBe("GitHub API is unreachable");
  expect(hasOptionsFor(state, "old")).toBe(true);
});

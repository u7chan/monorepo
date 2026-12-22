import { describe, expect, test } from "bun:test";
import type { ImageTagOption } from "../types/container";
import { collapseImageTags, describeDeployAction, initialDeployTag } from "./deployPlan";

const TAGS: ImageTagOption[] = [
  { tag: "sha-ccc", createdAt: "2026-11-13T00:00:00Z" },
  { tag: "sha-bbb", createdAt: "2026-11-12T00:00:00Z" },
  { tag: "manual-bbb", createdAt: "2026-11-12T00:00:00Z" },
  { tag: "sha-aaa", createdAt: "2026-11-11T00:00:00Z" },
];

describe("initialDeployTag", () => {
  test("稼働中より新しいビルドがあれば最新を選ぶ", () => {
    expect(initialDeployTag(TAGS, "sha-aaa")).toBe("sha-ccc");
  });

  test("最新が稼働中ならそのタグのままにする", () => {
    expect(initialDeployTag(TAGS, "sha-ccc")).toBe("sha-ccc");
  });

  test("稼働中のタグが一覧に無ければ先頭を選ぶ", () => {
    expect(initialDeployTag(TAGS, "latest")).toBe("sha-ccc");
  });

  test("作成日時が無く比較できないときは稼働中のタグのままにする", () => {
    expect(initialDeployTag([{ tag: "b" }, { tag: "a" }], "a")).toBe("a");
  });

  test("タグが無ければ空文字を返す", () => {
    expect(initialDeployTag([], "sha-aaa")).toBe("");
  });
});

describe("describeDeployAction", () => {
  test("新しいビルドは deploy", () => {
    expect(describeDeployAction(TAGS, "sha-bbb", "sha-ccc")).toBe("deploy");
  });

  test("稼働中と同じタグは redeploy", () => {
    expect(describeDeployAction(TAGS, "sha-bbb", "sha-bbb")).toBe("redeploy");
  });

  test("古いビルドは rollback", () => {
    expect(describeDeployAction(TAGS, "sha-bbb", "sha-aaa")).toBe("rollback");
  });

  test("同じビルドの別タグは rollback にしない", () => {
    expect(describeDeployAction(TAGS, "sha-bbb", "manual-bbb")).toBe("deploy");
  });

  test("稼働中のタグが一覧に無ければ deploy", () => {
    expect(describeDeployAction(TAGS, "sha-gone", "sha-aaa")).toBe("deploy");
  });

  test("どちらのタグも空なら redeploy にしない", () => {
    expect(describeDeployAction([], "", "")).toBe("deploy");
  });
});

describe("collapseImageTags", () => {
  test("先頭から件数分だけ残す", () => {
    expect(collapseImageTags(TAGS, "sha-ccc", 2).map((option) => option.tag)).toEqual([
      "sha-ccc",
      "sha-bbb",
    ]);
  });

  test("稼働中のタグは件数の外でも残す", () => {
    expect(collapseImageTags(TAGS, "sha-aaa", 2).map((option) => option.tag)).toEqual([
      "sha-ccc",
      "sha-bbb",
      "sha-aaa",
    ]);
  });
});

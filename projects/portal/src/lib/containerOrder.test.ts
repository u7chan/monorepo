import { describe, expect, test } from "bun:test";
import type { Container } from "../types/container";
import { extendOrder, sortByOrder } from "./containerOrder";

function containers(...names: string[]): Container[] {
  return names.map((name) => ({
    id: `id-${name}`,
    name,
    image: "app",
    state: "running",
    status: "Up",
    ports: [],
  }));
}

function view(order: readonly string[], ...names: string[]) {
  const list = containers(...names);
  const next = extendOrder(order, list);
  return { order: next, names: sortByOrder(list, next).map((item) => item.name) };
}

describe("一覧の並び", () => {
  test("最初は docker ps の順のまま", () => {
    expect(view([], "a", "b", "c").names).toEqual(["a", "b", "c"]);
  });

  test("作り直されて docker ps の先頭に来ても、元の位置に残す", () => {
    const { order } = view([], "a", "b", "c");
    expect(view(order, "c", "a", "b").names).toEqual(["a", "b", "c"]);
  });

  test("作り直しの途中で一度消えても、元の位置に戻す", () => {
    const first = view([], "a", "b", "c");
    const second = view(first.order, "a", "c");
    expect(second.names).toEqual(["a", "c"]);
    expect(view(second.order, "b", "a", "c").names).toEqual(["a", "b", "c"]);
  });

  test("初めて見るコンテナは先頭に加える", () => {
    const { order } = view([], "a", "b");
    expect(view(order, "new", "a", "b").names).toEqual(["new", "a", "b"]);
  });
});

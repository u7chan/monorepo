// ファイルツリーの並び順。日付順の並べ替えと保存値の解決を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import type { DeviceSettingsStorage } from "../src/lib/deviceSettingsStore";
import {
  createFileTreeSortStore,
  DEFAULT_FILE_TREE_SORT,
  FILE_TREE_SORT_ITEMS,
  FILE_TREE_SORT_KEY,
  isFileTreeSort,
  parseFileTreeSort,
  sortFileTreeEntries,
} from "../src/lib/fileTreeSort";
import type { FileEntry } from "../src/types";

const dir = (name: string, mtime?: number): FileEntry => ({ name, type: "dir", mtime });
const file = (name: string, mtime?: number): FileEntry => ({ name, type: "file", mtime });

test("並び順は名前順と日付順で、既定は名前順", () => {
  assert.deepEqual(
    FILE_TREE_SORT_ITEMS.map((item) => item.value),
    ["name", "date"],
  );
  assert.equal(DEFAULT_FILE_TREE_SORT, "name");
  assert.equal(FILE_TREE_SORT_KEY, "u7agent-file-tree-sort");
  assert.equal(parseFileTreeSort(null), "name");
  assert.equal(parseFileTreeSort("date"), "date");
  assert.equal(parseFileTreeSort("name"), "name");
  for (const raw of ["", "DATE", "newest", "date "]) {
    assert.equal(parseFileTreeSort(raw), "name");
    assert.equal(isFileTreeSort(raw), false);
  }
});

test("名前順はサーバーの一覧順をそのまま返し、元の配列を変えない", () => {
  const entries = [file("old", 1), dir("src", 2), file("new", 3)];
  assert.deepEqual(sortFileTreeEntries(entries, "name"), entries);
});

test("日付順はディレクトリ先を保ち、同じ種別の中を更新日時の新しい順にする", () => {
  const entries = [
    file("old.txt", 10),
    dir("old-dir", 20),
    file("new.txt", 40),
    dir("new-dir", 30),
    dir("same-a", 50),
    file("same-b", 50),
  ];
  const sorted = sortFileTreeEntries(entries, "date");
  assert.deepEqual(
    sorted.map((entry) => entry.name),
    ["same-a", "new-dir", "old-dir", "same-b", "new.txt", "old.txt"],
  );
  // 元の一覧は変えない
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["old.txt", "old-dir", "new.txt", "new-dir", "same-a", "same-b"],
  );
});

test("日付順で更新日時が同じ行は元の名前順を保ち、mtime の無い行は同じ種別の末尾へ回す", () => {
  const entries = [dir("a", 10), dir("b", 10), dir("c", 10), dir("broken"), file("x"), file("y", 5)];
  assert.deepEqual(
    sortFileTreeEntries(entries, "date").map((entry) => entry.name),
    ["a", "b", "c", "broken", "y", "x"],
  );
});

class MemoryStorage implements DeviceSettingsStorage {
  value: string | null = null;
  getItem(): string | null {
    return this.value;
  }
  setItem(_key: string, next: string): void {
    this.value = next;
  }
}

test("store は端末ローカルの 1 キーを読み書きし、未知の値は既定として読む", () => {
  const storage = new MemoryStorage();
  storage.value = "unknown";
  assert.equal(createFileTreeSortStore(storage).read(), "name");

  const store = createFileTreeSortStore(storage);
  store.write("date");
  assert.equal(storage.value, "date");
  assert.equal(createFileTreeSortStore(storage).read(), "date");
  store.write("name");
  assert.equal(storage.value, "name");
  assert.equal(store.read(), "name");
});

test("保存領域が使えない環境でも操作を止めない (session 内のメモリで保つ)", () => {
  const throwing: DeviceSettingsStorage = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("SecurityError");
    },
  };
  const store = createFileTreeSortStore(throwing);
  assert.equal(store.read(), "name");
  store.write("date");
  assert.equal(store.read(), "date");
});

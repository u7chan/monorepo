import assert from "node:assert/strict";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { Sidebar } from "../src/components/Sidebar";
import type { DeviceSettingsStorage } from "../src/lib/deviceSettingsStore";
import {
  createSidebarSectionsStore,
  decodeExpandedSidebarSections,
  encodeExpandedSidebarSections,
  SIDEBAR_SECTIONS_KEY,
  SIDEBAR_SECTIONS_VERSION,
} from "../src/lib/sidebarSections";

class MemoryStorage implements DeviceSettingsStorage {
  value: string | null = null;
  lastKey: string | null = null;

  getItem(key: string): string | null {
    this.lastKey = key;
    return this.value;
  }

  setItem(key: string, value: string): void {
    this.lastKey = key;
    this.value = value;
  }
}

test("カテゴリの保存値が無い場合は会話の一覧を開く", () => {
  assert.deepEqual(decodeExpandedSidebarSections(null), ["unassigned"]);

  const html = renderToStaticMarkup(
    createElement(Sidebar, {
      spaces: [{ id: "default", name: "既定", createdAt: 0 }],
      spaceId: "default",
      onSelectSpace: () => {},
      mode: "nav",
      onSelectMode: () => {},
      activeSettingsSection: "agents",
      notificationsFailed: false,
      sessions: [],
      sessionId: "",
      agents: [],
      newChat: () => {},
      selectSession: () => {},
      renameSession: () => {},
      handoffSession: () => {},
      forkSession: () => {},
      deleteSession: () => {},
      togglePinned: () => {},
      onOpenSettingsSection: () => {},
    }),
  );

  assert.match(html, /aria-expanded="true" aria-controls="sidebar-unassigned-content"/);
  assert.match(html, /id="sidebar-unassigned-content" class="tree-fold" data-open="true"/);
});

test("カテゴリの開閉状態は検証して保存し、再 mount 後も復元する", () => {
  const storage = new MemoryStorage();
  const store = createSidebarSectionsStore(storage);

  assert.deepEqual(store.read(), ["unassigned"]);
  store.write(["unassigned", "unassigned"]);
  assert.equal(storage.lastKey, SIDEBAR_SECTIONS_KEY);
  assert.equal(storage.value, encodeExpandedSidebarSections(["unassigned"]));
  assert.deepEqual(createSidebarSectionsStore(storage).read(), ["unassigned"]);

  store.write([]);
  assert.deepEqual(decodeExpandedSidebarSections(storage.value), []);
  assert.equal(SIDEBAR_SECTIONS_VERSION, 1);
});

test("壊れた保存値や利用できない storage でもカテゴリを操作できる", () => {
  assert.deepEqual(decodeExpandedSidebarSections("{"), ["unassigned"]);
  assert.deepEqual(
    decodeExpandedSidebarSections(JSON.stringify({ version: SIDEBAR_SECTIONS_VERSION + 1, expanded: [] })),
    ["unassigned"],
  );
  assert.deepEqual(
    decodeExpandedSidebarSections(
      JSON.stringify({ version: SIDEBAR_SECTIONS_VERSION, expanded: ["unassigned", "other", "unassigned", 1] }),
    ),
    ["unassigned"],
  );

  // Projects の見出しがあった頃の保存値でも、会話の一覧の開閉だけを引き継ぐ
  const legacy = (expanded: string[]) => JSON.stringify({ version: SIDEBAR_SECTIONS_VERSION, expanded });
  assert.deepEqual(decodeExpandedSidebarSections(legacy(["projects", "unassigned"])), ["unassigned"]);
  assert.deepEqual(decodeExpandedSidebarSections(legacy(["projects"])), []);

  const throwing: DeviceSettingsStorage = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("SecurityError");
    },
  };
  const store = createSidebarSectionsStore(throwing);
  store.write([]);
  assert.deepEqual(store.read(), []);
});

import assert from "node:assert/strict";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test, { afterEach } from "node:test";
import { Sidebar } from "../src/components/Sidebar";
import type { DeviceSettingsStorage } from "../src/lib/deviceSettingsStore";
import { createSidebarTabStore, sidebarTabStore } from "../src/lib/sidebarTab";
import type { SessionSummary } from "../src/types";

class MemoryStorage implements DeviceSettingsStorage {
  values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const session = (title: string, pinned: boolean): SessionSummary => ({
  sessionId: title,
  title,
  agentId: "agent",
  status: "idle",
  queueDepth: 0,
  messageCount: 0,
  createdAt: 0,
  lastUsedAt: 0,
  titleSummary: { origin: "auto" },
  notify: false,
  canHandoff: true,
  hasRawLog: false,
  serveCommand: null,
  pinned,
});

function renderSidebar(sessions: SessionSummary[]): string {
  return renderToStaticMarkup(
    createElement(Sidebar, {
      spaces: [{ id: "default", name: "既定", createdAt: 0 }],
      spaceId: "default",
      onSelectSpace: () => {},
      mode: "nav",
      onSelectMode: () => {},
      activeSettingsSection: "agents",
      notificationsFailed: false,
      sessions,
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
}

const tabs = (html: string) =>
  [...html.matchAll(/<button[^>]*role="tab"[^>]*>.*?<\/button>/g)].map(([markup]) => ({
    name: markup.replace(/<[^>]*>/g, ""),
    selected: markup.includes('aria-selected="true"'),
  }));

afterEach(() => sidebarTabStore.write("chats"));

test("既定は Chats タブで、ピン留めした会話は件数だけを示して一覧に混ぜない", () => {
  const html = renderSidebar([session("固定した会話", true), session("ふつうの会話", false)]);

  assert.deepEqual(tabs(html), [
    { name: "Chats", selected: true },
    { name: "Pinned1", selected: false },
  ]);
  assert.ok(html.includes("ふつうの会話"));
  assert.ok(!html.includes("固定した会話"));
});

test("Pinned タブはピン留めした会話だけを並べる", () => {
  sidebarTabStore.write("pinned");
  const html = renderSidebar([session("固定した会話", true), session("ふつうの会話", false)]);

  assert.deepEqual(tabs(html), [
    { name: "Chats", selected: false },
    { name: "Pinned1", selected: true },
  ]);
  assert.ok(html.includes("固定した会話"));
  assert.ok(!html.includes("ふつうの会話"));
});

test("空のタブは、会話が無いのか別のタブにあるのかを区別して伝える", () => {
  assert.ok(renderSidebar([]).includes("会話はまだありません"));
  assert.ok(renderSidebar([session("固定した会話", true)]).includes("ピン留め以外の会話はありません"));

  sidebarTabStore.write("pinned");
  const html = renderSidebar([session("ふつうの会話", false)]);
  assert.ok(html.includes("ピン留めした会話はありません"));
  assert.deepEqual(
    tabs(html).map((tab) => tab.name),
    ["Chats", "Pinned"],
  );
});

test("選んだタブは保存され、再 mount 後も復元する", () => {
  const storage = new MemoryStorage();
  const store = createSidebarTabStore(storage);

  assert.equal(store.read(), "chats");
  store.write("pinned");
  assert.equal(createSidebarTabStore(storage).read(), "pinned");
});

test("壊れた保存値や利用できない storage でもタブを切り替えられる", () => {
  const broken: DeviceSettingsStorage = { getItem: () => "other", setItem: () => {} };
  assert.equal(createSidebarTabStore(broken).read(), "chats");

  const throwing: DeviceSettingsStorage = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("SecurityError");
    },
  };
  const store = createSidebarTabStore(throwing);
  assert.equal(store.read(), "chats");
  store.write("pinned");
  assert.equal(store.read(), "pinned");
});

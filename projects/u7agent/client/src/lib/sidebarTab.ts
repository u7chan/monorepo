import { createDeviceSettingsStore, type DeviceSettingsStorage, type DeviceSettingsStore } from "./deviceSettingsStore";

export const SIDEBAR_TAB_KEY = "u7agent-sidebar-tab";

export const SIDEBAR_TABS = ["chats", "pinned"] as const;
export type SidebarTab = (typeof SIDEBAR_TABS)[number];

const DEFAULT_TAB: SidebarTab = "chats";

export function createSidebarTabStore(storage?: DeviceSettingsStorage | null): DeviceSettingsStore<SidebarTab> {
  return createDeviceSettingsStore<SidebarTab>(storage, {
    key: SIDEBAR_TAB_KEY,
    parse: (raw) => SIDEBAR_TABS.find((tab) => tab === raw) ?? DEFAULT_TAB,
    serialize: (tab) => tab,
    fallback: () => DEFAULT_TAB,
  });
}

export const sidebarTabStore = createSidebarTabStore();

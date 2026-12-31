/**
 * スキル一覧の「最近使った」の履歴。端末 (オリジン) ごとに名前だけを新しい順で持つ。
 * 今の会話で使えるかの判定は一覧側 (sessionSkills.ts) が行い、ここでは消さない。
 */
import { deviceSettingsStorage, type DeviceSettingsStorage } from "./deviceSettingsStore";
import { isRecord } from "./isRecord";
import { knownSkillOf, splitLeadingSkillCommands, type SessionSkillsState } from "./sessionSkills";

export const RECENT_SKILLS_KEY = "u7agent-recent-skills";
export const RECENT_SKILLS_VERSION = 1;
/** 表示の上限より多く持つ。使えないスキルを除いた後も表示を埋めるため */
export const MAX_STORED_RECENT_SKILLS = 20;

export function normalizeRecentSkills(values: readonly unknown[]): string[] {
  const names = values.filter((value): value is string => typeof value === "string" && /^\S{1,200}$/.test(value));
  return [...new Set(names)].slice(0, MAX_STORED_RECENT_SKILLS);
}

export function encodeRecentSkills(names: readonly string[]): string {
  return JSON.stringify({ version: RECENT_SKILLS_VERSION, names });
}

export function decodeRecentSkills(raw: string | null): string[] {
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || parsed.version !== RECENT_SKILLS_VERSION || !Array.isArray(parsed.names)) return [];
  return normalizeRecentSkills(parsed.names);
}

/** 送信本文で発動するスキル。一覧が無い間は誤記と区別できないので数えない */
export function usedSkillNames(text: string, state: SessionSkillsState): string[] {
  return state.status === "ready" ? splitLeadingSkillCommands(text, knownSkillOf(state)).names : [];
}

export type RecentSkillsStore = {
  read(): string[];
  /** 使った名前を先頭へ移し、新しい履歴を返す */
  record(names: readonly string[]): string[];
};

export function createRecentSkillsStore(storage?: DeviceSettingsStorage | null): RecentSkillsStore {
  let memory: string[] = [];
  // 書けなかった後は保存値が古いので、メモリを正にする
  let memoryOnly = false;

  // createDeviceSettingsStore は初回の値を控え続け、別タブで増えた履歴を上書きで消すため使わない
  const read = () => {
    const target = deviceSettingsStorage(storage);
    if (memoryOnly || !target) return memory;
    try {
      memory = decodeRecentSkills(target.getItem(RECENT_SKILLS_KEY));
    } catch {
      memoryOnly = true;
    }
    return memory;
  };

  return {
    read,
    record(names) {
      const current = read();
      if (names.length === 0) return current;
      memory = normalizeRecentSkills([...names, ...current]);
      try {
        deviceSettingsStorage(storage)?.setItem(RECENT_SKILLS_KEY, encodeRecentSkills(memory));
        memoryOnly = false;
      } catch {
        memoryOnly = true;
      }
      return memory;
    },
  };
}

export const recentSkillsStore = createRecentSkillsStore();

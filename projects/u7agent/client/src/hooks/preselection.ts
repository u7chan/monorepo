/**
 * 未作成チャットの Model / Effort の先行選択。値と世代を組で読ませるために factory にする
 * (React の state だけでは、作成の応答待ちに選び直されたかを判定できない)。
 */
import type { NetworkApproval } from "../types";
import type { SettingsSelection } from "./settingsChange";

/** 通信モードは作成済みの会話では別の API で変えるため、設定変更の選択とは型を分ける */
export type DraftSelection = SettingsSelection & { networkApproval?: NetworkApproval };

export type PreselectionRequest = { selection: DraftSelection; generation: number };

export type Preselection = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => DraftSelection;
  update: (selection: DraftSelection) => void;
  beginCreate: () => PreselectionRequest;
  consume: (generation: number) => void;
  reset: () => void;
  syncAgent: (agentId: string) => void;
};

const isEmpty = (selection: DraftSelection): boolean =>
  selection.model === undefined && selection.thinkingLevel === undefined && selection.networkApproval === undefined;

export function createPreselection(): Preselection {
  let selection: DraftSelection = {};
  let generation = 0;
  let agentId = "";
  let agentKnown = false;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const clear = () => {
    if (isEmpty(selection)) return;
    selection = {};
    emit();
  };
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => selection,
    update(next: DraftSelection): void {
      const merged = { ...selection, ...next };
      if (
        merged.model === selection.model &&
        merged.thinkingLevel === selection.thinkingLevel &&
        merged.networkApproval === selection.networkApproval
      ) {
        return;
      }
      selection = merged;
      generation += 1;
      emit();
    },
    beginCreate: () => ({ selection, generation }),
    consume(consumed: number): void {
      if (generation !== consumed) return;
      clear();
    },
    reset(): void {
      generation += 1;
      clear();
    },
    syncAgent(next: string): void {
      if (!agentKnown) {
        agentKnown = true;
        agentId = next;
        return;
      }
      if (agentId === next) return;
      agentId = next;
      generation += 1;
      clear();
    },
  };
}

/**
 * 未作成チャットの Model / Effort の先行選択。値と世代を組で読ませるために factory にする
 * (React の state だけでは、作成の応答待ちに選び直されたかを判定できない)。
 */
import type { NetworkApproval } from "../types";
import type { SettingsSelection } from "./settingsChange";

/** 通信モードは作成済みの会話では別の API で変えるため、設定変更の選択とは型を分ける */
export type DraftSelection = SettingsSelection & { networkApproval?: NetworkApproval };

export type PreselectionRequest = {
  selection: DraftSelection;
  generation: number;
  /** 作成の応答待ちに選び直された通信モード。別のチャットへ移った後の選択は含めない */
  changedNetworkApproval: () => NetworkApproval | undefined;
};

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
  let creating: { networkApproval?: NetworkApproval } | null = null;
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
      if (creating && next.networkApproval !== undefined) creating.networkApproval = next.networkApproval;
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
    beginCreate(): PreselectionRequest {
      const current: { networkApproval?: NetworkApproval } = {};
      creating = current;
      return { selection, generation, changedNetworkApproval: () => current.networkApproval };
    },
    consume(consumed: number): void {
      if (generation !== consumed) return;
      clear();
    },
    reset(): void {
      creating = null;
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
      creating = null;
      generation += 1;
      clear();
    },
  };
}

/** 応答待ちの選び直しを作成済みの会話へ反映し、反映した値を返す。反映中の選び直しも拾う */
export async function applyChangedNetworkApproval(
  request: PreselectionRequest,
  apply: (value: NetworkApproval) => Promise<unknown>,
): Promise<NetworkApproval | undefined> {
  let applied: NetworkApproval | undefined;
  for (let next = request.changedNetworkApproval(); next !== applied; next = request.changedNetworkApproval()) {
    if (next === undefined) break;
    await apply(next);
    applied = next;
  }
  return applied;
}

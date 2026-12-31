/**
 * 未作成チャットの Model / Effort の先行選択。値と世代を組で読ませるために factory にする
 * (React の state だけでは、作成の応答待ちに選び直されたかを判定できない)。
 */
import type { NetworkApproval } from "../types";
import type { SettingsSelection } from "./settingsChange";

/** 通信モードは作成済みの会話では別の API で変えるため、設定変更の選択とは型を分ける */
export type DraftSelection = SettingsSelection & { networkApproval?: NetworkApproval; githubPublish?: boolean };

export type PreselectionRequest = {
  selection: DraftSelection;
  generation: number;
  /** 作成の応答待ちに選び直された通信モード。別のチャットへ移った後の選択は含めない */
  changedNetworkApproval: () => NetworkApproval | undefined;
  /** 同じく、選び直された「GitHub への PR 作成」 */
  changedGithubPublish: () => boolean | undefined;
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
  selection.model === undefined &&
  selection.thinkingLevel === undefined &&
  selection.networkApproval === undefined &&
  selection.githubPublish === undefined;

export function createPreselection(): Preselection {
  let selection: DraftSelection = {};
  let generation = 0;
  let agentId = "";
  let agentKnown = false;
  let creating: Pick<DraftSelection, "networkApproval" | "githubPublish"> | null = null;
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
      if (creating && next.githubPublish !== undefined) creating.githubPublish = next.githubPublish;
      const merged = { ...selection, ...next };
      if (
        merged.model === selection.model &&
        merged.thinkingLevel === selection.thinkingLevel &&
        merged.networkApproval === selection.networkApproval &&
        merged.githubPublish === selection.githubPublish
      ) {
        return;
      }
      selection = merged;
      generation += 1;
      emit();
    },
    beginCreate(): PreselectionRequest {
      const current: NonNullable<typeof creating> = {};
      creating = current;
      return {
        selection,
        generation,
        changedNetworkApproval: () => current.networkApproval,
        changedGithubPublish: () => current.githubPublish,
      };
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

/** 応答待ちに選び直した設定 */
export type ChangedDraft = Pick<DraftSelection, "networkApproval" | "githubPublish">;

/**
 * 応答待ちの選び直しを作成済みの会話へ反映し、反映した値を返す。片方を反映している間にもう片方が
 * 変わることもあるので、どちらも最新の値になるまで見直す
 */
export async function applyChangedDraft(
  request: PreselectionRequest,
  apply: {
    networkApproval: (value: NetworkApproval) => Promise<unknown>;
    githubPublish: (value: boolean) => Promise<unknown>;
  },
): Promise<ChangedDraft> {
  const applied: ChangedDraft = {};
  while (true) {
    const networkApproval = request.changedNetworkApproval();
    const githubPublish = request.changedGithubPublish();
    if (networkApproval !== undefined && networkApproval !== applied.networkApproval) {
      await apply.networkApproval(networkApproval);
      applied.networkApproval = networkApproval;
    } else if (githubPublish !== undefined && githubPublish !== applied.githubPublish) {
      await apply.githubPublish(githubPublish);
      applied.githubPublish = githubPublish;
    } else return applied;
  }
}

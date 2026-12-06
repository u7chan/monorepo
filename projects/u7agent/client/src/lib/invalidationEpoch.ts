export type EpochState = { readonly key: string; readonly epoch: number };

/**
 * key が変わるたびに世代を進める。同じ値へ戻っても進んだままにする (A→B→A の最初の A を復活させない)。
 * 値の比較にしないのは、戻った先で古い要求が現在のものに見えてしまうため。
 */
export function advanceEpoch(state: EpochState, key: string): EpochState {
  return state.key === key ? state : { key, epoch: state.epoch + 1 };
}

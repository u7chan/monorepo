import { useEffect, useRef } from "react";
import { advanceEpoch, type EpochState } from "../lib/invalidationEpoch";

/**
 * key の変化と unmount で進む世代を読む関数を返す。非同期の結果が、押した後の切替をまたいで効かないようにする。
 * 世代は描画中に進める。commit 後の Effect に任せると、その間に届いた結果が現在のものとして通ってしまうため。
 */
export function useInvalidationEpoch(key: string): () => number {
  const state = useRef<EpochState>({ key, epoch: 0 });
  state.current = advanceEpoch(state.current, key);
  useEffect(
    () => () => {
      state.current = { ...state.current, epoch: state.current.epoch + 1 };
    },
    [],
  );
  return () => state.current.epoch;
}

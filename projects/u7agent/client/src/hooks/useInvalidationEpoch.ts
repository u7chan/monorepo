import { useLayoutEffect, useRef } from "react";
import { advanceEpoch, type EpochState } from "../lib/invalidationEpoch";

/**
 * key の変化と unmount で進む世代を読む関数を返す。useEffect に任せないのは、DOM を外した後まで失効が遅れ、
 * その間に届いた結果が通るため (docs/file-actions.md)。
 */
export function useInvalidationEpoch(key: string): () => number {
  const state = useRef<EpochState>({ key, epoch: 0 });
  state.current = advanceEpoch(state.current, key);
  useLayoutEffect(
    () => () => {
      state.current = { ...state.current, epoch: state.current.epoch + 1 };
    },
    [],
  );
  return () => state.current.epoch;
}

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { applySkillSource, getSkillSources, previewSkillSource, removeSkillSource } from "../api/catalog";
import { messageFor } from "../lib/errors";
import { createSkillSourceFlow, skillSourceName } from "../lib/skillSources";
import type { SkillSource } from "../types";
import { createRequestGate } from "./requestGate";

export type SkillSourcesOptions = {
  /** 同期元の変更で増減したスキルの一覧を取り直す */
  reloadSkills: () => void;
  note: (text: string, error?: boolean) => void;
};

/** GitHub 同期元の一覧と、確認 / 反映 / 解除の流れを画面へ繋ぐ */
export function useSkillSources({ reloadSkills, note }: SkillSourcesOptions) {
  const [list, setList] = useState<{ sources: SkillSource[]; error: string | null }>({ sources: [], error: null });
  const [beginRequest] = useState(createRequestGate);

  const reload = useCallback(async () => {
    const canApply = beginRequest();
    try {
      const { sources } = await getSkillSources();
      if (canApply()) setList({ sources, error: null });
    } catch (error) {
      if (canApply()) setList({ sources: [], error: messageFor(error) });
    }
  }, [beginRequest]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // 流れは 1 度だけ作るため、画面のコールバックは最新のものを参照する
  const latest = useRef({ reloadSkills, note });
  latest.current = { reloadSkills, note };
  const reloadAll = useCallback(() => {
    void reload();
    latest.current.reloadSkills();
  }, [reload]);
  const [flow] = useState(() =>
    createSkillSourceFlow({
      preview: previewSkillSource,
      apply: applySkillSource,
      reload: reloadAll,
      note: (text, error) => latest.current.note(text, error),
    }),
  );
  const state = useSyncExternalStore(flow.subscribe, flow.state, flow.state);

  const unsync = useCallback(
    async (source: SkillSource): Promise<boolean> => {
      try {
        await removeSkillSource(source.repoId, source.revision);
        latest.current.note(`${skillSourceName(source)} の同期を解除しました。`);
        return true;
      } catch (error) {
        latest.current.note(messageFor(error), true);
        return false;
      } finally {
        reloadAll();
      }
    },
    [reloadAll],
  );

  return { ...list, reload, flow: state, controller: flow, unsync };
}

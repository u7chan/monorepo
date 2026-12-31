import { useCallback, useEffect, useState } from "react";
import { knownSkillOf, type SessionSkillsState } from "../lib/sessionSkills";
import {
  findUnknownSkill,
  SKILL_TYPING_SETTLE_MS,
  unknownSkillStep,
  unknownSkillText,
  type SkillRecheck,
} from "../lib/unknownSkill";

/** 発動しない `/skill:` の注意。送信は止めない (止めない理由は docs/api-session-turns.md) */
export function useUnknownSkillNotice({
  value,
  suggestionPrompt,
  skills,
  visible,
  onReloadSkills,
}: {
  value: string;
  suggestionPrompt: string;
  skills: SessionSkillsState;
  visible: boolean;
  onReloadSkills: () => void;
}): {
  notices: string[];
  /** 手入力のたびにカーソル位置を渡す (書きかけの名前を判定しないため) */
  noteTyping: (caret: number) => void;
} {
  const [typing, setTyping] = useState<{ caret: number } | null>(null);
  const [asked, setAsked] = useState<SkillRecheck | null>(null);

  useEffect(() => {
    if (!typing) return;
    const timer = window.setTimeout(() => setTyping(null), SKILL_TYPING_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [typing]);

  const isKnown = knownSkillOf(skills);
  // 送信時の並べ替えで互いの未知の名前に塞がれないため、チップと本文は別々に見る
  const fromSuggestion = findUnknownSkill(suggestionPrompt, isKnown);
  const fromBody = findUnknownSkill(value, isKnown, typing?.caret ?? null);
  // 非表示 (設定ページなど) の間にスキルを足せるので、戻ったときも取り直しの対象にする
  const key = visible ? [fromSuggestion?.unknown, fromBody?.unknown].filter(Boolean).join(" ") : "";
  const step = unknownSkillStep(key, skills, asked);

  useEffect(() => {
    if (key === "") setAsked(null);
    else if (step === "recheck" && skills.status === "ready") {
      setAsked({ key, skills: skills.skills });
      onReloadSkills();
    }
  }, [key, onReloadSkills, skills, step]);

  const noteTyping = useCallback((caret: number) => setTyping({ caret }), []);
  if (step !== "show") return { notices: [], noteTyping };
  return {
    notices: [
      ...(fromSuggestion ? [unknownSkillText(fromSuggestion, "suggestion")] : []),
      ...(fromBody ? [unknownSkillText(fromBody, "body")] : []),
    ],
    noteTyping,
  };
}

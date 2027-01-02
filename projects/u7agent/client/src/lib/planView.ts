// 計画 (`update_plan`) の表示用の導出。計画はモデルの自己申告で、実際の動きは状態行が示す。
import type { Plan, PlanItem, RunStatus } from "../types";
import { formatElapsed } from "./elapsed";
import { fileTimeLabel, type MessageTimeOptions } from "./messageTime";

export type PlanSummary = {
  done: number;
  total: number;
  /** 閉じた 1 行に出す項目。進行中 → 最初の未着手 → すべて完了の順に選ぶ */
  current: string;
};

export function planSummary(plan: Plan): PlanSummary {
  const done = plan.items.filter((item) => item.status === "completed").length;
  const next =
    plan.items.find((item) => item.status === "in_progress") ?? plan.items.find((item) => item.status === "pending");
  return { done, total: plan.items.length, current: next?.text ?? "すべての項目が完了" };
}

const ENDINGS: Partial<Record<RunStatus, { label: string; tone: "ok" | "warn" | "danger" }>> = {
  completed: { label: "終了", tone: "ok" },
  stopped: { label: "停止", tone: "warn" },
  error: { label: "失敗", tone: "danger" },
};

/** 実行の結末。計画の完了数とは別の事実で、未完了のまま終わった実行でも「終了」になる */
export const planEnding = (status: RunStatus) => ENDINGS[status];

/** 実行中は更新が止まったと分かるよう経過で、終わった後は時刻で出す */
export function planUpdatedLabel(plan: Plan, now: number, running: boolean, options: MessageTimeOptions = {}): string {
  if (!running) return `${fileTimeLabel(plan.updatedAt, { ...options, now })} 更新`;
  const minutes = Math.floor(Math.max(0, now - plan.updatedAt) / 60_000);
  if (minutes < 1) return "たった今";
  return minutes < 60 ? `${minutes}分前に更新` : `${Math.floor(minutes / 60)}時間前に更新`;
}

/** 項目の右端の時間。測れなかった項目は空欄のままにし、推測で埋めない */
export function planItemTime(item: PlanItem, now: number, options: MessageTimeOptions = {}): string | undefined {
  if (item.startedAt === undefined) return undefined;
  if (item.status === "in_progress") return `${fileTimeLabel(item.startedAt, { ...options, now })} 開始`;
  return item.completedAt === undefined ? undefined : formatElapsed(item.completedAt - item.startedAt);
}

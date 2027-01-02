import { useEffect, useId, useState } from "react";
import { cn } from "../lib/cn";
import { planEnding, planItemTime, planSummary, planUpdatedLabel } from "../lib/planView";
import type { Plan, PlanItem, RunStatus } from "../types";
import { Fold } from "./Fold";
import { DisclosureChevronIcon } from "./icons";

const ITEM_LABEL: Record<PlanItem["status"], string> = {
  completed: "完了",
  in_progress: "進行中",
  pending: "未着手",
};
const ENDING_TONE = { ok: "text-ok-text", warn: "text-warn-text", danger: "text-danger-text" };
const CLOCK_MS = 30_000;

function PlanItemMark({ status, running }: { status: PlanItem["status"]; running: boolean }) {
  const active = status === "in_progress" && running;
  return (
    <svg
      role="img"
      aria-label={ITEM_LABEL[status]}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn(
        "mt-0.5 size-3.5 shrink-0",
        status === "completed" ? "text-ok" : active ? "text-accent-text" : "text-ink-faint",
      )}
    >
      <circle cx="8" cy="8" r="6.25" />
      {status === "completed" ? <path d="m5.25 8.25 2 2 3.5-4.25" /> : null}
      {status === "in_progress" ? <circle cx="8" cy="8" r="2.25" fill="currentColor" stroke="none" /> : null}
    </svg>
  );
}

/**
 * モデルが出した計画の 1 行と、開いたときの全件。止まった実行の「進行中」は、動いて見えないよう
 * 強調を外す。
 */
export function PlanNotice({ plan, status }: { plan: Plan; status: RunStatus }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const listId = useId();
  const running = status === "running";
  const ending = planEnding(status);
  const { done, total, current } = planSummary(plan);

  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [running, plan.updatedAt]);

  return (
    <section aria-label="作業の計画" className="overflow-hidden rounded-lg border border-line bg-soft text-xs">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        className="tree-fold-toggle flex min-h-9 w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left transition-colors outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-focus focus-visible:ring-inset singleColumn:min-h-11"
      >
        <DisclosureChevronIcon />
        <span className="shrink-0 font-semibold text-ink-strong tabular-nums">
          {done}/{total}
        </span>
        <span className="min-w-0 flex-1 truncate text-ink-soft">{current}</span>
        {ending ? <span className={cn("shrink-0 text-2xs", ENDING_TONE[ending.tone])}>{ending.label}</span> : null}
        <span className="shrink-0 text-2xs text-ink-muted tabular-nums">{planUpdatedLabel(plan, now, running)}</span>
      </button>
      <div id={listId}>
        <Fold open={open}>
          <div className="grid max-h-(--plan-list-max-height) gap-1 overflow-y-auto border-t border-line px-3 py-2">
            <ul className="grid gap-1.5">
              {plan.items.map((item, index) => {
                const active = item.status === "in_progress" && running;
                const time = planItemTime(item, now);
                return (
                  // oxlint-disable-next-line react/no-array-index-key -- 項目は id を持たず、同じ文言も並び得る
                  <li key={index} className="flex min-w-0 items-start gap-2 leading-normal">
                    <PlanItemMark status={item.status} running={running} />
                    <span
                      className={cn(
                        "min-w-0 flex-1 break-words",
                        active
                          ? "font-semibold text-ink-strong"
                          : item.status === "completed"
                            ? "text-ink-muted"
                            : "text-ink-soft",
                      )}
                    >
                      {item.text}
                    </span>
                    {time ? <span className="shrink-0 text-2xs text-ink-muted tabular-nums">{time}</span> : null}
                  </li>
                );
              })}
            </ul>
            <p className="pt-1 text-2xs text-ink-muted">エージェントの自己申告です</p>
          </div>
        </Fold>
      </div>
    </section>
  );
}

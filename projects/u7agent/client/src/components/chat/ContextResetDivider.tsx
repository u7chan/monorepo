import { cn } from "../../lib/cn";
import { CONTEXT_RESET_LABEL } from "../../lib/contextReset";

/**
 * 文脈のリセットの境界。圧縮の境界より強い文言で、上の会話がモデルへ渡らないことを 1 行で示す
 * (薄暗い表示だけに頼らない)。
 */
export function ContextResetDivider({ singleColumn }: { singleColumn: boolean }) {
  return (
    <div
      role="separator"
      aria-label={CONTEXT_RESET_LABEL}
      className={cn("flex min-w-0 items-center gap-2 text-2xs text-accent-text", singleColumn ? "py-1" : "py-1.5")}
    >
      <span className="h-px min-w-0 flex-1 bg-accent/60" />
      <span className="min-w-0 text-center font-medium">{CONTEXT_RESET_LABEL}</span>
      <span className="h-px min-w-0 flex-1 bg-accent/60" />
    </div>
  );
}

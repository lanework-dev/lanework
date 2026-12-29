// What every card above the prompt is built from: its shell, its answers'
// pills, and the stack's own words in its first line.
import type { ReactNode } from "react";

/** The cards' shell: a white card lifted by a soft, wide shadow. */
export const PERMISSION_CARD =
  "bg-card border-border/70 flex flex-col gap-3 rounded-2xl border px-4 pt-3.5 pb-3 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-6px_rgb(0_0_0/0.10)]";

/** The cards' answers: round pills. */
export const PERMISSION_PILL =
  "h-8 min-w-20 rounded-full px-5 text-[length:calc(13px*var(--lw-font-scale,1))]";

/**
 * What the stack says beside the title (its first line): how many wait, and
 * its Show all. Nothing for a lone request.
 */
export function Pending({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs leading-[19.25px] font-normal whitespace-nowrap tabular-nums">
      {children}
    </span>
  );
}

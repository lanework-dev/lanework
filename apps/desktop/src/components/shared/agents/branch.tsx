import { cn } from "#/lib/utils";

/**
 * A child row's branch: a curve off the parent's guide into its icon, so a
 * sub-agent, worker or shell reads as the row above's, not a sibling.
 *
 * NOTE: Drawn as an element, not a `::before`: the rail row's own hover
 * styles use the pseudo-elements. Solid `border` colour, not a translucent
 * one, so where it meets the guide the two do not darken each other.
 */
export const BRANCH = "relative";

/**
 * The curve of {@link BRANCH}: from above the row's middle into its icon.
 * It starts on the rail's guide; `className` moves it to another's.
 */
export function Branch({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "border-border pointer-events-none absolute start-[14px] top-[calc(50%-6px)] h-[6px] w-[10px] rounded-es-[6px] border-s border-b",
        className,
      )}
    />
  );
}

/**
 * The guide the curves leave: one hairline down from under the parent's icon
 * to where the last child's curve begins, half a row and the curve's height
 * short of the bottom.
 *
 * Goes first in the `relative` box of the children. As the rail has it (rows
 * of 26px); `className` moves it for rows of another height.
 */
export function BranchGuide({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "bg-border pointer-events-none absolute start-[14px] top-0 bottom-[19px] w-px",
        className,
      )}
    />
  );
}

import { Badge } from "#/components/ui/badge";
import { cn } from "#/lib/utils";

/**
 * Beside the option an agent recommends.
 *
 * NOTE: `accent-brand`, not `primary`: the same colour in light mode, lifted
 * in dark. The ink in it holds AA on the tint, over a chosen row too.
 */
export function RecommendedBadge({
  id,
  className,
}: {
  id?: string;
  className?: string;
}) {
  return (
    <Badge
      id={id}
      className={cn(
        "bg-accent-brand/10 h-[calc(18px*var(--lw-font-scale,1))] [line-height:calc(14px*var(--lw-font-scale,1))] rounded-[6px] px-1.5 py-0 text-[length:calc(11px*var(--lw-font-scale,1))] text-[color-mix(in_oklab,var(--accent-brand)_85%,var(--foreground))]",
        className,
      )}
    >
      Recommended
    </Badge>
  );
}

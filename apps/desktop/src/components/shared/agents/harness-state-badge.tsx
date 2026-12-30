import { Badge } from "#/components/ui/badge";
import { cn } from "#/lib/utils";

/**
 * A harness's On or Off badge: a dot and the word, emerald when on and rose
 * when off; grey and "Not installed" for a CLI that is not here, which is
 * nobody's fault. The harness list's rows and the breadcrumb's harness
 * switcher draw it.
 */
export function HarnessStateBadge({
  on,
  installed = true,
  className,
  "data-testid": testId,
}: {
  on: boolean;
  installed?: boolean;
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <Badge
      variant="secondary"
      data-testid={testId}
      className={cn(
        "h-5 gap-1.5 px-2 text-[length:calc(11px*var(--lw-font-scale,1))]",
        !installed
          ? "text-muted-foreground"
          : on
            ? "bg-tone-emerald/10 text-tone-emerald"
            : "bg-tone-rose/10 text-tone-rose",
        className,
      )}
    >
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          !installed
            ? "bg-muted-foreground/60"
            : on
              ? "bg-tone-emerald"
              : "bg-tone-rose",
        )}
        aria-hidden="true"
      />
      {!installed ? "Not installed" : on ? "On" : "Off"}
    </Badge>
  );
}

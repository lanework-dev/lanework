import { HarnessAccountState } from "#/components/shared/agents/harness-account";
import { TextSkeleton } from "#/components/shared/loading/skeletons";
import { Skeleton } from "#/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import {
  clamp,
  resetDuration,
  type UsageView,
  type UsageWindow,
  updatedText,
  usageTone,
} from "#/lib/agent-usage";
import { cn } from "#/lib/utils";
import type { AccountLabels, InstanceQuota } from "../../../../shared/accounts";
import type { HarnessAgent } from "../../../../shared/harness";
import type { ForecastWindow } from "../../../../shared/usage-forecast";

/**
 * Where an instance's limits come from: the live view for the default, this
 * page's read for the others, `"reading"` while that read runs, or null when
 * there are none.
 */
export type Limits =
  | { kind: "live"; view: UsageView }
  | { kind: "read"; quota: InstanceQuota }
  | "reading"
  | null;

/** Whether these limits could not be read because the sign-in ran out. */
export function signInExpired(limits: Limits): boolean {
  if (limits === null || limits === "reading") return false;
  return limits.kind === "live"
    ? limits.view.expired === true
    : limits.quota.failed === "expired";
}

/**
 * Who an instance is signed in as: "● Ready  Team  email" (the email
 * blurred), or why it is not. A sign-in that ran out says so in Ready's
 * place; the row then has no bars and nothing else to say.
 */
export function InstanceAccountLine({
  kind,
  who,
  signingIn,
  expired = false,
}: {
  kind: HarnessAgent;
  who: AccountLabels | null | undefined;
  signingIn: boolean;
  /** {@link signInExpired} of its limits. */
  expired?: boolean;
}) {
  if (who === undefined)
    return <TextSkeleton label="Checking the account" className="my-1" />;
  if (who?.signedIn && !(expired && signingIn))
    return (
      <HarnessAccountState
        kind={kind}
        account={who}
        expired={expired}
        className="gap-2.5 text-[length:calc(13px*var(--lw-font-scale,1))]"
      />
    );
  // A dot as Ready's: amber while it waits on Terminal, rose when signed out.
  return (
    <span className="text-muted-foreground flex items-center gap-1.5 text-[length:calc(13px*var(--lw-font-scale,1))]">
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          signingIn ? "bg-tone-amber" : "bg-tone-rose",
        )}
        aria-hidden="true"
      />
      {signingIn ? "Finish signing in in Terminal." : "Not signed in"}
    </span>
  );
}

/** An instance's 5-hour and weekly bars, or why there are none. */
export function InstanceLimits({
  limits,
  name,
  now,
  forecasts,
}: {
  limits: Limits;
  name: string;
  now: number;
  /** A line under a window's bar: when it may run out (FE-199). */
  forecasts?: Partial<Record<ForecastWindow, string>>;
}) {
  if (limits === "reading") return <InstanceLimitsSkeleton />;
  const view = limits?.kind === "live" ? limits.view : null;
  const quota = limits?.kind === "read" ? limits.quota : null;
  const fiveHour = view ? view.fiveHour : (quota?.windows["five-hour"] ?? null);
  const weekly = view ? view.weekly : (quota?.windows.weekly ?? null);
  const updated = view
    ? `${updatedText(view.at, now)}${view.stale ? " (last known)" : ""}`
    : quota
      ? updatedText(new Date(quota.at).toISOString(), now)
      : "";
  const note = view?.planNote ?? null;
  const error =
    view?.error ?? (quota?.failed ? "Could not read the usage." : null);
  if (!fiveHour && !weekly)
    return (
      <span
        className={cn(
          "text-[length:calc(13px*var(--lw-font-scale,1))]",
          error ? "text-tone-amber" : "text-muted-foreground",
        )}
      >
        {error ?? note ?? "No usage data yet"}
      </span>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-2 gap-4">
        <LimitBar
          name={name}
          label="5h"
          region="5-hour limit"
          window={fiveHour}
          forecast={forecasts?.["five-hour"]}
          updated={updated}
          now={now}
        />
        <LimitBar
          name={name}
          label="Weekly"
          region="Weekly limit"
          window={weekly}
          forecast={forecasts?.weekly}
          updated={updated}
          now={now}
        />
      </div>
      {view?.error && (
        <span
          role="alert"
          className="text-tone-amber text-[length:calc(11px*var(--lw-font-scale,1))] leading-4"
        >
          {view.error} Showing the last known usage.
        </span>
      )}
    </div>
  );
}

/**
 * One limit of one instance: how much is left, the bar filled to it, and when
 * it resets. When the numbers were read is in its tooltip.
 */
function LimitBar({
  name,
  label,
  region,
  window,
  forecast,
  updated,
  now,
}: {
  name: string;
  label: string;
  region: string;
  window: UsageWindow | null;
  forecast?: string;
  /** "Updated just now", for the tooltip. */
  updated: string;
  now: number;
}) {
  const used = window ? clamp(window.usedPercent) : null;
  const left = used === null ? null : 100 - used;
  const reset =
    window?.resetsAt == null ? null : resetDuration(window.resetsAt - now);
  const title = [
    window?.resetsAt == null
      ? null
      : `Resets ${new Date(window.resetsAt).toLocaleString()}.`,
    updated ? `${updated}.` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <section
            aria-label={region}
            className="flex min-w-0 flex-col gap-1"
          />
        }
      >
        <div className="flex items-baseline justify-between gap-2 text-[length:calc(12px*var(--lw-font-scale,1))] tabular-nums">
          <span className="text-foreground/80 shrink-0">{label}</span>
          <span
            className={cn(
              "truncate font-medium",
              used !== null && usageTone(used).text,
            )}
          >
            {left === null ? "—" : `${Math.round(left)}% left`}
          </span>
        </div>
        <div
          className="bg-foreground/10 h-1 overflow-hidden rounded-full"
          role="progressbar"
          aria-label={`${name} ${label.toLowerCase()} usage limit left`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={left === null ? undefined : Math.round(left)}
        >
          {left !== null && used !== null && (
            <span
              className={cn("block h-full rounded-full", usageTone(used).bar)}
              style={{ width: `${left}%` }}
            />
          )}
        </div>
        <span className="text-muted-foreground truncate text-[length:calc(11px*var(--lw-font-scale,1))] leading-4 tabular-nums">
          {used === null
            ? "No usage data yet"
            : reset === null
              ? "Reset time unknown"
              : reset === "now"
                ? "Resets now"
                : `Resets in ${reset}`}
        </span>
        {forecast && (
          <span className="text-tone-amber text-[length:calc(11px*var(--lw-font-scale,1))] leading-4 tabular-nums">
            {forecast}
          </span>
        )}
      </TooltipTrigger>
      {title && <TooltipContent>{title}</TooltipContent>}
    </Tooltip>
  );
}

/** The two bars' own shape, while they are read. */
export function InstanceLimitsSkeleton() {
  return (
    <div
      role="status"
      aria-label="Reading the usage"
      className="grid grid-cols-2 gap-4"
    >
      {["5h", "weekly"].map((window) => (
        <div key={window} className="flex flex-col gap-1">
          <div className="flex h-4 items-center justify-between gap-2">
            <Skeleton className="h-3 w-10" />
            <Skeleton className="h-3 w-14" />
          </div>
          <Skeleton className="h-1 w-full rounded-full" />
          <div className="flex h-4 items-center">
            <Skeleton className="h-2.5 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}

// The rows of a settings nav: Settings' own (`SettingsNav`) and a settings
// dialog's (the conductor dialog, FE-221), so the two cannot drift.
import { RAIL_ROW } from "#/components/shared/navigation/rail-hover";

/**
 * One row: icon and label. `relative` paints it over `RailHover`'s glide.
 * 28px over a line of 20px: 4px above and below, as the rail's.
 */
export const SETTINGS_NAV_ROW = `${RAIL_ROW} group relative flex h-7 items-center gap-2.5 rounded-md px-2 text-[length:calc(13px*var(--lw-font-scale,1))] leading-[round(up,20px*var(--lw-font-scale,1),4px)] transition-[background-color,scale] duration-150 ease-out active:scale-[0.98]`;

/** The open row. */
export const SETTINGS_NAV_ACTIVE = "bg-rail-active";

/** A group's heading over its rows. */
export const SETTINGS_NAV_GROUP =
  "text-muted-foreground flex min-w-0 items-center gap-2 px-2 pt-4 pb-1 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tracking-wide uppercase";

/**
 * A row's icon. The open section needs a cue beyond a faint background, and
 * colour costs nothing; a heavier label would want a 2px stroke, which the
 * icon set takes as a prop, not a class.
 */
export const SETTINGS_NAV_ICON =
  "text-muted-foreground group-[[aria-current]]:text-foreground size-4 transition-colors duration-150 ease-out";

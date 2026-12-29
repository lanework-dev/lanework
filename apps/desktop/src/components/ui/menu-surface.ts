/**
 * The one look of everything that opens over the app (FE-305): a hairline
 * rim, a wide soft shadow, one radius, and a ground that is glass or solid.
 *
 * - Glass (`MENU_SURFACE`): menus and their submenus, popovers, preview cards.
 *   `GLASS_SURFACE` is the same without the opening motion, for a surface
 *   drawn by hand.
 * - Solid (`SOLID_SURFACE`): dialogs, selects, the palette, side sheets.
 * - A small control floating over a list or a chat (`CHIP_SURFACE`).
 * - Behind anything modal: `BACKDROP`.
 *
 * A surface keeps its own size, spacing, place and, when it is a pill or a
 * sheet against an edge, its corners. `scripts/audit-surfaces.mjs` refuses one
 * with a rim, shadow, ground or backdrop of its own.
 *
 * NOTE: A local edit to vendored code, kept in `components/ui/` on purpose.
 * `popover.tsx`, `dropdown-menu.tsx`, `context-menu.tsx`, `preview-card.tsx`,
 * `select.tsx`, `dialog.tsx`, `alert-dialog.tsx` and `command.tsx` take their
 * look from here, so re-adding one with `shadcn add --overwrite` brings the
 * registry's own rim, shadow and ground back. The file still builds; the audit
 * above fails on it. Then put the import and its class back.
 */

/** The hairline around it: a ring, so it takes no room inside. */
const RIM = "ring-1 ring-foreground/12 dark:ring-foreground/15";

/** Wide and soft, with a lit top edge. */
const SHADOW =
  "shadow-[0_12px_40px_-8px_rgb(0_0_0/0.45),inset_0_1px_0_0_rgb(255_255_255/0.06)]";

/** For a chip: the wide one is heavier than the chip itself. */
const SHADOW_SMALL = "shadow-[0_6px_18px_-6px_rgb(0_0_0/0.25)]";

const RADIUS = "rounded-xl";

/**
 * A thin tint over a heavy blur: what is under it shows through, blurred.
 *
 * - The blur is on the surface itself, not on a `::before`: that one scrolled
 *   away with a long list, and the page under it showed sharp.
 * - An ancestor below full opacity, or with a filter or a mask, cuts the blur
 *   off from the page. So a glass surface never fades in; it moves.
 * - `over-page` (app.css): while the Browser tab shows a web page, which may
 *   be white in the dark theme or black in the light one, the tint is nearly
 *   solid, or the text on it could not be read.
 */
const GLASS_GROUND =
  "bg-popover/40 text-popover-foreground backdrop-blur-3xl backdrop-saturate-[1.8] dark:bg-muted/45 over-page:bg-popover/90";

const SOLID_GROUND = "bg-popover text-popover-foreground";

/**
 * How a menu, popover or select opens: a quick pop out of its trigger's side
 * (`.menu-pop`, app.css); it closes at once. `animate-none!` drops the
 * registry's tw-animate zoom and fade, in and out.
 */
export const MENU_MOTION = "menu-pop animate-none!";

/** Glass, for a floating surface drawn by hand. */
export const GLASS_SURFACE = `${RADIUS} ${RIM} ${SHADOW} ${GLASS_GROUND}`;

/** Glass that pops out of its trigger: a menu, a popover, a preview card. */
export const MENU_SURFACE = `${GLASS_SURFACE} ${MENU_MOTION}`;

/** Solid: what holds a form or a long text, or lies over one. */
export const SOLID_SURFACE = `${RADIUS} ${RIM} ${SHADOW} ${SOLID_GROUND}`;

/** A small control over a list or a chat; it brings its own corners. */
export const CHIP_SURFACE = `${RIM} ${SHADOW_SMALL} ${SOLID_GROUND}`;

/** Behind a dialog, a confirmation, the palette and a sheet. */
export const BACKDROP =
  "bg-background/45 supports-backdrop-filter:backdrop-blur-[3px]";

// How the menu bar lists what needs the person (FE-194): by kind, the most
// urgent first, each kind cut at a few rows, and the project named only when
// more than one has something waiting.
//
// NOTE: Pure. `attention.ts` gathers the items and opens them.
import type { NotificationTarget } from "../../../shared/notifications";

/**
 * What an item is, most urgent first: an agent stopped until the person
 * answers, a plan to approve, a finished run to read, a card on the board.
 */
export const ATTENTION_KINDS = ["blocked", "plan", "report", "card"] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];

const HEADERS: Record<AttentionKind, string> = {
  blocked: "Waiting for you",
  plan: "Plans to approve",
  report: "Finished runs",
  card: "Issues",
};

/** The screen that lists the rest of a kind, for "N more". */
const SCREENS = {
  blocked: "assistant",
  plan: "assistant",
  report: "inbox",
  card: "issues",
} as const satisfies Record<AttentionKind, string>;

/** The most rows one kind takes. */
const ROWS_MAX = 5;
/** The longest a label may be before the project's name. */
const LABEL_MAX = 60;
const PROJECT_MAX = 24;

export interface AttentionItem {
  key: string;
  kind: AttentionKind;
  /** The project it is in, as {@link NotificationTarget} names it. */
  project: string;
  label: string;
  target: NotificationTarget;
}

export interface AttentionRow {
  label: string;
  target: NotificationTarget;
  /** The item's key; null for "N more", which is no item. */
  key: string | null;
}

export interface AttentionSection {
  header: string;
  rows: AttentionRow[];
}

/** `text` on one line, cut at `max` characters. */
export function shorten(text: string, max = LABEL_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** A name and what it needs, where only the name is ever cut. */
export function nameAnd(name: string, needs: string): string {
  return `${shorten(name, LABEL_MAX - needs.length - 1)} ${needs}`;
}

/** How many of `items` the Dock counts: all but the cards (FE-194/D2). */
export function dockCount(items: readonly AttentionItem[]): number {
  return items.filter((item) => item.kind !== "card").length;
}

/**
 * The menu's sections for `items`, each kind in the order given.
 *
 * @param nameOf A project's name, or null when it is not known: its rows then
 *   go without one.
 */
export function attentionSections(
  items: readonly AttentionItem[],
  nameOf: (project: string) => string | null,
): AttentionSection[] {
  const several = new Set(items.map((item) => item.project)).size > 1;
  return ATTENTION_KINDS.flatMap((kind): AttentionSection[] => {
    const own = items.filter((item) => item.kind === kind);
    if (!own.length) return [];
    // One over the cap is listed: "1 more" would take the same row.
    const shown = own.length > ROWS_MAX + 1 ? ROWS_MAX : own.length;
    const rows = own.slice(0, shown).map((item): AttentionRow => {
      const name = several ? nameOf(item.project) : null;
      return {
        key: item.key,
        label: name
          ? `${item.label} (${shorten(name, PROJECT_MAX)})`
          : item.label,
        target: item.target,
      };
    });
    const next = own[shown];
    if (next)
      rows.push({
        key: null,
        label: `${own.length - shown} more`,
        target: {
          kind: "screen",
          slug: next.target.slug,
          screen: SCREENS[kind],
        },
      });
    return [{ header: HEADERS[kind], rows }];
  });
}

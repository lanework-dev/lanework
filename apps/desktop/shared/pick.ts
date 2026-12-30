// Pick (FE-280): an element of the Lanework window, copied as a cropped
// picture and a few hints, for a chat to paste.
//
// - Copying exists in dev and in the Preview only (`electron/main/pick`).
// - PASTING is in every build: the clipboard is the only bridge between the
//   Preview and the release.
//
// One clipboard entry carries three forms of the same thing:
// - `image/png`, the crop: what an app that takes pictures pastes.
// - `text/plain`, the hints one per line: what a text field pastes.
// - `text/html`, the same lines in a `<pre>`, whose `data-lw-pick` holds the
//   hints as base64 JSON. Only the composer looks for it, so any other
//   picture, an ordinary screenshot included, pastes as it always did.

/** What is known of a picked element. Every one is plain text. */
export interface PickHints {
  /** `apps/desktop/src/…/file.tsx:42`, relative to its repository. */
  source?: string;
  /** Its `data-slot`: the registry component it is. */
  slot?: string;
  /** Its `aria-label`. */
  label?: string;
  /** Its own text, not its children's. */
  text?: string;
  /** Its measurements, from Measure Layout (FE-297): see `layoutLine`. */
  layout?: string;
  classes?: string;
  /** The page of Lanework it was on. */
  route?: string;
  /** On a web page (FE-286): its address, without query and hash. */
  page?: string;
  /** On a web page: its tag's name. */
  tag?: string;
  /** On a web page: a CSS selector that finds it. */
  selector?: string;
}

export type PickHint = keyof PickHints;

/** Each hint, in the order it is shown and sent: its name and most characters. */
export const PICK_HINTS: readonly {
  key: PickHint;
  name: string;
  max: number;
}[] = [
  { key: "source", name: "Source", max: 200 },
  { key: "slot", name: "Slot", max: 60 },
  { key: "label", name: "Label", max: 120 },
  { key: "text", name: "Text", max: 200 },
  { key: "layout", name: "Layout", max: 200 },
  { key: "classes", name: "Classes", max: 400 },
  { key: "route", name: "Route", max: 200 },
  { key: "page", name: "Page", max: 300 },
  { key: "tag", name: "Tag", max: 40 },
  { key: "selector", name: "Selector", max: 300 },
];

/** A rectangle of the page in CSS pixels, as `getBoundingClientRect` gives. */
export interface PickRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const pickChannels = { copy: "pick:copy" } as const;

export interface DesktopPickApi {
  /**
   * Copy `rect` of this window as a picture, with `hints`.
   *
   * Rejects in a release build, for a rectangle outside the window, and when
   * the picture cannot be taken.
   */
  copy: (rect: PickRect, hints: PickHints) => Promise<void>;
}

/** A stamp's shape: a relative path that never climbs, and a line. */
const SOURCE = /^(?!\/)(?!.*\.\.\/)[^\s:\\]+\.[a-z]{1,8}:\d{1,6}$/;

/**
 * One line of plain text, at most `max` characters: control and invisible
 * formatting characters (a bidi override, a zero-width one) become spaces.
 */
export function plainLine(value: string, max: number): string {
  // Cut before the regex too: `value` may be of any length.
  const line = value
    .slice(0, max * 4)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim();
  const characters = [...line];
  return characters.length > max
    ? `${characters.slice(0, max - 1).join("")}…`
    : line;
}

/**
 * `value` as hints: the known ones, each one capped line of plain text.
 *
 * NOTE: Text from outside, on both ends: main gets it from the page, and the
 * composer from a clipboard any app or website can write.
 *
 * @returns null when no hint in it is usable.
 */
export function parsePickHints(value: unknown): PickHints | null {
  if (typeof value !== "object" || value === null) return null;
  const hints: PickHints = {};
  for (const { key, max } of PICK_HINTS) {
    const raw = Object.hasOwn(value, key)
      ? (value as Record<string, unknown>)[key]
      : undefined;
    if (typeof raw !== "string") continue;
    const text = plainLine(raw, max);
    if (text && (key !== "source" || SOURCE.test(text))) hints[key] = text;
  }
  return Object.keys(hints).length ? hints : null;
}

/** The hints, one `Name: value` a line. */
export function pickText(hints: PickHints): string {
  return PICK_HINTS.flatMap(({ key, name }) =>
    hints[key] ? [`${name}: ${hints[key]}`] : [],
  ).join("\n");
}

/**
 * The two lines of a picked element's card, and what find in chat looks in:
 * its name, and where it is (its source as `file:line`, else its page without
 * the scheme, else its route). Null for nowhere, or the name said again.
 */
export function pickLines(hints: PickHints): {
  name: string;
  where: string | null;
} {
  const { text, label, slot, tag, source, page, route } = hints;
  const name = text ?? label ?? slot ?? tag ?? "Picked element";
  const where =
    source?.split("/").pop() ??
    page?.replace(/^[a-z][a-z\d+.-]*:\/\//i, "").replace(/^([^/]+)\/$/, "$1") ??
    route;
  return { name, where: where && where !== name ? where : null };
}

/**
 * The hints as a message carries them, after what was typed: a fenced block,
 * so nothing in them reads as markdown, an attachment's `[name]` or a chip.
 *
 * NOTE: `@` at a word's start is escaped: a CLI reads `@path` as a file to
 * attach, and a class (`@container`) or a crafted hint must never do that.
 *
 * @param picture The name of the picture that goes with them, if one does.
 */
export function pickBlock(hints: PickHints, picture: string | null): string {
  const lines = pickText(hints).replace(/(^|\s)@/g, "$1\\@");
  return `\`\`\`text\nPicked element${picture ? `, shown in ${picture}` : ""}\n${lines}\n\`\`\``;
}

/** A picked element in a sent message, as {@link pickBlock} wrote it. */
export interface SentPick {
  hints: PickHints;
  /** The name of the picture that went with it, or null for none. */
  picture: string | null;
}

/** The fence {@link pickBlock} opens with, and the two ends of a block. */
const BLOCK_OPEN = "```text";
const BLOCK_CLOSE = "```";
const BLOCK_HEAD = /^Picked element(?:, shown in (.{1,200}))?$/u;
/** Any code fence's first line, as markdown has it. */
const FENCE = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;

/**
 * The picked element whose block starts at `lines[at]`, and the line after
 * it; null when what is there is not exactly what {@link pickBlock} writes.
 *
 * NOTE: A hint may itself read "Page: x" or "```". Neither can be taken for
 * a line of the block: a value is one line (`plainLine`) and its line starts
 * with its own name, so only the FIRST ": " of a line parts name and value,
 * and a line that is "```" alone is the end. What was read is then written
 * again and must give the same text, so nothing half-right gets through.
 */
function pickAt(
  lines: readonly string[],
  at: number,
): { pick: SentPick; next: number } | null {
  const head = lines[at] === BLOCK_OPEN && BLOCK_HEAD.exec(lines[at + 1] ?? "");
  if (!head) return null;
  const found: Record<string, string> = {};
  let end = at + 2;
  for (; end < lines.length && lines[end] !== BLOCK_CLOSE; end++) {
    const line = lines[end] ?? "";
    const split = line.indexOf(": ");
    const hint = PICK_HINTS.find(({ name }) => name === line.slice(0, split));
    if (!hint || Object.hasOwn(found, hint.key)) return null;
    found[hint.key] = line.slice(split + 2).replace(/(^|\s)\\@/g, "$1@");
  }
  const hints = parsePickHints(found);
  const picture = head[1] ?? null;
  if (!hints || (picture && plainLine(picture, 200) !== picture)) return null;
  const same =
    lines.slice(at, end + 1).join("\n") === pickBlock(hints, picture);
  return same ? { pick: { hints, picture }, next: end + 1 } : null;
}

/**
 * A sent message apart: its text without {@link pickBlock}'s blocks, and the
 * picked elements those blocks held, in order.
 *
 * Any other code block, one that only looks like ours, and one of ours inside
 * another fence stay in the text. Without a picked element it is `text` as is.
 */
export function splitPicks(text: string): { text: string; picks: SentPick[] } {
  if (!text.includes(`${BLOCK_OPEN}\nPicked element`))
    return { text, picks: [] };
  const lines = text.split("\n");
  const kept: string[] = [];
  const picks: SentPick[] = [];
  for (let at = 0; at < lines.length; ) {
    const found = pickAt(lines, at);
    if (found) {
      picks.push(found.pick);
      // The empty line that set the block apart goes with it.
      at = found.next + (lines[found.next] === "" ? 1 : 0);
      continue;
    }
    const line = lines[at++] ?? "";
    kept.push(line);
    const fence = FENCE.exec(line);
    const mark = fence?.[1] ?? fence?.[2];
    if (!mark) continue;
    const close = new RegExp(`^ {0,3}${mark[0]}{${mark.length},}[ \\t]*$`);
    while (at < lines.length) {
      const inside = lines[at++] ?? "";
      kept.push(inside);
      if (close.test(inside)) break;
    }
  }
  return picks.length
    ? { text: kept.join("\n").trim(), picks }
    : { text, picks };
}

/**
 * What a message with picked elements says, for a title or a one-line row:
 * the words alone, or "Picked element" when nothing else was typed.
 */
export function pickWords(text: string): string {
  const { text: words, picks } = splitPicks(text);
  if (!picks.length) return text;
  let said = words;
  for (const { picture } of picks)
    if (picture)
      said = said
        .replaceAll(`[${picture}] `, "")
        .replaceAll(`[${picture}]`, "");
  return said.trim() || "Picked element";
}

const MARK = "data-lw-pick";
/** Longer than any clipboard entry of ours, whose hints are capped. */
const HTML_MAX = 30_000;

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The entry's `text/html`: the readable lines, and the hints in {@link MARK}. */
export function pickHtml(hints: PickHints): string {
  const bytes = new TextEncoder().encode(JSON.stringify(hints));
  const data = btoa(String.fromCharCode(...bytes));
  return `<pre ${MARK}="${data}">${escapeHtml(pickText(hints))}</pre>`;
}

/**
 * The hints in a pasted `text/html`, or null when it is not one of ours.
 *
 * Read with a pattern, never parsed as markup.
 */
export function readPickHtml(html: string): PickHints | null {
  if (!html || html.length > HTML_MAX) return null;
  const data = /<pre data-lw-pick="([A-Za-z0-9+/=]+)">/.exec(html)?.[1];
  if (!data) return null;
  try {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    return parsePickHints(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

// How a control of an agent's page is named to the user (BE-81): the permission
// card, the phone and the chat's row all say what `controlWords` makes.
//
// NOTE: Its names are the page's, on a card that asks for consent. Each stands
// in double quotes, on one line, short, and holds no double quote itself, so
// it can read neither as Lanework's words nor as one more step.
import { visibly } from "./browser-steps";

/** A control as the page's script found it, for the user and never the agent. */
export interface PageControl {
  ref: string;
  /** Its role, one of the script's own words. */
  role: string;
  /** The words a person sees on it, or on its label; "" when there are none. */
  seen: string;
  /** What the page calls it for a screen reader, when that is not the same. */
  labelled: string;
}

/** A control as main names it, for the card and for what is checked by it. */
export interface ToldControl {
  /** What {@link controlWords} says it is. */
  words: string;
  /** Its names, whole: what is typed in it may be a secret for one of them. */
  names: string[];
}

/** What stands for a ref no control of the page has. */
export const GONE = "a control that is no longer on the page";

/** The most of one name that is shown. */
const NAME_MAX = 50;

const ROLES: Record<string, string | undefined> = {
  textbox: "field",
  searchbox: "search field",
  "search field": "search field",
  combobox: "list",
  select: "list",
  spinbutton: "number field",
  menuitem: "menu item",
  menuitemcheckbox: "menu item",
  menuitemradio: "menu item",
  treeitem: "tree item",
  radio: "option",
  clickable: "item",
};

/** All that reads as a double quote. */
const QUOTES =
  /["\u00ab\u00bb\u02ba\u02ee\u05f4\u201c-\u201f\u2033\u2036\u275d\u275e\u301d-\u301f\uff02]/g;

function quoted(name: string): string {
  const line = visibly(name)
    // The empty braille cell is drawn as a space.
    .replace(/[\s\u2800]+/g, " ")
    .replace(QUOTES, "'")
    // Marks pile up over the lines above; those of a script need few.
    .replace(/([\p{Mn}\p{Me}]{4})[\p{Mn}\p{Me}]+/gu, "$1")
    .trim();
  if (!line) return "";
  const all = Array.from(line);
  const short =
    all.length > NAME_MAX ? `${all.slice(0, NAME_MAX - 1).join("")}…` : line;
  // Isolated: a name written from right to left turns nothing after it. The
  // page cannot end it: `visibly` left none of these marks in the name.
  return `"\u2068${short}\u2069"`;
}

function ordinal(at: number): string {
  const teen = at % 100 > 10 && at % 100 < 14;
  return `${at}${(teen ? "" : ["", "st", "nd", "rd"][at % 10]) || "th"}`;
}

/**
 * `the button "Delete", labelled "Remove", 2nd of 3`.
 *
 * @param order Which one it is of those with the same words; none when they
 *   were not counted.
 */
export function controlWords(
  { ref, role, seen, labelled }: PageControl,
  { nth, of }: { nth: number; of: number } = { nth: 0, of: 0 },
): string {
  const kind =
    ROLES[role] ?? (/^[a-z][a-z -]{0,30}$/.test(role) ? role : "control");
  const shown = quoted(seen);
  const label = quoted(labelled);
  if (!shown && !label)
    return `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind} with no name (${ref})`;
  const name = shown
    ? `the ${kind} ${shown}${label ? `, labelled ${label}` : ""}`
    : `the ${kind} labelled ${label}`;
  return of > 1 ? `${name}, ${ordinal(nth)} of ${of}` : name;
}

/**
 * The marked text of main's `answer` that starts with what an act used.
 *
 * NOTE: Found by main's own words around it. Any other marked text, such as a
 * dialog's, is the page's, and may say "used:" too.
 */
function usedIn(answer: string): string {
  const blocks = [
    ...answer.matchAll(/<page (\w+)>[^\n]*\n([\s\S]*?)<\/page \1>/g),
  ];
  if (!blocks.length) return answer;
  let from = 0;
  for (const { 0: whole, 2: said = "", index } of blocks) {
    const before = answer.slice(from, index);
    from = index + whole.length;
    if (
      /^(?:Nothing the outline shows changed\.|New on the page.*:)\n$/m.test(
        before.slice(before.lastIndexOf("\n", before.length - 2) + 1),
      ) ||
      answer.startsWith("\nThe page is another one now: ", from)
    )
      return said;
  }
  return "";
}

/**
 * What main's `answer` says an act used, or the act's step `step`: the words
 * above, and in chats from before those the outline's own (`button "Save"`).
 */
export function usedWords(answer: string, step?: number): string | null {
  const start = `used${step === undefined ? "" : ` ${step}`}: `;
  const line = usedIn(answer)
    .split("\n")
    .find((one) => one.startsWith(start))
    ?.slice(start.length);
  return (
    (/^(?:an?|the) .+(?= \[e\d+\]$)/.exec(line ?? "") ??
      /^.+?(?= \[e\d+\])/.exec(line ?? ""))?.[0] ?? null
  );
}

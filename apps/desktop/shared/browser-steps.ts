// What an agent is about to do on a page, in words (BE-81): the permission
// card, the phone and the chat's row read one act and a list of them alike.
//
// NOTE: The input is as the agent sent it, before main checks it: whatever is
// not understood is shown as it is, never left out.
import { isAgentKey, STEPS_MAX } from "./browser-agent";

type Json = Record<string, unknown>;

/** One step as a person reads it. */
export interface StepWords {
  /** "Type in": the control's name goes after it, when `ref` names one. */
  does: string;
  ref: string | null;
  /** What is typed or chosen, and anything `does` leaves unsaid. */
  text: string;
}

const text = (value: unknown): string =>
  typeof value === "string"
    ? value
    : value === undefined || value === null
      ? ""
      : JSON.stringify(value);

/** Parts of an emoji and of some scripts' words, after a letter of theirs. */
const JOINS = ["\u200c", "\u200d", "\ufe0e", "\ufe0f"];

/**
 * `typed` with nothing in it unseen: what would turn the words around it, or
 * takes no room, shows as its code.
 */
export function visibly(typed: string): string {
  return typed.replace(
    /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu,
    (one, at: number) => {
      if (one === "\n" || one === "\t") return one;
      if (JOINS.includes(one) && typed.charCodeAt(at - 1) > 0x7f) return one;
      const code = (one.codePointAt(0) ?? 0).toString(16);
      return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
    },
  );
}

/**
 * What an agent types, so that it reads as nothing else: {@link visibly}, and
 * a line that ends says so.
 */
function plainly(typed: string): string {
  return visibly(typed.replace(/\r\n?|[\n\v\f\u0085\u2028\u2029]/g, "↵\n"));
}

const SCROLLS: Record<string, string | undefined> = {
  up: "Scroll up",
  down: "Scroll down",
  top: "Scroll to the top",
  bottom: "Scroll to the bottom",
};

/** `step` in words. */
export function stepWords(step: Json): StepWords {
  const ref = plainly(text(step.ref)) || null;
  const said = plainly(text(step.text));
  switch (step.do) {
    case "press":
      return { does: "Press", ref, text: said };
    case "type":
      // It takes the place of what the field held, so nothing empties it.
      return { does: step.text === "" ? "Empty" : "Type in", ref, text: said };
    case "choose":
      return { does: "Choose in", ref, text: said };
    case "key":
      return isAgentKey(said)
        ? { does: `Press ${said}${ref ? " in" : ""}`, ref, text: "" }
        : { does: `Press a key${ref ? " in" : ""}`, ref, text: said };
    case "scroll": {
      if (ref) return { does: "Scroll to", ref, text: said };
      const way = SCROLLS[said];
      return { does: way ?? "Scroll", ref, text: way ? "" : said };
    }
    default:
      return unknown(step);
  }
}

const unknown = (step: unknown): StepWords => ({
  does: "Unknown step",
  ref: null,
  text: plainly(JSON.stringify(step)),
});

/** The steps of an act's input in words, or null when it is a single one. */
export function stepsIn(input: Json): StepWords[] | null {
  const { steps } = input;
  if (!Array.isArray(steps) || !steps.length) return null;
  return steps.map((step: unknown) =>
    step && typeof step === "object" && !Array.isArray(step)
      ? stepWords(step as Json)
      : unknown(step),
  );
}

/**
 * How many steps ran of a call that stopped on the way, as main's `answer` has
 * it (`ranSaid`); null when it says nothing of that.
 *
 * NOTE: Only main's own words are read: what stands between the marks of a
 * page can be any sentence of main's.
 */
export function stepsRan(answer: string): number | null {
  const own = answer.replace(/<page (\w+)>[\s\S]*?(?:<\/page \1>|$)/g, "");
  const ran = /^Steps? 1(?: to (\d))? ran\./m.exec(own);
  return ran ? Number(ran[1] ?? 1) : null;
}

/** Whether an act's input as a permission card gets it was not cut. */
export function isWholeAct(input: string): boolean {
  try {
    JSON.parse(input);
    return true;
  } catch {
    return false;
  }
}

/** What an agent is told of an act no permission card can list whole. */
export const ACT_TOO_LONG =
  "Lanework did not ask the user: this call is too long for a permission card to list all it does. Send fewer steps, or less text, in a call.";

/** What stands for a control no page was read to name; the ref is an agent's. */
export const unnamed = (ref: string): string =>
  `control ${/^e\d+$/.test(ref) ? ref : JSON.stringify(visibly(ref))}`;

/** The most of a control's name that {@link actText} says. */
const NAME_MAX = 180;

export interface ActTextOptions {
  /** A control's name by its ref, or null. */
  nameOf: (ref: string) => string | null;
  /** Cuts secrets from the name of a control. */
  cleanName?: (name: string) => string;
  /** Cuts secrets from what goes in `ref`, with `before` on its line. */
  clean?: (text: string, before: string, ref: string | null) => string;
  /** The most characters there is room for. */
  max?: number;
}

/**
 * An act's whole input as lines of text, for where there is no card: a line a
 * step, and every step has its own, however long the others are.
 *
 * Each name and each text is cleaned alone, so nothing in one of them can take
 * a step away.
 *
 * @returns `cut` when a text or a name was shortened, or steps left out.
 */
export function actText(
  input: Json,
  {
    nameOf,
    cleanName = (one) => one,
    clean = (one) => one,
    max = Number.MAX_SAFE_INTEGER,
  }: ActTextOptions,
): { text: string; cut: boolean } {
  const steps = stepsIn(input);
  const all = steps ?? [stepWords(input)];
  let cut = false;
  const short = (one: string, room: number) => {
    if (one.length <= room) return one;
    cut = true;
    const kept = Array.from(one.slice(0, room)).slice(0, -1).join("");
    return `${kept}…`;
  };
  // Main takes no more than these: a call with more is refused.
  const listed = all.slice(0, STEPS_MAX);
  const over = all.length - listed.length;
  if (over) cut = true;
  const last = over ? `Not listed: ${over} more, so this call is refused.` : "";
  const lines = listed.map(({ does, ref, text: said }, at) => {
    const name =
      ref &&
      short(
        oneLine(cleanName((nameOf(ref) ?? unnamed(ref)).replace(ISOLATES, ""))),
        NAME_MAX,
      );
    const head = `${steps ? `${at + 1}. ` : ""}${does}${name ? ` ${name}` : ""}`;
    return { head, said: said && oneLine(clean(said, head, ref)) };
  });
  // The short texts first: what they leave is for the long ones.
  let room =
    max -
    last.length -
    lines.reduce((sum, { head }) => sum + head.length + ROOM, 0);
  const shown = new Map<number, string>();
  [...lines.entries()]
    .filter(([, { said }]) => said)
    .sort(([, a], [, b]) => a.said.length - b.said.length)
    .forEach(([at, { said }], index, { length }) => {
      const share = Math.max(8, Math.floor(room / (length - index)));
      const own = short(said, share);
      room -= own.length;
      const left = said.length - own.length + 1;
      shown.set(at, own === said ? `"${own}"` : `"${own}" (${left} more)`);
    });
  return {
    text: [
      ...lines.map(({ head }, at) =>
        shown.has(at) ? `${head}: ${shown.get(at)}` : head,
      ),
      ...(last ? [last] : []),
    ].join("\n"),
    cut,
  };
}

/** What a line needs besides its words: `: "" (1234 more)` and its end. */
const ROOM = 20;

const oneLine = (value: string) => value.replace(/\s*\n\s*/g, " ");

/**
 * The marks `controlWords` puts around a name. Off here: the phone shows every
 * hidden character as a code and warns of it, and these are Lanework's own.
 * A page's are written out before (`visibly`).
 */
const ISOLATES = /[\u2068\u2069]/g;

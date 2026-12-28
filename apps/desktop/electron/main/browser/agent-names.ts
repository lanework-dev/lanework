// Which control of a page a ref is (BE-81): what the user is told it is, and
// whether it is still that one as an act comes.
//
// NOTE: The same words are not enough. A list drawn anew by index gives the
// button of one row to the next one, with its name, on the same page.
import {
  controlWords,
  type ToldControl,
} from "../../../shared/browser-control";
import type { PageLook } from "./agent-script";

/** Where a control stands among those the outline calls the same. */
export interface Place {
  /** What a person reads around each of them, in the page's order. */
  rows: readonly string[];
  /** Which one it is, from 0. */
  at: number;
  /** Whether that was all of the page's. */
  counted: boolean;
}

/** A control, as the page's script last named it. */
export interface Named extends Place, ToldControl {
  /** Its role and name in the outline, which the agent read. */
  called: string;
  /** The words a person sees on it. */
  seen: string;
}

/** Where the control `ref` stands in `look`; null when it is not there. */
export function placeIn(
  { controls, counted }: PageLook,
  ref: string,
): Place | null {
  const own = controls.find((one) => one.ref === ref);
  if (!own) return null;
  const alike = controls.filter(({ called }) => called === own.called);
  return { rows: alike.map(({ row }) => row), at: alike.indexOf(own), counted };
}

/** The controls the agent was shown in `look`, by their refs. */
export function namesIn(look: PageLook): Map<string, Named> {
  const { controls, counted } = look;
  const shown = new Set(look.refs);
  const rows = new Map<string, string[]>();
  const alike = new Map<string, number>();
  const all = controls.map((control) => {
    const own = rows.get(control.called) ?? [];
    rows.set(control.called, own);
    own.push(control.row);
    // Counted as the user reads them: two names cut to the same are alike.
    const plain = controlWords(control);
    const nth = (alike.get(plain) ?? 0) + 1;
    alike.set(plain, nth);
    return { control, plain, nth, rows: own, at: own.length - 1 };
  });
  return new Map(
    all
      .filter(({ control }) => shown.has(control.ref))
      .map(({ control, plain, nth, rows, at }) => [
        control.ref,
        {
          called: control.called,
          seen: control.seen,
          words: controlWords(
            control,
            counted ? { nth, of: alike.get(plain) ?? 0 } : undefined,
          ),
          names: [control.seen, control.labelled].filter(Boolean),
          rows,
          at,
          counted,
        },
      ]),
  );
}

const wordsOf = (text: string) =>
  new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/** Whether what stands around it is around none of the others. */
const isAlone = ({ rows, at, counted }: Place) =>
  counted &&
  Boolean(rows[at]) &&
  rows.filter((row) => row === rows[at]).length === 1;

/**
 * Whether the control that stood at `then` is the one at `now`, both of the
 * same ref and name: the same place in the same count, or the same row wherever
 * it went.
 */
export function isSameControl(then: Place, now: Place): boolean {
  const [was, is] = [then.rows[then.at] ?? "", now.rows[now.at] ?? ""];
  if (was === is && isAlone(then) && isAlone(now)) return true;
  if (
    then.counted &&
    now.counted &&
    (then.at !== now.at || then.rows.length !== now.rows.length)
  )
    return false;
  // A page may draw nothing around it, or not yet.
  if (was === is || !was || !is) return true;
  // The list was sorted, or one went and the others moved up.
  if (then.rows.includes(is)) return false;
  // A row's own words may change, "1" to "2", but not most of those that set
  // it apart: then it is another one, which came in its place.
  const shared = then.rows.map(wordsOf);
  const own = [...wordsOf(was)].filter(
    (word) => shared.length < 2 || !shared.every((row) => row.has(word)),
  );
  const left = wordsOf(is);
  return own.filter((word) => left.has(word)).length * 2 >= own.length;
}

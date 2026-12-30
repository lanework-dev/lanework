/** What a piece of a command's output is, for its colour. */
export type OutputKind =
  | "text"
  | "muted"
  | "bad"
  | "warn"
  | "good"
  | "link"
  | "string"
  | "number";

export interface OutputSpan {
  kind: OutputKind;
  text: string;
}

/** A longer line stays plain: minified code or data, slow to match. */
const LINE_MAX = 2_000;

/** Whole words, in any case. */
const WORD = (words: string) => `(?<![\\w-])(?i:${words})(?![\\w-])`;

/** Where a path or name may start, so a long one is tried once, not per letter. */
const START = "(?<![\\w@./~-])";

/**
 * Tried in this order at each place of a line.
 *
 * NOTE: Not Shiki's `log` grammar: it knows only upper-case levels, and the
 * app's themes draw its ERROR in green.
 */
const RULES: [OutputKind, string][] = [
  // What a runner prints before the command it runs: `$ vite`, `> vite`.
  ["muted", "^\\s*[$>](?= )"],
  ["link", "\\bhttps?://[^\\s\"'<>)\\]]+"],
  [
    "muted",
    "\\b\\d{4}-\\d{2}-\\d{2}(?:[T ]\\d{2}:\\d{2}(?::\\d{2}(?:[.,]\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?",
  ],
  ["muted", "\\b\\d{1,2}:\\d{2}:\\d{2}(?:[.,]\\d+)?\\b"],
  // Nothing wrong is no alarm: "0 errors", "0 fail".
  ["muted", WORD("(?:0|no) (?:errors?|warnings?|fail(?:ed|ures?|ing)?)")],
  ["string", '"[^"]*"'],
  ["string", "(?<!\\w)'[^']*'"],
  // A place in a file; a bare path or file name is only stepped over, so
  // `error.ts` is no error.
  ["link", `${START}[\\w@./~-]+\\.[A-Za-z]\\w*:\\d+(?::\\d+)?`],
  ["bad", "\\b[A-Z]\\w*(?:Error|Exception)\\b"],
  [
    "text",
    `${START}(?:[\\w@.~-]*/[\\w@./~+-]*|[A-Za-z_@][\\w@-]*(?:\\.[\\w-]+)+)`,
  ],
  ["bad", `[✗✘✖]|${WORD("errors?|fail(?:ed|ures?|ing)?|fatal|panic(?:ked)?")}`],
  ["warn", `⚠|${WORD("warn(?:ings?)?|deprecated")}`],
  ["good", `[✓✔]|${WORD("pass(?:ed|ing)?|ok|success(?:ful|fully)?|done")}`],
  ["number", "(?<![\\w.-])\\d+(?:\\.\\d+)*(?:%|[A-Za-z]{1,2})?(?!\\w)"],
];

const PATTERN = new RegExp(
  RULES.map(([, source]) => `(${source})`).join("|"),
  "g",
);

/** One line of output in pieces that add up to it, nothing left out. */
export function outputSpans(line: string): OutputSpan[] {
  if (line.length > LINE_MAX) return [{ kind: "text", text: line }];
  const spans: OutputSpan[] = [];
  const push = (kind: OutputKind, text: string) => {
    const last = spans.at(-1);
    if (last?.kind === kind) last.text += text;
    else if (text) spans.push({ kind, text });
  };
  let end = 0;
  for (const match of line.matchAll(PATTERN)) {
    push("text", line.slice(end, match.index));
    const rule = RULES.findIndex((_, at) => match[at + 1] !== undefined);
    push(RULES[rule]?.[0] ?? "text", match[0]);
    end = match.index + match[0].length;
  }
  push("text", line.slice(end));
  return spans;
}

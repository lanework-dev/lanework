// FE-235: a Bash command laid out to be read, never to be run.
//
// `displayCommand` cuts the text into steps at the top-level `&&`, `||`, `;`
// and newlines, finds the commit message of a `git commit` and names what a
// git/gh/mise step does when it is risky. It only ever returns offsets into
// the original text: each step's `text` plus its `sep` joined, in order, is the
// input character for character. It never runs a shell and never expands
// `$VAR`, globs or `~`. What it cannot read with confidence (an unclosed
// quote, a heredoc without its end marker, a `$( )` that never closes, text
// over COMMAND_DISPLAY_MAX) comes back as `ok: false` with one verbatim step.
//
// It also says which files a step changes (FE-300), from the step's own words
// and only when they are all literal: {@link CommandStep.files}.
//
// The permission matcher (`electron/main/permissions/matcher.ts`) has its own
// splitter and decides what is allowed; this one decides nothing.

/** Longer commands are not parsed: shown as one verbatim block. */
export const COMMAND_DISPLAY_MAX = 4000;

/**
 * The commit message of a `git commit -F - <<EOF` step: the heredoc body,
 * `start..end` being the lines between the opener's line and the end
 * marker's line. The step shows its opener before it and the end marker
 * after it. A `-m` message has none: the step's text already holds it.
 */
export interface CommandMessage {
  start: number;
  end: number;
  text: string;
}

/**
 * What a stretch of a commit message is, for colour only. Every kind is
 * drawn as the text it is: nothing is rendered, hidden or unescaped.
 */
export type SpanKind =
  | "text"
  | "type" // `feat(scope)!:` of a conventional subject
  | "heading" // a `# ` line
  | "bullet" // the `-` or `*` of a list line
  | "code" // a `backtick span`
  | "bold" // a `**bold**` span, markers included
  | "key" // `Co-Authored-By:` of a trailer line
  | "value"; // the rest of a trailer line

/**
 * `input.slice(start, end)`; a step's spans are in order and contiguous, but
 * for the leading tabs a `<<-` drops and for what stands between two `-m`.
 * Joined by {@link messageText}, they are the message.
 */
export interface MessageSpan {
  start: number;
  end: number;
  kind: SpanKind;
  /** The first of a later `-m`: git puts an empty line before it. */
  paragraph?: true;
}

/** What git puts between the messages of two `-m`. */
export const PARAGRAPH = "\n\n";

/** The commit message `spans` make of `input`. */
export const messageText = (input: string, spans: MessageSpan[]): string =>
  spans
    .map(
      (span) =>
        (span.paragraph ? PARAGRAPH : "") + input.slice(span.start, span.end),
    )
    .join("");

/**
 * What a `git add` step stages, read from its words (FE-235). `paths` are
 * literal; `all` is `.`, `-A`, `-u` and friends with no narrower path; `glob`
 * names a pattern that only git can expand.
 */
export type AddTarget =
  /** `update`: `-u`, which never stages an untracked file. */
  | { kind: "paths"; paths: string[]; update?: true }
  | { kind: "all"; update?: true }
  | { kind: "glob"; paths: string[] };

/**
 * What a step does to files (FE-300), read from its words. `write` is a `>`:
 * whether the file exists already is not known here.
 */
export interface FileChange {
  does:
    | "edit"
    | "write"
    | "append"
    | "delete"
    | "move"
    | "copy"
    | "touch"
    | "truncate"
    | "link";
  /** As written, each safe to stand in a title ({@link nameable}). */
  paths: string[];
  /** Where a `move`, `copy` or `link` goes. */
  to?: string;
  /** The program that makes the change when the verb does not say it. */
  by?: string;
  /** A path may be a folder. */
  folders?: true;
}

export interface CommandStep {
  /** Offsets into the input: `text` is `input.slice(start, end)`. */
  start: number;
  end: number;
  text: string;
  /**
   * What follows the step up to the next one: whitespace, the operator and
   * the whitespace after it. Empty after a fallback's only step.
   */
  sep: string;
  /** Short labels for what the step does when it matters: "push", "deploy". */
  risk: string[];
  message?: CommandMessage;
  /**
   * The commit message cut into coloured ranges: the heredoc body when
   * `message` is set, else what each of the step's `-m` holds: the inside of
   * its quotes, or the body of its `"$(cat <<'EOF' … )"`. Absent when one is
   * anything odder (`$'…'`, a variable): plain text.
   */
  spans?: MessageSpan[];
  /**
   * The paths a `git commit` names, when each is read with confidence and
   * `flags` is set: git then commits those alone, as they are on disk, whatever
   * is staged. Relative as {@link CommandStep.add}'s are. A commit whose paths
   * are not read so has them in `flags`.
   */
  only?: AddTarget;
  /** Set for a `git` step: its subcommand and first positional argument. */
  git?: { sub: string; arg?: string };
  /**
   * The branch a plain `git switch -c` or `git checkout -b` makes. `plain`:
   * its name is all the step says, so a card that names it may leave the line
   * out; a start point or `--track` is not.
   */
  branch?: { name: string; plain: boolean };
  /**
   * Set for a plain `git add` read with confidence. Its paths are relative to
   * {@link CommandDisplay.folder}, or with none to where the command starts;
   * after any other `cd` it is left off.
   */
  add?: AddTarget;
  /**
   * What the step does beyond its plain form ({@link extraFlags}), set with
   * `add` or `spans` when the step's whole text is accounted for: a card may
   * then show the paths or the message in the step's place, flags as labels.
   */
  flags?: string[];
  /**
   * A leading `cd` whose folder is {@link CommandDisplay.folder}, or a leading
   * `set -e`, `-u` or `-o pipefail`: a card that names the folder may leave
   * its line out.
   */
  lead?: true;
  /** Something else may run inside this git step: a pipe, `&` or `$( )`. */
  mixed?: true;
  /**
   * A plain read of git state (log, status, diff…): a card may leave its line
   * out when something else is shown ({@link layoutSteps}).
   */
  readOnly?: true;
  /**
   * The files the step changes; null when it may change some that cannot be
   * said for sure; absent when none was seen, which is no promise.
   */
  files?: FileChange | null;
}

export interface CommandDisplay {
  /** False: not read with confidence; one verbatim step holds everything. */
  ok: boolean;
  steps: CommandStep[];
  /**
   * Where the command moves before its first step: the literal path of a
   * leading `cd`, as written; a leading `~` is the home folder.
   */
  folder?: string;
}

class Unreadable extends Error {}

function fail(): never {
  throw new Unreadable();
}

const SPACE = /[ \t\r\n]/;

interface Heredoc {
  marker: string;
  /** `<<-`: leading tabs of a body line (and the marker's) do not count. */
  strip: boolean;
  /** A quoted marker: the shell expands nothing in the body. */
  quoted: boolean;
  bodyStart: number;
  /** Where the end marker's line starts. */
  bodyEnd: number;
  /** Where the end marker's line ends. */
  markerEnd: number;
}

function skipSingle(t: string, i: number): number {
  const j = t.indexOf("'", i + 1);
  if (j < 0) fail();
  return j + 1;
}

function skipTick(t: string, i: number): number {
  let k = i + 1;
  while (k < t.length) {
    if (t[k] === "\\") k += 2;
    else if (t[k] === "`") return k + 1;
    else k++;
  }
  return fail();
}

function skipDouble(t: string, i: number): number {
  let k = i + 1;
  while (k < t.length) {
    const c = t[k];
    if (c === "\\") k += 2;
    else if (c === '"') return k + 1;
    else if (c === "$" && t[k + 1] === "(") k = skipParen(t, k + 1);
    else if (c === "$" && t[k + 1] === "{") k = skipBrace(t, k + 1);
    else if (c === "`") k = skipTick(t, k);
    else k++;
  }
  return fail();
}

/** `i` at `{` of `${`: the index after its `}`. */
function skipBrace(t: string, i: number): number {
  let k = i + 1;
  while (k < t.length) {
    const c = t[k];
    if (c === "\\") k += 2;
    else if (c === "'") k = skipSingle(t, k);
    else if (c === '"') k = skipDouble(t, k);
    else if (c === "$" && t[k + 1] === "{") k = skipBrace(t, k + 1);
    else if (c === "}") return k + 1;
    else k++;
  }
  return fail();
}

/** `<<`, `<<-` and the delimiter word at `i`; null for a here-string (`<<<`). */
function readOpener(
  t: string,
  i: number,
): (Pick<Heredoc, "marker" | "strip" | "quoted"> & { next: number }) | null {
  if (t[i + 2] === "<") return null;
  let k = i + 2;
  const strip = t[k] === "-";
  if (strip) k++;
  while (t[k] === " " || t[k] === "\t") k++;
  let marker = "";
  const first = k;
  while (k < t.length && !SPACE.test(t[k]) && !";&|<>()".includes(t[k])) {
    const c = t[k];
    if (c === "'" || c === '"') {
      const j = t.indexOf(c, k + 1);
      if (j < 0) fail();
      marker += t.slice(k + 1, j);
      k = j + 1;
    } else if (c === "\\") {
      if (k + 1 >= t.length) fail();
      marker += t[k + 1];
      k += 2;
    } else {
      marker += c;
      k++;
    }
  }
  if (k === first || marker === "") fail();
  const quoted = /['"\\]/.test(t.slice(first, k));
  return { marker, strip, quoted, next: k };
}

/**
 * The bodies of the pending heredocs, which begin at `from` (just after the
 * newline that ends the opener's line). Returns the end of the last marker's
 * line.
 */
function readBodies(t: string, from: number, pending: Heredoc[]): number {
  let at = from;
  let end = from;
  for (const h of pending) {
    h.bodyStart = at;
    let ls = at;
    for (;;) {
      if (ls > t.length) fail();
      const nl = t.indexOf("\n", ls);
      const le = nl < 0 ? t.length : nl;
      const line = t.slice(ls, le);
      if ((h.strip ? line.replace(/^\t+/, "") : line) === h.marker) {
        h.bodyEnd = ls;
        h.markerEnd = le;
        end = le;
        at = le + 1;
        break;
      }
      if (nl < 0) fail();
      ls = nl + 1;
    }
  }
  pending.length = 0;
  return end;
}

/** `i` at `(`: the index after its matching `)`, heredocs and quotes inside. */
function skipParen(t: string, i: number): number {
  let depth = 1;
  let k = i + 1;
  const pending: Heredoc[] = [];
  while (k < t.length) {
    const c = t[k];
    if (c === "\\") k += 2;
    else if (c === "'") k = skipSingle(t, k);
    else if (c === '"') k = skipDouble(t, k);
    else if (c === "`") k = skipTick(t, k);
    else if (c === "$" && t[k + 1] === "{") k = skipBrace(t, k + 1);
    else if (c === "<" && t[k + 1] === "<") {
      const opener = readOpener(t, k);
      if (opener) {
        pending.push({
          marker: opener.marker,
          strip: opener.strip,
          quoted: opener.quoted,
          bodyStart: 0,
          bodyEnd: 0,
          markerEnd: 0,
        });
        k = opener.next;
      } else k += 3;
    } else if (c === "\n" && pending.length) k = readBodies(t, k + 1, pending);
    else if (c === "#" && (k === 0 || SPACE.test(t[k - 1]))) {
      while (k < t.length && t[k] !== "\n") k++;
    } else if (c === "(") {
      depth++;
      k++;
    } else if (c === ")") {
      depth--;
      k++;
      if (depth === 0) return k;
    } else k++;
  }
  return fail();
}

interface Cut {
  start: number;
  end: number;
  sep: string;
  heredocs: Heredoc[];
}

function operatorAt(t: string, k: number): number {
  if (t.startsWith("&&", k) || t.startsWith("||", k)) return 2;
  if (t[k] === ";") return 1;
  return 0;
}

/** Cuts the text into steps at the top level, or throws {@link Unreadable}. */
function cut(t: string): Cut[] {
  const cuts: Cut[] = [];
  const n = t.length;
  let start = 0;
  let heredocs: Heredoc[] = [];
  const pending: Heredoc[] = [];
  let k = 0;
  if (operatorAt(t, 0)) fail();

  const close = (boundary: number) => {
    let end = boundary;
    while (end > start && SPACE.test(t[end - 1]) && t[end - 1] !== "\n") end--;
    let q = boundary;
    let operator = operatorAt(t, q);
    q += operator;
    while (q < n && SPACE.test(t[q])) q++;
    if (!operator) {
      operator = operatorAt(t, q);
      q += operator;
      while (q < n && SPACE.test(t[q])) q++;
    }
    if (end === start) fail();
    cuts.push({ start, end, sep: t.slice(end, q), heredocs });
    heredocs = [];
    if (q < n && operatorAt(t, q)) fail();
    start = q;
    k = q;
  };

  while (k < n) {
    const c = t[k];
    if (c === "\\") k += 2;
    else if (c === "'") k = skipSingle(t, k);
    else if (c === '"') k = skipDouble(t, k);
    else if (c === "`") k = skipTick(t, k);
    else if (c === "$" && t[k + 1] === "(") k = skipParen(t, k + 1);
    else if (c === "$" && t[k + 1] === "{") k = skipBrace(t, k + 1);
    else if (c === "(") k = skipParen(t, k);
    else if (c === "#" && (k === 0 || SPACE.test(t[k - 1]))) {
      while (k < n && t[k] !== "\n") k++;
    } else if (c === "<" && t[k + 1] === "<") {
      const opener = readOpener(t, k);
      if (opener) {
        const h: Heredoc = {
          marker: opener.marker,
          strip: opener.strip,
          quoted: opener.quoted,
          bodyStart: 0,
          bodyEnd: 0,
          markerEnd: 0,
        };
        pending.push(h);
        heredocs.push(h);
        k = opener.next;
      } else k += 3;
    } else if (c === "\n") {
      if (pending.length) k = readBodies(t, k + 1, pending);
      else {
        close(k);
        if (k >= n) break;
      }
    } else if (operatorAt(t, k)) {
      // A step whose heredoc body comes after the operator reads out of order.
      if (pending.length) fail();
      close(k);
    } else k++;
  }
  if (pending.length) fail();
  let end = n;
  while (end > start && SPACE.test(t[end - 1])) end--;
  if (end === start) {
    if (start === 0) fail();
    // The text ends on a separator: it already holds the trailing whitespace.
    return cuts;
  }
  cuts.push({ start, end, sep: t.slice(end), heredocs });
  return cuts;
}

interface Word {
  start: number;
  end: number;
  value: string;
}

function unescapeDouble(inner: string): string {
  return inner.replace(/\\([\s\S])/g, (all, c: string) =>
    c === "\n" ? "" : '"\\$`'.includes(c) ? c : all,
  );
}

/**
 * The words of a command up to its first pipe, `&`, or redirect, quotes
 * removed. Nothing is expanded: `$HOME` stays `$HOME`.
 */
function words(t: string, from: number, to: number): Word[] {
  const out: Word[] = [];
  let k = from;
  for (;;) {
    while (k < to && (SPACE.test(t[k]) || t.startsWith("\\\n", k)))
      k += t[k] === "\\" ? 2 : 1;
    if (k >= to || "|&<>".includes(t[k])) return out;
    if (t[k] === "#") return out;
    const start = k;
    let value = "";
    let quoted = false;
    while (k < to && !SPACE.test(t[k]) && !"|&<>;".includes(t[k])) {
      const c = t[k];
      if (c === "\\") {
        if (t[k + 1] !== "\n") value += t[k + 1] ?? "";
        k += 2;
      } else if (c === "'") {
        const j = skipSingle(t, k);
        value += t.slice(k + 1, j - 1);
        k = j;
        quoted = true;
      } else if (c === '"') {
        const j = skipDouble(t, k);
        value += unescapeDouble(t.slice(k + 1, j - 1));
        k = j;
        quoted = true;
      } else {
        value += c;
        k++;
      }
    }
    // `2>&1`: the digit belongs to the redirect, not to the arguments.
    if (!quoted && /^\d+$/.test(value) && "<>".includes(t[k] ?? "")) continue;
    if (k === start) return out;
    out.push({ start, end: k, value });
  }
}

const PUSH_VALUE_FLAGS = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

const isFlag = (v: string) => v.startsWith("-") && v !== "-";
/** A short-flag cluster such as `-fd`: holds the letter `ch`. */
const cluster = (v: string, ch: string) =>
  /^-[A-Za-z]+$/.test(v) && v.includes(ch);

/** `-m`, `-am`, `--message`: the next word is a commit message. */
const takesMessage = (v: string) =>
  v === "--message" || (/^-[A-Za-z]*m$/.test(v) && !v.startsWith("--"));
const takesFile = (v: string) =>
  v === "--file" || (/^-[A-Za-z]*F$/.test(v) && !v.startsWith("--"));
/**
 * A short flag of `git commit` with its value attached (`-mfix`, `-S<key>`):
 * its letters are not flags, and the next word is not its message.
 */
const holdsValue = (v: string) => /^-(?!-)[^-]*?[mFSCctu]./.test(v);

function gitLabels(args: Word[]): {
  risk: string[];
  sub: string;
  rest: Word[];
} {
  let i = 0;
  while (i < args.length) {
    const v = args[i].value;
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(v))
      i += 2;
    else if (isFlag(v)) i++;
    else break;
  }
  const sub = args[i]?.value ?? "";
  const rest = args.slice(i + 1);
  const values = rest.map((w) => w.value);
  const risk: string[] = [];
  if (sub === "push") {
    let force = false;
    let tags = false;
    let del = false;
    for (let j = 0; j < values.length; j++) {
      const v = values[j];
      if (PUSH_VALUE_FLAGS.has(v)) j++;
      else if (isFlag(v)) {
        if (v === "--force" || v.startsWith("--force-") || cluster(v, "f"))
          force = true;
        if (v === "--tags" || v === "--follow-tags") tags = true;
        if (v === "--delete" || (!v.startsWith("--") && cluster(v, "d")))
          del = true;
      } else {
        if (v.startsWith("+")) force = true;
        if (v.startsWith(":") && v.length > 1) del = true;
      }
    }
    risk.push("push");
    if (force) risk.push("force push");
    if (tags) risk.push("tag");
    if (del) risk.push("branch delete");
  } else if (sub === "tag") risk.push("tag");
  else if (sub === "reset") {
    if (values.includes("--hard")) risk.push("reset --hard");
  } else if (sub === "clean") {
    if (values.some((v) => v === "--force" || cluster(v, "f")))
      risk.push("clean -f");
  } else if (sub === "branch") {
    if (
      values.some(
        (v) =>
          v === "--delete" ||
          (!v.startsWith("--") && /^-[A-Za-z]*[dD]/.test(v)),
      )
    )
      risk.push("branch delete");
  } else if (
    sub === "rebase" ||
    sub === "filter-branch" ||
    sub === "filter-repo"
  )
    risk.push("rewrites history");
  else if (sub === "commit") {
    for (let j = 0; j < values.length; j++) {
      const v = values[j];
      if (v === "--") break;
      if (takesMessage(v) || takesFile(v)) j++;
      else if (v === "--amend") {
        risk.push("rewrites history");
        break;
      }
    }
  }
  return { risk, sub, rest };
}

/**
 * The message of a `git commit -F - <<EOF` step: the heredoc body. A `-m`
 * message has no block of its own; the step's text already holds it.
 */
function messageOf(
  t: string,
  rest: Word[],
  heredocs: Heredoc[],
): CommandMessage | undefined {
  if (heredocs.length !== 1) return undefined;
  let stdin = false;
  for (let j = 0; j < rest.length; j++) {
    const v = rest[j].value;
    if (v === "--") break;
    if (takesFile(v)) {
      if (rest[j + 1]?.value === "-") stdin = true;
      j++;
    } else if (takesMessage(v)) j++;
    else if (v === "-F-" || v === "--file=-") stdin = true;
  }
  if (!stdin) return undefined;
  const h = heredocs[0];
  return {
    start: h.bodyStart,
    end: h.bodyEnd,
    text: t.slice(h.bodyStart, h.bodyEnd),
  };
}

const TRAILER_KEYS =
  /^(co-authored-by|signed-off-by|assisted-by|reviewed-by|acked-by|tested-by|reported-by|suggested-by|helped-by|cc)$/i;
const SUBJECT = /^[A-Za-z]+(\([^()\s]*\))?!?:(?=\s)/;
const INLINE = /`[^`\n]+`|\*\*[^*\n]+\*\*/g;

/**
 * Cuts `t.slice(from, to)` into coloured ranges that join back into it. Line
 * breaks stay in `text` ranges; nothing is unescaped (`\n` and `\"` are just
 * characters here).
 *
 * @param strip Leaves out each line's leading tabs, as `<<-` does.
 * @param later A message of a later `-m`: it holds no subject.
 */
export function messageSpans(
  t: string,
  from: number,
  to: number,
  strip = false,
  later = false,
): MessageSpan[] {
  const out: MessageSpan[] = [];
  const push = (start: number, end: number, kind: SpanKind) => {
    if (end <= start) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind && last.end === start && kind === "text")
      last.end = end;
    else out.push({ start, end, kind });
  };
  const inline = (start: number, end: number) => {
    const line = t.slice(start, end);
    let at = 0;
    for (const m of line.matchAll(INLINE)) {
      const i = m.index ?? 0;
      push(start + at, start + i, "text");
      push(
        start + i,
        start + i + m[0].length,
        m[0][0] === "`" ? "code" : "bold",
      );
      at = i + m[0].length;
    }
    push(start + at, end, "text");
  };
  let ls = from;
  let first = !later;
  while (ls < to) {
    while (strip && ls < to && t[ls] === "\t") ls++;
    const nl = t.indexOf("\n", ls);
    const le = nl < 0 || nl >= to ? to : nl;
    const line = t.slice(ls, le);
    const subject = first ? line.match(SUBJECT) : null;
    const bullet = line.match(/^(\s*)([-*])(?=\s)/);
    const trailer = first ? null : line.match(/^([A-Za-z][A-Za-z-]*):(?=\s|$)/);
    if (subject) {
      push(ls, ls + subject[0].length, "type");
      inline(ls + subject[0].length, le);
    } else if (/^#{1,6}\s/.test(line)) push(ls, le, "heading");
    else if (bullet) {
      push(ls, ls + bullet[1].length, "text");
      push(ls + bullet[1].length, ls + bullet[0].length, "bullet");
      inline(ls + bullet[0].length, le);
    } else if (trailer && TRAILER_KEYS.test(trailer[1])) {
      push(ls, ls + trailer[0].length, "key");
      push(ls + trailer[0].length, le, "value");
    } else inline(ls, le);
    // The line break itself.
    push(le, Math.min(le + 1, to), "text");
    ls = le + 1;
    first = false;
  }
  return out;
}

/** Where a commit's message stands in the text. */
interface Region {
  start: number;
  end: number;
  /** Its lines lose their leading tabs (`<<-`). */
  strip?: boolean;
}

/** Whether the shell hands a heredoc's body on as it is written. */
const literalBody = (t: string, h: Heredoc): boolean =>
  h.quoted || !/[$`\\]/.test(t.slice(h.bodyStart, h.bodyEnd));

/**
 * The body of a word that is only `"$(cat <<'EOF' … EOF)"`, without the line
 * breaks at its end, which `$( )` drops; undefined when anything else runs
 * in it or the shell would change the body.
 */
function catMessage(t: string, word: Word): Region | undefined {
  const head = /^"\$\([ \t\n]*cat[ \t]+(?=<<)/.exec(
    t.slice(word.start, word.end),
  );
  if (!head) return undefined;
  const at = word.start + head[0].length;
  const opener = readOpener(t, at);
  const line = opener && /^[ \t]*\n/.exec(t.slice(opener.next, word.end));
  if (!opener || !line) return undefined;
  const { next, ...marked } = opener;
  const h: Heredoc = { ...marked, bodyStart: 0, bodyEnd: 0, markerEnd: 0 };
  readBodies(t, next + line[0].length, [h]);
  if (!/^\s*\)"$/.test(t.slice(h.markerEnd, word.end))) return undefined;
  if (!literalBody(t, h)) return undefined;
  let end = h.bodyEnd;
  while (end > h.bodyStart && t[end - 1] === "\n") end--;
  return { start: h.bodyStart, end, strip: h.strip };
}

/**
 * What each of a step's `-m` holds, in order; undefined when there is none or
 * one of them cannot be read: the card would show a part as the whole.
 */
function inlineMessages(t: string, rest: Word[]): Region[] | undefined {
  const found: Region[] = [];
  for (let j = 0; j < rest.length; j++) {
    const v = rest[j].value;
    if (v === "--") break;
    if (takesFile(v)) j++;
    else if (takesMessage(v) && !holdsValue(v)) {
      const region = rest[j + 1] && quotedMessage(t, rest[j + 1]);
      if (!region) return undefined;
      found.push(region);
      j++;
    } else if (v.startsWith("--message=") || holdsValue(v)) return undefined;
  }
  return found.length ? found : undefined;
}

/**
 * What one message word holds, as offsets: the inside of its quotes, or the
 * body of {@link catMessage}. Undefined for an unquoted or mixed word, `$'…'`,
 * or a double quoted text that expands something else (`$VAR`, `$( )`,
 * backticks).
 */
function quotedMessage(t: string, found: Word): Region | undefined {
  const q = t[found.start];
  try {
    if (q === "'") {
      if (skipSingle(t, found.start) !== found.end) return undefined;
    } else if (q === '"') {
      if (skipDouble(t, found.start) !== found.end) return undefined;
      const body = catMessage(t, found);
      if (body) return body;
      const inner = t.slice(found.start + 1, found.end - 1);
      if (/(^|[^\\])(\\\\)*[$`]/.test(inner)) return undefined;
    } else return undefined;
  } catch {
    return undefined;
  }
  return { start: found.start + 1, end: found.end - 1 };
}

const ADD_ALL = new Set(["-A", "--all", "-u", "--update"]);
const ADD_QUIET = new Set([
  "--force",
  "--verbose",
  "--dry-run",
  "--intent-to-add",
  "--sparse",
  "--renormalize",
  "--ignore-errors",
  "--no-all",
]);

/** Whether a word holds a `{` or `}` the shell reads: `{a,b}` is two paths. */
const holdsBrace = (t: string, { start, end }: Word): boolean =>
  /[{}]/.test(
    t.slice(start, end).replace(/\\[\s\S]|'[^']*'|"(\\[\s\S]|[^"\\])*"/g, ""),
  );

/**
 * What a `git add` step stages; null for anything odd (`-p`, `-C dir`,
 * `FOO=1 git add`, a `$VAR`, `{a,b}`, `~` or `:(magic)` path, an unknown flag,
 * no path at all). `all`: `.`, or `-A`/`-u` with no path. A path with `*`, `?`
 * or `[` is a `glob`, which only git can expand.
 */
export function addTarget(text: string): AddTarget | null {
  let all: Word[];
  try {
    all = words(text, 0, text.length);
  } catch {
    return null;
  }
  return addTargetOf(text, all);
}

function addTargetOf(t: string, all: Word[]): AddTarget | null {
  if (all[0]?.value !== "git" || all[1]?.value !== "add") return null;
  let everything = false;
  let updating = false;
  let adding = false;
  let dashdash = false;
  const paths: string[] = [];
  for (const word of all.slice(2)) {
    const v = word.value;
    if (!dashdash && v === "--") dashdash = true;
    else if (!dashdash && isFlag(v)) {
      if (ADD_ALL.has(v)) {
        everything = true;
        if (v === "-u" || v === "--update") updating = true;
        else adding = true;
      } else if (ADD_QUIET.has(v) || /^-[fvnN]+$/.test(v)) continue;
      else return null;
    } else {
      if (!v || /[$`]/.test(v) || v.startsWith("~") || v.startsWith(":"))
        return null;
      if (holdsBrace(t, word)) return null;
      paths.push(v);
    }
  }
  // `-u` stages changes to tracked files only: untracked files are never
  // added. With `-A` beside it, the add-everything flag decides.
  const update = updating && !adding;
  if (!paths.length)
    return everything ? { kind: "all", ...(update ? { update } : {}) } : null;
  return targetOf(paths, update);
}

/** What literal paths name, a `.` being everything in the folder. */
function targetOf(paths: string[], update: boolean): AddTarget {
  const mark = update ? { update: true as const } : {};
  if (paths.some((x) => x === "." || x === "./"))
    return { kind: "all", ...mark };
  if (paths.some((x) => /[*?[]/.test(x))) return { kind: "glob", paths };
  return { kind: "paths", paths, ...mark };
}

/**
 * What the paths of a `git commit` name; null with none, or when one word is
 * not read for sure. Every flag must be known to take no value, or a value
 * (`--author "A B"`) would pass for a path; `-a`, `-i` and the like change what
 * the paths mean.
 */
function commitOnly(t: string, rest: Word[]): AddTarget | null {
  const paths: string[] = [];
  let dashdash = false;
  for (let j = 0; j < rest.length; j++) {
    const { value: v } = rest[j];
    if (dashdash || !isFlag(v)) {
      if (!v || v === "-" || /[$`]/.test(v) || /^[~:]/.test(v)) return null;
      if (holdsBrace(t, rest[j])) return null;
      paths.push(v);
    } else if (v === "--") dashdash = true;
    else if (v === "--message" || /^-[qnsS]*m$/.test(v)) {
      if (holdsValue(v)) return null;
      j++;
    } else if (v === "-F" || v === "--file") {
      if (rest[++j]?.value !== "-") return null;
    } else if (
      v !== "-F-" &&
      v !== "--file=-" &&
      v !== "--quiet" &&
      (v === "--all" || !(v in COMMIT_LONG)) &&
      !/^-[qns]*S?$/.test(v)
    )
      return null;
  }
  // What it commits is in the index or in HEAD: never an untracked file.
  return paths.length ? targetOf(paths, true) : null;
}

const ADD_LABEL: Record<string, string> = {
  A: "all (-A)",
  u: "update (-u)",
  f: "force (-f)",
  v: "verbose",
  n: "dry run",
  N: "intent to add",
};
const ADD_LONG: Record<string, string> = {
  "--all": ADD_LABEL.A,
  "--update": ADD_LABEL.u,
  "--force": ADD_LABEL.f,
  "--verbose": ADD_LABEL.v,
  "--dry-run": ADD_LABEL.n,
  "--intent-to-add": ADD_LABEL.N,
};
const COMMIT_LABEL: Record<string, string> = {
  a: "all (-a)",
  n: "no-verify",
  s: "signoff",
  S: "gpg sign",
};
const COMMIT_LONG: Record<string, string> = {
  "--amend": "amend",
  "--all": COMMIT_LABEL.a,
  "--no-verify": "no-verify",
  "--signoff": "signoff",
  "--allow-empty": "allow empty",
  "--no-edit": "no-edit",
  "--no-gpg-sign": "no gpg sign",
};

/**
 * What a plain `git add` or `git commit` step does beyond its plain form,
 * as short labels, so a card that stands a Files or Commit message block in
 * its place hides no flag that changes what runs (FE-235, D8). Plain is
 * `git add [--] <paths>` and `git commit [-q] -m <msg>` or `-F -`.
 *
 * - add: `-A` "all (-A)", `-u` "update (-u)", `-f` "force (-f)", `-v`
 *   "verbose", `-n` "dry run", `-N` "intent to add".
 * - commit: `--amend` "amend", `--no-verify`/`-n` "no-verify", `-a` "all
 *   (-a)", `-s` "signoff", `-S` "gpg sign", `--allow-empty`, `--no-edit`;
 *   `-q` is plain and adds nothing.
 * - Anything else, a path after `commit` included, is its own text.
 * - Labels are in the order met, each once. A short cluster (`-am`, `-fv`)
 *   gives one per letter.
 *
 * @param listed The commit's paths are shown beside it ({@link
 *   CommandStep.only}): left out here.
 * @returns null when the step is not `git add` or `git commit` written
 *   plainly, with no global option or variable before `git`.
 */
export function extraFlags(text: string, listed = false): string[] | null {
  let all: Word[];
  try {
    all = words(text, 0, text.length);
  } catch {
    return null;
  }
  if (all[0]?.value !== "git") return null;
  const sub = all[1]?.value;
  if (sub !== "add" && sub !== "commit") return null;
  const out: string[] = [];
  const put = (label: string) => {
    if (!out.includes(label)) out.push(label);
  };
  let dashdash = false;
  for (let j = 2; j < all.length; j++) {
    const v = all[j].value;
    if (!dashdash && v === "--") {
      dashdash = true;
      continue;
    }
    const flag = !dashdash && isFlag(v);
    if (sub === "add") {
      if (!flag) continue;
      const long = ADD_LONG[v];
      if (long) put(long);
      else if (/^-[A-Za-z]+$/.test(v))
        for (const letter of v.slice(1)) put(ADD_LABEL[letter] ?? `-${letter}`);
      else put(v);
      continue;
    }
    if (!flag) {
      if (!listed) put(v); // a path after `commit` commits only that
      continue;
    }
    if (v === "-q" || v === "--quiet" || v === "--file=-" || v === "-F-")
      continue;
    if (v === "-F" || v === "--file") {
      if (all[j + 1]?.value === "-") j++;
      else put(v);
      continue;
    }
    if (v === "--message") {
      j++;
      continue;
    }
    const long = COMMIT_LONG[v];
    if (long) put(long);
    else if (/^-[A-Za-z]+$/.test(v)) {
      for (const letter of v.slice(1)) {
        if (letter === "q") continue;
        if (letter === "m") {
          j++; // the message word
          break;
        }
        put(COMMIT_LABEL[letter] ?? `-${letter}`);
      }
    } else put(v);
  }
  return out;
}

const DIFFISH = [
  "--stat",
  "--shortstat",
  "--numstat",
  "--name-only",
  "--name-status",
  "--cached",
  "--staged",
  "-p",
  "--patch",
  "--no-color",
  "--color",
  "--summary",
  "--check",
  "-w",
  "--no-renames",
  "--compact-summary",
  "--minimal",
  "--no-patch",
  "-s",
  "--oneline",
  "--abbrev-commit",
  "-M",
  "--raw",
];
/** Flags a read-only git step may carry, by subcommand. Anything else: not. */
const READ_FLAGS_OK: Record<string, Set<string>> = {
  log: new Set([
    ...DIFFISH,
    "-n",
    "--graph",
    "--decorate",
    "--all",
    "--no-merges",
    "--merges",
    "--reverse",
    "--first-parent",
    "--follow",
    "--date-order",
    "--topo-order",
    "--full-history",
    "--author-date-order",
  ]),
  show: new Set(DIFFISH),
  diff: new Set(DIFFISH),
  status: new Set([
    "-s",
    "--short",
    "-b",
    "--branch",
    "--porcelain",
    "--ignored",
    "-z",
    "--long",
    "-v",
    "--verbose",
    "--show-stash",
    "-u",
  ]),
  "rev-parse": new Set([
    "--show-toplevel",
    "--abbrev-ref",
    "--git-dir",
    "--git-common-dir",
    "--absolute-git-dir",
    "--verify",
    "--is-inside-work-tree",
    "--is-bare-repository",
    "--show-prefix",
    "--symbolic-full-name",
    "--short",
    "-q",
    "--quiet",
  ]),
  "ls-files": new Set([
    "--cached",
    "--others",
    "--modified",
    "--deleted",
    "--ignored",
    "--exclude-standard",
    "-z",
    "--stage",
    "-s",
    "-m",
    "-d",
    "--full-name",
    "--error-unmatch",
  ]),
  branch: new Set([
    "-a",
    "-r",
    "-v",
    "-vv",
    "--list",
    "--all",
    "--remotes",
    "--verbose",
    "--show-current",
    "--no-color",
    "--color",
  ]),
};
/** `--name=value` and `-N` forms that only choose what is shown. */
const READ_VALUE_FLAGS =
  /^(--(pretty|format|since|until|after|before|author|committer|grep|date|max-count|skip|stat-width|abbrev|diff-filter|porcelain|untracked-files|ignored|abbrev-ref|short|color)=[^$`]*|-U\d+|-\d+|-n\d+|-u(no|normal|all))$/;

/**
 * Whether a step is a plain read of git state, so a card may leave its line
 * out (FE-235). Strict: `git <log|status|diff|show|rev-parse|ls-files|branch>`
 * with nothing before `git` (no env, `-C`, `-c`), nothing after the words (no
 * redirect, pipe or comment), no `$` or backtick in a word, and only the
 * flags listed for that subcommand: an unknown flag, `--output`, `-o`,
 * `--ext-diff` or `--textconv` makes it not read-only. A `branch` takes no
 * name, so `git branch x` and `git branch -D x` are not reads.
 */
function isPlainRead(all: Word[], bare: boolean): boolean {
  if (!bare || all[0]?.value !== "git") return false;
  const sub = all[1]?.value ?? "";
  const ok = READ_FLAGS_OK[sub];
  if (!ok) return false;
  let dashdash = false;
  for (const { value: v } of all.slice(2)) {
    if (/[$`]/.test(v)) return false;
    if (!dashdash && v === "--") dashdash = true;
    else if (!dashdash && isFlag(v)) {
      if (!ok.has(v) && !READ_VALUE_FLAGS.test(v)) return false;
    } else if (sub === "branch") return false;
  }
  return true;
}

/** The flags of {@link shipLabel}'s tools that take the next word. */
const SHIP_VALUE_FLAGS =
  /^(-c|-C|-F|--(config|cwd|dir|filter|prefix|scope|token|workspace))$/;

/**
 * What puts a build live or a package out, by its words without flags. A
 * script is one named `deploy` or `publish`, with or without a `:suffix`.
 */
const SHIPS: [RegExp, "deploy" | "publish"][] = [
  [/^(bun|npm|pnpm|yarn) (run|run-script) deploy(:\S+)?( |$)/, "deploy"],
  [/^(bun|yarn) deploy(:\S+)?( |$)/, "deploy"],
  // Without a suffix pnpm's own `deploy`, which copies a package to a folder.
  [/^pnpm deploy:\S/, "deploy"],
  [/^mise ((run|r) )?deploy(:\S+)?( |$)/, "deploy"],
  [/^wrangler ((pages|versions) )?(deploy|publish)( |$)/, "deploy"],
  // Alone or with a folder, `vercel` deploys.
  [/^(vercel|vc)( deploy( |$)| [./]|$)/, "deploy"],
  [/^(netlify|fly|flyctl|firebase) deploy( |$)/, "deploy"],
  [/^(bun|npm|pnpm|yarn) (run|run-script) publish(:\S+)?( |$)/, "publish"],
  [/^(bun|npm|pnpm|yarn) publish(:\S+)?( |$)/, "publish"],
  [/^mise ((run|r) )?publish(:\S+)?( |$)/, "publish"],
  [/^(docker push|cargo publish|yarn npm publish)( |$)/, "publish"],
];

/** "deploy" or "publish" for a step that does it, by its words; else none. */
function shipLabel(values: string[]): string[] {
  if (values.some((v) => /^(--dry-run|--help|-h|--version)$/.test(v)))
    return [];
  const plain = values.filter(
    (v, i) => !isFlag(v) && !(i > 0 && SHIP_VALUE_FLAGS.test(values[i - 1])),
  );
  if (plain[0] === "npx" || plain[0] === "bunx") plain.shift();
  const [tool = "", ...rest] = plain;
  // `wrangler@4` is wrangler.
  const said = [tool.replace(/(?<=.)@.*$/, ""), ...rest].join(" ");
  const found = SHIPS.find(([pattern]) => pattern.test(said));
  return found ? [found[1]] : [];
}

/** The literal path of a plain `cd <path>`, or null for any other form. */
function cdPath(t: string, all: Word[], bare: boolean): string | null {
  if (!bare || all.length !== 2 || all[0].value !== "cd") return null;
  const { start, end, value } = all[1];
  // Also what zsh reads as a pattern, a command (`=x`) or an old folder (`-1`).
  if (!value || /[$`*?[\]{}()<>#^!\n]/.test(value) || /^[-+=]/.test(value))
    return null;
  // Only a bare `~` is the home folder: quoted it is a name, `~x` a person's.
  if (value.startsWith("~") && !/^~(\/|$)/.test(t.slice(start, end)))
    return null;
  return value;
}

/** `set -e`, `-u`, `-o pipefail` and the like, together or apart. */
function isStrictMode(all: Word[], bare: boolean): boolean {
  if (!bare || all.length < 2 || all[0].value !== "set") return false;
  for (let j = 1; j < all.length; j++) {
    const v = all[j].value;
    if (/^-[eu]*o$/.test(v)) {
      if (!/^(errexit|nounset|pipefail)$/.test(all[++j]?.value ?? ""))
        return false;
    } else if (!/^-[eu]+$/.test(v)) return false;
  }
  return true;
}

/**
 * What a git step runs once its message and a shortening of its output
 * (`2>&1 | tail -5`) are set aside holds a pipe, `&`, a `$( )` or a backtick.
 */
function isMixed(text: string): boolean {
  const rest = text.replace(
    /(\s2>&1)?\s*\|\s*(tail|head|cat)(\s+(-n\s*|-)?\d+)?\s*$/,
    "",
  );
  return /[|`]|\$\(|(^|[^<>&])&(?![&>])/.test(rest);
}

// FE-300: the files a step changes. A claim is made only when every word that
// matters is literal and nothing else runs in the step.

interface Arg {
  value: string;
  /** Holds a `$VAR`, which the shell fills in. */
  expands: boolean;
  /** Holds an unquoted glob, brace or `~user`, which the shell rewrites. */
  pattern: boolean;
}

interface Part {
  args: Arg[];
  writes: { path: Arg; append: boolean }[];
}

/** The start of what a shell expands in a double quoted text. */
const EXPANDS = /(^|[^\\])(\\\\)*\$[\w{@*#?!$-]/;
const RUNS = /(^|[^\\])(\\\\)*(\$\(|`)/;

/**
 * One step as its pipeline, redirects set apart. Null for what holds more
 * than plain words: a `$( )`, a backtick, `( )`, `&`, `$'…'`, an odd redirect,
 * or a heredoc whose body runs something.
 */
function pipeline(t: string, c: Cut): Part[] | null {
  if (/[\r\0\v\f]/.test(t.slice(c.start, c.end))) return null;
  if (
    c.heredocs.some(
      (h) => !h.quoted && RUNS.test(t.slice(h.bodyStart, h.bodyEnd)),
    )
  )
    return null;
  const bodies = Math.max(0, ...c.heredocs.map((h) => h.markerEnd));
  const to = c.end;
  let k = c.start;
  let part: Part = { args: [], writes: [] };
  const parts = [part];
  const space = () => {
    while (k < to && (t[k] === " " || t[k] === "\t" || t.startsWith("\\\n", k)))
      k += t[k] === "\\" ? 2 : 1;
  };
  /** The word at `k`, or null when it cannot be read or is none. */
  const word = (): (Arg & { quoted: boolean }) | null => {
    const start = k;
    let value = "";
    let quoted = false;
    let expands = false;
    let pattern = false;
    while (k < to && !/[\s|&<>;()]/.test(t[k])) {
      const ch = t[k];
      if (ch === "\\") {
        if (k + 1 >= to) return null;
        if (t[k + 1] !== "\n") {
          value += t[k + 1];
          quoted = true;
        }
        k += 2;
      } else if (ch === "'") {
        const j = skipSingle(t, k);
        value += t.slice(k + 1, j - 1);
        quoted = true;
        k = j;
      } else if (ch === '"') {
        const j = skipDouble(t, k);
        const inner = t.slice(k + 1, j - 1);
        if (RUNS.test(inner)) return null;
        if (EXPANDS.test(inner)) expands = true;
        value += unescapeDouble(inner);
        quoted = true;
        k = j;
      } else if (ch === "`") return null;
      else if (ch === "$") {
        if (/['"(]/.test(t[k + 1] ?? "")) return null;
        const next = t[k + 1] === "{" ? skipBrace(t, k + 1) : k + 1;
        if (RUNS.test(t.slice(k, next))) return null;
        if (/[\w{@*#?!$-]/.test(t[k + 1] ?? "")) expands = true;
        value += t.slice(k, next);
        k = next;
      } else {
        const first = k === start;
        // A bare `~` is the home folder, `~x` a person's; `=x` is a path in zsh.
        if (ch === "~" ? !first || !/[\s/]|^$/.test(t[k + 1] ?? "") : false)
          pattern = true;
        if ((ch === "=" && first) || /[*?[\]{}^#]/.test(ch)) pattern = true;
        value += ch;
        k++;
      }
    }
    if (k === start) return null;
    // A quoted `~` is a name, and would read as the home folder.
    if (value.startsWith("~") && t[start] !== "~") pattern = true;
    return { value, expands, pattern, quoted };
  };
  for (;;) {
    space();
    if (k >= to) return parts;
    const ch = t[k];
    if (ch === "\n") {
      // Only a heredoc's lines may follow; its end marker ends the step.
      if (!bodies || k >= bodies) return null;
      k = bodies;
      continue;
    }
    if (ch === "#") {
      while (k < to && t[k] !== "\n") k++;
      continue;
    }
    if (ch === "|") {
      // `|&` hands on the errors too: a pipe all the same.
      k += t[k + 1] === "&" ? 2 : 1;
      part = { args: [], writes: [] };
      parts.push(part);
      continue;
    }
    let fd = "";
    if (!"<>&".includes(ch)) {
      const read = word();
      if (!read) return null;
      if (
        "<>".includes(t[k] ?? " ") &&
        !read.quoted &&
        /^(\d+|\{\w+\})$/.test(read.value)
      )
        fd = read.value;
      else {
        part.args.push(read);
        continue;
      }
    }
    const redirect = /^(<<<|<<|<&|<(?!>)|&>>|&>|>>(?![|!])|>&|>\||>(?!!))/.exec(
      t.slice(k, k + 3),
    )?.[0];
    if (!redirect || t[k + redirect.length] === "(") return null;
    if (redirect === "<<") {
      const opener = readOpener(t, k);
      if (!opener) return null;
      k = opener.next;
      continue;
    }
    k += redirect.length;
    space();
    const target = word();
    if (!target) return null;
    if (redirect[0] === "<") continue;
    // `2>&1` joins two outputs, `2> log` keeps the errors: neither is what the
    // step is for.
    if (redirect === ">&" && /^(\d+-?|-)$/.test(target.value)) continue;
    if (fd === "2") continue;
    if (fd && fd !== "1") return null;
    if (/^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/.test(target.value))
      continue;
    part.writes.push({ path: target, append: redirect.includes(">>") });
  }
}

/** Whether a step holds a `$'…'`, whose quotes this file does not read. */
function holdsAnsiQuote(t: string, c: Cut): boolean {
  const code = c.heredocs.length ? c.heredocs[0].bodyStart : c.end;
  let k = c.start;
  while (k < code) {
    if (t[k] === "\\") k += 2;
    else if (t[k] === "'") k = skipSingle(t, k);
    else if (t[k] === '"') k = skipDouble(t, k);
    else if (t[k] === "$" && t[k + 1] === "'") return true;
    else k++;
  }
  return false;
}

/**
 * Whether a path may stand in a title as it is: nothing in it is invisible,
 * reorders the text around it or closes the quotes a title puts it in.
 */
function nameable(path: string): boolean {
  if (/[\p{C}\p{DI}\p{Zl}\p{Zp}\u2800"“”„‟]/u.test(path)) return false;
  // Letters written right to left turn the words beside them around.
  if (
    /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u.test(
      path,
    )
  )
    return false;
  if (/^\s|\s$|\s\s|[^\S ]/.test(path)) return false;
  return path !== "" && pathName(path).length <= 80;
}

const isDevice = (path: string): boolean => /^\/dev(\/|$)/.test(path);

/** The literal paths of `args`, or null when one is not, or none is there. */
function literals(args: Arg[]): string[] | null {
  if (!args.length) return null;
  for (const { value, expands, pattern } of args)
    if (expands || pattern || !nameable(value) || isDevice(value)) return null;
  return args.map((arg) => arg.value);
}

/**
 * The arguments that are no flag. Null for a flag that is not in `short` (its
 * letters) or `long`, so none that takes a value or changes the meaning passes.
 */
function operands(args: Arg[], short: string, long: string[]): Arg[] | null {
  const out: Arg[] = [];
  let dashdash = false;
  for (const arg of args) {
    const v = arg.value;
    if (dashdash || !isFlag(v)) out.push(arg);
    else if (arg.expands || arg.pattern) return null;
    else if (v === "--") dashdash = true;
    else if (v.startsWith("--") ? !long.includes(v) : false) return null;
    else if (
      !v.startsWith("--") &&
      [...v.slice(1)].some((letter) => !short.includes(letter))
    )
      return null;
  }
  return out;
}

/** A sed script that writes a file (`w`) or runs a command (`e`). */
const SED_WRITES =
  /(^|[;{}\n0-9$!\\/|#,@:~%+_])\s*[gpiImM0-9]*[wWe](\s|;|\}|$)/;

/** `sed`'s files when it edits in place, [] when it only prints. */
function sedFiles(args: Arg[]): Arg[] | null {
  if (args.some((arg) => arg.expands || arg.pattern)) return null;
  const rest: Arg[] = [];
  const scripts: string[] = [];
  let inPlace = false;
  for (let j = 0; j < args.length; j++) {
    const v = args[j].value;
    if (v === "--") {
      rest.push(...args.slice(j + 1));
      break;
    }
    if (!isFlag(v)) rest.push(args[j]);
    else if (/^--in-place(=.*)?$/.test(v)) inPlace = true;
    else if (v.startsWith("--expression=")) scripts.push(v.slice(13));
    else if (v === "--expression") scripts.push(args[++j]?.value ?? "");
    else if (
      /^--(quiet|silent|regexp-extended|separate|unbuffered|null-data)$/.test(v)
    )
      continue;
    else if (/^-[nErsuzaie]/.test(v)) {
      for (let at = 1; at < v.length; at++) {
        const letter = v[at];
        if (letter === "i") {
          inPlace = true;
          // BSD's own form keeps the backup's ending in the next word.
          if (
            at === v.length - 1 &&
            /^(|\.\w+|~)$/.test(args[j + 1]?.value ?? "-")
          )
            j++;
          break;
        }
        if (letter === "e") {
          scripts.push(v.slice(at + 1) || (args[++j]?.value ?? ""));
          break;
        }
        if (!"nErsuza".includes(letter)) return null;
      }
    } else return null;
  }
  if (!scripts.length) {
    const script = rest.shift();
    if (!script) return null;
    scripts.push(script.value);
  }
  if (scripts.some((script) => SED_WRITES.test(script))) return null;
  return inPlace ? rest : [];
}

/**
 * A perl script that may do more than change the lines it is given. Words that
 * are also English (`open`) count only where they read as code.
 */
const PERL_RUNS = [
  // A backtick runs a command, or is only text: not told apart here.
  /`/,
  /\b(qx|readpipe|unlink|rmdir|mkdir|opendir|sysopen|symlink|chmod|chown|utime|fork|syscall|dbmopen|ARGV|CORE)\b/,
  /(^|[;{}(=!?,]|&&|\|\||\b(?:and|or|not|if|unless)\b)\s*(system|exec|open|rename|link|truncate|eval|require|use|do|kill|socket)\b/m,
  /\b(system|exec|open|rename|link|truncate|eval|require|do|kill|socket)\b\s*["'$@<{(\\]/,
  // Code inside a text or a pattern, and the `e` that runs a replacement.
  /[$@]\{\s*[[\\]|\(\?\??\{/,
  /[^\w\s]\s*[a-z]*e[a-z]*\s*(;|\}|\n|$)/,
];

/** `perl`'s files when it edits in place with `-i -e`; null for any other. */
function perlFiles(args: Arg[]): Arg[] | null {
  if (args.some((arg) => arg.expands || arg.pattern)) return null;
  let inPlace = false;
  let script: string | undefined;
  let j = 0;
  for (; j < args.length && isFlag(args[j].value); j++) {
    const v = args[j].value;
    if (v === "--") {
      j++;
      break;
    }
    if (!/^-[A-Za-z0-9]/.test(v)) return null;
    for (let at = 1; at < v.length; at++) {
      const letter = v[at];
      if (letter === "i") {
        inPlace = true;
        break; // the rest is the backup's ending
      }
      if (letter === "e" || letter === "E") {
        script = `${script ?? ""}${v.slice(at + 1) || (args[++j]?.value ?? "")}\n`;
        break;
      }
      if (!/[pnlaws0-7]/.test(letter)) return null;
    }
  }
  if (!inPlace || script === undefined) return null;
  const code = script.trim();
  if (PERL_RUNS.some((runs) => runs.test(code))) return null;
  return args.slice(j);
}

/** Programs that only print: they need no word beside the file they write. */
const PRINTS =
  /^(cat|echo|printf|head|tail|grep|egrep|fgrep|sort|wc|cut|tr|jq|ls|diff|seq|date|pwd|true|:)$/;

/**
 * Programs that run what they are given, a script or a command: nothing is
 * said of the files such a step changes.
 */
const RUNS_ANYTHING =
  /^(sudo|doas|env|xargs|find|fd|parallel|eval|exec|command|builtin|source|\.|time|nohup|nice|timeout|watch|ssh|trap|alias|export|cd|pushd|popd|(ba|z|da|k|c|tc|fi)?sh|python[\d.]*|node|deno|ruby|perl|php|lua|osascript|Rscript|tclsh|expect|g?awk|!)$/;

/** A command's name; null for a path that is no system folder's. */
function programOf(arg: Arg | undefined): string | null {
  if (!arg || arg.expands || arg.pattern) return null;
  const name = arg.value.replace(/^(\/usr)?\/bin\//, "");
  return /^([\w.+-]{1,24}|:|!)$/.test(name) ? name : null;
}

/** What one part of a pipeline does to files beside its redirects. */
function ownChange(
  name: string,
  args: Arg[],
): FileChange | null | undefined | "other" {
  const change = (
    does: FileChange["does"],
    files: Arg[] | null,
    more: Partial<FileChange> = {},
  ): FileChange | null => {
    const paths = files && literals(files);
    return paths ? { does, paths, ...more } : null;
  };
  /** The last operand is where the others go. */
  const placed = (
    does: "move" | "copy",
    files: Arg[] | null,
    folders: boolean,
  ): FileChange | null => {
    const paths = files && files.length > 1 ? literals(files) : null;
    const to = paths?.pop();
    return paths && to !== undefined
      ? { does, paths, to, ...(folders ? { folders: true } : {}) }
      : null;
  };
  const has = (letters: RegExp, ...long: string[]) =>
    args.some(
      ({ value: v }) =>
        long.includes(v) || (/^-[A-Za-z]/.test(v) && letters.test(v)),
    );
  switch (name) {
    case "rm": {
      const files = operands(args, "rRfvidI", [
        "--recursive",
        "--force",
        "--verbose",
        "--dir",
      ]);
      return change(
        "delete",
        files,
        has(/[rRd]/, "--recursive", "--dir") ? { folders: true } : {},
      );
    }
    case "mv":
      return placed(
        "move",
        operands(args, "finv", ["--force", "--no-clobber", "--verbose"]),
        true,
      );
    case "cp":
      return placed(
        "copy",
        operands(args, "rRafipvncLHPX", [
          "--recursive",
          "--force",
          "--archive",
          "--verbose",
          "--no-clobber",
        ]),
        has(/[rRa]/, "--recursive", "--archive"),
      );
    case "ln": {
      const files = operands(args, "sfnvh", ["--symbolic", "--force"]);
      if (files?.length !== 2 || /(^|\/)\.{0,2}$/.test(files[1].value))
        return null;
      const [to, link] = literals(files) ?? [];
      return to !== undefined && link !== undefined
        ? { does: "link", paths: [link], to }
        : null;
    }
    case "touch":
      return change("touch", operands(args, "acm", ["--no-create"]));
    case "truncate": {
      const size = args.findIndex(({ value: v }) => /^(-s|--size)$/.test(v));
      const rest =
        size < 0
          ? args.filter(({ value: v }) => !/^(-s|--size=)[\d+-]/.test(v))
          : args.filter((_, i) => i !== size && i !== size + 1);
      return rest.length < args.length
        ? change("truncate", operands(rest, "c", ["--no-create"]))
        : null;
    }
    case "tee": {
      const files = operands(args, "ai", ["--append"]);
      if (!files) return null;
      const kept = files.filter(
        ({ value: v }) => !/^\/dev\/(null|stdout|stderr|tty)$/.test(v),
      );
      if (!kept.length) return undefined;
      return change(has(/a/, "--append") ? "append" : "write", kept);
    }
    case "sed":
    case "gsed": {
      const files = sedFiles(args);
      if (!files) return null;
      return files.length || args.some(({ value: v }) => /^-\w*i|^--in/.test(v))
        ? change("edit", files, { by: "sed" })
        : undefined;
    }
    case "perl":
      return change("edit", perlFiles(args), { by: "perl" });
    case "git":
      return args.some(({ value: v }) => /^--output(=|$)/.test(v))
        ? null
        : "other";
    default:
      if (RUNS_ANYTHING.test(name)) return null;
      if (!PRINTS.test(name)) return "other";
      // `sort -o f` writes a file of its own.
      return name === "sort" && has(/o/, "--output") ? null : undefined;
  }
}

const isWrite = ({ does }: FileChange) => does === "write" || does === "append";

/**
 * The files one step changes: `>`, `>>`, `tee`, `sed -i`, `perl -i`, `rm`,
 * `mv`, `cp`, `ln`, `touch` and `truncate`, alone in the step.
 */
function fileChange(t: string, c: Cut): FileChange | null | undefined {
  const parts = pipeline(t, c);
  if (!parts) return null;
  let found: FileChange | undefined;
  let program: string | undefined;
  let ownVerb = false;
  for (const part of parts) {
    const args = [...part.args];
    // Only the language of a program's messages may be set before it.
    while (/^(LC_[A-Z]+|LANG)=[\w.-]*$/.test(args[0]?.value ?? ""))
      args.shift();
    const changes: FileChange[] = [];
    if (args.length) {
      const name = programOf(args[0]);
      if (name === null) return null;
      // A git step that writes has a verb of its own.
      if (name === "git" && !READ_ONLY.has(args[1]?.value ?? ""))
        ownVerb = true;
      const own = ownChange(name, args.slice(1));
      if (own === null) return null;
      if (own === "other") {
        // Two programs with a say in what is written: too much for a title.
        if (program !== undefined && program !== name) return null;
        program = name;
      } else if (own) changes.push(own);
    } else if (!part.writes.length) return null;
    for (const { path, append } of part.writes) {
      const paths = literals([path]);
      if (!paths) return null;
      changes.push({ does: append ? "append" : "write", paths });
    }
    for (const next of changes) {
      if (!found) found = next;
      else if (found.does === next.does && isWrite(next))
        found = { ...found, paths: [...found.paths, ...next.paths] };
      else return null;
    }
  }
  if (!found) return undefined;
  if (ownVerb) return null;
  if (program === undefined) return found;
  // Beside `rm x | make`, a title of the `rm` would leave `make` out.
  return isWrite(found) ? { ...found, by: program } : null;
}

type Described = Pick<
  CommandStep,
  | "risk"
  | "message"
  | "spans"
  | "git"
  | "branch"
  | "add"
  | "flags"
  | "readOnly"
  | "mixed"
> & {
  /** A commit's paths, and its flags without them. */
  only?: { target: AddTarget; flags: string[] };
  /** The path of a plain `cd`. */
  cd?: string;
  /** A `set` that only makes the command stop on a failure. */
  strict?: true;
};

/**
 * The branch a step makes and moves to, when it says nothing else that is not
 * read here: `-C` and `-B`, which may move one that exists, are not read.
 */
function newBranch(all: Word[], bare: boolean): CommandStep["branch"] {
  const verb = all[1]?.value;
  if (!bare || all[0]?.value !== "git") return undefined;
  if (verb !== "switch" && verb !== "checkout") return undefined;
  const makes = verb === "switch" ? /^(-q?c|--create)$/ : /^-q?b$/;
  let name: string | undefined;
  let plain = true;
  let start = false;
  for (let j = 2; j < all.length; j++) {
    const v = all[j].value;
    if (makes.test(v)) {
      if (name !== undefined) return undefined;
      name = all[++j]?.value;
      if (name === undefined) return undefined;
    } else if (v === "-q" || v === "--quiet") continue;
    else if (/^(-t|--track|--no-track)$/.test(v)) plain = false;
    else if (isFlag(v) || start) return undefined;
    else {
      start = true;
      plain = false;
    }
  }
  // Whole in a title, and a name git takes: a `$VAR` is neither.
  if (
    name === undefined ||
    name.length > 80 ||
    /^-|[\s$`~^:?*[\]{}\\<>()!"']/.test(name) ||
    !nameable(name)
  )
    return undefined;
  return { name, plain };
}

function describe(t: string, c: Cut): Described {
  const all = words(t, c.start, c.end);
  let at = 0;
  while (at < all.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(all[at].value))
    at++;
  const command = all[at]?.value;
  const args = all.slice(at + 1);
  // Words end at a redirect, a pipe or a comment: text after the last word is
  // something the words did not account for, so nothing replaces the step.
  const last = all[all.length - 1];
  const bare = !!last && t.slice(last.end, c.end).trim() === "";
  if (command === "git") {
    const { risk, sub, rest } = gitLabels(args);
    const git = {
      sub,
      arg: rest.find((w) => !isFlag(w.value))?.value,
    };
    const text = t.slice(c.start, c.end);
    const base = {
      risk,
      git,
      ...(isMixed(text) ? { mixed: true as const } : {}),
    };
    if (isPlainRead(all, bare)) return { ...base, readOnly: true };
    if (sub === "add") {
      const add = addTargetOf(t, all);
      const flags = bare && add ? extraFlags(text) : null;
      return flags && add
        ? { ...base, add, flags }
        : { ...base, ...(add && bare ? { add } : {}) };
    }
    if (sub === "switch" || sub === "checkout") {
      const branch = newBranch(all, bare);
      return branch ? { ...base, branch } : base;
    }
    if (sub !== "commit") return base;
    const message = messageOf(t, rest, c.heredocs);
    const [heredoc] = c.heredocs;
    const regions: Region[] = message
      ? literalBody(t, heredoc)
        ? [{ start: message.start, end: message.end, strip: heredoc.strip }]
        : []
      : heredoc
        ? []
        : (inlineMessages(t, rest) ?? []);
    const spans: MessageSpan[] = [];
    for (const { start, end, strip } of regions) {
      const [first, ...more] = messageSpans(
        t,
        start,
        end,
        strip,
        spans.length > 0,
      );
      if (first)
        spans.push(
          spans.length ? { ...first, paragraph: true } : first,
          ...more,
        );
    }
    // Only the commit's own words, its opener and its end marker may sit
    // around the message: nothing else is replaced by the block.
    let whole = false;
    if (regions.length && message) {
      const opener = t.slice(last.end, message.start);
      whole =
        /^\s*<<-?\s*(['"]?)[^\s'"]+\1[ \t]*\n$/.test(opener) &&
        t.slice(message.end, c.end).replace(/^\t+/, "") === heredoc.marker;
    } else if (regions.length) whole = bare;
    const flags = whole ? extraFlags(text) : null;
    const target = flags && commitOnly(t, rest);
    const listed = target && extraFlags(text, true);
    // The message is text, whatever it holds: only what is around it runs.
    let around = "";
    let from = c.start;
    for (const { start, end } of regions) {
      around += t.slice(from, start);
      from = end;
    }
    around += t.slice(from, c.end);
    return {
      risk,
      git,
      message,
      ...(spans.length ? { spans } : {}),
      ...(target && listed ? { only: { target, flags: listed } } : {}),
      ...(flags ? { flags } : isMixed(around) ? { mixed: true } : {}),
    };
  }
  const cd = cdPath(t, all, bare);
  if (cd !== null) return { risk: [], cd };
  if (isStrictMode(all, bare)) return { risk: [], strict: true };
  if (command === "gh") {
    const sub = args.find((w) => !isFlag(w.value))?.value;
    return { risk: sub === "release" ? ["release"] : [] };
  }
  if (command === "mise") {
    const rest = args.filter((w) => !isFlag(w.value)).map((w) => w.value);
    const task = rest[0] === "run" || rest[0] === "r" ? rest[1] : rest[0];
    if (task?.startsWith("release")) return { risk: ["release"] };
  }
  return { risk: shipLabel(all.slice(at).map((w) => w.value)) };
}

/** A `cd`, also one inside a `{ }`, an `if` or a loop. */
const MOVES =
  /^\s*((\{|!|if|then|elif|else|while|until|do|time|command|builtin|eval|[A-Za-z_]\w*=\S*)\s+)*(cd|pushd|popd)(\s|$)/;

/** A step that is a part of a `{ }`, an `if`, a loop or a `case`. */
const COMPOUND =
  /^([{}]|(if|then|elif|else|fi|for|while|until|do|done|case|esac|select|function)(?![\w./=-]))/;

/** A separator that only puts one step after the other. */
const isPlainSep = (sep: string): boolean => /^\s*(;|&&)?\s*$/.test(sep);

function verbatim(text: string): CommandDisplay {
  return {
    ok: false,
    steps: [{ start: 0, end: text.length, text, sep: "", risk: [] }],
  };
}

/**
 * Lays a Bash command out for reading. Pure: the same text gives the same
 * steps, and `steps.map((s) => s.text + s.sep).join("")` is the text.
 */
export function displayCommand(text: string): CommandDisplay {
  if (!text.trim() || text.length > COMMAND_DISPLAY_MAX) return verbatim(text);
  try {
    const cuts = cut(text);
    if (!cuts.length) return verbatim(text);
    // Past the one `cd` the card can name, a path no longer names a file of
    // a folder known here.
    let folder: string | undefined;
    let leading = true;
    let moved = false;
    // One `$'…'` may have cut the text in the wrong places.
    const readable = !cuts.some((c) => holdsAnsiQuote(text, c));
    const steps: CommandStep[] = cuts.map((c) => {
      const { cd, strict, spans, add, only, flags, message, ...rest } =
        describe(text, c);
      const own = text.slice(c.start, c.end);
      const lead =
        leading &&
        isPlainSep(c.sep) &&
        (strict || (cd !== undefined && folder === undefined));
      if (!lead) leading = false;
      else if (cd !== undefined) folder = cd;
      const here = !moved;
      const files = readable ? fileChange(text, c) : null;
      if (!lead && MOVES.test(own)) moved = true;
      // Ranges that are not the message are dropped.
      const ok =
        !!spans?.length &&
        spans.every(
          (x, i) =>
            x.end > x.start &&
            x.end <= text.length &&
            (i === 0 ||
              x.paragraph ||
              /^\t*$/.test(text.slice(spans[i - 1].end, x.start))),
        ) &&
        (!message || spans[spans.length - 1].end === message.end);
      // After a `cd` the paths are another folder's: they stay in the flags.
      const listed = ok && here ? only : undefined;
      return {
        start: c.start,
        end: c.end,
        text: own,
        sep: c.sep,
        ...rest,
        ...(message ? { message } : {}),
        ...(ok ? { spans } : {}),
        ...(add && here ? { add } : {}),
        // Set only with the thing a block replaces the step by: the paths
        // of an add, the message of a commit.
        ...(listed
          ? { only: listed.target, flags: listed.flags }
          : flags && ((add && here) || ok)
            ? { flags }
            : {}),
        ...(lead ? { lead: true } : {}),
        ...(files !== undefined ? { files } : {}),
      };
    });
    // The pieces must be the input, or nothing is shown from them.
    if (steps.map((s) => s.text + s.sep).join("") !== text)
      return verbatim(text);
    // Inside an `if` or a loop a step may not run, or run many times: every
    // one stays a line, where it stands.
    if (steps.some((s) => COMPOUND.test(s.text)))
      return {
        ok: true,
        steps: steps.map(({ start, end, text, sep, risk, git, mixed }) => ({
          start,
          end,
          text,
          sep,
          risk,
          ...(git ? { git } : {}),
          ...(mixed ? { mixed } : {}),
        })),
      };
    return {
      ok: true,
      steps,
      ...(folder !== undefined ? { folder } : {}),
    };
  } catch {
    return verbatim(text);
  }
}

// FE-235, FE-298, FE-300: the permission card's title for a command that uses
// git or changes files.
//
// Rules (display only; the blocks under the title show the steps):
// - null unless a step is `git` or changes files; an unparseable command has
//   neither, so it is null too, and so is a command with a `|`, `&`, `$(` or
//   backtick inside a git step (something else may run there: keep the plain
//   header), unless that step only reads and another changes files: it is one
//   of the other steps then. A commit's message and a closing `| tail -5` do
//   not count.
// - Each writing git step gives a verb: add, commit, push, ... Verbs are
//   deduplicated and joined, first one capitalised: "Commit and push". An add
//   is left out when a commit follows it. A subcommand with no verb of its own
//   is its name.
// - A step that makes a branch ({@link CommandStep.branch}) names it: "Commit to
//   new branch x" when every commit is sure to land there ({@link
//   commitBranch}). Otherwise "create branch x" with no commit in the command,
//   and "create a branch" beside one: its line says which (FE-311).
// - What matters comes first, in command order: a commit and every risky verb.
//   A push says "push", a force push (`-f`,
//   `--force-with-lease`, `+ref`) "force push", `reset --hard` "hard reset",
//   and a non-git step with a risk label (release, deploy, publish) its label.
// - Then what happens to files ({@link CommandStep.files}), one part for each
//   kind: "delete index.html", "edit 2 files with sed". Not for a step after a
//   `||`, which may never run, nor inside an `if` or a loop.
// - Read-only steps (log, status, diff, show, a bare `branch`/`tag`/`remote`,
//   `stash list`) add no verb when a writing step exists. Only read-only git
//   steps: one step reads "Git <sub>" ("Git status"), several "Read git state";
//   with any other step beside them there is no title.
// - More than 3 verbs show 3 then "and N more", but all that matter stay.
// - Other steps (`bun run build`) add no verb, but the title ends with ", plus
//   N other step(s)" so the header never hides one. The leading `cd` and `set`
//   the card restates ({@link CommandStep.lead}) are not counted; a git read
//   is, once files change.

const READ_ONLY = new Set([
  "log",
  "status",
  "diff",
  "show",
  "blame",
  "rev-parse",
  "rev-list",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "describe",
  "shortlog",
  "reflog",
  "grep",
  "cat-file",
  "whatchanged",
  "help",
  "version",
]);

const VERBS: Record<string, string> = {
  add: "Add",
  commit: "Commit",
  push: "Push",
  pull: "Pull",
  fetch: "Fetch",
  merge: "Merge",
  rebase: "Rebase",
  reset: "Reset",
  tag: "Tag",
  checkout: "Checkout",
  switch: "Switch",
  stash: "Stash",
  restore: "Restore",
  revert: "Revert",
  "cherry-pick": "Cherry-pick",
  clean: "Clean",
  rm: "Remove",
  mv: "Move",
  clone: "Clone",
  init: "Init",
  branch: "Branch",
  remote: "Remote",
  config: "Config",
  worktree: "Worktree",
  submodule: "Submodule",
  apply: "Apply",
  am: "Apply patch",
  "filter-branch": "Rewrite history",
  "filter-repo": "Rewrite history",
};

interface Verb {
  text: string;
  risky: boolean;
  /** Says what happens to files. */
  files?: true;
}

/** The verbs of one git step, or null when the step only reads. */
function gitVerbs(step: CommandStep, sub: string, arg?: string): Verb[] | null {
  const has = (label: string) => step.risk.includes(label);
  if (READ_ONLY.has(sub)) return null;
  if (sub === "branch" && !has("branch delete") && arg === undefined)
    return null;
  if (sub === "tag" && arg === undefined) return null;
  if (sub === "remote" && (arg === undefined || arg === "show")) return null;
  if (sub === "stash" && (arg === "list" || arg === "show")) return null;
  if (sub === "config" && step.text.match(/--(get|list)|\s-l(\s|$)/))
    return null;
  const out: Verb[] = [];
  if (sub === "push") {
    if (has("force push")) out.push({ text: "force push", risky: true });
    else if (has("tag") && step.text.match(/--(follow-)?tags/))
      out.push({ text: "push tags", risky: true });
    else out.push({ text: "push", risky: true });
    if (has("branch delete")) out.push({ text: "delete branch", risky: true });
    return out;
  }
  if (sub === "reset")
    return [
      has("reset --hard")
        ? { text: "hard reset", risky: true }
        : { text: "reset", risky: false },
    ];
  if (sub === "commit" && has("rewrites history"))
    return [{ text: "amend", risky: true }];
  if (sub === "branch" && has("branch delete"))
    return [{ text: "delete branch", risky: true }];
  if (step.branch)
    return [{ text: `create branch ${quote(step.branch.name)}`, risky: false }];
  const text = (VERBS[sub] ?? sub).toLowerCase();
  const risky =
    sub === "tag" ||
    sub === "clean" ||
    sub === "rebase" ||
    sub === "filter-branch" ||
    sub === "filter-repo";
  return [{ text: sub === "tag" ? "tag" : text, risky }];
}

function join(words: string[]): string {
  const text =
    words.length < 2
      ? words.join("")
      : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The last name of a path; the whole path when that says nothing (`..`). */
function pathName(path: string): string {
  const plain = path.replace(/(?<=.)\/+$/, "");
  const name = plain.slice(plain.lastIndexOf("/") + 1);
  return /^(\.{0,2}|~)$/.test(name) ? plain : name;
}

/** A name in a title: in quotes when it could read as words of the title. */
const quote = (name: string): string =>
  /^[\p{L}\p{M}\p{N}._+@~/-]+$/u.test(name) ? name : `“${name}”`;

/** "index.html", or "3 files". */
function namedPaths(paths: string[], folders: boolean): string {
  if (paths.length === 1) return quote(pathName(paths[0]));
  return `${paths.length} ${folders ? "items" : "files"}`;
}

const FILE_VERBS: Record<FileChange["does"], string> = {
  edit: "edit",
  write: "write",
  append: "append to",
  delete: "delete",
  move: "move",
  copy: "copy",
  touch: "touch",
  truncate: "truncate",
  link: "link",
};

/** Several changes of one kind as one, in words: "move a.ts to b.ts". */
function fileWords(changes: FileChange[], paths: string[]): string {
  const [{ does, to }] = changes;
  const folders = changes.some((change) => change.folders);
  const verb = FILE_VERBS[does];
  const by = [...new Set(changes.flatMap((change) => change.by ?? []))];
  const using = by.length ? ` with ${by.join(" and ")}` : "";
  if (to === undefined || changes.length > 1)
    return `${verb} ${namedPaths(paths, folders)}${using}`;
  const [from] = paths;
  if (paths.length > 1 || pathName(from) !== pathName(to))
    return `${verb} ${namedPaths(paths, folders)} to ${quote(pathName(to))}`;
  // `mv src/a.ts lib/a.ts`: the folder is what differs.
  const long = (path: string) =>
    path.replace(/\/+$/, "").split("/").slice(-2).join("/");
  return long(from) === long(to)
    ? `${verb} ${quote(pathName(from))}`
    : `${verb} ${quote(long(from))} to ${quote(long(to))}`;
}

/** What a step says of files, or undefined where it may not run. */
const claimOf = (
  steps: CommandStep[],
  index: number,
): FileChange | undefined =>
  runsOnFailure(steps, index) ? undefined : (steps[index].files ?? undefined);

/** Commands that only print: they change no branch, folder or variable. */
const ONLY_PRINTS = /^(:|cat|date|echo|head|ls|pwd|sleep|tail|test|true|wc)$/;

/**
 * Git steps that leave the shell as it is, which is all that a branch made
 * after them depends on: `git config` may point git at another repository.
 */
const OWN_PROCESS =
  /^(checkout|fetch|merge|pull|rebase|reset|restore|stash|switch)$/;

/**
 * The words of a step when they are all that runs in it: no `$( )`, backtick,
 * `( )`, `&` or file written, and nothing piped but to a shortening of its
 * output. A commit's `"$(cat <<'EOF' … )"` is text, and stands as one word.
 */
function plainArgs(text: string): string[] | null {
  try {
    let t = text;
    for (const word of words(text, 0, text.length).reverse())
      if (catMessage(text, word))
        t = `${t.slice(0, word.start)}m${t.slice(word.end)}`;
    const [only, ...more] = cut(t);
    if (!only || more.length || holdsAnsiQuote(t, only)) return null;
    const parts = pipeline(t, only);
    if (!parts || parts.some((part) => part.writes.length)) return null;
    const [own, ...after] = parts;
    if (
      !after.every(({ args: [to] }) => /^(cat|head|tail|wc)$/.test(to?.value))
    )
      return null;
    return own.args.map(({ value }) => value);
  } catch {
    return null;
  }
}

/** Whether a step surely leaves git on its branch, in its repository. */
function keepsBranch({ text }: CommandStep): boolean {
  const args = plainArgs(text);
  if (!args) return false;
  if (args[0] !== "git") return ONLY_PRINTS.test(args[0] ?? "");
  // `git -C other commit` is another repository's.
  if (args[1] === "commit") return true;
  if (args[1] === "add") return addTarget(text) !== null;
  return isPlainRead(words(text, 0, text.length), true);
}

/** Whether a step surely leaves the shell where, and as, it was. */
const keepsShell = (step: CommandStep): boolean => {
  if (step.lead || keepsBranch(step)) return true;
  const args = plainArgs(step.text);
  return args?.[0] === "git" && OWN_PROCESS.test(args[1] ?? "");
};

/**
 * The step that makes the branch every commit of the command goes to, or -1.
 *
 * NOTE: An allow list, on both sides of that step: a program, a script or a
 * `$( )` between it and the commit may check out another branch, and an
 * `export GIT_DIR=…` before it may name another repository.
 *
 * NOTE: Only through `&&`: after a `;` or a new line the commit runs all the
 * same when the branch could not be made (it exists already), and lands on the
 * one checked out now. The title then says the two apart.
 */
function commitBranch(steps: CommandStep[]): number {
  const made = steps.findIndex((s) => s.branch);
  const commits = steps.flatMap((s, i) => (s.git?.sub === "commit" ? [i] : []));
  const last = commits.at(-1);
  if (made < 0 || last === undefined || commits[0] < made) return -1;
  if (runsOnFailure(steps, made)) return -1;
  if (!steps.slice(0, made).every(keepsShell)) return -1;
  for (let i = made + 1; i <= last; i++)
    if (steps[i - 1].sep.trim() !== "&&" || !keepsBranch(steps[i])) return -1;
  return made;
}

export interface CommandTitle {
  text: string;
  /** What it is mostly about: git, a deletion or another change of files. */
  about: "git" | "delete" | "files";
  /** The one file the whole title is about. */
  path?: string;
}

/** The card title for a parsed command, or null when it is a plain one. */
export function commandTitle(steps: CommandStep[]): CommandTitle | null {
  const changes: { change: FileChange; key: (path: string) => string }[] = [];
  let folder = 0;
  for (const [index, step] of steps.entries()) {
    if (MOVES.test(step.text)) folder++;
    const change = claimOf(steps, index);
    // The same relative path after a `cd` is another file.
    const at = folder;
    if (change)
      changes.push({
        change,
        key: (path) =>
          /^[~/]/.test(path) ? path : `${at}:${path.replace(/^(\.\/)+/, "")}`,
      });
  }
  const gitSteps = steps.filter((s) => s.git);
  if (!gitSteps.length && !changes.length) return null;
  const reads = (s: CommandStep) =>
    !!s.git && gitVerbs(s, s.git.sub, s.git.arg) === null;
  if (gitSteps.some((s) => s.mixed && !(changes.length && reads(s))))
    return null;
  const lastCommit = steps.map((s) => s.git?.sub).lastIndexOf("commit");
  /** Said with the commit, not on its own. */
  const into = commitBranch(steps);
  const verbs: Verb[] = [];
  let others = 0;
  let readsSeen = 0;
  let commits = 0;
  const add = (v: Verb) => {
    const seen = verbs.find((x) => x.text === v.text);
    if (seen) seen.risky ||= v.risky;
    else verbs.push({ ...v });
  };
  // One part for each kind, where its first step stands.
  const told = new Set<FileChange["does"]>();
  const written = new Set<string>();
  const addFiles = (does: FileChange["does"]) => {
    if (told.has(does)) return;
    told.add(does);
    const same = changes.filter(({ change }) => change.does === does);
    const paths = new Map<string, string>();
    for (const { change, key } of same)
      for (const path of change.paths) paths.set(key(path), path);
    // What is written, then added to, is one new text.
    if (does === "write") for (const key of paths.keys()) written.add(key);
    if (does === "append" && [...paths.keys()].every((k) => written.has(k)))
      if (same.every(({ change }) => !change.by)) return;
    add({
      text: fileWords(
        same.map(({ change }) => change),
        [...paths.values()],
      ),
      risky: false,
      files: true,
    });
  };
  for (const [index, step] of steps.entries()) {
    if (step.lead) continue;
    const change = claimOf(steps, index);
    if (change) addFiles(change.does);
    if (!step.git) {
      const [label] = step.risk;
      if (label) add({ text: label, risky: true });
      else if (!change) others++;
      continue;
    }
    if (step.git.sub === "add" && index < lastCommit) continue;
    if (index === into) continue;
    // Named beside a commit, it would read as where that goes.
    const own =
      step.branch && lastCommit >= 0
        ? [{ text: "create a branch", risky: false }]
        : gitVerbs(step, step.git.sub, step.git.arg);
    // A read that also writes, where the title cannot say so (`> "$F"`).
    if (own === null && !change) {
      if (step.files !== undefined) others++;
      else readsSeen++;
    }
    for (const v of own ?? []) {
      if (v.text === "commit") commits++;
      add(v);
    }
  }
  const commit = verbs.find((v) => v.text === "commit");
  const matters = (v: Verb) => v.risky || v === commit;
  const rank = (v: Verb) => (matters(v) ? 0 : v.files ? 1 : 2);
  verbs.sort((a, b) => rank(a) - rank(b));
  if (commit && commits > 1) commit.text = `${commits} commits`;
  const lands = commit ?? verbs.find((v) => v.text === "amend");
  const branch = steps[into]?.branch;
  if (lands && branch)
    lands.text += ` ${commit ? "to" : "on"} new branch ${quote(branch.name)}`;
  if (!verbs.length) {
    if (others) return null;
    const text =
      gitSteps.length === 1 ? `Git ${gitSteps[0].git?.sub}` : "Read git state";
    return { text, about: "git" };
  }
  if (changes.length) others += readsSeen;
  const plus = others
    ? `, plus ${others} other ${others === 1 ? "step" : "steps"}`
    : "";
  const [only] = changes;
  const about = gitSteps.some((s) => !reads(s))
    ? "git"
    : changes.some(({ change }) => change.does === "delete")
      ? "delete"
      : "files";
  const kind: Pick<CommandTitle, "about" | "path"> = { about };
  if (about === "files" && verbs.length === 1 && changes.length === 1)
    if (only.change.paths.length === 1) kind.path = only.change.paths[0];
  if (verbs.length <= 3)
    return { text: join(verbs.map((v) => v.text)) + plus, ...kind };
  const shown = verbs.slice(
    0,
    Math.max(3, verbs.filter((v) => rank(v) < 2).length),
  );
  const more = verbs.length - shown.length;
  const words = shown.map((v) => v.text);
  if (!more) return { text: join(words) + plus, ...kind };
  const head = words.join(", ");
  return {
    text: `${head.charAt(0).toUpperCase()}${head.slice(1)} and ${more} more${plus}`,
    ...kind,
  };
}

/**
 * A command's folder as a card says it: relative to `root`, or from `~`.
 * `full` is its whole path, null when only the shell knows it: a relative
 * path starts wherever the command does.
 */
export function shownFolder(
  path: string,
  root: string | null,
  home: string,
): { text: string; full: string | null } {
  const trim = (p: string) => p.replace(/(?<=.)\/+$/, "");
  const own = trim(home);
  const full = trim(own ? path.replace(/^~(?=\/|$)/, own) : path);
  if (!/^[~/]/.test(full)) return { text: full, full: null };
  const inside = root === null ? "" : `${trim(root)}/`;
  if (inside && full.startsWith(inside))
    return { text: full.slice(inside.length), full };
  if (own && (full === own || full.startsWith(`${own}/`)))
    return { text: `~${full.slice(own.length)}`, full };
  return { text: full, full };
}

/**
 * Whether the files a commit's {@link CommandStep.only} names can be counted
 * against HEAD as they are now: nothing before it adds, changes or moves any.
 */
export const countsNow = (steps: CommandStep[], index: number): boolean =>
  steps
    .slice(0, index)
    .every((s) => s.lead || s.readOnly || s.branch?.plain === true);

/**
 * One piece of a card's body, by step index (FE-235, FE-298).
 *
 * - `lines`: steps shown as their own text, with their labels. `place` says
 *   where they stand: `first`, before every other block, or `then`, after one;
 *   null when they are all there is.
 * - `files`, `message`: an add or a commit as its own block, no pairing.
 * - `section`: the adds that lead to a commit, then the commit; `n` of `of`
 *   (number the sections when `of` is above 1). A commit with no add
 *   before it has `adds: []`.
 */
export type LayoutItem =
  | { kind: "lines"; steps: number[]; place: "first" | "then" | null }
  | { kind: "files"; step: number }
  | { kind: "message"; step: number }
  | { kind: "section"; adds: number[]; commit: number; n: number; of: number };

/** Whether a step runs only if the one before it fails: it follows a `||`. */
export const runsOnFailure = (steps: CommandStep[], index: number): boolean =>
  index > 0 && !isPlainSep(steps[index - 1].sep);

/**
 * How a card lays its steps out, in command order. Pure.
 *
 * - With `titled`, the {@link CommandStep.lead} steps are left out: the card
 *   names the folder itself. So is a step that only makes the branch the title
 *   says the commits go to, once each commit is a block.
 * - Read-only steps ({@link CommandStep.readOnly}) are left out when any
 *   other step is shown and no `||` stands beside them; a chain of only reads
 *   keeps them all, so the body is never empty. With no title, or one that
 *   names files (FE-300), every read is a line: nothing else says it runs.
 * - An add that is shown as a Files block (`add` and `flags`) and the commit
 *   that follows it (`spans` and `flags`) are one section. Consecutive adds
 *   before one commit are stacked in that section, each its own Files block.
 *   A commit with no add before it is a section of its message alone.
 * - Pairing needs the steps from the first add to its commit to be adds or
 *   hidden reads that simply follow each other. Any other order (an add with
 *   no commit after it, a changing step or a `||` between) gives no sections
 *   at all: every add and commit is its own block, in order.
 * - Every other step stays a line, in place; those side by side are one block.
 */
export function layoutSteps(
  steps: CommandStep[],
  titled: boolean,
): LayoutItem[] {
  const hide =
    titled &&
    steps.some((s) => !s.readOnly && !s.lead) &&
    !steps.some((_, i) => claimOf(steps, i));
  const plain = (i: number) =>
    isPlainSep(steps[i].sep) && !runsOnFailure(steps, i);
  const addable = (i: number) => !!(steps[i].add && steps[i].flags);
  const commitable = (i: number) => !!(steps[i].spans && steps[i].flags);
  const into = titled ? commitBranch(steps) : -1;
  const told =
    !!steps[into]?.branch?.plain &&
    steps.every((s, i) => s.git?.sub !== "commit" || commitable(i));
  const shown: number[] = [];
  steps.forEach((s, i) => {
    if (s.lead && titled) return;
    if (told && i === into) return;
    if (!(hide && s.readOnly && plain(i))) shown.push(i);
  });

  const items: LayoutItem[] = [];
  let pending: number[] = [];
  let paired = true;
  let commits = 0;
  const line = (list: LayoutItem[], step: number) => {
    const last = list[list.length - 1];
    if (last?.kind === "lines") last.steps.push(step);
    else list.push({ kind: "lines", steps: [step], place: "then" });
  };
  for (const i of shown) {
    if (addable(i)) pending.push(i);
    else if (commitable(i)) {
      for (let j = pending[0] ?? i; j < i; j++) if (!plain(j)) paired = false;
      items.push({
        kind: "section",
        adds: pending,
        commit: i,
        n: ++commits,
        of: 0,
      });
      pending = [];
    } else {
      if (pending.length) paired = false;
      line(items, i);
    }
  }
  if (pending.length) paired = false;
  let out = items;
  if (!paired) {
    out = [];
    for (const i of shown) {
      if (addable(i)) out.push({ kind: "files", step: i });
      else if (commitable(i)) out.push({ kind: "message", step: i });
      else line(out, i);
    }
  }
  for (const item of out) if (item.kind === "section") item.of = commits;
  if (out[0]?.kind === "lines") out[0].place = out.length > 1 ? "first" : null;
  return out;
}

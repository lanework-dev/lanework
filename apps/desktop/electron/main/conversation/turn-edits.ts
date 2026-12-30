// What one turn changed in each file it edited (FE-284): the agent's recorded
// edits, in order, put together into the turn's own net change. The chat's
// card shows its small numbers, and an unfolded row its lines.
//
// Each CLI records an edit in its own way, read here into one shape
// ({@link EditChange}):
// - Claude: a result's `structuredPatch`. A sub-agent's transcript has none,
//   only the call's old and new text, so its lines have no numbers.
// - Codex: a `FileChange` item's `unified_diff`, or the whole text of a file
//   it added or deleted; an older CLI's `apply_patch` text.
// - OpenCode: the patch its edit tools keep in `metadata`.
// - Antigravity: the old and new text agy reports (`agyEdits`).
//
// Pure: no I/O, and nothing here imports Electron.
import type { TurnFile } from "../../../shared/conversation";
import type { AgentFileOp } from "../../../shared/terminal";

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};

const str = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/** One run of a patch: its lines each led by a space, `+` or `-`. */
export interface Hunk {
  /** The old file's line it starts at, from 1; what it adds goes before it. */
  at: number;
  lines: string[];
}

/** What one edit did to one file, as far as its record says. */
export type EditChange =
  /** Lines at known places. */
  | { kind: "hunks"; hunks: Hunk[] }
  /** A new file, whole. */
  | { kind: "create"; text: string }
  /** A file written whole, its old text not recorded. */
  | { kind: "write"; text: string }
  /** One piece of text for another, its place not recorded. */
  | { kind: "replace"; old: string; next: string; all: boolean }
  /** `text`: what the file held, when recorded. */
  | { kind: "delete"; text: string | null }
  /** It changed the file, and nothing says how. */
  | { kind: "unknown" };

/** One recorded edit of one file. */
export interface FileEdit {
  /** Absolute. */
  path: string;
  /** The path it had before, when the edit moved it. */
  from?: string;
  changes: EditChange[];
}

/** An edit as one of a whole session's (FE-309). */
export interface RecordedEdit {
  /** Tells it from every other edit of the session, read after read. */
  key: string;
  /** When it was made, epoch ms; 0 when not said. */
  at: number;
  edit: FileEdit;
}

// ─── Lines ──────────────────────────────────────────────────────────────────

/** A file's lines: a last line's newline starts no line of its own. */
export function linesOf(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Past this many differences two texts are shown as one replaced block. */
export const DIFFERENCES_MAX = 1_000;

/** `a` to `b` as patch lines, the shortest way (Myers), bounded. */
export function diffLines(
  a: readonly string[],
  b: readonly string[],
): string[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const same = (line: string) => ` ${line}`;
  return [
    ...a.slice(0, head).map(same),
    ...middle(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
    ...a.slice(a.length - tail).map(same),
  ];
}

function middle(a: string[], b: string[]): string[] {
  const whole = () => [
    ...a.map((line) => `-${line}`),
    ...b.map((line) => `+${line}`),
  ];
  if (!a.length || !b.length) return whole();
  const max = Math.min(a.length + b.length, DIFFERENCES_MAX);
  const mid = max + 1;
  const best = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    // Only what step `d` can read is kept.
    trace.push(best.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      const down =
        k === -d ||
        (k !== d && (best[mid + k - 1] ?? 0) < (best[mid + k + 1] ?? 0));
      let x = down ? (best[mid + k + 1] ?? 0) : (best[mid + k - 1] ?? 0) + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      best[mid + k] = x;
      if (x >= a.length && x - k >= b.length) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return whole();
  const out: string[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = found; d > 0; d--) {
    const seen = trace[d] as Int32Array;
    const at = (k: number) => seen[k + d + 1] ?? 0;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const from = down ? k + 1 : k - 1;
    const px = at(from);
    const py = px - from;
    while (x > px && y > py && x > 0 && y > 0 && a[x - 1] === b[y - 1]) {
      out.push(` ${a[--x]}`);
      y--;
    }
    if (down) out.push(`+${b[--y]}`);
    else out.push(`-${a[--x]}`);
  }
  while (x > 0 && y > 0) {
    out.push(` ${a[--x]}`);
    y--;
  }
  return removedFirst(out.reverse());
}

/** Each changed run with its removed lines before its added ones. */
function removedFirst(lines: string[]): string[] {
  const out: string[] = [];
  let added: string[] = [];
  for (const line of lines) {
    if (line[0] === "+") {
      added.push(line);
      continue;
    }
    if (line[0] === " " && added.length) {
      out.push(...added);
      added = [];
    }
    out.push(line);
  }
  return [...out, ...added];
}

/** A whole file's text to another as one patch. */
export function wholeHunks(old: string, next: string): Hunk[] {
  const lines = diffLines(linesOf(old), linesOf(next));
  return lines.some((line) => line[0] !== " ") ? [{ at: 1, lines }] : [];
}

// ─── A file at known places ─────────────────────────────────────────────────

/** Old lines `from` up to `to` (not in it), still as they were. */
interface Kept {
  from: number;
  to: number;
}
type Segment = Kept | { added: string[] };

const lengthOf = (segment: Segment): number =>
  "added" in segment ? segment.added.length : segment.to - segment.from;

/** An edit that does not fit the file as the edits before it left it. */
class Moved extends Error {}

/**
 * A file as the turn's edits leave it, said against how the turn found it:
 * which old lines stand, and what was put between them.
 *
 * NOTE: Edits are laid on each other, not summed: a line added by one and
 * taken out by the next is no change. The rest of the file is never known,
 * so each edit's own lines are checked against what is; one that does not
 * fit (a formatter ran in between) throws {@link Moved}.
 */
class Placed {
  readonly kind = "placed";
  segments: Segment[];
  /** The text of old lines taken out, and of others a patch showed. */
  readonly seen = new Map<number, string>();

  constructor(created: boolean) {
    this.segments = created ? [] : [{ from: 1, to: Number.POSITIVE_INFINITY }];
  }

  /** The whole file, when the turn wrote all of it; else null. */
  whole(): string[] | null {
    const out: string[] = [];
    for (const segment of this.segments) {
      if (!("added" in segment)) return null;
      out.push(...segment.added);
    }
    return out;
  }

  apply(hunks: readonly Hunk[]): void {
    for (const hunk of hunks) this.check(hunk);
    // Last first: one above is not moved by one below it.
    for (const hunk of [...hunks].sort((a, b) => b.at - a.at)) {
      let at = hunk.at;
      for (let index = 0; index < hunk.lines.length; ) {
        const sign = hunk.lines[index]?.[0];
        let end = index;
        while (end < hunk.lines.length && hunk.lines[end]?.[0] === sign) end++;
        const texts = hunk.lines.slice(index, end).map((line) => line.slice(1));
        if (sign === "+") this.splice(at, 0, texts);
        if (sign === "-") this.splice(at, texts.length, []);
        else if (sign === "+" || sign === " ") at += texts.length;
        index = end;
      }
    }
  }

  /** Check a hunk's old lines against what is known, and learn the rest. */
  private check(hunk: Hunk): void {
    const olds = hunk.lines.filter(
      (line) => line[0] === " " || line[0] === "-",
    );
    let before = 0;
    let index = 0;
    const learnt: [number, string][] = [];
    for (const segment of this.segments) {
      const length = lengthOf(segment);
      while (index < olds.length && hunk.at + index - 1 < before + length) {
        const text = (olds[index] as string).slice(1);
        const offset = hunk.at + index - 1 - before;
        if ("added" in segment) {
          if (segment.added[offset] !== text) throw new Moved();
        } else {
          const line = segment.from + offset;
          const known = this.seen.get(line);
          if (known !== undefined && known !== text) throw new Moved();
          learnt.push([line, text]);
        }
        index++;
      }
      if (index >= olds.length) break;
      before += length;
    }
    if (index < olds.length) throw new Moved();
    for (const [line, text] of learnt) this.seen.set(line, text);
  }

  /** Take `count` lines out at line `at` and put `added` in their place. */
  private splice(at: number, count: number, added: string[]): void {
    const out: Segment[] = [];
    const put = (segment: Segment) => {
      if (lengthOf(segment) <= 0) return;
      const last = out.at(-1);
      if (last && "added" in last && "added" in segment)
        out[out.length - 1] = { added: [...last.added, ...segment.added] };
      else out.push(segment);
    };
    const from = at - 1;
    const to = from + count;
    let before = 0;
    let done = false;
    for (const segment of this.segments) {
      const length = lengthOf(segment);
      const part = (start: number, end: number): Segment =>
        "added" in segment
          ? { added: segment.added.slice(start, end) }
          : { from: segment.from + start, to: segment.from + end };
      if (!done && before + length > from) {
        put(part(0, from - before));
        put({ added });
        done = true;
      }
      if (before + length <= from) put(segment);
      else if (before + length > to)
        put(part(Math.max(0, to - before), length));
      before += length;
    }
    if (!done) put({ added });
    this.segments = out;
  }

  /** The file is gone: of its old lines, those `text` names are known. */
  empty(text: string[]): void {
    this.apply([{ at: 1, lines: text.map((line) => `-${line}`) }]);
    this.segments = [];
  }

  /** The net change as a patch's hunks, with up to 3 known lines around. */
  hunks(): NetHunk[] {
    const out: NetHunk[] = [];
    let hunk: NetHunk | null = null;
    /** The next old line, and how much longer the file has grown above it. */
    let old = 1;
    let grown = 0;
    let pending: string[] = [];
    const change = (to: number) => {
      const removed: string[] = [];
      for (let line = old; line < to; line++)
        removed.push(this.seen.get(line) ?? "");
      let lines = diffLines(removed, pending);
      let start = old;
      pending = [];
      const first = lines.findIndex((line) => line[0] !== " ");
      if (first === -1) {
        for (const line of lines) this.seen.set(start++, line.slice(1));
        old = to;
        return;
      }
      // Lines the same on both sides stand around the change.
      for (const line of lines.slice(0, first))
        this.seen.set(start++, line.slice(1));
      lines = lines.slice(first);
      while (lines.at(-1)?.[0] === " ") {
        this.seen.set(--to, (lines.pop() as string).slice(1));
      }
      const above: string[] = [];
      const floor: number = hunk ? hunk.old + hunk.oldCount : 1;
      for (let line = start - 1; line >= floor && above.length < 3; line--) {
        const text = this.seen.get(line);
        if (text === undefined) break;
        above.unshift(` ${text}`);
      }
      if (!hunk || start - above.length > floor || out.length === 0) {
        hunk = {
          old: start - above.length,
          next: start - above.length + grown,
          oldCount: 0,
          newCount: 0,
          lines: [],
        };
        out.push(hunk);
      }
      add(hunk, above);
      add(hunk, lines);
      grown += hunkGrowth(lines);
      old = to;
    };
    const below = (to: number) => {
      if (!hunk) return;
      const from = hunk.old + hunk.oldCount;
      for (let line = from; line < to && line < from + 3; line++) {
        const text = this.seen.get(line);
        if (text === undefined) break;
        add(hunk, [` ${text}`]);
      }
    };
    let highest = 0;
    for (const line of this.seen.keys()) highest = Math.max(highest, line);
    for (const segment of this.segments) {
      if ("added" in segment) {
        pending.push(...segment.added);
        continue;
      }
      if (pending.length || segment.from > old) change(segment.from);
      old = segment.to;
      below(segment.to);
    }
    if (pending.length || (old <= highest && old !== Number.POSITIVE_INFINITY))
      change(Math.max(old, highest + 1));
    return out;
  }
}

/** A hunk of the net change, with its place on both sides. */
export interface NetHunk {
  old: number;
  next: number;
  oldCount: number;
  newCount: number;
  lines: string[];
}

function add(hunk: NetHunk, lines: readonly string[]): void {
  for (const line of lines) {
    if (line[0] !== "+") hunk.oldCount++;
    if (line[0] !== "-") hunk.newCount++;
    hunk.lines.push(line);
  }
}

function hunkGrowth(lines: readonly string[]): number {
  let grown = 0;
  for (const line of lines)
    if (line[0] === "+") grown++;
    else if (line[0] === "-") grown--;
  return grown;
}

// ─── A file at places nobody wrote down ─────────────────────────────────────

/** How long a replaced text must be to be known again inside another. */
const TELLING = 24;

/** Pieces of text put for others: counted, their lines not numbered. */
class Loose {
  readonly kind = "loose";
  readonly pieces: { old: string; next: string }[] = [];

  replace(old: string, next: string): void {
    // An edit of what an earlier one wrote is one change, not two. An old
    // text is the only one of its kind in the file, or the CLI refuses it.
    for (const piece of this.pieces) {
      if (old && piece.next.includes(old)) {
        piece.next = swap(piece.next, old, next, false);
        return;
      }
      if (piece.next.trim().length >= TELLING && old.includes(piece.next)) {
        piece.old = swap(old, piece.next, piece.old, false);
        piece.next = next;
        return;
      }
    }
    this.pieces.push({ old, next });
  }

  hunks(): NetHunk[] {
    let old = 1;
    let next = 1;
    return this.pieces.flatMap((piece) => {
      const lines = diffLines(piece.old.split("\n"), piece.next.split("\n"));
      if (lines.every((line) => line[0] === " ")) return [];
      const hunk: NetHunk = { old, next, oldCount: 0, newCount: 0, lines: [] };
      add(hunk, lines);
      old += hunk.oldCount + 1;
      next += hunk.newCount + 1;
      return [hunk];
    });
  }
}

/** `text` with `old` put as `next`, taken as they are (no `$1`). */
export function swap(
  text: string,
  old: string,
  next: string,
  all: boolean,
): string {
  if (all) return text.split(old).join(next);
  const at = text.indexOf(old);
  return at < 0 ? text : text.slice(0, at) + next + text.slice(at + old.length);
}

// ─── A turn's files ─────────────────────────────────────────────────────────

/** One file's edits in a turn, laid on each other. */
interface FileState {
  /** The path it had when the turn began, when the turn moved it. */
  from: string | null;
  created: boolean;
  deleted: boolean;
  /** An edit whose lines are not recorded: no counts are told. */
  unknown: boolean;
  /**
   * Its change, in pieces: a new one starts where an edit does not fit the
   * file as the one before left it. Their counts add up.
   */
  parts: (Placed | Loose)[];
}

function change(state: FileState, edit: EditChange): void {
  const last = state.parts.at(-1);
  const wasDeleted = state.deleted;
  state.deleted = false;
  switch (edit.kind) {
    case "unknown":
      state.unknown = true;
      return;
    case "create": {
      const lines = linesOf(edit.text);
      const text = lines.map((line) => `+${line}`);
      if (last?.kind === "placed" && wasDeleted) {
        last.apply([{ at: 1, lines: text }]);
        return;
      }
      const part = new Placed(true);
      if (!state.parts.length && !state.unknown) state.created = true;
      part.apply([{ at: 1, lines: text }]);
      state.parts.push(part);
      return;
    }
    case "write": {
      const whole = last?.kind === "placed" ? last.whole() : null;
      if (last?.kind !== "placed" || !whole) {
        state.unknown = true;
        return;
      }
      last.apply(wholeHunks(whole.join("\n"), edit.text));
      return;
    }
    case "hunks": {
      if (!edit.hunks.length) return;
      if (last?.kind === "placed")
        try {
          last.apply(edit.hunks);
          return;
        } catch (error) {
          if (!(error instanceof Moved)) throw error;
        }
      const part = new Placed(false);
      state.parts.push(part);
      try {
        part.apply(edit.hunks);
      } catch (error) {
        // A patch at odds with itself: its lines say nothing.
        if (!(error instanceof Moved)) throw error;
        state.unknown = true;
      }
      return;
    }
    case "replace": {
      const whole = last?.kind === "placed" ? last.whole() : null;
      if (last?.kind === "placed" && whole) {
        const text = whole.join("\n");
        if (edit.old && text.includes(edit.old)) {
          last.apply(
            wholeHunks(text, swap(text, edit.old, edit.next, edit.all)),
          );
          return;
        }
      }
      // How many places it went to is not written down.
      if (edit.all) {
        state.unknown = true;
        return;
      }
      const part = last?.kind === "loose" ? last : new Loose();
      if (part !== last) state.parts.push(part);
      part.replace(edit.old, edit.next);
      return;
    }
    case "delete": {
      state.deleted = true;
      if (state.created) {
        state.parts = [];
        return;
      }
      if (edit.text === null) {
        state.unknown = true;
        return;
      }
      const lines = linesOf(edit.text);
      if (last?.kind === "placed")
        try {
          last.empty(lines);
          return;
        } catch (error) {
          if (!(error instanceof Moved)) throw error;
        }
      const part = new Placed(false);
      part.empty(lines);
      state.parts = [part];
      return;
    }
  }
}

/** One file as a turn left it. */
export interface NetFile {
  /** Absolute. */
  path: string;
  from: string | null;
  op: AgentFileOp;
  /** Lines added and removed; null when the transcript cannot tell. */
  added: number | null;
  removed: number | null;
  state: FileState;
}

/**
 * Files as a run of edits leaves them, taken one edit at a time: what is
 * asked again after one more edit is counted again for that file only.
 *
 * A file made and removed again in the same run is none.
 */
export class NetEdits {
  /** By the path each has now, in the order first touched. */
  private readonly states = new Map<string, FileState>();
  private readonly counted = new WeakMap<FileState, NetFile | null>();

  add(edit: FileEdit): void {
    const { states } = this;
    let state = states.get(edit.from ?? edit.path);
    if (!state) {
      state = {
        from: null,
        created: false,
        deleted: false,
        unknown: false,
        parts: [],
      };
      states.set(edit.from ?? edit.path, state);
    }
    if (edit.from && edit.from !== edit.path) {
      states.delete(edit.from);
      states.set(edit.path, state);
      state.from ??= edit.from;
      // Moved back to where it was.
      if (state.from === edit.path) state.from = null;
    }
    for (const entry of edit.changes) change(state, entry);
    this.counted.delete(state);
  }

  files(): NetFile[] {
    return [...this.states].flatMap(([path, state]) => {
      let file = this.counted.get(state);
      if (file === undefined) {
        file = netFile(path, state);
        this.counted.set(state, file);
      }
      return file ? [file] : [];
    });
  }
}

/** The net change of the file `state` is; null for one made and removed. */
function netFile(path: string, state: FileState): NetFile | null {
  if (state.created && state.deleted) return null;
  let added = 0;
  let removed = 0;
  if (!state.unknown)
    for (const part of state.parts)
      for (const hunk of part.hunks())
        for (const line of hunk.lines)
          if (line[0] === "+") added++;
          else if (line[0] === "-") removed++;
  return {
    path,
    from: state.created || state.deleted ? null : state.from,
    op: state.deleted
      ? "deleted"
      : state.created
        ? "added"
        : state.from
          ? "renamed"
          : "modified",
    added: state.unknown ? null : added,
    removed: state.unknown ? null : removed,
    state,
  };
}

/** The net change of each file `edits` touched, as {@link NetEdits} has it. */
export function netFiles(edits: readonly FileEdit[]): NetFile[] {
  const net = new NetEdits();
  for (const edit of edits) net.add(edit);
  return net.files();
}

/** `edits` that say something of `path`, the names it had before included. */
export function editsOf<T extends { path: string; from?: string }>(
  edits: readonly T[],
  path: string,
): T[] {
  const names = new Set([path]);
  const out: T[] = [];
  for (const edit of [...edits].reverse())
    if (names.has(edit.path)) {
      if (edit.from) names.add(edit.from);
      out.push(edit);
    }
  return out.reverse();
}

// ─── What the page is given ─────────────────────────────────────────────────

/** `/private/var/x` and `/var/x` are one folder on a Mac: the short one. */
export const unprivate = (path: string): string =>
  path.replace(/^\/private(?=\/(?:var|tmp|etc)(?:\/|$))/, "");

/**
 * `path` as the card says it: relative to `folder`, or for a file outside
 * it, where it is, from `~` when under the home folder.
 */
export function shownPath(path: string, folder: string, home: string): string {
  const full = unprivate(path);
  const inside = `${unprivate(folder).replace(/\/$/, "")}/`;
  if (full.startsWith(inside)) return full.slice(inside.length);
  const own = `${unprivate(home).replace(/\/$/, "")}/`;
  return home && full.startsWith(own) ? `~/${full.slice(own.length)}` : full;
}

/** {@link netFiles} as the turn carries them: paths and small numbers. */
export function turnFiles(
  edits: readonly FileEdit[],
  folder: string,
  home: string,
): TurnFile[] {
  return netFiles(edits).map(({ path, from, op, added, removed }) => ({
    path: shownPath(path, folder, home),
    ...(from ? { from: shownPath(from, folder, home) } : {}),
    op,
    added,
    removed,
  }));
}

/** The most lines, and characters, of one file's diff the page is sent. */
const PATCH_LINES_MAX = 3_000;
const PATCH_CHARS_MAX = 512 * 1024;

/** One file's net change as a unified patch. */
export interface NetPatch {
  /** Empty when no line of it is recorded, or none is changed. */
  patch: string;
  /** Whether its line numbers are the file's own. */
  numbered: boolean;
  /** Part of what the turn did to the file is not in it: not recorded. */
  partial: boolean;
  /** Longer than the page is sent: `patch` is its start. */
  cut: boolean;
  /** Added and removed lines past where `patch` was cut. */
  left: number;
}

const changedIn = (lines: readonly string[]): number =>
  lines.filter((line) => line[0] !== " ").length;

export function netPatch(file: NetFile, name: string): NetPatch {
  const { state } = file;
  const lines: string[] = [];
  let chars = 0;
  let cut = false;
  let left = 0;
  for (const part of state.parts)
    for (const hunk of part.hunks()) {
      if (cut) {
        left += changedIn(hunk.lines);
        continue;
      }
      const kept: NetHunk = { ...hunk, oldCount: 0, newCount: 0, lines: [] };
      for (const line of hunk.lines) {
        if (lines.length + kept.lines.length >= PATCH_LINES_MAX) cut = true;
        chars += line.length + 1;
        if (cut || chars > PATCH_CHARS_MAX) {
          cut = true;
          left += changedIn(hunk.lines.slice(kept.lines.length));
          break;
        }
        add(kept, [line]);
      }
      if (!kept.lines.length) continue;
      // A side with no lines is numbered by the line before it.
      const old = kept.oldCount ? kept.old : kept.old - 1;
      const next = kept.newCount ? kept.next : kept.next - 1;
      lines.push(
        `@@ -${old},${kept.oldCount} +${next},${kept.newCount} @@`,
        ...kept.lines,
      );
    }
  const before = file.op === "added" ? "/dev/null" : `a/${name}`;
  const after = file.op === "deleted" ? "/dev/null" : `b/${name}`;
  return {
    patch: lines.length
      ? `--- ${before}\n+++ ${after}\n${lines.join("\n")}\n`
      : "",
    // Pieces with a change between them are each numbered on their own.
    numbered: state.parts.length === 1 && state.parts[0]?.kind === "placed",
    partial: state.unknown,
    cut,
    left,
  };
}

// ─── Each CLI's records ─────────────────────────────────────────────────────

/** A unified diff's hunks, whatever stands before the first. */
export function unifiedHunks(diff: string): Hunk[] {
  const out: Hunk[] = [];
  let hunk: Hunk | null = null;
  let olds = 0;
  let news = 0;
  for (const line of diff.split("\n")) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (head && olds <= 0 && news <= 0) {
      olds = head[2] === undefined ? 1 : Number(head[2]);
      news = head[3] === undefined ? 1 : Number(head[3]);
      // With no old line, the header names the line before.
      hunk = { at: Number(head[1]) + (olds === 0 ? 1 : 0), lines: [] };
      out.push(hunk);
      continue;
    }
    if (!hunk || (olds <= 0 && news <= 0)) continue;
    // A blank unchanged line whose space was trimmed.
    const text = line === "" ? " " : line;
    if (text[0] === "\\") continue;
    if (text[0] !== "+") olds--;
    if (text[0] !== "-") news--;
    hunk.lines.push(text);
  }
  return out;
}

/** The file tools of Claude, whose calls name the file they edit. */
export const CLAUDE_EDIT_TOOLS: ReadonlySet<string> = new Set([
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
]);

/** The path a Claude file tool's input names, as written; null for none. */
export function claudeEditPath(input: unknown): string | null {
  const fields = record(input);
  return str(fields.file_path) ?? str(fields.notebook_path);
}

/** An `Edit`'s or `Write`'s own text, when its result keeps no patch. */
function claudeInput(tool: string, input: Json, said: string): EditChange[] {
  const replaced = (edit: Json): EditChange => {
    const old = str(edit.old_string);
    const next = str(edit.new_string);
    if (old === null || next === null) return { kind: "unknown" };
    return old
      ? { kind: "replace", old, next, all: edit.replace_all === true }
      : { kind: "create", text: next };
  };
  if (tool === "Edit") return [replaced(input)];
  if (tool === "MultiEdit" && Array.isArray(input.edits) && input.edits.length)
    return input.edits.map((edit) => replaced(record(edit)));
  const content = str(input.content);
  if (tool === "Write" && content !== null)
    return [
      /\bcreated successfully\b/.test(said)
        ? { kind: "create", text: content }
        : { kind: "write", text: content },
    ];
  return [{ kind: "unknown" }];
}

/**
 * What one Claude file-tool call that went through did.
 *
 * @param result The result line's `toolUseResult`; a sub-agent's has none.
 * @param said The result's text, which tells a new file from a changed one.
 */
export function claudeChanges(
  tool: string,
  input: unknown,
  result: unknown,
  said: string,
): EditChange[] {
  const kept = record(result);
  const patch = Array.isArray(kept.structuredPatch)
    ? (kept.structuredPatch as unknown[])
    : null;
  if (patch) {
    const content = str(kept.content);
    if (kept.type === "create" && content !== null)
      return [{ kind: "create", text: content }];
    const hunks = patch.flatMap((entry): Hunk[] => {
      const { oldStart, lines } = record(entry);
      return Array.isArray(lines) && lines.length
        ? [
            {
              at: Math.max(1, typeof oldStart === "number" ? oldStart : 1),
              lines: lines.filter(
                (line): line is string =>
                  typeof line === "string" && line[0] !== "\\",
              ),
            },
          ]
        : [];
    });
    if (kept.oldString === "" && !kept.originalFile)
      return [{ kind: "create", text: str(kept.newString) ?? "" }];
    if (hunks.length) return [{ kind: "hunks", hunks }];
    // Written as it already was.
    if (content !== null && content === kept.originalFile) return [];
  }
  const old = str(kept.original_file);
  const next = str(kept.updated_file);
  if (old !== null && next !== null)
    return [{ kind: "hunks", hunks: wholeHunks(old, next) }];
  return claudeInput(tool, record(input), said);
}

/** The files one of Codex's `FileChange` items changed. */
export function codexEdits(
  item: unknown,
  resolve: (path: string) => string,
): FileEdit[] {
  const { type, status, changes } = record(item);
  if (type !== "FileChange" || status !== "completed") return [];
  return Object.entries(record(changes)).flatMap(
    ([file, value]): FileEdit[] => {
      const { type, content, unified_diff, move_path } = record(value);
      const text = str(content);
      const path = resolve(file);
      if (type === "add")
        return [
          {
            path,
            changes: [
              text === null ? { kind: "unknown" } : { kind: "create", text },
            ],
          },
        ];
      if (type === "delete")
        return [{ path, changes: [{ kind: "delete", text }] }];
      if (type !== "update") return [];
      const to = str(move_path);
      const hunks = unifiedHunks(str(unified_diff) ?? "");
      const moved = to && resolve(to) !== path ? resolve(to) : null;
      return [
        {
          ...(moved ? { path: moved, from: path } : { path }),
          changes:
            hunks.length || moved
              ? [{ kind: "hunks", hunks }]
              : [{ kind: "unknown" }],
        },
      ];
    },
  );
}

/**
 * The files an `apply_patch` text changes: what an older Codex wrote down.
 * Its hunks carry no line numbers.
 */
export function patchTextEdits(
  patch: string,
  resolve: (path: string) => string,
): FileEdit[] {
  const out: FileEdit[] = [];
  let edit: FileEdit | null = null;
  let mode = "";
  let old: string[] = [];
  let next: string[] = [];
  const flush = () => {
    if (edit && mode === "Add")
      edit.changes.push({ kind: "create", text: next.join("\n") });
    else if (edit && old.join("\n") !== next.join("\n"))
      edit.changes.push(
        old.length
          ? {
              kind: "replace",
              old: old.join("\n"),
              next: next.join("\n"),
              all: false,
            }
          : { kind: "unknown" },
      );
    old = [];
    next = [];
  };
  for (const line of patch.split("\n")) {
    const head = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (head) {
      flush();
      mode = head[1] ?? "";
      edit = { path: resolve((head[2] ?? "").trim()), changes: [] };
      if (mode === "Delete") edit.changes.push({ kind: "delete", text: null });
      out.push(edit);
      continue;
    }
    const to = /^\*\*\* Move to: (.+)$/.exec(line)?.[1];
    if (to && edit) {
      edit.from = edit.path;
      edit.path = resolve(to.trim());
      continue;
    }
    if (line.startsWith("*** End Patch")) break;
    if (line.startsWith("*** ")) continue;
    if (line.startsWith("@@")) {
      if (mode === "Update") flush();
      continue;
    }
    if (!edit || mode === "Delete") continue;
    if (line[0] !== "+") old.push(line.slice(1));
    if (line[0] !== "-") next.push(line.slice(1));
  }
  // The text's last newline is no line of the last hunk.
  flush();
  return out;
}

/** OpenCode's file tools. */
export const OPENCODE_EDIT_TOOLS: ReadonlySet<string> = new Set([
  "edit",
  "write",
  "multiedit",
  "apply_patch",
  "patch",
]);

/**
 * The files one OpenCode tool part changed; none for a call that failed or
 * another tool's.
 *
 * NOTE: A `write` keeps only the new text. Its `exists`, or in a newer
 * OpenCode its words ("Created file…", "Wrote file…"), say whether there was a
 * file before; over one there was, the counts are not known.
 */
export function opencodeEdits(
  part: unknown,
  resolve: (path: string) => string,
): FileEdit[] {
  const { type, name, tool, state } = record(part);
  const called = (str(name) ?? str(tool) ?? "").toLowerCase();
  const { status, input, metadata, content, output } = record(state);
  if (
    type !== "tool" ||
    status !== "completed" ||
    !OPENCODE_EDIT_TOOLS.has(called)
  )
    return [];
  const asked = record(input);
  const kept = record(metadata);
  const path = str(asked.filePath) ?? str(asked.path);
  if (called === "write") {
    const text = str(asked.content);
    if (!path) return [];
    const said = Array.isArray(content)
      ? str(record(content[0]).text)
      : str(output);
    const fresh = kept.exists === false || /^Created file\b/.test(said ?? "");
    return [
      {
        path: resolve(path),
        changes: [
          text === null
            ? { kind: "unknown" }
            : fresh
              ? { kind: "create", text }
              : { kind: "write", text },
        ],
      },
    ];
  }
  const files = Array.isArray(kept.files)
    ? (kept.files as unknown[]).map(record)
    : [];
  const named = files.flatMap((file): FileEdit[] => {
    const at = str(file.movePath) ?? str(file.file) ?? str(file.filePath);
    const from = str(file.filePath) ?? str(file.file);
    if (!at) return [];
    const hunks = unifiedHunks(str(file.patch) ?? str(file.diff) ?? "");
    const status = str(file.status) ?? str(file.type) ?? "";
    const plain = (sign: string) =>
      hunks
        .flatMap((hunk) => hunk.lines)
        .filter((line) => line[0] === sign)
        .map((line) => line.slice(1))
        .join("\n");
    return [
      {
        path: resolve(at),
        ...(str(file.movePath) && from && resolve(from) !== resolve(at)
          ? { from: resolve(from) }
          : {}),
        changes: [
          /^add/.test(status) && hunks.length
            ? { kind: "create", text: plain("+") }
            : /^delete/.test(status)
              ? { kind: "delete", text: hunks.length ? plain("-") : null }
              : hunks.length || str(file.movePath)
                ? { kind: "hunks", hunks }
                : { kind: "unknown" },
        ],
      },
    ];
  });
  if (named.length) return named;
  const patchText =
    str(asked.patchText) ?? str(asked.patch) ?? str(asked.input);
  if (!path) return patchText ? patchTextEdits(patchText, resolve) : [];
  const diff = str(record(kept.filediff).patch) ?? str(kept.diff);
  const hunks = unifiedHunks(diff ?? "");
  const old = str(asked.oldString);
  const next = str(asked.newString);
  return [
    {
      path: resolve(path),
      changes: [
        old === "" && next !== null
          ? { kind: "create", text: next }
          : hunks.length
            ? { kind: "hunks", hunks }
            : old !== null && next !== null
              ? {
                  kind: "replace",
                  old,
                  next,
                  all: asked.replaceAll === true,
                }
              : { kind: "unknown" },
      ],
    },
  ];
}

// Where a kept comment stands in the diff as it is now, and how the comments
// read as one message.
import type { FileDiffMetadata } from "@pierre/diffs";
import {
  type DiffRow,
  diffRows,
} from "#/components/shared/diff/patch-view.lines";
import {
  type CommentRow,
  clipRow,
  type DiffComment,
} from "#/stores/diff-comments";

type End = DiffComment["end"];

export interface Place {
  /** The line it stands under, 0 for above the file; null when the file is gone. */
  at: { side: "additions" | "deletions"; lineNumber: number } | null;
  /** Its lines changed since: `rows` is then the code it was written on. */
  outdated: boolean;
  rows: readonly CommentRow[];
  end: End;
  /** Its place in the whole diff, to list comments in reading order. */
  order: number;
}

const removed = (row: Pick<CommentRow, "kind">) => row.kind === "-";

/**
 * Where `wanted` is in `rows`: at the lines it was on, or at the one other
 * place that has the same code (lines added above it move it down). Null when
 * it is gone, or could be any of several places.
 *
 * An added line that was committed since reads as unchanged: still the same.
 */
function findRows(
  rows: readonly CommentRow[],
  wanted: readonly CommentRow[],
): number | null {
  const same = (at: number) =>
    wanted.every((want, index) => {
      const row = rows[at + index];
      return (
        row !== undefined &&
        removed(row) === removed(want) &&
        clipRow(row.text) === want.text
      );
    });
  const [first] = wanted;
  if (!first) return null;
  const there = rows.findIndex(
    (row) => row.line === first.line && removed(row) === removed(first),
  );
  if (there !== -1 && same(there)) return there;
  let found: number | null = null;
  for (let at = 0; at + wanted.length <= rows.length; at++) {
    if (!same(at)) continue;
    if (found !== null) return null;
    found = at;
  }
  return found;
}

function nearest(rows: readonly DiffRow[], end: End): number {
  let best = -1;
  let distance = Number.POSITIVE_INFINITY;
  for (const [index, row] of rows.entries()) {
    if (removed(row) !== removed(end)) continue;
    const away = Math.abs(row.line - end.line);
    if (away < distance) {
      best = index;
      distance = away;
    }
  }
  return best === -1 ? rows.length - 1 : best;
}

/** `saved` where it stands now: the same code, as short as it was kept. */
const movedTo = (saved: readonly CommentRow[], rows: readonly CommentRow[]) =>
  saved.map((row, index) => ({ ...rows[index], text: row.text }));

const under = (row: End) => ({
  side: removed(row) ? ("deletions" as const) : ("additions" as const),
  lineNumber: row.line,
});

/** Whether only the file itself can tell if the comment's lines are the same. */
export const needsText = (comment: DiffComment, file: FileDiffMetadata) =>
  file.isPartial &&
  comment.rows.every((row) => row.kind === " ") &&
  findRows(diffRows(file), comment.rows) === null;

/**
 * Finds a comment's lines in the diff as it is now.
 *
 * @param file Its file in the diff; undefined when it has no change any more.
 * @param text The file's lines on disk, for unchanged lines the patch leaves
 *   out; undefined until read.
 * @param expanded Whether those lines are drawn: the comment was written on
 *   them after expanding the file.
 */
export function placeComment(
  comment: DiffComment,
  file: FileDiffMetadata | undefined,
  text: readonly string[] | undefined,
  expanded: boolean,
): Omit<Place, "order"> & { row: number } {
  const { rows: saved, count, end } = comment;
  const rows = file ? diffRows(file) : [];
  if (!file || !rows.length)
    return { at: null, outdated: true, rows: saved, end, row: 0 };

  const last = (from: number, all: readonly CommentRow[]) =>
    Math.min(from + count, all.length) - 1;
  const found = findRows(rows, saved);
  if (found !== null) {
    const row = last(found, rows);
    return {
      at: under(rows[row]),
      outdated: false,
      rows: movedTo(saved, rows.slice(found)),
      end: rows[row],
      row,
    };
  }

  const above = { side: "additions" as const, lineNumber: 0 };
  if (saved.every((row) => row.kind === " ")) {
    if (!text) return { at: above, outdated: false, rows: saved, end, row: 0 };
    const all = text.map((entry, index) => ({
      kind: " " as const,
      line: index + 1,
      text: entry.replace(/\r?\n$/, ""),
    }));
    const from = findRows(all, saved);
    if (from !== null) {
      const now = all[last(from, all)];
      return {
        at: expanded ? under(now) : above,
        outdated: false,
        rows: movedTo(saved, all.slice(from)),
        end: now,
        row: expanded ? nearest(rows, now) : 0,
      };
    }
  }

  const row = nearest(rows, end);
  return { at: under(rows[row]), outdated: true, rows: saved, end, row };
}

/** The line numbers a comment is on: the new file's, unless all were removed. */
function span(rows: readonly CommentRow[], end: End) {
  const all = [...rows, end];
  const kept = all.filter((row) => !removed(row));
  const lines = (kept.length ? kept : all).map((row) => row.line);
  return {
    from: Math.min(...lines),
    to: Math.max(...lines),
    gone: kept.length === 0,
  };
}

/** "Line 12", "Lines 12–15", "Removed line 3". */
export function linesLabel({ rows, end }: Pick<Place, "rows" | "end">): string {
  const { from, to, gone } = span(rows, end);
  const word = from === to ? "line" : "lines";
  const numbers = from === to ? from : `${from}–${to}`;
  return gone ? `Removed ${word} ${numbers}` : `L${word.slice(1)} ${numbers}`;
}

/** A comment's code, each line with its `+`, `-` or space, as a diff has it. */
export const codeOf = (rows: readonly CommentRow[]) =>
  rows.map((row) => `${row.kind}${row.text}`).join("\n");

/** A fence longer than any run of backticks in `code`. */
function fenceFor(code: string): string {
  const longest = (code.match(/`+/g) ?? []).reduce(
    (most, run) => Math.max(most, run.length),
    2,
  );
  return "`".repeat(longest + 1);
}

/**
 * The comments as one message: for each its file and lines, the code, and
 * what was written.
 */
export function commentsMessage(
  comments: readonly {
    comment: DiffComment;
    place: Pick<Place, "rows" | "end" | "outdated">;
  }[],
): string {
  const parts = comments.map(({ comment, place }) => {
    const { from, to, gone } = span(place.rows, place.end);
    const where = `\`${comment.path}:${from === to ? from : `${from}-${to}`}\``;
    const said = [
      ...(gone ? ["removed"] : []),
      ...(place.outdated ? ["outdated: these lines changed since"] : []),
    ].join(", ");
    const cut = comment.count - comment.rows.length;
    const code = codeOf(place.rows);
    const fence = fenceFor(code);
    return [
      said ? `${where} (${said})` : where,
      `${fence}diff\n${code}\n${fence}`,
      ...(cut > 0 ? [`(${cut} more lines)`] : []),
      comment.text,
    ].join("\n");
  });
  return `Comments on the current changes:\n\n${parts.join("\n\n")}\n`;
}

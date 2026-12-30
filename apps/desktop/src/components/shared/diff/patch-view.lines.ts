// The lines of a parsed diff as a flat list, for what works on lines rather
// than files: picking a range, moving through it by keyboard, and finding a
// kept piece of code again.
import {
  type FileDiffMetadata,
  parsePatchFiles,
  type SelectedLineRange,
} from "@pierre/diffs";

export interface DiffRow {
  kind: "+" | "-" | " ";
  /** Its number in the old file when `kind` is `-`, else in the new one. */
  line: number;
  /** An unchanged line's number in the old file. */
  old?: number;
  text: string;
}

export function parsePatch(patch: string): FileDiffMetadata[] {
  return patch ? parsePatchFiles(patch).flatMap((parsed) => parsed.files) : [];
}

const textOf = (lines: readonly string[], index: number) =>
  (lines[index] ?? "").replace(/\r?\n$/, "");

function readRows(file: FileDiffMetadata, gaps: boolean): DiffRow[] {
  const { additionLines: added, deletionLines: removed } = file;
  const out: DiffRow[] = [];
  // Between hunks both files are the same, so one runs along the other.
  const fill = (from: number, to: number, shift: number) => {
    for (let line = from; line < to; line++)
      out.push({
        kind: " ",
        line,
        old: line + shift,
        text: textOf(added, line - 1),
      });
  };
  let nextNew = 1;
  let shift = 0;
  for (const hunk of file.hunks) {
    // NOTE: A side with no lines is numbered by the line BEFORE it
    // (`@@ -1,2 +0,0 @@`), so its first line would be the one after.
    let line = hunk.additionStart + (hunk.additionCount === 0 ? 1 : 0);
    let old = hunk.deletionStart + (hunk.deletionCount === 0 ? 1 : 0);
    if (gaps) fill(nextNew, line, shift);
    for (const part of hunk.hunkContent) {
      if (part.type === "context") {
        for (let at = 0; at < part.lines; at++)
          out.push({
            kind: " ",
            line: line++,
            old: old++,
            text: textOf(added, part.additionLineIndex + at),
          });
        continue;
      }
      for (let at = 0; at < part.deletions; at++)
        out.push({
          kind: "-",
          line: old++,
          text: textOf(removed, part.deletionLineIndex + at),
        });
      for (let at = 0; at < part.additions; at++)
        out.push({
          kind: "+",
          line: line++,
          text: textOf(added, part.additionLineIndex + at),
        });
    }
    nextNew = line;
    shift = old - line;
  }
  if (gaps) fill(nextNew, added.length + 1, shift);
  return out;
}

const cache = new WeakMap<
  FileDiffMetadata,
  { hunks: FileDiffMetadata["hunks"]; rows: DiffRow[] }
>();

/**
 * The lines a file's patch names, in the order a unified diff draws them.
 *
 * NOTE: Kept per file, and by its hunks: expanding a file fills the same
 * object in place, with other indexes.
 */
export function diffRows(file: FileDiffMetadata): DiffRow[] {
  const kept = cache.get(file);
  if (kept?.hunks === file.hunks) return kept.rows;
  const rows = readRows(file, false);
  cache.set(file, { hunks: file.hunks, rows });
  return rows;
}

const sideOf = (row: DiffRow) =>
  row.kind === "-" ? ("deletions" as const) : ("additions" as const);

/** Where a line of one side is in `rows`; -1 when it is not there. */
export function rowIndex(
  rows: readonly DiffRow[],
  line: number,
  side: SelectedLineRange["side"],
): number {
  return rows.findIndex((row) =>
    side === "deletions"
      ? row.kind === "-"
        ? row.line === line
        : row.old === line
      : row.kind !== "-" && row.line === line,
  );
}

/** The lines a selection takes in, top to bottom. */
export function pickedRows(
  file: FileDiffMetadata,
  range: SelectedLineRange,
): DiffRow[] {
  const within = (rows: readonly DiffRow[]) => {
    const from = rowIndex(rows, range.start, range.side);
    const to = rowIndex(rows, range.end, range.endSide ?? range.side);
    return from === -1 || to === -1
      ? []
      : rows.slice(Math.min(from, to), Math.max(from, to) + 1);
  };
  const picked = within(diffRows(file));
  // Lines the patch left out, drawn since by expanding around a hunk.
  return picked.length || file.isPartial
    ? picked
    : within(readRows(file, true));
}

/** The selection from one line to another. */
export function rangeOf(start: DiffRow, end: DiffRow): SelectedLineRange {
  return {
    start: start.line,
    side: sideOf(start),
    end: end.line,
    endSide: sideOf(end),
  };
}

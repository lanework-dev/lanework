import type { TurnFile, TurnFileDiff } from "#/../shared/conversation";

/** Reads one file's diff, when its row is unfolded. */
export type ReadDiff = () => Promise<TurnFileDiff>;

/**
 * The lines all of `files` gained and lost; null for a single file, whose row
 * says it, and when one of them is not counted: a total that left it out
 * would be wrong.
 */
export function totalOf(
  files: readonly TurnFile[],
): { added: number; removed: number } | null {
  if (files.length < 2) return null;
  let added = 0;
  let removed = 0;
  for (const file of files) {
    if (file.added === null || file.removed === null) return null;
    added += file.added;
    removed += file.removed;
  }
  return { added, removed };
}

const lines = (count: number) => `${count} ${count === 1 ? "line" : "lines"}`;

/** A file's row as a screen reader says it. */
export function spokenEdit(file: TurnFile): string {
  const { path, from, op, added, removed } = file;
  return [
    `What changed in ${path}`,
    op === "added" && "new file",
    op === "deleted" && "deleted",
    op === "renamed" && (from ? `renamed from ${from}` : "renamed"),
    added !== null && added > 0 && `${lines(added)} added`,
    removed !== null && removed > 0 && `${lines(removed)} removed`,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * What stands under (or in place of) a diff that is not all of the change;
 * null when it is.
 */
export function diffNote(
  diff: { patch: string; partial: boolean; cut: boolean },
  op: TurnFile["op"],
  by: "turn" | "session" = "turn",
): string | null {
  if (!diff.patch)
    return diff.partial
      ? "This conversation did not keep what changed in the file."
      : op === "renamed"
        ? "Renamed, with no line changed."
        : `No line is different from before this ${by}.`;
  if (diff.cut) return "A long change: this is its start.";
  if (diff.partial)
    return "This conversation kept only a part of what changed.";
  return null;
}

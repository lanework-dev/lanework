// FE-293: what a Write, Edit, MultiEdit or NotebookEdit waiting on a
// permission card would do to its file, as a diff against the file on disk.
//
// Read-only: the one file its request names is read, at most 2 MB of it and
// for a second and a half. The change comes from the request's whole input,
// which main keeps; the page names three ids and no path.
//
// NOTE: The user allows what this shows, so whatever its lines leave out is a
// note. The tools' own rules are followed as far as Claude Code documents them:
// the old text must be there once, or `replace_all` takes every one.
import { constants } from "node:fs";
import { open, readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { EditNote, EditPreview } from "../../../shared/permission-preview";
import type { PendingPermissionCard } from "../conversation";
import {
  CLAUDE_EDIT_TOOLS,
  claudeChanges,
  claudeEditPath,
  DIFFERENCES_MAX,
  type EditChange,
  type Hunk,
  linesOf,
  netFiles,
  netPatch,
  shownPath,
  swap,
  wholeHunks,
} from "../conversation/turn-edits";
import { textSnapshot } from "../git/worktree-content";

const TIMEOUT = 1500;
/** Past this many lines two texts are not compared: it would hold main up. */
const LINES_MAX = 50_000;
/** Nor when an edit would make more characters than this of one. */
const SIZE_MAX = 8 * 1024 * 1024;

/** What stands at the path now; `why` ends "The file there…". */
type Disk =
  | { kind: "none" }
  | { kind: "text"; text: string }
  | { kind: "unread"; why: string };

const TOO_LONG: Disk = { kind: "unread", why: "is too long to compare" };

interface Found {
  disk: Disk;
  /** Where the path leads once its links are followed, and the folder's own. */
  real: string;
  folder: string;
}

// ─── The file ───────────────────────────────────────────────────────────────

/** `path` with its links followed, also where its last parts do not exist. */
async function realOf(path: string, hops = 0): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    // A link to nothing still says where a new file would go.
    const link = hops < 10 ? await readlink(path).catch(() => null) : null;
    if (link !== null) return realOf(resolve(dirname(path), link), hops + 1);
    const up = dirname(path);
    return up === path ? path : join(await realOf(up, hops), basename(path));
  }
}

async function diskOf(path: string): Promise<Disk> {
  try {
    // Asked before it is opened: a pipe or a device is never opened.
    if (!(await stat(path)).isFile())
      return { kind: "unread", why: "is not a regular file" };
    const handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const read = await textSnapshot(handle);
      if (read.kind === "text") return { kind: "text", text: read.text };
      return {
        kind: "unread",
        why:
          read.reason === "too-large"
            ? "is over 2 MB"
            : read.reason === "binary"
              ? "is not text"
              : "is not a regular file",
      };
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR"
      ? { kind: "none" }
      : { kind: "unread", why: "cannot be read" };
  }
}

/** Reads still going: one that hangs is waited on, never started again. */
const reading = new Map<string, Promise<Found>>();

async function find(path: string, folder: string): Promise<Found> {
  const key = `${folder}\0${path}`;
  let read = reading.get(key);
  if (!read) {
    read = Promise.all([diskOf(path), realOf(path), realOf(folder)])
      .then(([disk, real, folder]) => ({ disk, real, folder }))
      .finally(() => reading.delete(key));
    reading.set(key, read);
  }
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Found>((done) => {
    timer = setTimeout(
      () =>
        done({
          disk: { kind: "unread", why: "took too long to read" },
          real: path,
          folder,
        }),
      TIMEOUT,
    );
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

// ─── Text ───────────────────────────────────────────────────────────────────

/**
 * Characters that are not drawn, or that reorder the ones that are; not a tab,
 * a line's end, or what joins and styles an emoji.
 */
const HIDDEN =
  /(?![\n\t]|\uFE0E|\uFE0F)(?!(?<=\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F)\u200D(?=\p{Extended_Pictographic}))[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

const written = (character: string): string =>
  `<U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}>`;

/** `text` with its hidden characters written out, as `<U+202E>`. */
const spelled = (text: string): string => text.replace(HIDDEN, written);

/** The same for a path, which is one line. */
const spelledPath = (path: string): string =>
  spelled(path).replace(/[\n\t]/g, written);

const tooLong = (text: unknown): boolean =>
  typeof text === "string" && linesOf(text).length > LINES_MAX;

const unix = (text: string): string => text.replaceAll("\r\n", "\n");

/** How `text` ends its lines, in words; null when it has one line. */
function endings(text: string): "CRLF" | "LF" | "a mix of CRLF and LF" | null {
  const lines = text.split("\n").length - 1;
  const crlf = text.split("\r\n").length - 1;
  if (!lines) return null;
  return crlf === 0 ? "LF" : crlf === lines ? "CRLF" : "a mix of CRLF and LF";
}

const known = (text: string): EditNote => ({ text, warn: false });
const warned = (text: string): EditNote => ({ text, warn: true });

/** What one text put for another changes that no line of the diff shows. */
function unseen(old: string, next: string): EditNote[] {
  const notes: EditNote[] = [];
  if (old && next && old.endsWith("\n") !== next.endsWith("\n"))
    notes.push(
      known(
        next.endsWith("\n")
          ? "Adds a newline at the end of the file."
          : "Removes the newline at the end of the file.",
      ),
    );
  return notes;
}

// ─── The change ─────────────────────────────────────────────────────────────

interface Change {
  verb: EditPreview["verb"];
  changes: EditChange[];
  notes: EditNote[];
  /** The name the lines are coloured by, when not the file's. */
  name?: string;
  /** Its lines were paired one by one: nothing was too much to line up. */
  paired?: boolean;
}

const MAY_FAIL = "so this may fail.";

function overwritten(content: string, disk: Disk): Change {
  if (disk.kind === "none") {
    const ends = endings(content);
    return {
      verb: "create",
      changes: [{ kind: "create", text: unix(content) }],
      notes: [
        ...(content ? [] : [known("The new file is empty.")]),
        ...(ends && ends !== "LF" ? [known(`Its lines end in ${ends}.`)] : []),
      ],
    };
  }
  if (disk.kind === "unread")
    return {
      verb: "overwrite",
      changes: [{ kind: "create", text: unix(content) }],
      notes: [
        warned(
          `The file there ${disk.why}, so what this replaces is not shown.`,
        ),
      ],
    };
  const [old, next] = [unix(disk.text), unix(content)];
  const [was, now] = [endings(disk.text), endings(content)];
  const notes = unseen(old, next);
  if (was && now && was !== now)
    notes.push(known(`Line endings change from ${was} to ${now}.`));
  else if (disk.text !== content && was === now && was?.startsWith("a mix"))
    notes.push(known("Which lines end in CRLF may change."));
  if (disk.text === content)
    notes.push(known("The file already holds exactly this: nothing changes."));
  return {
    verb: "overwrite",
    changes: [{ kind: "hunks", hunks: wholeHunks(old, next) }],
    notes,
  };
}

/** The pieces of text themselves, where their places cannot be told. */
const loose = (changes: EditChange[]): EditChange[] =>
  changes.map((change) =>
    change.kind === "replace" ? { ...change, all: false } : change,
  );

function replaced(changes: EditChange[], disk: Disk): Change {
  if (disk.kind === "unread")
    return {
      verb: "edit",
      changes: loose(changes),
      notes: [
        warned(
          `The file ${disk.why}, so where${changes.some((change) => change.kind === "replace" && change.all) ? ", and how often," : ""} this goes in it is not shown.`,
        ),
      ],
    };
  const file = disk.kind === "text" ? unix(disk.text) : null;
  let text = file;
  let problem: string | null = null;
  for (const [index, change] of changes.entries()) {
    if (change.kind === "create") {
      if (!text?.trim()) text = change.text;
      else problem = "A file with text in it is already there";
    } else if (change.kind === "replace") {
      const { old, next, all } = change;
      const places = text === null ? 0 : text.split(old).length - 1;
      if (text === null) problem = "The file is not there";
      else if (!places)
        problem = "The text to replace is not in the file as written here";
      else if (places > 1 && !all)
        problem = `The text to replace is in the file ${places} times, not once`;
      else {
        // NOTE: Claude Code takes a removed line's newline with it.
        const line =
          !next && !old.endsWith("\n") && text.includes(`${old}\n`)
            ? `${old}\n`
            : old;
        // Told before it is made: a short text in many places can grow past
        // what memory holds.
        const size = text.length + (all ? places : 1) * next.length;
        if (size > SIZE_MAX) return replaced(changes, TOO_LONG);
        text = swap(text, line, next, all);
        if (tooLong(text)) return replaced(changes, TOO_LONG);
      }
    }
    if (problem) {
      if (changes.length > 1)
        problem = `Edit ${index + 1} of ${changes.length}: ${problem[0]?.toLowerCase()}${problem.slice(1)}`;
      break;
    }
  }
  if (problem || text === null)
    return {
      verb: "edit",
      changes: loose(changes),
      notes: [warned(`${problem}, ${MAY_FAIL}`)],
    };
  if (file === null)
    return {
      verb: "create",
      changes: [{ kind: "create", text }],
      notes: text ? [] : [known("The new file is empty.")],
    };
  const notes = unseen(file, text);
  if (disk.kind === "text" && endings(disk.text)?.startsWith("a mix"))
    notes.push(
      known("The file mixes CRLF and LF line endings: they may be made one."),
    );
  if (file === text) notes.push(known("Nothing in the file changes."));
  const pairs = pairedHunks(changes, linesOf(file), linesOf(text));
  return {
    verb: "edit",
    changes: [{ kind: "hunks", hunks: pairs ?? wholeHunks(file, text) }],
    notes,
    paired: pairs !== null,
  };
}

/** Lines past which each one more slows the pairing down. */
const PAIRED_MAX = 2_000;

/**
 * A text replaced within lines, in more places than two texts are compared
 * for: each line against itself. Null for any other edit.
 */
function pairedHunks(
  changes: EditChange[],
  old: string[],
  next: string[],
): Hunk[] | null {
  if (
    old.length !== next.length ||
    changes.some(
      (change) =>
        change.kind !== "replace" || /\n/.test(change.old + change.next),
    )
  )
    return null;
  const count = old.filter((line, index) => line !== next[index]).length;
  if (count * 2 <= DIFFERENCES_MAX || count > PAIRED_MAX) return null;
  return [
    {
      at: 1,
      lines: old.flatMap((line, index) =>
        line === next[index] ? [` ${line}`] : [`-${line}`, `+${next[index]}`],
      ),
    },
  ];
}

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};

const sourceOf = (cell: Json): string =>
  Array.isArray(cell.source)
    ? cell.source.join("")
    : typeof cell.source === "string"
      ? cell.source
      : "";

/** A notebook's change is in one cell: its lines, not the file's JSON. */
function cellChange(input: Json, disk: Disk): Change | null {
  const next = typeof input.new_source === "string" ? input.new_source : "";
  const mode = input.edit_mode ?? "replace";
  if (mode !== "replace" && mode !== "insert" && mode !== "delete") return null;
  const blind = (note: string): Change => ({
    verb: "edit",
    changes: mode === "delete" ? [] : [{ kind: "create", text: unix(next) }],
    notes: [warned(note)],
  });
  if (disk.kind === "none")
    return blind(`The notebook is not there, ${MAY_FAIL}`);
  if (disk.kind === "unread")
    return blind(
      `The notebook ${disk.why}, so what this replaces is not shown.`,
    );
  let book: Json;
  try {
    book = record(JSON.parse(disk.text));
  } catch {
    return blind(`The file is not a notebook, ${MAY_FAIL}`);
  }
  const cells = Array.isArray(book.cells) ? book.cells.map(record) : [];
  const id = typeof input.cell_id === "string" ? input.cell_id : null;
  let at = id === null ? -1 : cells.findIndex((cell) => cell.id === id);
  const numbered = id === null ? null : /^cell-(\d+)$/.exec(id);
  if (at < 0 && numbered && Number(numbered[1]) < cells.length)
    at = Number(numbered[1]);
  if (at < 0 && (id !== null || mode !== "insert"))
    return blind(`That cell is not in the notebook, ${MAY_FAIL}`);
  const cell = cells[at] ?? {};
  const type = String(
    input.cell_type ?? (mode === "insert" ? "code" : cell.cell_type),
  );
  const language = record(record(book.metadata).language_info).file_extension;
  const code =
    typeof language === "string" && /^\.\w{1,8}$/.test(language)
      ? language
      : ".py";
  const place = `cell ${at + 1} of ${cells.length}`;
  const old = mode === "insert" ? "" : unix(sourceOf(cell));
  const notes: EditNote[] = [];
  if (mode === "insert")
    notes.push(
      known(
        `A new ${type} cell ${at < 0 ? "at the start" : `after ${place}`}. Lines are counted in the cell.`,
      ),
    );
  else if (mode === "delete") notes.push(known(`Deletes ${place}, whole.`));
  else {
    notes.push(known(`In ${place}. Lines are counted in the cell.`));
    if (type !== cell.cell_type)
      notes.push(known(`The cell turns from ${cell.cell_type} to ${type}.`));
    if (Array.isArray(cell.outputs) && cell.outputs.length)
      notes.push(known("Its saved output is cleared."));
    if (old === unix(next)) notes.push(known("Its text stays as it is."));
  }
  return {
    verb: "edit",
    changes: [
      {
        kind: "hunks",
        hunks: wholeHunks(old, mode === "delete" ? "" : unix(next)),
      },
    ],
    notes,
    name: type === "markdown" ? "cell.md" : `cell${code}`,
  };
}

// ─── The preview ────────────────────────────────────────────────────────────

/** A path outside a folder, as {@link shownPath} says it. */
const OUTSIDE = /^(?:\/|~\/)/;

const samePath = (a: string, b: string): boolean =>
  a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

/**
 * What `tool` called with `input` would do, or null when the input is no edit
 * to be read.
 *
 * @param input The call's whole input, as the CLI sent it.
 * @param folder Where the conversation runs.
 */
export async function editPreview(
  tool: string,
  input: unknown,
  folder: string,
  home: string,
): Promise<EditPreview | null> {
  if (!CLAUDE_EDIT_TOOLS.has(tool)) return null;
  const asked = claudeEditPath(input);
  if (!asked || asked.includes("\0")) return null;
  const path = resolve(folder, asked.replace(/^~(?=\/|$)/, home));
  const fields = record(input);
  if (tooLong(fields.content) || tooLong(fields.new_string)) return null;

  const found = await find(path, folder);
  const disk: Disk =
    found.disk.kind === "text" && tooLong(found.disk.text)
      ? TOO_LONG
      : found.disk;
  let change: Change | null;
  if (tool === "NotebookEdit") change = cellChange(fields, disk);
  else {
    const changes = claudeChanges(tool, input, null, "");
    const [first] = changes;
    if (changes.some((entry) => entry.kind === "unknown")) return null;
    change =
      first?.kind === "write"
        ? overwritten(first.text, disk)
        : replaced(changes, disk);
  }
  if (!change) return null;

  const shown = shownPath(path, folder, home);
  const real = shownPath(found.real, found.folder, home);
  const linked = !samePath(shown, real);
  const notes: EditNote[] = [];
  if (linked)
    notes.push(warned(`Leads through a link to ${spelledPath(real)}`));
  if (OUTSIDE.test(shown) || OUTSIDE.test(real))
    notes.push(warned("Outside the folder this chat works in."));
  notes.push(...change.notes);

  const [net] = netFiles([{ path, changes: change.changes }]);
  if (!net) return null;
  const { patch, numbered, left } = netPatch(
    net,
    change.name ?? spelledPath(basename(path)),
  );
  const added = net.added ?? 0;
  const removed = net.removed ?? 0;
  if (
    numbered &&
    !change.paired &&
    added &&
    removed &&
    added + removed > DIFFERENCES_MAX
  )
    notes.push(
      known(
        "Too much differs to line up: the old lines stand first, then the new.",
      ),
    );
  const plain = spelled(patch);
  if (plain !== patch)
    notes.push(
      warned(
        `Hidden characters are written out, such as ${written(patch.match(HIDDEN)?.[0] ?? "")}.`,
      ),
    );
  return {
    verb: change.verb,
    path: spelledPath(shown),
    added,
    removed,
    patch: plain,
    numbered,
    left,
    notes,
  };
}

/** {@link editPreview} of the request a card shows; null when it has none. */
export async function editOfCard(
  card: PendingPermissionCard | null,
): Promise<EditPreview | null> {
  return card?.agent === "claude" && card.input
    ? editPreview(card.request.tool, card.input, card.folder, homedir())
    : null;
}

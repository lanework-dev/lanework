// Lanework's own record of an Antigravity conversation (BE-25/D20).
//
// agy keeps its history in a SQLite database of undocumented protobuf, which
// Lanework does not read. So the engine writes what the chat drew, one JSON
// line per turn, to `<app home>/antigravity/conversations/<id>.jsonl`: a
// header naming the folder, then each user turn as it is sent and each
// assistant turn as it ends. A turn written again (its id the same) replaces
// the earlier one. agy itself resumes from its own history
// (`session/resume`); this log is only what the chat shows.
//
// Nothing imports Electron.
import {
  appendFile,
  type FileHandle,
  mkdir,
  open,
  readFile,
  stat,
} from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type {
  AssistantTurn,
  Conversation,
  Turn,
  TurnFile,
  TurnFileDiff,
} from "../../../shared/conversation";
import { isAgentSessionId } from "../../../shared/terminal";
import { antigravityHomeDir } from "../antigravity/paths";
import {
  breather,
  inTurn,
  isReadOn,
  type ReadTo,
  readPast,
  wholeLines,
} from "../transcripts/chunks";
import {
  type EditChange,
  type FileEdit,
  type Hunk,
  type RecordedEdit,
  shownPath,
  unifiedHunks,
} from "./turn-edits";

/** The most of one log read, in bytes: a longer one is read from its end. */
const READ_MAX = 32 * 1024 * 1024;
/** The most turns one read answers; the oldest are dropped first. */
const TURNS_MAX = 2_000;
/** The most of a log's first line read to find its folder, in bytes. */
const HEADER_MAX = 16 * 1024;

/** Where the logs are; `home` is a test seam. */
export function antigravityLogDir(home?: string): string {
  return join(antigravityHomeDir(home), "conversations");
}

/**
 * Conversation `id`'s log.
 *
 * @throws When `id` is not a UUID agy named: no path is built from
 *   anything else.
 */
export function antigravityLogPath(id: string, home?: string): string {
  if (!isAgentSessionId(id))
    throw new Error("A valid conversation is required");
  return join(antigravityLogDir(home), `${id}.jsonl`);
}

interface Header {
  v: 1;
  folder: string;
  project: string;
  at: string;
}

/**
 * Start conversation `id`'s log with its folder, unless it has one.
 * Called once agy names a new conversation.
 */
export async function openAntigravityLog(
  id: string,
  folder: string,
  project: string,
  home?: string,
): Promise<void> {
  const path = antigravityLogPath(id, home);
  if (await stat(path).catch(() => null)) return;
  await mkdir(antigravityLogDir(home), { recursive: true, mode: 0o700 });
  const header: Header = {
    v: 1,
    folder,
    project,
    at: new Date().toISOString(),
  };
  await appendFile(path, `${JSON.stringify(header)}\n`, { mode: 0o600 });
}

/** The diffs of the files a turn edited, by the path each is shown as. */
export type TurnDiffs = Record<string, TurnFileDiff>;

/**
 * Append `turn` to conversation `id`'s log. Best effort: a turn the disk
 * refused is still on the page, and the next write tries again.
 *
 * @param diffs What the turn changed in its `files` (FE-284): agy's word for
 *   it is gone once the turn is, so it is written down with it. A read of the
 *   conversation leaves it out.
 */
export async function appendAntigravityTurn(
  id: string,
  turn: Turn,
  home?: string,
  diffs?: TurnDiffs,
): Promise<void> {
  const path = antigravityLogPath(id, home);
  await appendFile(path, `${JSON.stringify({ turn, diffs })}\n`, {
    mode: 0o600,
  });
}

/**
 * The files a turn logged before its diffs were kept: named by its edits,
 * without counts.
 */
function namedFiles(turn: AssistantTurn, folder: string): TurnFile[] {
  const paths = turn.blocks.flatMap((block) =>
    block.type === "tools"
      ? block.calls.flatMap((call) =>
          call.kind === "edit" &&
          call.filePath &&
          !call.error &&
          call.output !== null
            ? [shownPath(call.filePath, folder, homedir())]
            : [],
        )
      : [],
  );
  return [...new Set(paths)].map((path) => ({
    path,
    op: "modified",
    added: null,
    removed: null,
  }));
}

interface Read {
  header: Header;
  turns: Turn[];
  /** Each turn's diffs, by its id. */
  diffs: Map<string, TurnDiffs>;
  truncated: boolean;
}

const isTurn = (value: unknown): value is Turn =>
  !!value &&
  typeof value === "object" &&
  typeof (value as { id?: unknown }).id === "string" &&
  ((value as { role?: unknown }).role === "user" ||
    (value as { role?: unknown }).role === "assistant");

/** A log's first line; null when it is no header. */
function headerOf(line: string): Header | null {
  try {
    const first = JSON.parse(line) as Partial<Header>;
    if (first.v !== 1 || typeof first.folder !== "string") return null;
    return {
      v: 1,
      folder: first.folder,
      project: typeof first.project === "string" ? first.project : "",
      at: typeof first.at === "string" ? first.at : "",
    };
  } catch {
    return null;
  }
}

/** Read conversation `id`'s log; null when there is none. */
async function readLog(id: string, home?: string): Promise<Read | null> {
  const path = antigravityLogPath(id, home);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return null;
  const raw = await readFile(path, "utf8").catch(() => null);
  if (raw === null) return null;
  const lines = raw.split("\n");
  const header = headerOf(lines[0] ?? "");
  if (!header) return null;
  // A log past the cap is read from its end: its oldest turns are dropped.
  let body = lines.slice(1);
  let truncated = false;
  if (raw.length > READ_MAX) {
    let size = 0;
    let from = body.length;
    while (from > 0 && size < READ_MAX) size += (body[--from] ?? "").length + 1;
    body = body.slice(from);
    truncated = true;
  }
  const byId = new Map<string, Turn>();
  const diffs: Read["diffs"] = new Map();
  for (const line of body) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as { turn?: unknown; diffs?: TurnDiffs };
      const { turn } = entry;
      if (!isTurn(turn)) continue;
      if (entry.diffs) diffs.set(turn.id, entry.diffs);
      // Written again: the newer one, in the first one's place.
      byId.set(turn.id, turn);
    } catch {
      // A torn line (the app quit mid-write) is skipped.
    }
  }
  let turns = [...byId.values()];
  if (turns.length > TURNS_MAX) {
    turns = turns.slice(-TURNS_MAX);
    truncated = true;
  }
  return { header, turns, diffs, truncated };
}

/**
 * What turn `turn` of conversation `id` of `folder` changed in `path`.
 *
 * @throws When the turn is not the conversation's, or edited no such file.
 */
export async function readAntigravityTurnDiff(
  folder: string,
  id: string,
  turn: string,
  path: string,
  home?: string,
): Promise<TurnFileDiff> {
  const read = await readLog(id, home);
  const found = read?.turns.find((entry) => entry.id === turn);
  if (read?.header.folder !== folder || found?.role !== "assistant")
    throw new Error("That turn is not in the transcript.");
  const diffs = read.diffs.get(turn);
  if (diffs && Object.hasOwn(diffs, path)) return diffs[path] as TurnFileDiff;
  const files = found.files ?? namedFiles(found, folder);
  if (!files.some((file) => file.path === path))
    throw new Error("That turn did not edit this file.");
  return {
    patch: "",
    numbered: false,
    partial: true,
    cut: false,
    file: wholePath(path, folder),
  };
}

/** A path as {@link shownPath} says it, back as a whole one. */
function wholePath(path: string, folder: string): string {
  const own = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  return isAbsolute(own) ? own : join(folder, own);
}

/** What a turn did to `file`, from the diff the log kept of it. */
function loggedEdit(
  file: TurnFile,
  diff: TurnFileDiff | undefined,
  folder: string,
): FileEdit {
  const hunks = unifiedHunks(diff?.patch ?? "");
  const text = (sign: "+" | "-") =>
    hunks
      .flatMap((hunk) => hunk.lines)
      .filter((line) => line[0] === sign)
      .map((line) => line.slice(1))
      .join("\n");
  const without = (hunk: Hunk, sign: "+" | "-") =>
    hunk.lines
      .filter((line) => line[0] !== sign)
      .map((line) => line.slice(1))
      .join("\n");
  const lost = !diff || diff.partial || diff.cut;
  const changes: EditChange[] =
    file.op === "added" && !lost
      ? [{ kind: "create", text: text("+") }]
      : file.op === "deleted"
        ? [{ kind: "delete", text: hunks.length && !lost ? text("-") : null }]
        : diff?.numbered
          ? [{ kind: "hunks", hunks }]
          : hunks.map((hunk) => ({
              kind: "replace",
              old: without(hunk, "+"),
              next: without(hunk, "-"),
              all: false,
            }));
  return {
    path: diff?.file ?? wholePath(file.path, folder),
    ...(file.from ? { from: wholePath(file.from, folder) } : {}),
    changes: lost ? [...changes, { kind: "unknown" }] : changes,
  };
}

/** What one log said its turns edited, as last read. */
interface LogScan extends ReadTo {
  /** Another number each time it is read from the start. */
  reading: number;
  /** The folder its header names. */
  folder: string | null;
  /** By turn: one written again replaces the earlier. */
  turns: Map<string, RecordedEdit[]>;
}

const logScans = new Map<string, LogScan>();
/** Logs kept; the one asked for longest ago goes first. */
const LOG_SCANS_MAX = 12;
const scanningLog = inTurn();
/** Logs read from the start so far. */
let readings = 0;

/**
 * The edits of one line of a log, by its turn; null for any other line.
 *
 * @param place Tells the line from every other, also of a log written anew.
 */
function loggedTurn(
  line: string,
  place: string,
  folder: string,
): { id: string; edits: RecordedEdit[] } | null {
  let entry: { turn?: unknown; diffs?: TurnDiffs };
  try {
    entry = JSON.parse(line) as typeof entry;
  } catch {
    // A torn line (the app quit mid-write) is skipped.
    return null;
  }
  const { turn, diffs } = entry;
  if (!isTurn(turn) || turn.role !== "assistant") return null;
  return {
    id: turn.id,
    edits: (turn.files ?? namedFiles(turn, folder)).map((file) => ({
      // By its line too: a turn written again has other edits.
      key: `${turn.id} ${place} ${file.path}`,
      at: Date.parse(turn.endedAt ?? turn.at) || 0,
      edit: loggedEdit(file, diffs?.[file.path], folder),
    })),
  };
}

/** Read what `path` added since it was last read, all of it the first time. */
async function scanLog(path: string, signal?: AbortSignal): Promise<LogScan> {
  signal?.throwIfAborted();
  const handle = await open(path, "r");
  try {
    const info = await handle.stat();
    let known = logScans.get(path);
    if (!known || !(await isReadOn(handle, info, known)))
      known = {
        reading: ++readings,
        size: 0,
        mtimeMs: 0,
        end: 0,
        seen: Buffer.alloc(0),
        folder: null,
        turns: new Map(),
      };
    logScans.delete(path);
    logScans.set(path, known);
    if (logScans.size > LOG_SCANS_MAX)
      logScans.delete(logScans.keys().next().value as string);
    if (known.size === info.size) return known;
    const breathe = breather();
    for await (const lines of wholeLines(handle, known.end, info.size)) {
      const { chunk, at } = lines;
      for (let from = 0; from < chunk.length; ) {
        await breathe();
        const to = chunk.indexOf(0x0a, from);
        const line = chunk.toString("utf8", from, to);
        if (at + from === 0) known.folder = headerOf(line)?.folder ?? null;
        else if (known.folder !== null) {
          const place = `${known.reading} ${at + from}`;
          const turn = loggedTurn(line, place, known.folder);
          if (turn) known.turns.set(turn.id, turn.edits);
        }
        from = to + 1;
      }
      readPast(known, lines);
      signal?.throwIfAborted();
    }
    known.size = info.size;
    known.mtimeMs = info.mtimeMs;
    return known;
  } finally {
    await handle.close();
  }
}

/**
 * Every file each finished turn of conversation `id` edited: the log keeps a
 * turn's net change, not its single edits. Read on from where the last read
 * of it stopped.
 *
 * @throws When `signal` gave it up.
 */
export async function readAntigravityEdits(
  folder: string,
  id: string,
  signal?: AbortSignal,
): Promise<RecordedEdit[]> {
  const path = antigravityLogPath(id);
  const read = await scanningLog(path, () =>
    scanLog(path, signal).catch(() => {
      signal?.throwIfAborted();
      return null;
    }),
  );
  return read?.folder === folder ? [...read.turns.values()].flat() : [];
}

/** Whether `id` is an Antigravity conversation Lanework ran in `folder`. */
export async function isAntigravityConversation(
  folder: string,
  id: string,
  home?: string,
): Promise<boolean> {
  if (!isAgentSessionId(id)) return false;
  const path = antigravityLogPath(id, home);
  let file: FileHandle | null = null;
  try {
    file = await open(path, "r");
    const buffer = Buffer.alloc(HEADER_MAX);
    const { bytesRead } = await file.read(buffer, 0, HEADER_MAX, 0);
    const head = buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0];
    return (JSON.parse(head ?? "") as Partial<Header>).folder === folder;
  } catch {
    return false;
  } finally {
    await file?.close().catch(() => {});
  }
}

/**
 * Conversation `id` of `folder` as the chat reads it.
 *
 * @throws When there is no log, or it is another folder's.
 */
export async function readAntigravityConversation(
  folder: string,
  id: string,
  home?: string,
): Promise<Conversation> {
  const read = await readLog(id, home);
  if (!read || read.header.folder !== folder)
    throw new Error("That conversation has no transcript.");
  // A turn the app quit in the middle of is no longer running.
  const turns = read.turns.map((turn) => {
    if (turn.role !== "assistant") return turn;
    const files = turn.files ?? namedFiles(turn, folder);
    return {
      ...turn,
      ...(files.length ? { files } : {}),
      ...(turn.open ? { open: false, endedAt: turn.endedAt ?? turn.at } : {}),
    };
  });
  return {
    id,
    agent: "antigravity",
    cwd: folder,
    branch: null,
    turns,
    working: false,
    card: null,
    settings: null,
    truncated: read.truncated,
  };
}

// The files a whole session edited (FE-309): the line at the top of its chat,
// its list, and one file's diff. The numbers and the diff are the ones a
// finished turn's card has (FE-284), over all of the session's turns, those of
// every native session of its thread and of its sub-agents.
//
// Asked again only when the chat has news. What was laid on a file is kept,
// so only the edits made since are read: a transcript past where its last scan
// stopped, and those edits' own lines.
//
// By the agents' own recorded edits, wherever the files are: no git runs, and
// a file changed through the shell is in no transcript. Nothing is opened by a
// path the page sends: a file is only looked up among those recorded.
//
// Read-only, and nothing here imports Electron.
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  ConversationAgent,
  SessionFile,
  SessionFiles,
  SessionFolder,
  TurnFileDiff,
} from "../../../shared/conversation";
import { codexSources } from "../terminal/agent-files";
import { inTurn } from "../transcripts/chunks";
import { CLAUDE_SUBAGENT_FILE } from "../transcripts/jsonl";
import { readAntigravityEdits } from "./antigravity-log";
import { codexRolloutPath } from "./codex-transcript";
import { readOpenCodeEdits } from "./opencode-turn-files";
import { SessionFolders } from "./session-folders";
import { transcriptPath } from "./transcript";
import {
  type FileEdit,
  NetEdits,
  type NetFile,
  netPatch,
  type RecordedEdit,
  shownPath,
  unprivate,
} from "./turn-edits";
import {
  dropScans,
  type Placed,
  readEdits,
  realFile,
  scanned,
} from "./turn-files";

/** Whose files are asked for. */
export interface SessionFilesOf {
  /** The user's home, which the CLIs keep their transcripts in. */
  home: string;
  /** OpenCode's data folder. */
  opencode: string;
  /** The project's folder. */
  project: string;
  /** Where else a file is the project's: every folder linked to it. */
  roots: readonly string[];
  /** The folder its agent runs in: the project's, or a worktree. */
  folder: string;
  /** The thread's native sessions, oldest first; one for most. */
  sessions: readonly {
    id: string;
    agent: ConversationAgent;
    /** What its engine knows and no disk has yet. */
    live?: readonly RecordedEdit[];
  }[];
  /** One sub-agent of it alone; absent for all of the session. */
  sub?: { agent: ConversationAgent; id: string; run?: string };
}

/** An edit found, its text read or still where it is written. */
interface Found {
  key: string;
  at: number;
  path: string;
  from?: string;
  text: { edit: FileEdit } | { placed: Placed; agent: "claude" | "codex" };
}

/** What a session's edits come to so far. */
interface Held {
  /** The edits laid on, by key. */
  seen: Set<string>;
  net: NetEdits;
  /** Each file's last edit, by its path now: when, and which one laid on. */
  touched: Map<string, { at: number; rev: number }>;
  folders: SessionFolders;
}

/** Edits laid on so far, of every session: each has a number of its own. */
let revs = 0;

/** Sessions kept; the one asked for longest ago goes first. */
const HELD_MAX = 12;
const helds = new Map<string, Held>();
/** One look at a session at a time. */
const looking = inTurn();
/** Edits read at a time: their text is let go once it is laid on. */
const READ_AT_ONCE = 100;

const fromPlaced =
  (agent: "claude" | "codex") =>
  (placed: Placed): Found => ({
    // A fork's transcript opens with copies of its parent's lines: the same
    // edit, by the same id.
    key: `${placed.id || `${placed.file} ${placed.result?.at}`} ${placed.path}`,
    at: placed.at,
    path: unprivate(placed.path),
    ...(placed.from ? { from: unprivate(placed.from) } : {}),
    text: { placed, agent },
  });

const fromRecorded = ({ key, at, edit }: RecordedEdit): Found => {
  const path = unprivate(edit.path);
  const from = edit.from ? unprivate(edit.from) : undefined;
  return {
    key,
    at,
    path,
    ...(from ? { from } : {}),
    text: { edit },
  };
};

/** The transcripts a session's edits are in, its sub-agents' too. */
async function transcriptsOf(
  { home, folder, sub }: SessionFilesOf,
  agent: "claude" | "codex",
  id: string,
): Promise<string[]> {
  if (agent === "codex") {
    const sources = await codexSources(home, folder, id).catch(() => null);
    if (sub)
      return (sources ?? []).flatMap(({ file, via }) =>
        via?.id === sub.id ? [file] : [],
      );
    if (sources) return sources.map(({ file }) => file);
    const own = await codexRolloutPath(home, folder, id).catch(() => null);
    return own ? [own] : [];
  }
  const own = transcriptPath(home, folder, id);
  const under = join(dirname(own), id, "subagents");
  if (sub)
    return [
      join(
        under,
        ...(sub.run ? ["workflows", sub.run] : []),
        `agent-${sub.id}.jsonl`,
      ),
    ];
  // NOTE: As the app's other lists of a session's files, without the agents
  // of a workflow.
  const names = await readdir(under).catch(() => [] as string[]);
  return [
    own,
    ...names
      .filter((name) => CLAUDE_SUBAGENT_FILE.test(name))
      .map((name) => join(under, name)),
  ];
}

/** Every edit the session's CLIs recorded, oldest first. */
async function findEdits(
  of: SessionFilesOf,
  signal?: AbortSignal,
): Promise<Map<string, Found>> {
  const began = performance.now();
  const all: Found[] = [];
  for (const { id, agent, live } of of.sessions) {
    if (of.sub && of.sub.agent !== agent) continue;
    if (agent === "opencode") {
      const edits = await readOpenCodeEdits(
        of.opencode,
        of.folder,
        id,
        of.sub?.id ?? null,
      );
      all.push(...edits.map(fromRecorded));
    } else if (agent === "antigravity") {
      const edits = await readAntigravityEdits(of.folder, id, signal);
      all.push(...edits.map(fromRecorded));
    } else
      for (const file of await transcriptsOf(of, agent, id)) {
        const edits = await scanned(file, agent, of.folder, signal);
        all.push(...edits.map(fromPlaced(agent)));
      }
    all.push(...(live ?? []).map(fromRecorded));
  }
  dropScans(began);
  const found = new Map<string, Found>();
  for (const entry of all.sort((a, b) => a.at - b.at))
    if (!found.has(entry.key)) found.set(entry.key, entry);
  return found;
}

/** The text of `edits`, in order. */
async function readText(
  edits: readonly Found[],
  folder: string,
): Promise<FileEdit[]> {
  const out: FileEdit[] = [];
  for (let at = 0; at < edits.length; ) {
    const first = edits[at] as Found;
    if ("edit" in first.text) {
      out.push(first.text.edit);
      at++;
      continue;
    }
    // A run of one CLI's is read together: its files are opened once.
    const { agent } = first.text;
    const run: Placed[] = [];
    for (; at < edits.length; at++) {
      const { text } = edits[at] as Found;
      if ("edit" in text || text.agent !== agent) break;
      run.push(text.placed);
    }
    out.push(...(await readEdits(run, agent, folder)));
  }
  return out;
}

/** Keep `held` for session `key`, as the one asked for last. */
function keep(key: string, held: Held) {
  helds.delete(key);
  helds.set(key, held);
  if (helds.size > HELD_MAX) helds.delete(helds.keys().next().value as string);
}

/**
 * Bring what is held of a session up to what its CLIs have recorded.
 *
 * @throws When `signal` gives it up. What was laid on by then is kept, and
 *   the next look goes on from there.
 */
async function look(
  key: string,
  of: SessionFilesOf,
  signal?: AbortSignal,
): Promise<Held> {
  const found = await findEdits(of, signal);
  const begin = (): Held => ({
    seen: new Set(),
    net: new NetEdits(),
    touched: new Map(),
    folders: new SessionFolders(of.project),
  });
  let held = helds.get(key) ?? begin();
  const { seen, touched } = held;
  let fresh = [...found.values()].filter((entry) => !seen.has(entry.key));
  // NOTE: Laid on again from the first when an edit is gone (a transcript
  // rewritten, a turn now told by its log) or one turns up older than the
  // file's last: edits only add up in the order they were made.
  if (
    seen.size + fresh.length !== found.size ||
    fresh.some(
      ({ at, path, from }) =>
        at > 0 && at < (touched.get(from ?? path)?.at ?? 0),
    )
  ) {
    held = { ...begin(), folders: held.folders };
    fresh = [...found.values()];
  }
  for (let from = 0; from < fresh.length; from += READ_AT_ONCE) {
    signal?.throwIfAborted();
    const some = fresh.slice(from, from + READ_AT_ONCE);
    const edits = await readText(some, of.folder);
    // Not kept while its edits are laid on: one that failed starts over.
    helds.delete(key);
    for (const [index, entry] of some.entries()) {
      const { path } = entry;
      const changes = edits[index]?.changes ?? [{ kind: "unknown" }];
      held.net.add({
        path,
        ...(entry.from ? { from: entry.from } : {}),
        changes,
      });
      const last = held.touched.get(path)?.at ?? 0;
      if (entry.from) held.touched.delete(entry.from);
      held.touched.delete(path);
      held.touched.set(path, { at: Math.max(entry.at, last), rev: ++revs });
      held.seen.add(entry.key);
    }
    keep(key, held);
  }
  keep(key, held);
  return held;
}

/** {@link look}, one at a time for a session. */
function heldOf(of: SessionFilesOf, signal?: AbortSignal): Promise<Held> {
  const { folder, sessions, sub } = of;
  const key = [folder, sessions[0]?.id, sub?.run, sub?.id].join("\0");
  return looking(key, () => look(key, of, signal));
}

/** How the page names a file, and asks for it. */
const idOf = (file: NetFile, of: SessionFilesOf) =>
  shownPath(file.path, of.folder, homedir());

/**
 * The files the session edited, by the folder each is in: the folder and the
 * file edited last first.
 *
 * @param signal Nobody waits for it any more. It lets go at the next piece.
 * @throws When `signal` gave it up.
 */
export async function readSessionFiles(
  of: SessionFilesOf,
  signal?: AbortSignal,
): Promise<SessionFiles> {
  const held = await heldOf(of, signal);
  // Of two edited at the same moment, the one laid on last.
  const last = ({ path }: NetFile) =>
    held.touched.get(path) ?? { at: 0, rev: 0 };
  const files = held.net
    .files()
    .sort((a, b) => last(b).at - last(a).at || last(b).rev - last(a).rev);
  const places = await held.folders.of(
    files.map((file) => file.path),
    of.roots,
  );
  const folders = new Map<string, SessionFolder>();
  for (const file of files) {
    const place = places.get(file.path);
    if (!place) continue;
    const { path, real, name, kind, inside } = place;
    const folder = folders.get(path) ?? { path, real, name, kind, files: [] };
    folders.set(path, folder);
    const { op, from, added, removed } = file;
    folder.files.push({
      id: idOf(file, of),
      path: inside,
      ...(from ? { from: shownPath(from, path, homedir()) } : {}),
      op,
      added,
      removed,
      rev: last(file).rev,
    } satisfies SessionFile);
  }
  return { folders: [...folders.values()] };
}

/**
 * What the session changed in file `id`, all of its edits together.
 *
 * @throws When the session edited no such file.
 */
export async function readSessionFileDiff(
  of: SessionFilesOf,
  id: string,
): Promise<TurnFileDiff> {
  const held = await heldOf(of);
  const file = held.net.files().find((entry) => idOf(entry, of) === id);
  if (!file) throw new Error("This session did not edit that file.");
  return { ...netPatch(file, id), file: await realFile(file.path) };
}

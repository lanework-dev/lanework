// What a turn's fold cannot say of the files it edited (FE-284): the edits
// its sub-agents made, which are in transcripts of their own, and one file's
// diff, read back from disk when the chat unfolds its row.
//
// A sub-agent's edits are the turn's that started it, or that wrote to it
// last, by the time of each edit. They are looked for only for the turns a
// read sends, and kept: a sub-agent's transcript is read again only past
// where it was read, and a turn counted again only when it has more edits.
//
// Read-only, and nothing here imports Electron.
import { type FileHandle, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  type AssistantTurn,
  CONVERSATION_READ_MAX,
  type Turn,
  type TurnFile,
  type TurnFileDiff,
  windowStart,
} from "../../../shared/conversation";
import { codexSources } from "../terminal/agent-files";
import { claudeProjectDir, type Line } from "../terminal/agent-sessions";
import {
  breather,
  inTurn,
  isReadOn,
  type Lines,
  type ReadTo,
  readPast,
  wholeLines,
} from "../transcripts/chunks";
import { CLAUDE_SUBAGENT_FILE, readRange } from "../transcripts/jsonl";
import { codex, codexRolloutPath } from "./codex-transcript";
import {
  claude,
  type LineSpan,
  type RowFold,
  transcriptPath,
  withFold,
} from "./transcript";
import type { EditRecord } from "./turn-edit-log";
import {
  CLAUDE_EDIT_TOOLS,
  claudeChanges,
  claudeEditPath,
  codexEdits,
  editsOf,
  type FileEdit,
  netFiles,
  netPatch,
  shownPath,
  turnFiles,
} from "./turn-edits";

type Agent = "claude" | "codex";

/** An edit and the transcript it is written in. */
export interface Placed extends EditRecord {
  file: string;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const str = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

// ─── A sub-agent's edits ────────────────────────────────────────────────────

/** Transcripts kept scanned: see {@link dropScans}. */
const SCANS_MAX = 256;
/** One asked for in this time is kept however many there are, ms. */
const SCAN_KEPT_MS = 10 * 60_000;
/** The longest line read back. */
const LINE_MAX = 64 * 1024 * 1024;

/** What a transcript has said so far. */
interface Scan extends ReadTo {
  file: string;
  /** When it was last asked for, by `performance.now()`. */
  used: number;
  edits: Placed[];
  /** Claude's edits not answered yet, by call. */
  open: Map<string, Placed>;
  /** Claude's calls answered: a line written twice is one edit. */
  done: Set<string>;
}

/** By file; the one asked for last is last. */
const scans = new Map<string, Scan>();
const scanning = inTurn();

/**
 * Let go of the scans past {@link SCANS_MAX}, those asked for longest ago
 * first. Called once an ask has all of its transcripts.
 *
 * NOTE: Never one asked for since `began`, or a short time ago: a session may
 * have more sub-agents than are kept, and read in the same order each time,
 * each would push out the next one wanted.
 *
 * @param began When the ask did, by `performance.now()`.
 */
export function dropScans(began: number): void {
  const old = Math.min(began, performance.now() - SCAN_KEPT_MS);
  for (const [file, { used }] of scans) {
    if (scans.size <= SCANS_MAX || used >= old) return;
    scans.delete(file);
  }
}

/**
 * What a line must hold to be worth parsing: most of a transcript is not an
 * edit. A Claude edit's result names its call, looked for by that.
 */
const NEEDLES: Record<Agent, Buffer[]> = {
  claude: [...CLAUDE_EDIT_TOOLS].map((tool) => Buffer.from(`"name":"${tool}"`)),
  codex: [Buffer.from('"FileChange"')],
};

const ANSWER = Buffer.from('"tool_use_id":"');

/** The line of `chunk`, some whole lines, that byte `at` is in. */
function lineAround(chunk: Buffer, at: number): LineSpan {
  const from = chunk.lastIndexOf(0x0a, at) + 1;
  return { at: from, length: chunk.indexOf(0x0a, at) - from };
}

const textAt = (chunk: Buffer, { at, length }: LineSpan) =>
  chunk.toString("utf8", at, at + length);

/** The places of the lines of `chunk` that hold a needle. */
async function linesWith(
  chunk: Buffer,
  needles: Buffer[],
  breathe: () => Promise<void>,
): Promise<LineSpan[]> {
  const found = new Map<number, LineSpan>();
  for (const needle of needles) {
    await breathe();
    let at = chunk.indexOf(needle);
    while (at !== -1) {
      const line = lineAround(chunk, at);
      found.set(line.at, line);
      at = chunk.indexOf(needle, line.at + line.length);
    }
  }
  return [...found.values()].sort((a, b) => a.at - b.at);
}

function parsed(text: string): Line | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Line) : null;
  } catch {
    return null;
  }
}

/** The parts of a line's message, when it has a list of them. */
function partsOf(line: Line | null): Record<string, unknown>[] {
  const content = record(line?.message).content;
  return Array.isArray(content) ? content.map(record) : [];
}

const resultOf = (line: Line | null, call: string) =>
  partsOf(line).find(
    (part) => part.type === "tool_result" && part.tool_use_id === call,
  );

const timeOf = (line: Line): number => {
  const at = Date.parse(str(line.timestamp) ?? "");
  return Number.isFinite(at) ? at : 0;
};

/** Take the edits in some whole lines of a Codex rollout. */
async function takeCodex(
  { chunk, at }: Lines,
  { file, edits }: Scan,
  folder: string,
  breathe: () => Promise<void>,
): Promise<void> {
  for (const span of await linesWith(chunk, NEEDLES.codex, breathe)) {
    await breathe();
    const line = parsed(textAt(chunk, span));
    const item = record(record(line?.payload).item);
    if (!line) continue;
    for (const { path, from } of codexEdits(item, within(folder)))
      edits.push({
        path,
        ...(from ? { from } : {}),
        at: timeOf(line),
        id: str(item.id) ?? "",
        call: null,
        result: { at: at + span.at, length: span.length },
        file,
      });
  }
}

/** Take the edits asked for and answered in some lines of Claude's. */
async function takeClaude(
  { chunk, at }: Lines,
  { file, edits, open: asked, done }: Scan,
  folder: string,
  breathe: () => Promise<void>,
): Promise<void> {
  for (const span of await linesWith(chunk, NEEDLES.claude, breathe)) {
    await breathe();
    const line = parsed(textAt(chunk, span));
    if (line?.type !== "assistant") continue;
    for (const part of partsOf(line)) {
      const path =
        part.type === "tool_use" && CLAUDE_EDIT_TOOLS.has(part.name as string)
          ? claudeEditPath(part.input)
          : null;
      const id = str(part.id);
      if (!path || !id || done.has(id)) continue;
      asked.set(id, {
        path: within(str(line.cwd) ?? folder)(path),
        at: timeOf(line),
        id,
        call: { at: at + span.at, length: span.length },
        result: null,
        file,
      });
    }
  }
  // Only an edit that was answered, and not with a failure, is one.
  for (let from = 0; asked.size; ) {
    await breathe();
    const found = chunk.indexOf(ANSWER, from);
    if (found === -1) return;
    from = chunk.indexOf(0x22, found + ANSWER.length) + 1;
    if (!from) return;
    const id = chunk.toString("utf8", found + ANSWER.length, from - 1);
    const edit = asked.get(id);
    if (!edit) continue;
    const span = lineAround(chunk, found);
    const line = chunk.subarray(span.at, span.at + span.length);
    if (!line.includes('"type":"tool_result"')) continue;
    // NOTE: Parsed only when it may be a failure: an answer holds the whole
    // file as it was, hundreds of KB for some.
    const failed =
      line.includes('"is_error":true') &&
      resultOf(parsed(textAt(chunk, span)), id)?.is_error === true;
    asked.delete(id);
    done.add(id);
    if (!failed)
      edits.push({
        ...edit,
        result: { at: at + span.at, length: span.length },
      });
  }
}

/**
 * Scan what `file` added since it was last read, all of it the first time.
 *
 * @param signal Nobody waits for it any more: it stops after the piece it is
 *   at, and the next scan goes on from there.
 */
async function scan(
  file: string,
  agent: Agent,
  folder: string,
  signal?: AbortSignal,
): Promise<Placed[]> {
  signal?.throwIfAborted();
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    let known = scans.get(file);
    if (!known || !(await isReadOn(handle, info, known)))
      known = {
        file,
        used: 0,
        size: 0,
        mtimeMs: 0,
        end: 0,
        seen: Buffer.alloc(0),
        edits: [],
        open: new Map(),
        done: new Set(),
      };
    known.used = performance.now();
    scans.delete(file);
    scans.set(file, known);
    if (known.size !== info.size) {
      const breathe = breather();
      const take = agent === "codex" ? takeCodex : takeClaude;
      for await (const lines of wholeLines(handle, known.end, info.size)) {
        await take(lines, known, folder, breathe);
        readPast(known, lines);
        signal?.throwIfAborted();
      }
      known.size = info.size;
      known.mtimeMs = info.mtimeMs;
    }
    return [...known.edits];
  } finally {
    await handle.close();
  }
}

/**
 * Every edit `file` records, in its order: {@link scan}, one at a time per
 * file; none for one that is gone.
 *
 * @throws When `signal` gave it up.
 */
export async function scanned(
  file: string,
  agent: Agent,
  folder: string,
  signal?: AbortSignal,
): Promise<Placed[]> {
  try {
    return await scanning(file, () => scan(file, agent, folder, signal));
  } catch {
    signal?.throwIfAborted();
    // It may have stopped halfway through a piece: from the start next time.
    scans.delete(file);
    return [];
  }
}

const within = (folder: string) => (path: string) =>
  isAbsolute(path) ? path : resolve(folder, path);

// ─── Which turn a sub-agent's edits are ─────────────────────────────────────

/** A turn that set a sub-agent to work, and when. */
interface Sent {
  turn: string;
  at: number;
}

/** What a fold says of a conversation's turns, copied out of it. */
interface Outline {
  /** Every turn that set a sub-agent to work, by sub-agent, oldest first. */
  sent: Map<string, Sent[]>;
  /** Every turn's start, oldest first: a Codex thread is placed by time. */
  starts: Sent[];
  /** The turns wanted, each with its own edits. */
  wanted: Map<string, Placed[]>;
  /** The agent works: its last turn is not over. */
  working: boolean;
}

/** Which turns a read wants: those of its window, or all of them. */
export interface Wanted {
  /** A page's end: the turn it stops before. */
  before?: string;
  limit?: number;
  all?: boolean;
  /** One turn alone. */
  turn?: string;
}

function outlineOf(fold: RowFold, file: string, want: Wanted): Outline {
  const turns = fold.peek();
  const sent: Outline["sent"] = new Map();
  const starts: Sent[] = [];
  let asked: string | null = null;
  for (const turn of turns) {
    if (turn.role === "user") asked = turn.at;
    if (turn.role !== "assistant") continue;
    starts.push({ turn: turn.id, at: Date.parse(asked ?? turn.at) || 0 });
    asked = null;
    for (const block of turn.blocks)
      if (block.type === "tools")
        for (const call of block.calls)
          if (call.subagent) {
            const list = sent.get(call.subagent) ?? [];
            list.push({
              turn: turn.id,
              at: Date.parse(call.startedAt ?? turn.at) || 0,
            });
            sent.set(call.subagent, list);
          }
  }
  const before = want.before
    ? turns.findIndex((turn) => turn.id === want.before)
    : -1;
  const end = before < 0 ? turns.length : before;
  const start = want.all || want.turn ? 0 : windowStart(turns, end, want.limit);
  const wanted: Outline["wanted"] = new Map();
  for (const turn of turns.slice(start, end))
    if (
      turn.role === "assistant" &&
      (want.turn === undefined || turn.id === want.turn)
    )
      wanted.set(
        turn.id,
        fold.edits.of(turn.id).map((edit) => ({ ...edit, file })),
      );
  return { sent, starts, wanted, working: fold.facts().working };
}

/** The sub-agent that started each nested one, by its `.meta.json`. */
const parents = new Map<string, string | null>();

async function parentOf(dir: string, sub: string): Promise<string | null> {
  const file = join(dir, `agent-${sub}.meta.json`);
  const known = parents.get(file);
  if (known !== undefined) return known;
  const meta = record(
    parsed(await readRange(file, 0, 64 * 1024).catch(() => "")),
  );
  const parent = str(meta.parentAgentId);
  // Not written yet is asked again.
  if (Object.keys(meta).length) parents.set(file, parent);
  if (parents.size > 4096)
    parents.delete(parents.keys().next().value as string);
  return parent;
}

/** The turn among `sent` an edit made at `at` is of. */
function turnAt(sent: readonly Sent[], at: number): string | undefined {
  let found = sent[0];
  for (const entry of sent) if (entry.at <= at) found = entry;
  return found?.turn;
}

/**
 * The edits the wanted turns' sub-agents made, by turn.
 *
 * - Claude: each sub-agent is one a call of the turn started or wrote to; a
 *   nested one is its parent's.
 * - Codex: a rollout says what conversation spawned it, not from which turn:
 *   its edits are the turn's that was running, or the last to have run.
 *
 * NOTE: As the app's other lists of a conversation's files, a workflow's
 * agents are not read.
 */
async function subagentEdits(
  home: string,
  folder: string,
  id: string,
  agent: Agent,
  outline: Outline,
): Promise<Map<string, Placed[]>> {
  const out = new Map<string, Placed[]>();
  const take = (edits: readonly Placed[], sent: readonly Sent[]) => {
    for (const edit of edits) {
      const turn = turnAt(sent, edit.at);
      if (!turn || !outline.wanted.has(turn)) continue;
      const list = out.get(turn) ?? [];
      list.push(edit);
      out.set(turn, list);
    }
  };
  if (agent === "codex") {
    // NOTE: Not while it works: its chat is read on every line then.
    if (outline.working) return out;
    const sources = await codexSources(home, folder, id).catch(() => []);
    for (const { file, via } of sources)
      if (via) take(await scanned(file, agent, folder), outline.starts);
    return out;
  }
  const { sent, wanted } = outline;
  // Most turns start none: nothing is read for them.
  if (![...sent.values()].flat().some(({ turn }) => wanted.has(turn)))
    return out;
  const dir = join(
    home,
    ".claude",
    "projects",
    claudeProjectDir(folder),
    id,
    "subagents",
  );
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    const sub = CLAUDE_SUBAGENT_FILE.exec(name)?.[1];
    if (!sub) continue;
    let root: string | null = sub;
    for (let depth = 0; root && !sent.has(root) && depth < 8; depth++)
      root = await parentOf(dir, root);
    const from = root ? sent.get(root) : undefined;
    if (from?.some(({ turn }) => wanted.has(turn)))
      take(await scanned(join(dir, name), agent, folder), from);
  }
  return out;
}

// ─── Reading edits back ─────────────────────────────────────────────────────

/** `edits`' text, read from the places they are written at, in order. */
export async function readEdits(
  edits: readonly Placed[],
  agent: Agent,
  folder: string,
): Promise<FileEdit[]> {
  const handles = new Map<string, FileHandle>();
  let last: { key: string; line: Line | null } | null = null;
  const lineAt = async (
    file: string,
    span: LineSpan | null,
  ): Promise<Line | null> => {
    if (!span || span.length > LINE_MAX) return null;
    const key = `${file}\0${span.at}`;
    if (last?.key === key) return last.line;
    const handle = handles.get(file) ?? (await open(file, "r"));
    handles.set(file, handle);
    const buffer = Buffer.alloc(span.length);
    const { bytesRead } = await handle.read(buffer, 0, span.length, span.at);
    const line = parsed(buffer.toString("utf8", 0, bytesRead));
    last = { key, line };
    return line;
  };
  const out: FileEdit[] = [];
  try {
    for (const edit of edits) {
      const { path, from, id, file } = edit;
      const result = await lineAt(file, edit.result);
      if (agent === "codex") {
        const item = record(record(result?.payload).item);
        const found = codexEdits(item, within(folder)).find(
          (entry) => entry.path === path,
        );
        out.push(found ?? { path, changes: [{ kind: "unknown" }] });
        continue;
      }
      const answer = resultOf(result, id);
      const said =
        typeof answer?.content === "string"
          ? answer.content
          : Array.isArray(answer?.content)
            ? answer.content.map((part) => str(record(part).text) ?? "").join()
            : "";
      const call = partsOf(await lineAt(file, edit.call)).find(
        (part) => part.type === "tool_use" && part.id === id,
      );
      out.push({
        path,
        ...(from ? { from } : {}),
        // Written over since it was found: its lines are not known.
        changes: answer
          ? claudeChanges(
              str(call?.name) ?? "",
              call?.input,
              result?.toolUseResult,
              said,
            )
          : [{ kind: "unknown" }],
      });
    }
  } finally {
    await Promise.all([...handles.values()].map((handle) => handle.close()));
  }
  return out;
}

const inOrder = (own: readonly Placed[], subs: readonly Placed[]): Placed[] =>
  [...own, ...subs].sort((a, b) => a.at - b.at);

/** The transcript of `id`, and how it is folded. */
async function transcriptOf(
  home: string,
  folder: string,
  id: string,
  agent: Agent,
) {
  if (agent === "claude")
    return { file: transcriptPath(home, folder, id), kind: claude };
  const file = await codexRolloutPath(home, folder, id);
  if (!file) throw new Error("That conversation has no transcript.");
  return { file, kind: codex };
}

/** A turn's files with its sub-agents' in them, as last counted. */
const joined = new Map<string, { of: string; files: TurnFile[] }>();
const JOINED_MAX = 1_000;
const joinedKey = (id: string, turn: string) => `${id}\0${turn}`;

/**
 * Count the edits the sub-agents of conversation `id`'s wanted turns made
 * into those turns, for {@link withSubagentFiles} to give at once.
 *
 * NOTE: Before the read whose turns are sent, never after: nothing may wait
 * between that read and its answer (`readSession`). The fold is shared, so
 * the read after this one finds it up to date.
 */
export async function countSubagentFiles(
  home: string,
  folder: string,
  id: string,
  agent: Agent,
  want: Wanted,
): Promise<void> {
  const { file, kind } = await transcriptOf(home, folder, id, agent);
  const outline = await withFold(
    file,
    folder,
    CONVERSATION_READ_MAX,
    kind,
    (fold) => outlineOf(fold, file, want),
  );
  const began = performance.now();
  const subs = await subagentEdits(home, folder, id, agent, outline);
  dropScans(began);
  for (const [turn, edits] of subs) {
    const own = outline.wanted.get(turn) ?? [];
    const key = joinedKey(id, turn);
    const of = `${own.length} ${edits.length}`;
    if (joined.get(key)?.of === of) continue;
    const all = await readEdits(inOrder(own, edits), agent, folder);
    joined.delete(key);
    joined.set(key, { of, files: turnFiles(all, folder, homedir()) });
    if (joined.size > JOINED_MAX)
      joined.delete(joined.keys().next().value as string);
  }
}

/**
 * `turns` of conversation `id`, those whose sub-agents edited files with
 * those files too. The fold's own turns are never changed: these are copies.
 */
export function withSubagentFiles(id: string, turns: Turn[]): Turn[] {
  return turns.map((turn) => {
    if (turn.role !== "assistant" || turn.open) return turn;
    const files = joined.get(
      joinedKey(turn.session?.conversation ?? id, turn.id),
    )?.files;
    return files ? ({ ...turn, files } satisfies AssistantTurn) : turn;
  });
}

/** `file` with its folder's links followed, whether or not it is there. */
export async function realFile(file: string): Promise<string> {
  const whole = await realpath(file).catch(() => null);
  if (whole) return whole;
  const dir = dirname(file);
  return dir === file ? file : join(await realFile(dir), basename(file));
}

/**
 * The diff of `path` among `edits`, one turn's.
 *
 * @param path As the turn's {@link TurnFile} names it. It is only looked up
 *   among the turn's own files: no path is made from it.
 * @throws When the turn edited no such file.
 */
export async function diffOf(
  edits: readonly FileEdit[],
  path: string,
  folder: string,
): Promise<TurnFileDiff> {
  const file = netFiles(edits).find(
    (entry) => shownPath(entry.path, folder, homedir()) === path,
  );
  if (!file) throw new Error("That turn did not edit this file.");
  return { ...netPatch(file, path), file: await realFile(file.path) };
}

/**
 * What turn `turn` of conversation `id` changed in `path`, read back from
 * the transcripts that record it.
 *
 * @throws When the turn is not the conversation's, or edited no such file.
 */
export async function readTurnDiff(
  home: string,
  folder: string,
  id: string,
  agent: Agent,
  turn: string,
  path: string,
): Promise<TurnFileDiff> {
  const { file, kind } = await transcriptOf(home, folder, id, agent);
  const outline = await withFold(
    file,
    folder,
    CONVERSATION_READ_MAX,
    kind,
    (fold) => outlineOf(fold, file, { turn }),
  );
  const own = outline.wanted.get(turn);
  if (!own) throw new Error("That turn is not in the transcript.");
  const subs = await subagentEdits(home, folder, id, agent, outline);
  const all = inOrder(own, subs.get(turn) ?? []);
  const full = all.find(
    (edit) => shownPath(edit.path, folder, homedir()) === path,
  )?.path;
  if (!full) throw new Error("That turn did not edit this file.");
  return diffOf(
    await readEdits(editsOf(all, full), agent, folder),
    path,
    folder,
  );
}

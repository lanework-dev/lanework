// The main process's side of the terminal: starting the pty host, answering
// the panel's requests, and handing windows a port to it.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  MessageChannelMain,
  type UtilityProcess,
  utilityProcess,
} from "electron";
import type { HarnessInstance, InstanceSwitch } from "../../../shared/accounts";
import {
  imageAttachmentsTitle,
  mentionsAsNames,
  withoutAttachmentPlaceholders,
} from "../../../shared/conversation";
import type { HarnessAgent } from "../../../shared/harness";
import { pickWords } from "../../../shared/pick";
import {
  AGENT_SESSION_LIMIT,
  type AgentFacts,
  type AgentFileMarks,
  type AgentFiles,
  type AgentPullProgress,
  type AgentPullResult,
  type AgentSession,
  type AgentUsage,
  type AgentWorkspace,
  type AgentWrite,
  type ArchivedAgentSession,
  type BackgroundTask,
  type BackgroundTaskOutput,
  type CardBrief,
  clampGeometry,
  isAgentPullList,
  isAgentSessionId,
  isAgentSessionIdOf,
  isBoardId,
  isCardBrief,
  isManaged,
  isSessionAgent,
  isTerminalAgent,
  isTerminalKind,
  type ListeningPort,
  type ReopenOffer,
  type ReopenTab,
  SESSION_AGENTS,
  type SessionLauncher,
  type SubagentTranscript,
  TERMINAL_LIMITS,
  type TerminalAgent,
  type TerminalCommand,
  type TerminalKind,
  type TerminalSession,
  terminalChannels,
  userMayAct,
} from "../../../shared/terminal";
import {
  openSessionStore,
  type SessionStore,
  type StoredSession,
  sessionKey,
} from "../../session-store";
import {
  assignConversation,
  conversationInstance,
  findInstance,
  hasInstances,
  instanceEnv,
  newConversationInstance,
  onInstanceRemoval,
  registerInstanceSwitcher,
  registerTabInstanceReader,
  resolveInstance,
} from "../accounts/instances";
import { forgetAgent } from "../browser/agent";
import { readAntigravityConversation } from "../conversation/antigravity-log";
import { codexRolloutPath } from "../conversation/codex-transcript";
import { sharedContextUsageStore } from "../conversation/context-usage-store";
import { reportDatabaseError } from "../database-error";
import { worktreeDirectory } from "../git/worktree-ipc";
import { assertTrustedSender, broadcast, handle } from "../ipc";
import type { KitChat, KitChatsMoved } from "../kit-socket";
import { workerFolderOf } from "../orchestration";
import { isTeamLeadKept, onTeamLeadsChanged } from "../orchestration/leads";
import { agentTabsPath, appHomeDir, sessionStorePath } from "../paths";
import {
  knownProject,
  menuBarProjects,
  movedProjectTarget,
  projectFolders,
  staleVerifyFor,
  terminalFolder,
} from "../projects";
import { onQuit } from "../quit";
import {
  allCodexRollouts,
  claudeTranscriptOf,
  healStuckBackground,
  type IngestSource,
  pullIntoStore,
  readBehind,
} from "../sessions";
import { agentHomeDir } from "../test-seams";
import { STALE_MS, SUBAGENT_STALE_MS } from "../transcripts/activity";
import { type Watch, watchPath } from "../watch";
import { ingestSession, watchAgentActivity } from "./agent-activity";
import {
  archiveAgentTranscript,
  deleteArchivedTranscript,
  hasFolderChat,
  isFolderChat,
  listArchivedAgentSessions,
  unarchiveAgentTranscript,
} from "./agent-archive";
import { agentBindings } from "./agent-binding";
import { deleteAgentTranscript } from "./agent-delete";
import { factsRequest, readAgentFacts, readAgentUsage } from "./agent-facts";
import {
  agentFileMarks,
  agentFilesRequest,
  readAgentFiles,
} from "./agent-files";
import {
  bindConductor,
  conductorIn,
  importLegacyMarksOnce,
  nameSession,
  pinSession,
  releaseConductor,
  unreadSession,
} from "./agent-marks";
import { notifyAgentCompleted } from "./agent-notifications";
import { agentKey } from "./agent-sessions";
import { readAgentWorkspace } from "./agent-workspace";
import {
  backgroundRequest,
  readBackgroundTasksWithPids,
  readTaskOutput,
  stopBackgroundTask,
  taskOutputRequest,
} from "./background-tasks";
import { createEngineTurns, type EngineDoing } from "./engine-turns";
import { runOpencode } from "./opencode-cli";
import {
  opencodeDataDirOf,
  opencodeHas,
  opencodeOwns,
} from "./opencode-sessions";
import { listPorts, type PortOwner, portOwner, stopPort } from "./ports";
import { createTabKeeper, type SavedTab, type TabKeeper } from "./reopen-tabs";
import { readSubagentTranscript, subagentRequest } from "./subagent-transcript";
import {
  archivedFiles,
  deleteThread,
  moveThread,
  type ThreadFile,
  threadFiles,
} from "./thread-files";
import {
  chatOfSession,
  foldThreads,
  type RailThreadSession,
  railThreads,
  sessionsOfRow,
} from "./thread-rail";
import { registerUsage, runCodex } from "./usage";

let host: UtilityProcess | null = null;
/**
 * INF-11: the updater already asked about live work before it restarts the
 * app, so `before-quit` must not ask again. Set by {@link quitForUpdate}.
 */
let updateConfirmed = false;

/**
 * The agent tabs to reopen after a restart (FE-183); made by
 * {@link registerTerminal}.
 */
let tabKeeper: TabKeeper | null = null;

/**
 * Let the next quit through without the "terminals still running" prompt.
 *
 * Saves the open agent tabs first (FE-183), then stops saving: the quit that
 * follows kills them.
 */
export async function quitForUpdate(): Promise<void> {
  updateConfirmed = true;
  await tabKeeper?.save().catch(() => undefined);
  tabKeeper?.freeze();
}
/**
 * The argument an unpackaged build forks the pty host with. `host.ts` spells
 * the same string: it cannot import this module, which is main-only.
 */
const UNPACKAGED_HOST_ARG = "--lanework-unpackaged";
let nextRequest = 1;
const runningListeners = new Set<() => void>();
export function onRunningChanged(listener: () => void): () => void {
  runningListeners.add(listener);
  return () => {
    runningListeners.delete(listener);
  };
}
const waiting = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }
>();

/**
 * The pty host, started on first use.
 *
 * Lazy because most sessions of this app never open a terminal, and a
 * utility process holding a native module costs memory nobody asked for.
 */
function ensureHost(): UtilityProcess {
  if (host) return host;
  // INF-05 (SW-06): the host cannot ask `app.isPackaged` itself, so main
  // tells it. Only an unpackaged host honours the test seams.
  const args = app.isPackaged ? [] : [UNPACKAGED_HOST_ARG];
  const child = utilityProcess.fork(join(__dirname, "pty-host.cjs"), args, {
    serviceName: "Lanework Terminal",
    stdio: "inherit",
  });
  child.on("message", (message: unknown) => {
    const reply = message as {
      t?: string;
      reqId?: number;
      ok?: boolean;
      value?: unknown;
      error?: string;
    } | null;
    if (reply?.t === "changed") {
      for (const listener of runningListeners) listener();
      return;
    }
    if (reply?.t !== "reply" || typeof reply.reqId !== "number") return;
    const entry = waiting.get(reply.reqId);
    if (!entry) return;
    waiting.delete(reply.reqId);
    clearTimeout(entry.timer);
    if (reply.ok) entry.resolve(reply.value);
    else entry.reject(new Error(reply.error ?? "The terminal failed"));
  });
  child.on("exit", () => {
    if (host === child) host = null;
    for (const entry of waiting.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("The terminal host stopped."));
    }
    waiting.clear();
    // Every window's port died with it; they reconnect on the next use.
    broadcast(terminalChannels.hostExited, null);
    for (const listener of runningListeners) listener();
  });
  host = child;
  watchMoves();
  return child;
}

function request<T>(
  message: Record<string, unknown>,
  timeoutMs = 10_000,
): Promise<T> {
  const child = ensureHost();
  const reqId = nextRequest++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(reqId);
      reject(new Error("The terminal host did not answer."));
    }, timeoutMs);
    waiting.set(reqId, {
      resolve: resolve as (value: unknown) => void,
      reject,
      timer,
    });
    child.postMessage({ ...message, reqId });
  });
}

/** A project key or session id off the wire. */
function key(value: unknown, what: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 200)
    throw new Error(`A valid ${what} is required`);
  return value;
}

/**
 * The card a new agent tab is for, with the board it is on (FE-34/D3).
 *
 * NOTE: The board is the PROJECT's own id, looked up here, never one the
 * renderer names. A page can only start an agent on the board of the project
 * it is already allowed to open a terminal for.
 *
 * @throws when the card is malformed or the project has no board.
 */
async function cardFor(
  project: string,
  value: unknown,
): Promise<CardBrief & { boardId: string; stale?: string[] }> {
  if (!isCardBrief(value)) throw new Error("Unknown card");
  const { project: known } = await knownProject(project);
  if (!isBoardId(known.id))
    throw new Error("This project has no board to take an issue from.");
  // NOTE: Copied field by field, as `isCardBrief` checked them: the dial's
  // knobs (PD-08) become a CLI flag and fixed words in the host.
  const { autonomy } = value;
  // BE-33: ticked verify items whose code changed, worded in the prompt like
  // the chat start's. One git read per start; a failed one is no keys.
  const stale = await staleVerifyFor(known.id, value.card)
    .then((items) => items.map((item) => item.key))
    .catch(() => [] as string[]);
  return {
    boardId: known.id,
    card: value.card,
    mode: value.mode,
    ...(stale.length ? { stale } : {}),
    ...(autonomy
      ? {
          autonomy: {
            permission: autonomy.permission,
            commit: autonomy.commit,
            toReview: autonomy.toReview,
          },
        }
      : {}),
  };
}

/**
 * Where Claude and Codex keep their conversations: the user's home.
 *
 * NOTE: A test seam, guarded the way `LANEWORK_TEST_USER_DATA` is: a spec
 * points it at fixtures instead of reading the developer's own history.
 */
function agentHome(): string {
  return agentHomeDir();
}

// ── Lanework's session store (FE-112) ───────────────────────────────────────

/** The file Lanework kept its names and pins in before FE-112. */
function legacyMarksFile(): string {
  return join(appHomeDir(), "agent-sessions.json");
}

let store: SessionStore | null = null;
let storeClosed = false;

/**
 * Lanework's session store, `<home>/lw.db`: opened on first use, closed when
 * the app quits.
 *
 * Its first open carries `agent-sessions.json` over, once
 * (`importLegacyMarksOnce`).
 *
 * @throws When it cannot be opened (a newer build's file), or once the app
 *   is quitting.
 */
export function sessionStore(): SessionStore {
  if (store) return store;
  if (storeClosed) throw new Error("Lanework is quitting.");
  let opened: SessionStore;
  try {
    opened = openSessionStore({ path: sessionStorePath() });
  } catch (error) {
    reportDatabaseError(error);
    throw error;
  }
  importLegacyMarksOnce(opened, legacyMarksFile());
  store = opened;
  // Rows left counting a background task their transcript never ended.
  void healStuckBackground(opened)
    .then((projects) => {
      for (const project of projects) touchRail(project);
    })
    .catch(() => undefined);
  return opened;
}

function closeSessionStore(): void {
  storeClosed = true;
  store?.close();
  store = null;
}

/**
 * Ask every window showing `project`'s rail to list it again.
 *
 * NOTE: A broadcast, not the pty host's `touch` (FE-153): the host runs only
 * once a terminal opened, and a window hears it only once its port is
 * connected, so a chat archived from outside (`lwk chats archive`) stayed on
 * a rail that never opened a terminal.
 */
function touchRail(project: string): void {
  broadcast(terminalChannels.railChanged, project);
}

/**
 * Hand project `from`'s conversations to project `to` (FE-142): a local board
 * synced to the cloud keeps its rail. The old key's watcher stops, so no
 * write puts a conversation back under it.
 */
export function moveProjectSessions(from: string, to: string): void {
  watching.get(from)?.stop();
  watching.delete(from);
  const moved = sessionStore().moveProject(from, to);
  if (moved > 0) {
    touchRail(from);
    touchRail(to);
  }
}

/**
 * Read one conversation's new bytes into the store, and have the rail list
 * it again when that gave it its first title or another count of jobs.
 *
 * @param create Read it in though the store has no row for it.
 */
async function readInto(
  project: string,
  folder: string,
  key: string,
  source: IngestSource,
  create = false,
): Promise<void> {
  const read = await ingestSession(sessionStore(), key, source, {
    project,
    folder,
    home: agentHome(),
    create,
  });
  if (read.appeared || read.counted) touchRail(project);
}

/** How often {@link checkBehind} looks at one project's rows, at most. */
const BEHIND_MS = 30_000;
/** By project: when its rows were last looked at, and the look to come. */
const behind = new Map<string, { at: number; again: NodeJS.Timeout | null }>();

/**
 * Read on `project`'s rows that say something runs though their transcript
 * grew since (`readBehind`), and have the rail list them again.
 *
 * NOTE: Asked by a listing and by a write heard in the project, never by a
 * clock: an app at rest looks at nothing. Asked again within
 * {@link BEHIND_MS}, it looks once more when that has passed.
 */
function checkBehind(project: string): void {
  const last = behind.get(project);
  if (last?.again) return;
  const wait = last ? BEHIND_MS - (Date.now() - last.at) : 0;
  if (last && wait > 0) {
    last.again = setTimeout(() => {
      last.again = null;
      if (watching.has(project)) checkBehind(project);
    }, wait);
    // Never what keeps the process alive.
    last.again.unref?.();
    return;
  }
  behind.set(project, { at: Date.now(), again: null });
  void (async () => {
    if (await readBehind(sessionStore(), project, agentHome()))
      touchRail(project);
  })().catch(() => undefined);
}

/** How long {@link registerAgentSession} waits to look for a first prompt again. */
const FIRST_PROMPT_MS = 2000;

/**
 * Make a conversation Lanework starts or resumes known to its session store
 * (FE-112).
 *
 * The rail then lists it without a Pull, once its first prompt is in, and
 * the transcript watcher reads its writes. A row the store already has is
 * left as it is; a stub a legacy mark made, with no project yet, is placed
 * in this one. Then its transcript is read, if there is one yet.
 *
 * NOTE: The id is main's own, the host's or the CLI's, never the page's.
 *
 * @param folder The folder it runs in; looked up when not given.
 * @param source Its transcript, when known. A Claude one's is worked out.
 * @throws When `id` is not `agent`'s, or the store cannot be opened.
 */
export async function registerAgentSession(
  projectKey: string,
  agent: HarnessAgent,
  id: string,
  folder?: string | null,
  source?: string | null,
  launchedBy?: SessionLauncher | null,
): Promise<void> {
  if (!isAgentSessionIdOf(agent, id))
    throw new Error("A valid conversation is required");
  // Started from a synced board's old key: it belongs to the cloud board.
  const project = movedProjectTarget(projectKey) ?? projectKey;
  const where =
    folder === undefined
      ? await terminalFolder(project).catch(() => null)
      : folder;
  const sessions = sessionStore();
  const key = sessionKey(agent, id);
  const file =
    source ??
    (agent === "claude" && where
      ? claudeTranscriptOf(agentHome(), where, id)
      : null);
  const row = sessions.getSession(key);
  if (!row || row.project === null)
    sessions.upsertSession({
      agent,
      id,
      project,
      folder: where,
      // Untitled until its first prompt is read: the rail shows its tab as
      // new until then.
      cliTitle: "",
      updatedAt: new Date().toISOString(),
      origin: "lanework",
      sourcePath: file,
    });
  // A conductor's own session (FE-128), marked before anything reads it in,
  // so the rail never lists it under Agents first.
  if (launchedBy) {
    sessions.setLaunchedBy(key, launchedBy);
    // Its conductor's panel and banner list it from the rail: say so now,
    // not when a transcript read first finds a title.
    touchRail(project);
  }
  // Its engine may have said its first turn started before it had a row.
  if (railEngines?.(id) === "turn") engineSaid(id, true);
  if (agent === "antigravity") {
    // No watcher reads agy's history in: its title is its log's.
    await settleAntigravitySession(project, id);
    return;
  }
  if (!where) return;
  watchProject(project, where);
  const read = sourceOf(agent, id, file);
  if (!read) return;
  await readInto(project, where, key, read);
  // NOTE: Its first prompt is often not written yet, and a row with no title
  // is not listed: were the watch deaf (BE-76), a new chat would stay out of
  // the lists for its whole first turn. Read once more, only while it runs.
  if (sessions.getSession(key)?.cliTitle !== "") return;
  setTimeout(() => {
    if (railEngines?.(id) !== "turn") return;
    if (sessionStore().getSession(key)?.cliTitle !== "") return;
    void readInto(project, where, key, read).catch(() => undefined);
  }, FIRST_PROMPT_MS).unref();
}

/**
 * What a read of conversation `id` reads: its transcript, or for OpenCode,
 * which keeps none as a file, its id. Null without a transcript to read.
 */
function sourceOf(
  agent: HarnessAgent,
  id: string,
  file: string | null,
): IngestSource | null {
  if (agent === "opencode") return { agent: "opencode", id };
  // Antigravity's row is written by its chat engine (`settleAntigravitySession`).
  if (agent === "antigravity") return null;
  if (!file) return null;
  return agent === "claude"
    ? { agent: "claude", file }
    : { agent: "codex", file };
}

/** How long {@link readEnded} waits to read an OpenCode turn again. */
const SETTLE_AGAIN_MS = 2000;

/**
 * What the chat's engines do with a conversation (BE-78), once the
 * conversation view registered: injected, as {@link railThreads} is.
 */
let railEngines: ((id: string) => EngineDoing | null) | null = null;

/** Tell the rail which conversations an engine runs. */
export function setRailEngines(
  doing: ((id: string) => EngineDoing | null) | null,
): void {
  railEngines = doing;
}

/**
 * Whether the end of `id`'s turn is told to no one: a turn Lanework asked
 * for itself, that the user never sees (BE-80).
 */
let railHushed: ((id: string) => boolean) | null = null;

/** Tell the rail whose turns end quietly. */
export function setRailHushed(hushed: ((id: string) => boolean) | null): void {
  railHushed = hushed;
}

/**
 * Conversation `id`'s row, as an engine names it: by its id alone.
 *
 * NOTE: Not Antigravity's: its engine writes its row itself
 * (`settleAntigravitySession`).
 */
function engineRowOf(id: string): StoredSession | null {
  for (const agent of SESSION_AGENTS) {
    if (agent === "antigravity" || !isAgentSessionIdOf(agent, id)) continue;
    const row = sessionStore().getSession(sessionKey(agent, id));
    if (row) return row;
  }
  return null;
}

/**
 * Read a conversation whose turn the chat's engine just ended into the
 * store, from where the last read stopped.
 *
 * NOTE: The engine knows when its turn ends; the watch on its transcript, or
 * on OpenCode's database, may never hear the last write (FE-128, BE-76). Its
 * title, its date and its count of jobs are right then all the same.
 */
async function readEnded(id: string): Promise<void> {
  const row = engineRowOf(id);
  if (!row?.project) return;
  const { agent, project, key } = row;
  const folder =
    row.folder ?? (await terminalFolder(project).catch(() => null));
  if (!folder) return;
  const file =
    row.sourcePath ??
    (agent === "claude"
      ? claudeTranscriptOf(agentHome(), folder, id)
      : agent === "codex"
        ? await codexRolloutPath(agentHome(), folder, id)
        : null);
  const source = sourceOf(agent, id, file);
  if (!source) return;
  await readInto(project, folder, key, source);
  // Its service may say idle a moment before the last row is committed.
  if (agent === "opencode" && sessionStore().getSession(key)?.working) {
    await new Promise((done) => setTimeout(done, SETTLE_AGAIN_MS));
    await readInto(project, folder, key, source);
  }
}

const engineTurns = createEngineTurns({
  doing: (id) => railEngines?.(id) ?? null,
  read: readEnded,
  tell: (id, working) => {
    const row = engineRowOf(id);
    if (!row?.project) return false;
    broadcast(terminalChannels.agentActivity, {
      project: row.project,
      agent: row.agent,
      id,
      working,
      card: working ? row.card : null,
      subagent: null,
      at: Date.now(),
    });
    // A thread's row has its head's id, which this news does not name.
    if (working && (railThreads()?.chainOf(id).length ?? 0) > 1)
      touchRail(row.project);
    return true;
  },
  relist: (id) => {
    const project = engineRowOf(id)?.project;
    if (project) touchRail(project);
  },
});

/**
 * The chat's engine of conversation `id` said whether it runs a turn: the
 * rail hears of it from here, not only from the transcript (BE-78).
 */
export function engineSaid(id: string, running: boolean): void {
  try {
    engineTurns.heard(id, running);
  } catch {
    // The store is closing: no list is left to tell.
  }
}

/** Whether `agent`'s conversation `id` works, its transcript saying `said`. */
function workingNow(agent: HarnessAgent, id: string, said: boolean): boolean {
  try {
    const row = sessionStore().getSession(sessionKey(agent, id));
    return engineTurns.working(
      id,
      said,
      row?.updatedAt ?? new Date().toISOString(),
    );
  } catch {
    return said;
  }
}

/**
 * A listed row as its engine says, when it has one (BE-78).
 *
 * NOTE: A thread's row has its newest session's activity (`foldThreads`),
 * so that session's engine is the one asked.
 */
function withEngine(row: AgentSession): AgentSession {
  const newest = railThreads()?.chainOf(row.id).at(-1);
  if ((newest?.agent ?? row.agent) === "antigravity") return row;
  const working = engineTurns.working(
    newest?.conversation ?? row.id,
    row.working,
    row.updatedAt,
  );
  return working === row.working
    ? row
    : { ...row, working, card: working ? row.card : null };
}

/** The most of a first prompt an Antigravity row is titled by. */
const AGY_TITLE_MAX = 100;

/** How often a running agy turn's row is written again (well under `STALE_MS`). */
const AGY_ALIVE_MS = 60_000;

/**
 * Write an Antigravity conversation's row from Lanework's own log of it, and
 * tell the rail where it stands (BE-25).
 *
 * NOTE: agy keeps its history in a database Lanework does not read, so no
 * Pull or transcript watcher ever reads one in; the chat engine says when a
 * turn starts (`said` true) and when it ends (false), and the log gives the
 * title (its first prompt) and when it was last written. Without `said` the
 * row keeps its state: a row just registered. Only a row the store has in
 * `project` is written. agy names no cards.
 */
export async function settleAntigravitySession(
  project: string,
  id: string,
  said?: boolean,
): Promise<void> {
  if (!isAgentSessionIdOf("antigravity", id)) return;
  const key = sessionKey("antigravity", id);
  const sessions = sessionStore();
  const row = sessions.getSession(key);
  if (!row || row.project !== project) return;
  // Said again while the turn runs (a retry, or its updates): the row stays
  // working. FE-229/D5: its `updatedAt` is refreshed now and then, or
  // `railOf` would age the dot out after `STALE_MS` of a long turn.
  if (row.working && said) {
    if (Date.now() - Date.parse(row.updatedAt) > AGY_ALIVE_MS)
      sessions.upsertSession({
        agent: "antigravity",
        id,
        project,
        cliTitle: row.cliTitle,
        updatedAt: new Date().toISOString(),
        working: true,
      });
    return;
  }
  const folder =
    row.folder ?? (await terminalFolder(project).catch(() => null));
  const read = folder
    ? await readAntigravityConversation(folder, id).catch(() => null)
    : null;
  let line = "";
  let imageFallback = "";
  for (const turn of read?.turns ?? []) {
    if (turn.role !== "user") continue;
    const cleaned = withoutAttachmentPlaceholders(
      mentionsAsNames(pickWords(turn.text)),
      turn.attachments,
    )
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned) {
      line = cleaned;
      break;
    }
    if (!imageFallback && turn.attachments.length)
      imageFallback = imageAttachmentsTitle(turn.attachments.length);
  }
  const raw = line || imageFallback;
  const title = !raw
    ? row.cliTitle
    : raw.length > AGY_TITLE_MAX
      ? `${raw.slice(0, AGY_TITLE_MAX - 1)}…`
      : raw;
  // NOTE: Read again after the log's: a state change told while it was read
  // (the turn ended) must not be overwritten with the row as it was.
  const working = said ?? sessions.getSession(key)?.working ?? row.working;
  // A turn that starts is the newest write; one that ended, its end.
  const last = read?.turns.at(-1);
  const updatedAt = working
    ? new Date().toISOString()
    : !last
      ? row.updatedAt
      : last.role === "assistant"
        ? (last.endedAt ?? last.at)
        : last.at;
  sessions.upsertSession({
    agent: "antigravity",
    id,
    project,
    cliTitle: title,
    updatedAt,
    working,
  });
  touchRail(project);
  broadcast(terminalChannels.agentActivity, {
    project,
    agent: "antigravity",
    id,
    working,
    card: null,
    subagent: null,
    at: Date.now(),
  });
}

/**
 * Make a conversation main just started a conductor's own in `project`
 * (FE-95).
 *
 * NOTE: Not through `markable`: a conversation this new has no title the
 * rail could show yet. The id is main's (`conversation.start`), never the
 * page's.
 */
export async function bindConductorConversation(
  project: string,
  agent: HarnessAgent,
  id: string,
  conductor: string,
): Promise<void> {
  await registerAgentSession(project, agent, id);
  bindConductor(sessionStore(), sessionKey(agent, id), {
    id: conductor,
    project,
  });
  // BE-54: one a phone made has no process to announce it; the Mac's
  // conductor page and rail hear of it here.
  touchRail(project);
}

/**
 * Let the user work in session `id` a conductor started, or take that back
 * (`sessions.access`). The rail hears at once.
 *
 * @returns False when the store has no such session a conductor started.
 */
export function setSessionUserAccess(
  agent: HarnessAgent,
  id: string,
  userAccess: boolean,
): boolean {
  if (!isAgentSessionIdOf(agent, id)) return false;
  const sessions = sessionStore();
  const key = sessionKey(agent, id);
  if (!sessions.setUserAccess(key, userAccess)) return false;
  const project = sessions.getSession(key)?.project;
  if (project) touchRail(project);
  return true;
}

/**
 * The conductor that started conversation `id` with `sessions.start`, and
 * whether the user may work in it; null for one the user started.
 *
 * NOTE: By id alone: the page names a conversation without its agent, and
 * Claude's and Codex's ids share a shape, so each agent's key is tried.
 */
function launcherOf(id: string): SessionLauncher | null {
  const starting = launching.get(id);
  if (starting) return starting;
  const sessions = sessionStore();
  for (const agent of SESSION_AGENTS) {
    if (!isAgentSessionIdOf(agent, id)) continue;
    const launchedBy = sessions.getSession(sessionKey(agent, id))?.launchedBy;
    if (launchedBy) return launchedBy;
  }
  return null;
}

/**
 * Sessions a conductor is starting, by id, until the store has their row.
 *
 * NOTE: The store hears of a started session once its first turn is under
 * way. Until then the user was let in: the composer showed while that turn
 * ran, and main took the user's send and Stop.
 */
const launching = new Map<string, SessionLauncher>();

/** A conductor starts session `id`: it is managed from now on. */
export function noteLaunching(id: string, launchedBy: SessionLauncher): void {
  launching.set(id, launchedBy);
}

/** Session `id` is in the store now, or never started: forget it here. */
export function doneLaunching(id: string): void {
  launching.delete(id);
}

/** Who started conversation `id`, whatever access it gives: for the page. */
export function launcherOfConversation(id: string): SessionLauncher | null {
  return launcherOf(id);
}

/**
 * The conductor that keeps the user out of a session it started, or null
 * when the user may act on it: send to it, stop it, answer its permissions.
 *
 * NOTE: A session whose conductor is gone is the user's again: nobody is
 * left to let them in, and the rail lists it under Agents once more. A
 * conductor that cannot be looked up still counts.
 */
export async function managerOf(
  launchedBy: SessionLauncher | null | undefined,
): Promise<SessionLauncher | null> {
  if (!launchedBy || launchedBy.userAccess) return null;
  const kept = await isTeamLeadKept(
    launchedBy.project,
    launchedBy.conductor,
  ).catch(() => true);
  return isManaged(launchedBy, () => kept) ? launchedBy : null;
}

/**
 * `rows` with `managed` on each a conductor started, by the rule
 * {@link managerOf} gates the user's calls with: the page shows or hides
 * its controls by it, never by `launchedBy` alone. Each conductor is
 * looked up once.
 */
/** Whether a session is a step of a conductor's chain (FE-180). */
let chainStepOf: ((project: string, id: string) => boolean) | null = null;

/** Tell the rail which sessions are chain steps. */
export function setChainSteps(
  lookup: ((project: string, id: string) => boolean) | null,
): void {
  chainStepOf = lookup;
}

async function withManaged(rows: AgentSession[]): Promise<AgentSession[]> {
  const kept = new Map<string, Promise<boolean>>();
  const keptOf = (launcher: SessionLauncher) => {
    const key = `${launcher.project}\0${launcher.conductor}`;
    let found = kept.get(key);
    if (!found) {
      found = isTeamLeadKept(launcher.project, launcher.conductor).catch(
        () => true,
      );
      kept.set(key, found);
    }
    return found;
  };
  return Promise.all(
    rows.map(async (row) => {
      const launcher = row.launchedBy;
      if (!launcher) return row;
      const isKept = userMayAct(launcher) || (await keptOf(launcher));
      const chainStep = chainStepOf?.(launcher.project, row.id) ?? false;
      return {
        ...row,
        managed: isManaged(launcher, () => isKept),
        ...(chainStep ? { chainStep } : {}),
      };
    }),
  );
}

/** {@link managerOf} the session conversation `id` names. */
export function managerOfConversation(
  id: string,
): Promise<SessionLauncher | null> {
  return managerOf(launcherOf(id));
}

/**
 * The conductor whose own conversation `id` is in `project`, or null.
 */
export async function conductorOfConversation(
  project: string,
  agent: HarnessAgent,
  id: string,
): Promise<string | null> {
  return conductorIn(sessionStore(), sessionKey(agent, id), project);
}

/**
 * Name a conversation main just started, as the rail's Rename would.
 *
 * @throws When the name is not one line of at most `AGENT_NAME_MAX`, or the
 *   store has no such conversation (`registerAgentSession` first).
 */
export async function nameConversation(
  agent: HarnessAgent,
  id: string,
  name: string,
): Promise<void> {
  if (!isAgentSessionIdOf(agent, id))
    throw new Error("A valid conversation is required");
  if (!nameSession(sessionStore(), sessionKey(agent, id), name))
    throw new Error("That conversation is not one Lanework has.");
}

/**
 * One transcript watcher per project that has been listed, restarted when
 * its folder changes (FE-25/D3).
 *
 * Started by the LISTING, not by a subscribe call: the rail lists a project
 * as soon as it shows it, which is when its rows need to be able to spin.
 * Also by a conversation Lanework starts in a project (FE-112), whose row
 * only the watcher fills in. Capped at {@link WATCH_LIMIT}, the project
 * least recently listed let go first, because every project somebody has
 * looked at in this run would otherwise keep a watcher.
 */
const watching = new Map<string, { folder: string; stop: () => void }>();
const WATCH_LIMIT = 8;

function watchProject(project: string, folder: string): void {
  const current = watching.get(project);
  watching.delete(project);
  if (current?.folder === folder) {
    // Listed again: the newest in the cap's order.
    watching.set(project, current);
    return;
  }
  current?.stop();
  if (watching.size >= WATCH_LIMIT) {
    const [oldest] = watching.keys();
    if (oldest !== undefined) {
      watching.get(oldest)?.stop();
      watching.delete(oldest);
    }
  }
  const stop = watchAgentActivity(
    agentHome(),
    folder,
    (agent, id, said, card, subagent) => {
      // A sub-agent's state is its own transcript's, whoever runs `id`.
      const working = subagent ? said : workingNow(agent, id, said);
      broadcast(terminalChannels.agentActivity, {
        project,
        agent,
        id,
        working,
        card: working ? card : null,
        subagent,
        at: Date.now(),
      });
    },
    // NOTE: EVERY write, not only a turn that changed state: a new Codex's
    // first rollout can be caught before its `session_meta` is whole, and
    // the next writes of that turn are no news (FE-31/D5).
    (agent, id) => {
      rebind(project);
      checkBehind(project);
      // Also for a view showing its numbers, which move on every write of a
      // turn, most of which change no state.
      broadcast(terminalChannels.agentWritten, {
        project,
        agent,
        id,
        at: Date.now(),
      } satisfies AgentWrite);
    },
    (agent, id) => {
      if (railHushed?.(id)) return;
      // Only a conversation Lanework holds for this project notifies, as
      // only those are on its rail (FE-112): one never pulled stays quiet.
      const row = sessionStore().getSession(sessionKey(agent, id));
      if (!row || row.project !== project || row.archivedAt !== null) return;
      void knownProject(project)
        .then(async ({ project: found }) => {
          const tabs = host
            ? await agentTerminals(project).catch((): TerminalSession[] => [])
            : [];
          const tab = tabs.find(
            (entry) =>
              entry.kind === agent && !entry.exit && entry.resume === id,
          );
          // A project removed or rebound since must not deliver a late
          // notification.
          if (watching.get(project)?.folder === folder)
            notifyAgentCompleted(agent, found, id, tab?.id ?? null);
        })
        .catch(() => {});
    },
    // FE-112: a settled write of a conversation the store has is read into
    // it. One that only now has a title is new to the rail: a tab's first
    // prompt, say, which the activity watcher may not count as news.
    {
      store: sessionStore,
      project,
      onIngested: (_key, read) => {
        if (read.appeared || read.counted) touchRail(project);
      },
    },
  );
  watching.set(project, { folder, stop });
}

/**
 * `project`'s rail as Lanework's session store lists it, ready to show.
 *
 * - A conversation nothing was typed in yet, registered when Lanework
 *   started it, is left out: the rail shows its tab as new until then. A
 *   conductor's own is kept untitled: its conductor finds it by its row.
 *   So is a session a conductor started, typed in by `sessions.start`.
 * - The newest {@link AGENT_SESSION_LIMIT} of the rest, every pinned and
 *   conductor's one besides.
 * - `working` is what the last read found, and nothing ages it: one not
 *   written for `STALE_MS` is not working, whatever that read said, so a row
 *   never spins for good. Its card goes with it; a sub-agent's the same, past
 *   `SUBAGENT_STALE_MS`.
 *
 * @param listed `listRail`'s rows, newest first.
 */
function railOf(listed: AgentSession[], now = Date.now()): AgentSession[] {
  const out: AgentSession[] = [];
  let rest = 0;
  for (const session of listed) {
    // A conductor's own conversation stays untitled until a prompt of it is
    // read for one, but it was typed in: its row is how its conductor finds
    // it (FE-128). So is a session a conductor started: its prompt went in
    // with `sessions.start`, and its panel and banner read it from this list
    // before its transcript has given it a title.
    if (
      !session.cliTitle &&
      session.conductor === null &&
      session.launchedBy === undefined &&
      session.formerConductor === undefined
    )
      continue;
    // A session a conductor started (FE-128) never takes a place the user's
    // own sessions would have.
    const kept =
      session.pinnedAt !== null ||
      session.conductor !== null ||
      session.launchedBy !== undefined ||
      session.formerConductor !== undefined;
    if (!kept && rest >= AGENT_SESSION_LIMIT) continue;
    if (!kept) rest += 1;
    const working =
      session.working && now - Date.parse(session.updatedAt) <= STALE_MS;
    out.push({
      ...session,
      working,
      card: working ? session.card : null,
      subagents: session.subagents.map((sub) =>
        sub.working && now - Date.parse(sub.updatedAt) > SUBAGENT_STALE_MS
          ? { ...sub, working: false }
          : sub,
      ),
    });
  }
  return out;
}

/** A thread of `project` changed: its rail lists it again. */
export function threadsChanged(project: string): void {
  touchRail(movedProjectTarget(project) ?? project);
}

/** One stored row as the rail lists it; null when gone or archived. */
function railRowOf(agent: HarnessAgent, id: string): AgentSession | null {
  const row = sessionStore().getSession(sessionKey(agent, id));
  if (!row || row.archivedAt !== null) return null;
  return {
    id: row.id,
    agent: row.agent,
    title: row.name ?? row.cliTitle,
    cliTitle: row.cliTitle,
    updatedAt: row.updatedAt,
    pinnedAt: row.pinnedAt,
    unreadAt: row.unreadAt,
    conductor: row.conductor?.id ?? null,
    ...(row.formerConductor ? { formerConductor: row.formerConductor.id } : {}),
    working: row.working,
    card: row.card,
    subagents: row.subagents,
    background: row.background,
    ...(row.launchedBy ? { launchedBy: row.launchedBy } : {}),
  };
}

/**
 * Conductor `id`'s own conversation in `project` (PD-06), as the rail lists
 * it: its head's id and agent, and its title; null when it has none yet.
 */
export function conductorConversationOf(
  project: string,
  id: string,
): { agent: HarnessAgent; id: string; title: string } | null {
  const row = storedRail(project).find((entry) => entry.conductor === id);
  return row ? { agent: row.agent, id: row.id, title: row.title } : null;
}

/**
 * What the rail calls conversation `id` (PD-06): its name, else the CLI's
 * title; null when the store has no such conversation.
 */
export function sessionTitleOf(id: string): string | null {
  for (const agent of SESSION_AGENTS) {
    const row = sessionStore().getSession(sessionKey(agent, id));
    if (row) return row.name || row.cliTitle || null;
  }
  return null;
}

/** Every conductor's own conversation in `project` (PD-06), by conductor. */
export function conductorConversationsIn(
  project: string,
): { conductor: string; agent: HarnessAgent; id: string; title: string }[] {
  return storedRail(project).flatMap((entry) =>
    entry.conductor
      ? [
          {
            conductor: entry.conductor,
            agent: entry.agent,
            id: entry.id,
            title: entry.title,
          },
        ]
      : [],
  );
}

/** `project`'s rows as the store has them, before {@link railOf}. */
function storedRail(project: string): AgentSession[] {
  // Twice the limit: rows nothing was typed in yet take no place on it.
  // NOTE: One row per thread: a session that continues one in place is
  // its head's row, never its own (`foldThreads`).
  return foldThreads(
    sessionStore().listRail(project, AGENT_SESSION_LIMIT * 2),
    railThreads(),
    railRowOf,
  );
}

/**
 * The conversations Lanework lists for `project` (FE-112), with its names
 * and pins; none without a folder here, where nothing could resume them.
 *
 * NOTE: A SELECT, no CLI file read: a conversation started outside Lanework
 * joins through a Pull. Listing starts the project's watcher, which keeps
 * the rows it has up to date, and has those left behind read on
 * ({@link checkBehind}), after it answered.
 *
 * NOTE: What an engine says is laid over last, with nothing awaited after
 * it: a turn told as started or ended meanwhile is in this answer too.
 */
export async function agentSessionsOf(
  project: string,
): Promise<AgentSession[]> {
  // A synced board's conversations list under its cloud board (FE-142).
  if (movedProjectTarget(project)) return [];
  const folder = await terminalFolder(project);
  if (!folder) return [];
  watchProject(project, folder);
  const listed = railOf(storedRail(project));
  checkBehind(project);
  return (await withManaged(listed)).map(withEngine);
}

/** `project`'s listed conversations as `agent:id`; none when unreadable. */
function railKeys(project: string): Set<string> {
  try {
    return new Set(railOf(storedRail(project)).map(agentKey));
  } catch {
    return new Set();
  }
}

/** Projects with a re-check in flight: true when another was asked for. */
const rebinding = new Map<string, boolean>();
/**
 * Re-check which conversation `project`'s agent tabs are on (FE-31/D5).
 *
 * The host tells every window if one moved. One run at a time per
 * project, and at most one more queued behind it: a turn writes its
 * transcript many times a second.
 */
function rebind(project: string): void {
  if (!host) return;
  if (rebinding.has(project)) {
    rebinding.set(project, true);
    return;
  }
  rebinding.set(project, false);
  void agentTerminals(project)
    .catch(() => undefined)
    .finally(() => {
      const again = rebinding.get(project);
      rebinding.delete(project);
      // One run for all that queued: the first starts it, the rest join.
      if (again) rebind(project);
    });
}

let movesWatch: Watch | null = null;
let movesTimer: NodeJS.Timeout | null = null;
/**
 * Watch Claude's own record of which conversation each of its processes is
 * on, and re-check every listed project when it changes.
 *
 * `/resume` moves a tab by changing only that record, writing nothing to
 * any transcript. Started once the host runs.
 */
function watchMoves(): void {
  if (movesWatch) return;
  // Null: no Claude on this machine, or it has never run. Nothing to follow.
  movesWatch = watchPath(
    join(agentHome(), ".claude", "sessions"),
    {
      onError: () => {
        movesWatch = null;
      },
    },
    () => {
      if (movesTimer) return;
      movesTimer = setTimeout(() => {
        movesTimer = null;
        for (const project of watching.keys()) rebind(project);
      }, 300);
    },
  );
}

/** The pty pids of `project`'s open terminals; none before any started. */
async function liveTerminalPids(project: string): Promise<number[]> {
  if (!host) return [];
  const listed = await request<TerminalSession[]>({ t: "list", project });
  return listed.filter((entry) => !entry.exit).map((entry) => entry.pid);
}

/**
 * Whose `port` is, for an agent of `project` (BE-77), by what the ports strip
 * goes by: the project's folders, `folder` (the caller's own, which may be a
 * worktree) and its open terminals.
 */
export async function projectPortOwner(
  project: string,
  folder: string | null,
  port: number,
  own: ReadonlySet<number>,
): Promise<PortOwner> {
  const [folders, terminals] = await Promise.all([
    projectFolders(project),
    liveTerminalPids(project),
  ]);
  return portOwner(
    folder ? [...folders, folder] : folders,
    terminals,
    port,
    own,
  );
}

/**
 * `project`'s tabs, each agent tab on the conversation it is on NOW.
 *
 * A tab that moved is moved in the host too, which tells every window, so
 * the rail regroups without polling (FE-31/D5). The conversation it moved to
 * is one Lanework runs, so the store gets its row (FE-112): a new Codex
 * tab's, or the one a Claude `/clear` started. Best effort: a folder that
 * cannot be read keeps what the host had.
 */
async function agentTerminals(project: string): Promise<TerminalSession[]> {
  const listed = await request<TerminalSession[]>({ t: "list", project });
  if (!listed.some((entry) => entry.kind !== "shell" && !entry.exit))
    return listed;
  const folder = await terminalFolder(project);
  if (!folder) return listed;
  const rollouts = new Map<string, string>();
  const bindings = await agentBindings(
    agentHome(),
    folder,
    listed,
    rollouts,
  ).catch(() => []);
  if (bindings.length === 0) return listed;
  await request({ t: "bind", project, bindings });
  const moved = new Map(bindings.map((entry) => [entry.id, entry.resume]));
  for (const entry of listed) {
    const to = moved.get(entry.id);
    // FE-197: the conversation the tab moved to runs on the tab's instance,
    // in a chat too.
    if (to && entry.kind !== "shell" && entry.instance)
      assignConversation(entry.kind, to, entry.instance);
    if (to && entry.kind !== "shell")
      void registerAgentSession(
        project,
        entry.kind,
        to,
        folder,
        rollouts.get(to),
      ).catch(() => undefined);
  }
  return listed.map((entry) => ({
    ...entry,
    resume: moved.get(entry.id) ?? entry.resume,
  }));
}

/** Whether a live tab of `project` is running conversation `id`. */
async function runningInTab(
  project: string,
  agent: HarnessAgent,
  id: string,
): Promise<boolean> {
  // Antigravity runs only as a chat (BE-25): never in a tab.
  if (!host || !isTerminalAgent(agent)) return false;
  const terminals = await request<TerminalSession[]>({ t: "list", project });
  return terminals.some(
    (entry) => entry.resume === id && entry.kind === agent && !entry.exit,
  );
}

/**
 * The conversation a rename, pin, archive, delete or forget names, checked
 * against Lanework's session store (FE-112).
 *
 * NOTE: The same rule a resume follows: an id the store does not list for
 * this project (none, another project's, or archived) is refused, so nothing
 * can be done to a conversation the rail was never shown.
 *
 * @throws when the arguments are malformed or the id is not listed here.
 */
function markable(args: unknown[]): {
  project: string;
  agent: HarnessAgent;
  id: string;
  key: string;
} {
  const project = key(args[0], "project");
  const agent = args[1];
  const id = args[2];
  if (!isSessionAgent(agent)) throw new Error("A valid agent is required");
  if (!isAgentSessionIdOf(agent, id))
    throw new Error("A valid conversation is required");
  // A thread is on the rail while any session of it is, by its first one's id.
  const listed = sessionsOfRow(agent, id).some((part) => {
    const row = sessionStore().getSession(
      sessionKey(part.agent, part.conversation),
    );
    return row?.project === project && row.archivedAt === null;
  });
  if (!listed)
    throw new Error("That conversation is not one of this project's");
  return { project, agent, id, key: sessionKey(agent, id) };
}

/**
 * Do `act` to every session of the rail row `id`, the whole chat (BE-80):
 * with none of them in a tab, no process of it left, and nothing moving it
 * or sending to it until `act` is over.
 *
 * @param doing What is being done, for the refusal.
 * @param by Who asked: a roll-over is called off for the user, and refuses
 *   an agent; so do messages paused in its queue.
 */
async function onWholeChat<T>(
  project: string | null,
  agent: HarnessAgent,
  id: string,
  doing: string,
  act: (sessions: readonly RailThreadSession[]) => Promise<T>,
  by: "user" | "agent" = "user",
): Promise<T> {
  if (by === "user") await railThreads()?.settle?.(id);
  const letGo = await railThreads()?.hold?.(id, by);
  try {
    const sessions = sessionsOfRow(agent, id);
    for (const part of sessions)
      if (
        project &&
        (await runningInTab(project, part.agent, part.conversation))
      )
        throw new Error(`Stop this conversation before ${doing} it.`);
    return await act(sessions);
  } finally {
    letGo?.();
  }
}

/**
 * Whether the CLI has a chat's `part` in `folder`, or in its archive.
 *
 * @throws When that could not be read: never the same as "no".
 */
async function hasFile(
  folder: string,
  { agent, id }: ThreadFile,
  where: "live" | "archive",
): Promise<boolean> {
  if (agent === "opencode")
    return (
      where === "live" &&
      opencodeHas(opencodeDataDirOf(agentHome()), folder, id)
    );
  const rollout =
    agent === "codex" && where === "live" ? await codexRolloutOfId(id) : null;
  return hasFolderChat(agentHome(), folder, agent, id, where, rollout);
}

const archivable = (agent: HarnessAgent): agent is TerminalAgent =>
  agent === "claude" || agent === "codex";

/** Move every session of a chat into its CLI's archive, or none of them. */
async function archiveChat(
  folder: string,
  sessions: readonly RailThreadSession[],
): Promise<ThreadFile[]> {
  const store = sessionStore();
  const files = threadFiles(
    sessions,
    archivable,
    "A part of this chat ran on an agent that keeps no archive.",
  );
  const moved = await moveThread(
    files,
    (part) => hasFile(folder, part, "live"),
    ({ agent, id }) =>
      archiveAgentTranscript(agentHome(), folder, agent, id, runCodex, store),
    async ({ agent, id }) => {
      await unarchiveAgentTranscript(
        agentHome(),
        folder,
        agent,
        id,
        runCodex,
        store,
      );
    },
  );
  for (const { agent, id } of files) {
    // One with no file left has a row still, which would list the chat again.
    store.setArchived(sessionKey(agent, id), true);
    forgetAgent(id);
  }
  return moved;
}

/** Bring back every session of a chat its CLI's archive has, or none. */
async function restoreChat(
  project: string | null,
  folder: string,
  sessions: readonly RailThreadSession[],
): Promise<ThreadFile[]> {
  const store = sessionStore();
  const unread: ThreadFile[] = [];
  const moved = await moveThread(
    archivedFiles(sessions, archivable),
    (part) => hasFile(folder, part, "archive"),
    async (part) => {
      const had = await unarchiveAgentTranscript(
        agentHome(),
        folder,
        part.agent,
        part.id,
        runCodex,
        store,
      );
      if (!had) unread.push(part);
    },
    ({ agent, id }) =>
      archiveAgentTranscript(agentHome(), folder, agent, id, runCodex, store),
  );
  // Archive marked the parts with no file too: left so, a chat whose first
  // one is such came back without the user's name and could not be opened.
  for (const part of sessions)
    store.setArchived(sessionKey(part.agent, part.conversation), false);
  // Archived before the store kept it (FE-112): read in now, so the rail
  // lists it again without a Pull.
  if (project)
    for (const { agent, id } of unread)
      await readBackIn(project, folder, agent, id);
  return moved;
}

/**
 * Forget a chat deleted for good: a part whose file was gone before too, and
 * what joined them.
 */
async function forgetChat(
  id: string,
  sessions: readonly RailThreadSession[],
): Promise<void> {
  for (const part of sessions) {
    sessionStore().removeSession(sessionKey(part.agent, part.conversation));
    forgetAgent(part.conversation);
    // FE-224: its last context count goes with it.
    if (part.agent === "claude")
      await sharedContextUsageStore()
        ?.forget(part.conversation)
        .catch(() => undefined);
  }
  if (sessions.length > 1)
    await railThreads()
      ?.forget?.(id)
      .catch(() => undefined);
}

/**
 * A tab as the page knows it: one on a chat's newest session is that chat's,
 * by the id its rail row has.
 */
function shownTab(entry: TerminalSession): TerminalSession {
  const chat = entry.resume ? chatOfSession(entry.resume) : null;
  return chat?.harness === entry.kind
    ? { ...entry, resume: chat.sessionId }
    : entry;
}

/**
 * The project's archived conversations, with Lanework's names: a thread
 * once, by the first of its sessions that is there.
 */
async function archivedOf(project: string): Promise<ArchivedAgentSession[]> {
  const folder = await terminalFolder(project);
  if (!folder) return [];
  const archived = await listArchivedAgentSessions(agentHome(), folder);
  const byKey = new Map(archived.map((entry) => [agentKey(entry), entry]));
  const sessions = sessionStore();
  return archived.flatMap((entry) => {
    const parts = sessionsOfRow(entry.agent, entry.id).flatMap((part) => {
      const found = byKey.get(sessionKey(part.agent, part.conversation));
      return found ? [found] : [];
    });
    if (parts[0] !== entry) return [];
    // Titled by its first session, as on the rail, also when that one has no
    // file any more: a later one starts with Lanework's own text.
    const head = sessionsOfRow(entry.agent, entry.id)[0];
    const row =
      head && sessions.getSession(sessionKey(head.agent, head.conversation));
    return [
      {
        ...entry,
        title:
          row?.name ??
          ((head?.conversation !== entry.id && row?.cliTitle) || entry.title),
        updatedAt: parts
          .map((part) => part.updatedAt)
          .reduce((last, at) => (at > last ? at : last)),
      },
    ];
  });
}

/**
 * The archived conversation an unarchive or a delete names.
 *
 * Checked against Lanework's session store (FE-112): one it archived for
 * this project. One archived some other way (before the store, or by the
 * CLI itself) is checked against the project's archived list instead,
 * {@link markable}'s rule for the archive; another project's never.
 *
 * @throws when the arguments are malformed or the id is not archived here.
 */
async function archivedOne(args: unknown[]): Promise<{
  project: string;
  folder: string;
  agent: TerminalAgent;
  id: string;
}> {
  if (args.length !== 3)
    throw new Error("A project and a conversation are required");
  const project = key(args[0], "project");
  const agent = args[1];
  const id = args[2];
  if (agent !== "claude" && agent !== "codex")
    throw new Error("A valid agent is required");
  if (!isAgentSessionId(id))
    throw new Error("A valid conversation is required");
  const folder = await terminalFolder(project);
  if (!folder) throw new Error("This project has no folder here.");
  const row = sessionStore().getSession(sessionKey(agent, id));
  const known =
    row?.project === project && row.archivedAt !== null
      ? true
      : row?.project && row.project !== project
        ? false
        : (await listArchivedAgentSessions(agentHome(), folder)).some(
            (entry) => entry.agent === agent && entry.id === id,
          );
  if (!known)
    throw new Error("That conversation is not in this project's archive");
  return { project, folder, agent, id };
}

/** Where Codex keeps conversation `id`'s rollout, if it has it at all. */
async function codexRolloutOfId(id: string): Promise<string | null> {
  const all = await allCodexRollouts(join(agentHome(), ".codex", "sessions"));
  return all.find((file) => file.endsWith(`-${id}.jsonl`)) ?? null;
}

/**
 * Read a conversation just brought back from the archive into the store
 * when the store had no row for it (archived before Lanework kept one, or
 * by the CLI itself), so the rail lists it again without a Pull.
 */
async function readBackIn(
  project: string,
  folder: string,
  agent: TerminalAgent,
  id: string,
): Promise<void> {
  const file =
    agent === "claude"
      ? claudeTranscriptOf(agentHome(), folder, id)
      : await codexRolloutOfId(id);
  const read = sourceOf(agent, id, file);
  if (read)
    await readInto(project, folder, sessionKey(agent, id), read, true).catch(
      () => undefined,
    );
}

/** The project whose own folder is `folder`, if one is: its rail key. */
async function projectOfFolder(folder: string): Promise<string | null> {
  for (const entry of await menuBarProjects().catch(() => [])) {
    const project = entry.id ?? entry.slug;
    if (movedProjectTarget(project)) continue;
    if ((await terminalFolder(project).catch(() => null)) === folder)
      return project;
  }
  return null;
}

/** What the rail calls chat `id`; null for one Lanework does not know. */
export function chatName(agent: string, id: string): string | null {
  if (!isSessionAgent(agent)) return null;
  const row = sessionStore().getSession(sessionKey(agent, id));
  return row?.name ?? row?.cliTitle ?? null;
}

/**
 * Archive or restore chats `lwk` named over the kit socket (FE-153), the way
 * the rail's own Archive and Unarchive do: the CLI's files move
 * (`agent-archive.ts`), the session store follows (FE-112), and the rail is
 * told to list again.
 *
 * The socket has checked the switch and that each chat's `cwd` lies inside
 * the caller's scope. Here each one is checked again before anything moves:
 * an agent with an archive, a chat id, really `cwd`'s chat (its transcript
 * says so), and not running in a tab of ours (FE-72/D5). One that fails is
 * answered under `failed`; the others still go.
 */
export async function moveChatsForKit(
  action: "archive" | "restore",
  chats: KitChat[],
): Promise<KitChatsMoved> {
  const out: KitChatsMoved = { done: [], failed: [] };
  const fail = (chat: KitChat, message: string) =>
    out.failed.push({ agent: chat.agent, id: chat.id, message });
  /** Sessions moved already, with the chat another one named. */
  const moved = new Set<string>();
  for (const chat of chats) {
    const { agent, id, cwd: folder } = chat;
    if (moved.has(id)) {
      out.done.push({ agent, id });
      continue;
    }
    if (agent === "opencode") {
      fail(
        chat,
        "OpenCode chats are not archived or restored through Lanework.",
      );
      continue;
    }
    if (agent !== "claude" && agent !== "codex") {
      fail(chat, `Unknown agent: ${agent}`);
      continue;
    }
    if (!isAgentSessionId(id)) {
      fail(chat, "Not a chat id.");
      continue;
    }
    try {
      // By any session of the chat: the one named may have no row.
      const listedIn =
        sessionsOfRow(agent, id)
          .map((part) =>
            sessionStore().getSession(
              sessionKey(part.agent, part.conversation),
            ),
          )
          .find((row) => row?.project)?.project ??
        (await projectOfFolder(folder));
      if (action === "archive") {
        const rollout = agent === "codex" ? await codexRolloutOfId(id) : null;
        if (
          !(await isFolderChat(agentHome(), folder, agent, id, "live", rollout))
        ) {
          fail(chat, `No active chat with this id in ${folder}.`);
          continue;
        }
        // The whole chat goes, as from the rail (BE-80), whichever of its
        // sessions was named.
        const gone = await onWholeChat(
          listedIn,
          agent,
          id,
          "archiving",
          (parts) => archiveChat(folder, parts),
          "agent",
        );
        for (const part of gone) moved.add(part.id);
        if (listedIn) touchRail(listedIn);
      } else {
        if (!(await isFolderChat(agentHome(), folder, agent, id, "archive"))) {
          fail(chat, `No archived chat with this id in ${folder}.`);
          continue;
        }
        const parts = sessionsOfRow(agent, id);
        for (const part of await restoreChat(listedIn, folder, parts))
          moved.add(part.id);
        if (listedIn) touchRail(listedIn);
      }
      out.done.push({ agent, id });
    } catch (error) {
      fail(chat, error instanceof Error ? error.message : String(error));
    }
  }
  return out;
}

// ── Pull (FE-112) ───────────────────────────────────────────────────────────

/** The Pull running now: one at a time. */
let pullRun: AbortController | null = null;

/**
 * What the terminals and the agent sessions are doing now, noted beside each
 * sample of the resource log (FE-115).
 *
 * Never starts the pty host or opens the session store to answer: a count
 * is not worth either. Unread parts count as zero.
 */
export async function terminalActivity(): Promise<{
  terminals: number;
  working: number;
  background: number;
  pulling: boolean;
  watched: number;
}> {
  const terminals = host
    ? await request<number>({ t: "count" }, 2_000).catch(() => 0)
    : 0;
  let counts = { working: 0, background: 0 };
  try {
    if (store) counts = store.activityCounts();
  } catch {
    // A store closing under the sample: the counts stay zero.
  }
  return {
    terminals,
    ...counts,
    pulling: pullRun !== null,
    watched: watching.size,
  };
}

/** The CLIs a Pull reads, off the wire. */
function pullAgents(value: unknown): TerminalAgent[] {
  if (!isAgentPullList(value))
    throw new Error("Pick at least one agent to pull from.");
  return [...value];
}

/** What a failure says, for a person to read. */
function said(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "It stopped for no reason it gave.";
}

/**
 * Pull the conversations of each `{project, folder}` into the store, one
 * project at a time.
 *
 * Every agent of every project ends on `done`, `failed` or `cancelled`, told
 * to every window on `agentPullProgress`; one cancelled before its turn
 * came ends `cancelled` at nought. One project failing does not stop the
 * next.
 *
 * @param targets Resolved once this Pull holds the lock.
 * @param alone One project's Pull: its failure is the Pull's.
 * @throws Readably, when another Pull runs, the projects or the store
 *   cannot be read, or nothing could be pulled.
 */
async function pullInto(
  targets: () => Promise<{ project: string; folder: string }[]>,
  agents: TerminalAgent[],
  alone: boolean,
): Promise<AgentPullResult> {
  if (pullRun)
    throw new Error(
      "A Pull is already running. Wait for it to finish, or cancel it.",
    );
  const run = new AbortController();
  pullRun = run;
  const progress = (step: AgentPullProgress) =>
    broadcast(terminalChannels.agentPullProgress, step);
  try {
    const sessions = sessionStore();
    const list = await targets();
    let pulled = 0;
    let failure: unknown = null;
    for (const [at, target] of list.entries()) {
      if (run.signal.aborted) {
        for (const { project } of list.slice(at))
          for (const agent of agents)
            progress({ project, agent, done: 0, total: 0, phase: "cancelled" });
        break;
      }
      try {
        const outcome = await pullIntoStore(sessions, {
          project: target.project,
          folder: target.folder,
          agents,
          home: agentHome(),
          signal: run.signal,
          onProgress: progress,
        });
        pulled += outcome.pulled;
        // Another window showing it lists it again too.
        if (outcome.pulled > 0) touchRail(target.project);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== null && (alone || pulled === 0))
      throw new Error(`Couldn't pull the sessions: ${said(failure)}`);
    return { pulled };
  } finally {
    if (pullRun === run) pullRun = null;
  }
}

/** Tell the focused window the View menu asked for something. */
export function sendTerminalCommand(command: TerminalCommand): void {
  const window =
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (!window) return;
  const send = () => window.webContents.send(terminalChannels.command, command);
  if (window.webContents.isLoadingMainFrame())
    window.webContents.once("did-finish-load", send);
  else send();
}

/**
 * Which projects the running terminals belong to, one line each —
 * `fuongz/may: claude, zsh` — for the quit prompt: they may all be in
 * projects other than the one on screen. Empty when they cannot be read.
 */
async function liveTerminalsText(): Promise<string> {
  const tabs = await request<TerminalSession[]>({ t: "list" }, 2_000).catch(
    (): TerminalSession[] => [],
  );
  const byProject = new Map<string, string[]>();
  for (const tab of tabs) {
    if (tab.exit) continue;
    const kinds = byProject.get(tab.project) ?? [];
    kinds.push(tab.kind === "shell" ? tab.shell : tab.kind);
    byProject.set(tab.project, kinds);
  }
  const lines = await Promise.all(
    [...byProject].map(async ([key, kinds]) => {
      const name = await knownProject(key)
        .then(({ project }) => project.name)
        .catch(() => key);
      return `${name}: ${kinds.join(", ")}`;
    }),
  );
  return lines.length > 0 ? `${lines.join("\n")}\n\n` : "";
}

/**
 * Quitting with shells still running asks first (FE-19/D8).
 *
 * NOTE: Skipped only in an unpackaged app booted by the test suite, which
 * cannot answer a native dialog, and whose quit would otherwise wait on it
 * forever.
 *
 * @returns whether to go on quitting; every terminal is killed when true.
 */
async function confirmQuit(): Promise<boolean> {
  const live = await request<number>({ t: "count" }, 2_000).catch(() => 0);
  const unattended =
    !app.isPackaged && Boolean(process.env.LANEWORK_TEST_USER_DATA);
  if (live > 0 && !unattended) {
    const { response } = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Quit", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      message:
        live === 1
          ? "A terminal is still running."
          : `${live} terminals are still running.`,
      detail: `${await liveTerminalsText()}Quitting Lanework stops them.`,
    });
    if (response !== 0) return false;
  }
  // FE-183: what is open now is what the next launch offers to reopen.
  await tabKeeper?.save().catch(() => undefined);
  tabKeeper?.freeze();
  await request({ t: "killAll" }, 2_000).catch(() => undefined);
  return true;
}

/**
 * What reopening one saved agent tab would do (FE-183), checked now: its
 * project and folder are still here, and its conversation can still be
 * resumed the way the rail resumes it.
 *
 * NOTE: Checked again by the spawn it leads to; a refusal there falls back
 * to a shell in the renderer.
 */
async function reopenTabOf(tab: SavedTab): Promise<ReopenTab> {
  const project = movedProjectTarget(tab.project) ?? tab.project;
  const base = {
    project,
    projectName: project,
    agent: tab.agent,
    resume: tab.resume,
    title: null,
    folder: tab.folder,
    // FE-197: the instance it ran on, unless it was its harness's default.
    instance: (() => {
      const found = resolveInstance(tab.agent, tab.instance ?? null);
      return found && !found.isDefault ? found.id : null;
    })(),
  };
  const name = await knownProject(project)
    .then((known) => known.project.name)
    .catch(() => null);
  if (name === null)
    return {
      ...base,
      plan: "skip",
      reason: "Lanework cannot find its project now.",
    };
  const folder = await terminalFolder(project).catch(() => null);
  if (!folder)
    return {
      ...base,
      projectName: name,
      plan: "skip",
      reason: "Its project has no folder on this machine now.",
    };
  const found = { ...base, projectName: name, folder };
  if (tab.resume === null) return { ...found, plan: "new", reason: null };
  let row: ReturnType<SessionStore["getSession"]> = null;
  try {
    row = sessionStore().getSession(sessionKey(tab.agent, tab.resume));
  } catch {
    // An unreadable store: as good as a conversation it does not have.
  }
  const title = row ? row.name || row.cliTitle || null : null;
  const shell = (reason: string): ReopenTab => ({
    ...found,
    title,
    plan: "shell",
    reason,
  });
  if (!row || row.project !== project)
    return shell("Its conversation is no longer in this project.");
  if (row.archivedAt !== null) return shell("Its conversation was archived.");
  if (await managerOf(row.launchedBy))
    return {
      ...found,
      title,
      plan: "skip",
      reason: "A conductor manages its conversation.",
    };
  if (!(await transcriptKept(tab.agent, tab.resume, folder, row.sourcePath)))
    // Untitled and no transcript: a tab nobody typed into, so there was
    // nothing to lose. It opens afresh.
    return row.cliTitle
      ? shell("Its transcript is gone.")
      : { ...found, plan: "new", reason: null };
  return { ...found, title, plan: "resume", reason: null };
}

/**
 * Whether the CLI still has conversation `id` to resume in `folder`: Claude's
 * transcript under that folder, Codex's rollout, OpenCode's row.
 */
async function transcriptKept(
  agent: TerminalAgent,
  id: string,
  folder: string,
  source: string | null,
): Promise<boolean> {
  const isFile = (file: string) =>
    stat(file).then(
      (found) => found.isFile(),
      () => false,
    );
  if (agent === "claude")
    return isFile(claudeTranscriptOf(agentHome(), folder, id));
  if (agent === "codex")
    return (
      (source !== null && (await isFile(source))) ||
      (await codexRolloutOfId(id)) !== null
    );
  return opencodeOwns(opencodeDataDirOf(agentHome()), folder, id);
}

/** The offer for this launch, planned tab by tab; null when there is none. */
async function reopenOffer(): Promise<ReopenOffer | null> {
  const saved = tabKeeper?.offer();
  if (!saved) return null;
  const tabs = await Promise.all(saved.tabs.map(reopenTabOf));
  return { savedAt: saved.savedAt, tabs };
}

/**
 * The live agent tab (Claude or Codex) on `conversation`, if any — so the
 * chat's composer never writes a conversation a tab is writing too (FE-62).
 *
 * NOTE: Codex refuses a second writer outright ("thread … already has an
 * active writer"), so a `codex resume` tab must count as well.
 */
export async function agentTerminalOn(
  project: string,
  conversation: string,
): Promise<string | null> {
  if (!host) return null;
  const tabs = await agentTerminals(project).catch((): TerminalSession[] => []);
  return (
    tabs.find(
      (entry) =>
        entry.kind !== "shell" && !entry.exit && entry.resume === conversation,
    )?.id ?? null
  );
}

/** Stop one tab from main, as the renderer's Stop does (FE-62 take-over). */
export async function killTerminal(id: string): Promise<void> {
  if (host) await request({ t: "kill", id });
}

/** Whether process `pid` is still running. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Wait, a little, for a stopped tab's CLI to be gone: it may still be
 * writing the conversation its replacement is about to resume.
 */
async function exited(pid: number, timeoutMs = 3_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (alive(pid) && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 100));
}

/**
 * Move live agent tab `id` to harness instance `instance` (FE-197/D3): stop
 * it and start a new tab resuming its conversation on the instance. The
 * instances share the transcripts by link, so `claude --resume <id>` and
 * `codex resume <id>` find it.
 *
 * NOTE: The tab is planned exactly as reopening it after a restart would
 * be (`reopenTabOf`, FE-183): a conversation the CLI still has is resumed,
 * a tab nobody typed into starts afresh. Any other tab (its transcript gone,
 * a conductor manages it) keeps running where it is, and the answer says
 * why. The new tab takes the old one's place in the project's order.
 *
 * @throws When the tab is gone, is a shell, or is another harness's.
 */
async function switchTab(
  id: string,
  instance: HarnessInstance,
): Promise<InstanceSwitch> {
  if (!host) throw new Error("That tab is not running.");
  const all = await request<TerminalSession[]>({ t: "list" });
  const listed = all.find((entry) => entry.id === id);
  if (!listed || listed.exit || listed.kind === "shell")
    throw new Error("That tab is not running an agent.");
  if (listed.kind !== instance.harness)
    throw new Error("That instance is another harness's.");
  const { project } = listed;
  const agent: TerminalAgent = listed.kind;
  const tabs = await agentTerminals(project);
  const tab = tabs.find((entry) => entry.id === id) ?? listed;
  const answer = { instance, restarted: null, kept: null };
  // A tab from before FE-197 has none: it runs on its harness's default.
  if (resolveInstance(agent, tab.instance ?? null)?.id === instance.id) {
    if (tab.resume) assignConversation(agent, tab.resume, instance.id);
    return answer;
  }
  const plan = await reopenTabOf({
    project,
    agent,
    resume: tab.resume,
    folder: tab.cwd,
    instance: instance.id,
  }).catch(
    (): ReopenTab => ({
      project,
      projectName: project,
      agent,
      resume: tab.resume,
      title: null,
      folder: tab.cwd,
      instance: instance.id,
      plan: "skip",
      reason: "Lanework could not check its conversation.",
    }),
  );
  if (plan.plan !== "resume" && plan.plan !== "new")
    return {
      ...answer,
      kept: {
        project,
        id: tab.id,
        title: plan.title,
        reason: plan.reason ?? "It cannot be resumed.",
      },
    };
  const resume = plan.plan === "resume" ? tab.resume : null;
  // Stored first: the conversation runs on it, in a chat too.
  if (resume) assignConversation(agent, resume, instance.id);
  await request({ t: "kill", id: tab.id });
  await exited(tab.pid);
  let session: TerminalSession;
  try {
    session = await request<TerminalSession>({
      t: "spawn",
      project,
      cwd: plan.folder,
      cols: 80,
      rows: 24,
      kind: agent,
      resume: resume ?? undefined,
      instance: instance.id,
      env: instanceEnv(instance.id),
    });
  } catch (error) {
    console.error("[terminal] could not restart an agent tab:", error);
    throw new Error(
      "Lanework stopped the tab but could not start it on the new instance.",
    );
  }
  if (session.resume) {
    assignConversation(agent, session.resume, instance.id);
    if (plan.folder)
      void registerAgentSession(
        project,
        agent,
        session.resume,
        plan.folder,
      ).catch(() => undefined);
  }
  const order = tabs.map((entry) =>
    entry.id === tab.id ? session.id : entry.id,
  );
  await request({ t: "reorder", project, ids: order }).catch(() => undefined);
  tabKeeper?.changed();
  return {
    ...answer,
    restarted: {
      project,
      from: tab.id,
      to: session.id,
      resume,
      title: plan.plan === "resume" ? plan.title : null,
    },
  };
}

/** One move at a time: a second waits for the first to finish. */
let switching: Promise<unknown> = Promise.resolve();

/** The instance a live agent tab runs on; null for a shell or one gone. */
async function tabInstance(id: string): Promise<HarnessInstance | null> {
  if (!host) return null;
  const all = await request<TerminalSession[]>({ t: "list" }).catch(
    (): TerminalSession[] => [],
  );
  const tab = all.find((entry) => entry.id === id);
  if (!tab || tab.kind === "shell") return null;
  return resolveInstance(tab.kind, tab.instance ?? null);
}

/**
 * The instance a tab spawned from the page runs on (FE-197/D2a): the one
 * the page named when it is the tab's harness's; else, resuming, its
 * conversation's; else the harness's last picked. Null for a shell or a
 * harness without instances.
 *
 * @throws When the page named something that is not an instance id.
 */
function spawnInstance(
  kind: TerminalKind,
  resume: string | undefined,
  requested: unknown,
): string | null {
  if (kind === "shell" || !hasInstances(kind)) return null;
  if (requested !== undefined && requested !== null) {
    const found = findInstance(requested);
    if (!found || found.harness !== kind)
      throw new Error("Unknown harness instance");
    return found.id;
  }
  return resume
    ? conversationInstance(kind, resume)
    : newConversationInstance(kind);
}

/** Register the terminal's IPC handlers and the prompt before quitting. */
export function registerTerminal(devUrl?: string): void {
  // FE-197/D3: a tab moved to another harness instance restarts on it.
  registerInstanceSwitcher("tab", (target, instance) => {
    if (target.kind !== "tab") throw new Error("Not a tab");
    const next = switching.then(() => switchTab(target.id, instance));
    switching = next.catch(() => undefined);
    return next;
  });
  registerTabInstanceReader(tabInstance);
  // FE-197: an account removed with tabs on it moves them to the default.
  onInstanceRemoval(async (instance, fallback) => {
    if (!host) return;
    const all = await request<TerminalSession[]>({ t: "list" });
    const on = all.filter(
      (tab) =>
        !tab.exit &&
        tab.kind === instance.harness &&
        resolveInstance(tab.kind, tab.instance ?? null)?.id === instance.id,
    );
    for (const tab of on) {
      const next = switching.then(() => switchTab(tab.id, fallback));
      switching = next.catch(() => undefined);
      await next;
    }
  });
  // FE-183: the agent tabs open when the app last quit are the offer; from
  // now on the file follows the tabs open in this run.
  tabKeeper = createTabKeeper({
    file: agentTabsPath(),
    list: () =>
      host
        ? request<TerminalSession[]>({ t: "list" }, 2_000)
        : Promise.resolve(null),
  });
  onRunningChanged(() => tabKeeper?.changed());
  handle(
    terminalChannels.reopenOffer,
    devUrl,
    async (args): Promise<ReopenOffer | null> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      return reopenOffer();
    },
  );
  handle(terminalChannels.reopenDone, devUrl, async (args): Promise<void> => {
    if (args.length !== 0) throw new Error("No arguments are taken");
    await tabKeeper?.answer();
  });
  // A conductor deleted hands its sessions back to the user (`managerOf`):
  // the rail lists them again, now `managed: false`.
  onTeamLeadsChanged((project) => {
    for (const each of project === null ? [...watching.keys()] : [project])
      touchRail(each);
  });
  // Claude's and Codex's limits: their IPC, and the poll that starts now so
  // Claude's are known before the footer first asks.
  registerUsage(devUrl, {
    projects: () => watching.keys(),
    keysOf: railKeys,
  });
  // NOTE: Not `handle()`: the port goes back to THIS sender, so the handler
  // needs the event. The sender check is the same one `handle()` applies.
  ipcMain.handle(terminalChannels.connect, (event) => {
    if (!assertTrustedSender(event, devUrl)) return false;
    const { port1, port2 } = new MessageChannelMain();
    ensureHost().postMessage({ t: "connect" }, [port1]);
    event.sender.postMessage(terminalChannels.port, null, [port2]);
    return true;
  });
  handle(
    terminalChannels.list,
    devUrl,
    async (args): Promise<TerminalSession[]> => {
      if (args.length !== 1) throw new Error("A project is required");
      const project = key(args[0], "project");
      // Nothing was ever started: no reason to start a process to say so.
      if (!host) return [];
      return (await agentTerminals(project)).map(shownTab);
    },
  );
  handle(
    terminalChannels.spawn,
    devUrl,
    async (args): Promise<TerminalSession> => {
      if (args.length < 3 || args.length > 7)
        throw new Error("A project and a size are required");
      const project = key(args[0], "project");
      const cols = clampGeometry(args[1], 80);
      const rows = clampGeometry(args[2], 24);
      // NOTE: One of three names, checked here: what an agent tab types is
      // decided by the host from the name, never sent (FE-19/D8).
      const asked = args[3] ?? "shell";
      if (!isTerminalKind(asked)) throw new Error("Unknown kind of terminal");
      let kind: TerminalKind = asked;
      // NOTE: A resume id is one Lanework's session store lists for this
      // project, for that agent, not merely one shaped right (FE-23,
      // FE-112). The host checks the shape again. `null` is "none", sent
      // only to put a card behind it.
      let resume = (args[4] ?? undefined) as string | undefined;
      let picked = args[6];
      if (resume !== undefined) {
        if (kind === "shell" || !isAgentSessionIdOf(kind, resume))
          throw new Error("Unknown conversation");
        // As `markable`: a thread is listed while any session of it is.
        const rows = sessionsOfRow(kind, resume).flatMap((part) => {
          const row = sessionStore().getSession(
            sessionKey(part.agent, part.conversation),
          );
          return row?.project === project && row.archivedAt === null
            ? [row]
            : [];
        });
        if (rows.length === 0)
          throw new Error("That conversation is not in this project.");
        // A terminal is the user typing into it: a session a conductor
        // started is the conductor's until it lets the user in.
        for (const row of rows)
          if (await managerOf(row.launchedBy))
            throw new Error(
              "A conductor manages this session. Ask it to give you access first.",
            );
        // BE-80: the page names a thread by its first session; the one to
        // go on with is its newest, on whichever agent that runs.
        await railThreads()?.settle?.(resume);
        const newest = sessionsOfRow(kind, resume).at(-1);
        if (newest && newest.conversation !== resume) {
          if (!isTerminalAgent(newest.agent))
            throw new Error("This chat cannot be opened in a terminal.");
          if (newest.agent !== kind) picked = undefined;
          kind = newest.agent;
          resume = newest.conversation;
          const on = (host ? await agentTerminals(project) : []).find(
            (entry) =>
              entry.kind === kind && entry.resume === resume && !entry.exit,
          );
          if (on) return shownTab(on);
        }
      }
      // The sixth is the card, or `null` before an instance.
      const card =
        args.length >= 6 && args[5] !== null
          ? await cardFor(project, args[5])
          : null;
      // FE-197: the seventh names the harness instance it runs on.
      const instance = spawnInstance(kind, resume, picked);
      if (card && (kind === "shell" || resume !== undefined))
        throw new Error("A card starts a new agent.");
      const cwd = await terminalFolder(project);
      const session = await request<TerminalSession>({
        t: "spawn",
        project,
        cwd,
        cols,
        rows,
        kind,
        resume,
        card,
        // FE-197: the instance's variables; none for a default instance
        // or a shell.
        instance,
        env: instanceEnv(instance),
      });
      // FE-112: a conversation Lanework starts is listed without a Pull.
      // Claude's and OpenCode's are named at spawn; a new Codex's once a
      // write binds its tab (`agentTerminals`).
      const agent = session.kind;
      // FE-197: the conversation runs on the tab's instance, in a chat too.
      if (agent !== "shell" && session.resume)
        assignConversation(agent, session.resume, instance);
      if (agent !== "shell" && session.resume && cwd)
        void registerAgentSession(project, agent, session.resume, cwd).catch(
          () => undefined,
        );
      return shownTab(session);
    },
  );
  // Files' Open in Terminal: a shell, in a folder main resolves and checks
  // inside the repository, never a path taken as is.
  handle(
    terminalChannels.spawnAt,
    devUrl,
    async (args): Promise<TerminalSession> => {
      if (args.length !== 5)
        throw new Error("A project, a size and a folder are required");
      const project = key(args[0], "project");
      const cols = clampGeometry(args[1], 80);
      const rows = clampGeometry(args[2], 24);
      if (typeof args[3] !== "string" || args[3].length > 4_096)
        throw new Error("Choose a folder in this repository.");
      const folder = args[4];
      if (typeof folder !== "number" || !Number.isInteger(folder) || folder < 0)
        throw new Error("Choose one of this project's folders.");
      const cwd = await worktreeDirectory(project, folder, args[3]);
      return request<TerminalSession>({
        t: "spawn",
        project,
        cwd,
        cols,
        rows,
        kind: "shell",
        resume: undefined,
        card: null,
        instance: null,
        env: instanceEnv(null),
      });
    },
  );
  // Asked from the panel's + menu, which only exists beside a running
  // terminal — so starting the host here starts nothing it did not have.
  handle(
    terminalChannels.agents,
    devUrl,
    async (args): Promise<TerminalAgent[]> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      return request<TerminalAgent[]>({ t: "agents" });
    },
  );
  // Read in MAIN, not the pty host: a query of Lanework's session store
  // (FE-112), and the rail asks for this on every project, most of which
  // never open a terminal.
  handle(
    terminalChannels.agentSessions,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 1) throw new Error("A project is required");
      return agentSessionsOf(key(args[0], "project"));
    },
  );
  handle(
    terminalChannels.agentSessionRename,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 4)
        throw new Error("A project, a conversation and a name are required");
      const { project, key: mark } = markable(args);
      // Empty is "back to the CLI's own title".
      nameSession(sessionStore(), mark, args[3]);
      return agentSessionsOf(project);
    },
  );
  handle(
    terminalChannels.agentSessionPin,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 4 || typeof args[3] !== "boolean")
        throw new Error("A project, a conversation and a pin are required");
      const { project, key: mark } = markable(args);
      pinSession(sessionStore(), mark, args[3]);
      return agentSessionsOf(project);
    },
  );
  handle(
    terminalChannels.agentSessionUnread,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 4 || typeof args[3] !== "boolean")
        throw new Error(
          "A project, a conversation and an unread flag are required",
        );
      const { project, key: mark } = markable(args);
      unreadSession(sessionStore(), mark, args[3]);
      return agentSessionsOf(project);
    },
  );
  handle(
    terminalChannels.agentSessionConductor,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 3)
        throw new Error("A project and a conversation are required");
      const { project, key: mark } = markable(args);
      // Told, for the plan it may have left waiting (FE-194).
      if (releaseConductor(sessionStore(), mark)) touchRail(project);
      return agentSessionsOf(project);
    },
  );
  // NOTE: Deletes the CLI's own files for good (FE-57), and the store's row
  // with them. The id must be one this project lists (`markable`), and a
  // conversation a tab of ours is running is refused: the CLI would only
  // write it again.
  handle(
    terminalChannels.agentSessionDelete,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 3)
        throw new Error("A project and a conversation are required");
      const { project, agent, id } = markable(args);
      // NOTE: agy keeps its history in its own profile's database, which
      // Lanework does not write (BE-25): Remove takes it off the rail.
      if (!isTerminalAgent(agent))
        throw new Error(
          "An Antigravity chat cannot be deleted here. Remove it from Lanework instead.",
        );
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      await onWholeChat(project, agent, id, "deleting", async (sessions) => {
        await deleteThread(
          threadFiles(
            sessions,
            isTerminalAgent,
            "A part of this chat ran on Antigravity, which cannot be deleted here.",
          ),
          (part) => hasFile(folder, part, "live"),
          (part) =>
            deleteAgentTranscript(
              agentHome(),
              folder,
              part.agent,
              part.id,
              runOpencode,
              sessionStore(),
            ),
        );
        await forgetChat(id, sessions);
      });
      return agentSessionsOf(project);
    },
  );
  // NOTE: Takes a conversation off Lanework only (FE-112): its row, name and
  // pin go, and the CLI's files are not touched, so a later Pull finds it
  // again. `markable` first, and refused while a tab of ours runs it, as
  // Delete is: its writes would be read into nothing.
  handle(
    terminalChannels.agentSessionForget,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 3)
        throw new Error("A project and a conversation are required");
      const { project, agent, id } = markable(args);
      // NOTE: What joins them stays: a later Pull finds one chat again.
      await onWholeChat(project, agent, id, "removing", async (sessions) => {
        for (const part of sessions) {
          sessionStore().removeSession(
            sessionKey(part.agent, part.conversation),
          );
          forgetAgent(part.conversation);
        }
      });
      return agentSessionsOf(project);
    },
  );
  // NOTE: Reads the CLIs' own files into Lanework's session store (FE-112),
  // in a worker thread, one Pull at a time. Only agents by name and a
  // project come off the wire: the folder is the one main wrote down for it,
  // so a page names no file to read.
  handle(
    terminalChannels.agentSessionsPull,
    devUrl,
    async (args): Promise<AgentPullResult> => {
      if (args.length !== 2)
        throw new Error("A project and the agents to pull from are required");
      const project = key(args[0], "project");
      const agents = pullAgents(args[1]);
      return pullInto(
        async () => {
          if (movedProjectTarget(project))
            throw new Error(
              "This board moved to the cloud. Pull from the cloud project.",
            );
          const folder = await terminalFolder(project);
          if (!folder)
            throw new Error("This project has no folder here to pull from.");
          return [{ project, folder }];
        },
        agents,
        true,
      );
    },
  );
  // Every project with a folder here, one after the other.
  handle(
    terminalChannels.agentSessionsPullAll,
    devUrl,
    async (args): Promise<AgentPullResult> => {
      if (args.length !== 1)
        throw new Error("The agents to pull from are required");
      const agents = pullAgents(args[0]);
      return pullInto(
        async () => {
          const targets: { project: string; folder: string }[] = [];
          for (const entry of await menuBarProjects()) {
            // The key the rail lists it by (`useProjectKey`).
            const project = entry.id ?? entry.slug;
            // Its conversations are its cloud board's (FE-142).
            if (movedProjectTarget(project)) continue;
            const folder = await terminalFolder(project).catch(() => null);
            if (folder) targets.push({ project, folder });
          }
          if (targets.length === 0)
            throw new Error("No project has a folder here to pull from.");
          return targets;
        },
        agents,
        false,
      );
    },
  );
  // What it read so far stays; the Pull's own answer says it was cancelled.
  handle(
    terminalChannels.agentSessionsPullCancel,
    devUrl,
    async (args): Promise<void> => {
      if (args.length !== 0) throw new Error("No arguments are taken");
      pullRun?.abort();
    },
  );
  // NOTE: Into the CLI's own archive. `markable` first, and refused while a
  // tab of ours runs it (FE-72/D5), as Delete is. The store marks it
  // archived, which drops the pin (FE-72/D3); the name stays, for the
  // archived list and for when it comes back.
  handle(
    terminalChannels.agentSessionArchive,
    devUrl,
    async (args): Promise<AgentSession[]> => {
      if (args.length !== 3)
        throw new Error("A project and a conversation are required");
      const { project, agent, id } = markable(args);
      // agy has no archive of its own to move it into (BE-25).
      if (!isTerminalAgent(agent))
        throw new Error("An Antigravity chat cannot be archived here.");
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      await onWholeChat(project, agent, id, "archiving", (sessions) =>
        archiveChat(folder, sessions),
      );
      return agentSessionsOf(project);
    },
  );
  handle(
    terminalChannels.agentArchivedSessions,
    devUrl,
    async (args): Promise<ArchivedAgentSession[]> => {
      if (args.length !== 1) throw new Error("A project is required");
      return archivedOf(key(args[0], "project"));
    },
  );
  handle(
    terminalChannels.agentSessionUnarchive,
    devUrl,
    async (args): Promise<ArchivedAgentSession[]> => {
      const { project, folder, agent, id } = await archivedOne(args);
      await restoreChat(project, folder, sessionsOfRow(agent, id));
      return archivedOf(project);
    },
  );
  handle(
    terminalChannels.agentArchivedDelete,
    devUrl,
    async (args): Promise<ArchivedAgentSession[]> => {
      const { project, folder, agent, id } = await archivedOne(args);
      const sessions = sessionsOfRow(agent, id);
      const live = await Promise.all(
        sessions.map(({ agent: on, conversation }) =>
          isTerminalAgent(on)
            ? hasFile(folder, { agent: on, id: conversation }, "live")
            : sessionStore().getSession(sessionKey(on, conversation)) !== null,
        ),
      );
      await deleteThread(
        archivedFiles(sessions, archivable),
        (part) => hasFile(folder, part, "archive"),
        (part) =>
          deleteArchivedTranscript(
            agentHome(),
            folder,
            part.agent,
            part.id,
            sessionStore(),
          ),
      );
      // One still on the rail keeps the rest: a part the CLI brought back,
      // or one on a CLI with no archive.
      if (sessions.length > 1 && !live.includes(true))
        await forgetChat(id, sessions);
      return archivedOf(project);
    },
  );
  // NOTE: By ids alone (FE-35/D10): `subagentRequest` refuses any of another
  // shape, and the path is built from them inside the CLI's folder for this
  // project's own folder. A page cannot name a file to read.
  handle(
    terminalChannels.agentSubagent,
    devUrl,
    async (args): Promise<SubagentTranscript> => {
      const { project, ...which } = subagentRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return readSubagentTranscript(agentHome(), folder, which);
    },
  );
  // NOTE: By ids alone, as a sub-agent is (FE-42): the transcript's path is
  // built inside Claude's folder, and an output's path is the one that
  // transcript recorded, read only inside the CLI's task folder.
  handle(
    terminalChannels.agentBackgroundTasks,
    devUrl,
    async (args): Promise<BackgroundTask[]> => {
      const { project, conversation } = backgroundRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return readBackgroundTasksWithPids(agentHome(), folder, conversation);
    },
  );
  handle(
    terminalChannels.agentTaskOutput,
    devUrl,
    async (args): Promise<BackgroundTaskOutput> => {
      const { project, conversation, task } = taskOutputRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return readTaskOutput(agentHome(), folder, conversation, task);
    },
  );
  handle(
    terminalChannels.agentStopTask,
    devUrl,
    async (args): Promise<{ stopped: number }> => {
      const { project, conversation, task } = taskOutputRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return stopBackgroundTask(agentHome(), folder, conversation, task);
    },
  );
  // NOTE: By project alone (FE-68): the folders and the terminals whose
  // processes count are main's to resolve; Stop names a pid, and main checks
  // it still listens in this project before anything is signalled.
  handle(
    terminalChannels.ports,
    devUrl,
    async (args): Promise<ListeningPort[]> => {
      if (args.length !== 1) throw new Error("A project is required");
      const project = key(args[0], "project");
      return listPorts(
        await projectFolders(project),
        await liveTerminalPids(project),
      );
    },
  );
  handle(
    terminalChannels.stopPort,
    devUrl,
    async (args): Promise<{ stopped: number }> => {
      if (args.length !== 3)
        throw new Error("A project and a pid are required");
      const project = key(args[0], "project");
      return stopPort(
        await projectFolders(project),
        await liveTerminalPids(project),
        args[1] as number,
        args[2] as string,
      );
    },
  );
  // NOTE: By ids alone, as a sub-agent is read (FE-38): `factsRequest` refuses
  // any other shape, and the path is built inside the CLI's folder for this
  // project's own folder. Never part of the listing: the rail would pay
  // for every row's numbers to show none of them.
  handle(
    terminalChannels.agentFacts,
    devUrl,
    async (args): Promise<AgentFacts> => {
      const { project, agent, id } = factsRequest(args);
      const folder = await terminalFolder(project);
      if (!folder) throw new Error("This project has no folder here.");
      return readAgentFacts(agentHome(), folder, agent, id);
    },
  );
  // Asked by Settings when it shows the project, and only then (FE-38/D6):
  // it reads the end of every transcript the folder had this month.
  handle(
    terminalChannels.agentUsage,
    devUrl,
    async (args): Promise<AgentUsage | null> => {
      if (args.length !== 1) throw new Error("A project is required");
      const folder = await terminalFolder(key(args[0], "project"));
      if (!folder) return null;
      return readAgentUsage(agentHome(), folder);
    },
  );
  /**
   * The folder a conversation's transcript is filed under: an orchestration
   * worker's own worktree (its transcript names that `cwd`, not the
   * project's, so read under the project it matched nothing and the
   * Sessions panel of a worker's chat stayed empty), else the project's.
   */
  const transcriptFolder = async (
    project: string,
    conversation: string,
  ): Promise<string | null> =>
    workerFolderOf(project, conversation) ?? (await terminalFolder(project));
  // NOTE: By ids alone, as a sub-agent is (FE-39): `agentFilesRequest` refuses
  // any other shape, and every transcript's path is built inside the CLI's
  // folder for this project's own folder.
  handle(
    terminalChannels.agentFiles,
    devUrl,
    async (args): Promise<AgentFiles> => {
      const { project, ...which } = agentFilesRequest(args);
      const folder = await transcriptFolder(project, which.id);
      if (!folder) throw new Error("This project has no folder here.");
      return readAgentFiles(agentHome(), folder, which);
    },
  );
  // By ids alone, like agentFiles; a missing folder is an empty answer.
  handle(
    terminalChannels.agentWorkspace,
    devUrl,
    async (args): Promise<AgentWorkspace> => {
      const { project, ...which } = agentFilesRequest(args);
      const folder = await transcriptFolder(project, which.id);
      if (!folder)
        return { cwd: null, branch: null, worktree: null, commits: [] };
      return readAgentWorkspace(agentHome(), folder, which);
    },
  );
  // Only the conversations Lanework lists for this project (FE-39/D2,
  // FE-112).
  handle(
    terminalChannels.agentFilesForWorktree,
    devUrl,
    async (args): Promise<AgentFileMarks> => {
      if (args.length !== 1) throw new Error("A project is required");
      const project = key(args[0], "project");
      const folder = await terminalFolder(project);
      if (!folder) return { files: {}, partial: false };
      return agentFileMarks(
        agentHome(),
        folder,
        await agentSessionsOf(project),
      );
    },
  );
  handle(terminalChannels.reorder, devUrl, async (args): Promise<void> => {
    if (args.length !== 2)
      throw new Error("A project and an order are required");
    const project = key(args[0], "project");
    const ids = args[1];
    if (
      !Array.isArray(ids) ||
      ids.length > TERMINAL_LIMITS.perProject ||
      !ids.every((id) => typeof id === "string" && id.length <= 200)
    )
      throw new Error("A valid order is required");
    if (!host) return;
    await request({ t: "reorder", project, ids });
  });
  handle(terminalChannels.kill, devUrl, async (args): Promise<void> => {
    if (args.length !== 1) throw new Error("A terminal is required");
    const id = key(args[0], "terminal");
    if (!host) return;
    await request({ t: "kill", id });
  });

  let quitting = false;
  app.on("before-quit", (event) => {
    if (quitting || updateConfirmed || !host) return;
    event.preventDefault();
    void confirmQuit().then((go) => {
      if (!go) return;
      quitting = true;
      app.quit();
    });
  });
  onQuit("terminal", () => {
    // Whatever way the quit came, the tabs it kills stay on the list.
    tabKeeper?.freeze();
    pullRun?.abort();
    for (const entry of watching.values()) entry.stop();
    watching.clear();
    closeSessionStore();
    host?.kill();
  });
  // NOTE: The dev launcher restarts the app with SIGTERM on every
  // main-process save, and WAITS for it to exit. Behind the "a terminal is
  // still running" prompt that exit never comes: the old build keeps
  // running, unseen, and a change looks like it did nothing. A signal is not
  // a person quitting, so an unpackaged run stops without asking.
  if (!app.isPackaged)
    process.once("SIGTERM", () => {
      quitting = true;
      tabKeeper?.freeze();
      host?.kill();
      app.exit(0);
    });
}

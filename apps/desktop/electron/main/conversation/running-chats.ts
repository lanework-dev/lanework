// The agents running in every project (FE-277): what the bottom bar counts,
// what each holds in memory, and how the idle ones are ended.
//
// Read when asked, never on a timer: the page asks on the engines' events,
// and for memory only while its popover is open.
//
// Nothing here imports Electron.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  ConversationAgent,
  RunningChat,
  RunningChatMemory,
} from "../../../shared/conversation";
import type { AgentCard } from "../../../shared/terminal";
import type { Engines, LiveEngine } from "./engine";

/** `execFile`, awaited. */
const runFile = promisify(execFile);

/** One process: its parent, and the memory it holds, in KB. */
export interface MemoryRow {
  pid: number;
  ppid: number;
  rss: number;
}

/** `ps -o pid=,ppid=,rss=` as rows; a line of another shape is dropped. */
export function memoryRows(stdout: string): MemoryRow[] {
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    return match
      ? [
          {
            pid: Number(match[1]),
            ppid: Number(match[2]),
            rss: Number(match[3]),
          },
        ]
      : [];
  });
}

/**
 * The bytes each of `roots` holds with everything it started: a CLI and its
 * MCP helpers. A root that is gone has no entry.
 */
export function treeBytes(
  rows: readonly MemoryRow[],
  roots: Iterable<number>,
): Map<number, number> {
  const children = new Map<number, number[]>();
  const size = new Map<number, number>();
  for (const { pid, ppid, rss } of rows) {
    size.set(pid, rss);
    const siblings = children.get(ppid);
    if (siblings) siblings.push(pid);
    else children.set(ppid, [pid]);
  }
  const out = new Map<number, number>();
  for (const root of roots) {
    if (!size.has(root)) continue;
    let kb = 0;
    const seen = new Set<number>();
    const next = [root];
    for (let pid = next.pop(); pid !== undefined; pid = next.pop()) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      kb += size.get(pid) ?? 0;
      next.push(...(children.get(pid) ?? []));
    }
    out.set(root, kb * 1024);
  }
  return out;
}

/** Every process on this machine, in one `ps`. */
async function processMemory(): Promise<MemoryRow[]> {
  const { stdout } = await runFile("ps", ["-axo", "pid=,ppid=,rss="], {
    env: { ...process.env, LC_ALL: "C" },
    maxBuffer: 16 * 1024 * 1024,
  });
  return memoryRows(stdout);
}

export interface RunningChatsDeps {
  engines: Pick<Engines, "live" | "pidOf" | "closeIdle">;
  /** The threads waiting for the user's answer, by their head. */
  waiting: () => { project: string; conversation: string }[];
  /** The thread a native session belongs to, as the page names it. */
  headOf: (conversation: string) => string;
  /** An orchestration worker: its run ends it, never the user from here. */
  isWorker: (project: string, conversation: string) => boolean;
  titleOf: (
    project: string,
    conversation: string,
    conductor: boolean,
  ) => Promise<string | null>;
  /** Whether the store last saw a background task running: what a row says. */
  backgroundSeen: (agent: ConversationAgent, conversation: string) => boolean;
  /** The card its agent last named, as the store last saw it. */
  cardOf: (agent: ConversationAgent, conversation: string) => AgentCard | null;
  /** How many of a Claude conversation's background tasks run now. */
  backgroundRunning: (folder: string, conversation: string) => Promise<number>;
  /** The process table; a test's own. */
  processes?: () => Promise<MemoryRow[]>;
  platform?: NodeJS.Platform;
}

export function createRunningChats(deps: RunningChatsDeps) {
  const { engines } = deps;
  /** The `ps` in flight: a second window joins it. */
  let reading: Promise<MemoryRow[]> | null = null;

  /**
   * Whether `entry` has a background task now, asked before it is ended.
   *
   * NOTE: A transcript that cannot be read counts as having one, so nothing
   * is cut off blind; one never written has none.
   */
  async function hasBackground(entry: LiveEngine): Promise<boolean> {
    if (entry.agent !== "claude") return false;
    try {
      return (
        (await deps.backgroundRunning(entry.folder, entry.conversation)) > 0
      );
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  return {
    /** Every live agent, one row per thread. */
    async list(): Promise<RunningChat[]> {
      const key = (project: string, id: string) => `${project}\0${id}`;
      const waiting = new Set(
        deps
          .waiting()
          .map(({ project, conversation }) => key(project, conversation)),
      );
      const rows = new Map<string, LiveEngine>();
      for (const entry of engines.live()) {
        const at = key(entry.project, deps.headOf(entry.conversation));
        // A session handed on a moment ago may still be ending.
        if (entry.busy || !rows.has(at)) rows.set(at, entry);
      }
      return Promise.all(
        [...rows].map(async ([at, entry]): Promise<RunningChat> => {
          const { project, conversation, agent } = entry;
          return {
            project,
            conversation: deps.headOf(conversation),
            agent,
            title: await deps
              .titleOf(project, conversation, entry.conductor)
              .catch(() => null),
            state: waiting.has(at)
              ? "needs-you"
              : entry.busy
                ? "working"
                : "idle",
            since: entry.since,
            kept: entry.kept,
            background:
              seen(() => deps.backgroundSeen(agent, conversation)) ?? false,
            card: seen(() => deps.cardOf(agent, conversation)),
            stoppable: entry.idle && !deps.isWorker(project, conversation),
          };
        }),
      );
    },

    /** What each agent holds in memory; null where there is no `ps`. */
    async memory(): Promise<RunningChatMemory[] | null> {
      if ((deps.platform ?? process.platform) === "win32") return null;
      const agents = engines.live().flatMap(({ project, conversation }) => {
        const pid = engines.pidOf(project, conversation);
        return pid ? [{ project, conversation, pid }] : [];
      });
      if (!agents.length) return [];
      reading ??= (deps.processes ?? processMemory)().finally(() => {
        reading = null;
      });
      const bytes = treeBytes(
        await reading,
        agents.map((agent) => agent.pid),
      );
      return agents.flatMap(({ project, conversation, pid }) => {
        const held = bytes.get(pid);
        return held === undefined
          ? []
          : [{ project, conversation: deps.headOf(conversation), bytes: held }];
      });
    },

    /** End one agent if it is idle now; false when it was left alone. */
    async stop(project: string, conversation: string): Promise<boolean> {
      if (deps.isWorker(project, conversation)) return false;
      return engines.closeIdle(project, conversation);
    },

    /** End every idle agent that may go; answers how many did. */
    async stopAll(): Promise<number> {
      const ended = await Promise.all(
        engines.live().map(async (entry) => {
          const { project, conversation } = entry;
          if (!entry.idle || entry.kept || deps.isWorker(project, conversation))
            return false;
          if (await hasBackground(entry)) return false;
          // Checked again there: a turn may have started meanwhile.
          return engines.closeIdle(project, conversation, true);
        }),
      );
      return ended.filter(Boolean).length;
    },
  };
}

/** `read`'s answer; null when the store cannot be read (it is closing). */
function seen<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

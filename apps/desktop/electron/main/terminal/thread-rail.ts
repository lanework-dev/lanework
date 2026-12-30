// One rail row per thread: sessions joined by an in-place handoff
// (`conversation.switchAgent`) are one conversation to the person. Nothing
// here imports Electron or the conversation feature: the chains come in
// through `RailThreads`, which the conversation view sets.
import type { HarnessAgent } from "../../../shared/harness";
import type { AgentSession, TerminalAgent } from "../../../shared/terminal";

/** One session of a thread, head first. */
export interface RailThreadSession {
  conversation: string;
  agent: HarnessAgent;
}

/** What the rail needs to know of threads. */
export interface RailThreads {
  /**
   * The sessions of `id`'s thread, head first; empty when `id` is in none.
   * Answers from memory, without waiting.
   */
  chainOf: (id: string) => readonly RailThreadSession[];
  /** Wait until nothing moves `id`'s thread to another session (BE-80). */
  settle?: (id: string) => Promise<void>;
  /**
   * Keep `id`'s chat still while its files are moved: its idle processes
   * end, and no message starts one until the answer is called. A CLI still
   * running writes its transcript again where it was.
   *
   * @param by Messages paused in its queue go with it for the user, and
   *   refuse an agent.
   * @throws When a turn of it runs, or it is moving to another session.
   */
  hold?: (id: string, by: "user" | "agent") => Promise<() => void>;
  /** Drop what joins `id`'s thread: its sessions are deleted for good. */
  forget?: (id: string) => Promise<void>;
}

/**
 * The threads the conversation view joined (`conversation.switchAgent`, a
 * roll-over), once it registered: injected, so no reader of them imports it.
 */
let threads: RailThreads | null = null;

/** Tell the rail, and whoever acts on one of its rows, of the threads. */
export function setRailThreads(joined: RailThreads | null): void {
  threads = joined;
}

/** What {@link setRailThreads} was told last. */
export function railThreads(): RailThreads | null {
  return threads;
}

/**
 * The sessions a rail row stands for, head first: `id`'s whole thread, or
 * itself alone. A row carries its head's id, and its newest session runs.
 *
 * NOTE: A damaged links file may join `id` to a head whose chain goes on
 * elsewhere. What is done to `id` is then done to it alone: never to a
 * thread it is not in.
 */
export function sessionsOfRow(
  agent: HarnessAgent,
  id: string,
): readonly RailThreadSession[] {
  const chain = threads?.chainOf(id) ?? [];
  return chain.length > 1 && chain.some((part) => part.conversation === id)
    ? chain
    : [{ conversation: id, agent }];
}

/**
 * The chat session `id` is a later part of, as the rail lists it (BE-80):
 * by its first session. Null for a session that is a row itself.
 */
export function chatOfSession(
  id: string,
): { sessionId: string; harness: TerminalAgent } | null {
  const chain = threads?.chainOf(id) ?? [];
  if (!chain.some((part) => part.conversation === id)) return null;
  const head = chain[0];
  // Antigravity's sessions join no thread.
  return head && head.conversation !== id && head.agent !== "antigravity"
    ? { sessionId: head.conversation, harness: head.agent }
    : null;
}

/** `{ agents }`: each agent of `chain` once, oldest first; none for one. */
function agentsOf(chain: readonly RailThreadSession[]): {
  agents?: HarnessAgent[];
} {
  const agents = [...new Set(chain.map((session) => session.agent))];
  return agents.length > 1 ? { agents } : {};
}

/**
 * `listed` with each thread folded into its head's row.
 *
 * - A later session of a thread (a successor) is never a row of its own.
 * - The head's row takes the NEWEST session's activity: `updatedAt`,
 *   `working`, `card`, `subagents` and `background`; its own id, agent,
 *   title, pin and conductor stay. The rail then shows the thread as
 *   working while its newest session runs a turn, and dates it by that one.
 * - It stands where the first of its sessions does in `listed` (newest
 *   first): where its most recently written session does.
 *
 * NOTE: A successor is listed by the store as any session is (it is a CLI
 * conversation of the project's folder), so it is hidden here, not there:
 * a Pull or a watcher write can never bring it back as a row.
 *
 * @param listed The store's rows, newest first.
 * @param rowOf A row the store has though `listed` left it out (a head
 *   older than the rail's limit), or null.
 */
export function foldThreads(
  listed: readonly AgentSession[],
  threads: RailThreads | null,
  rowOf: (agent: HarnessAgent, id: string) => AgentSession | null,
): AgentSession[] {
  if (!threads) return [...listed];
  const byId = new Map(listed.map((row) => [row.id, row]));
  const done = new Set<string>();
  const out: AgentSession[] = [];
  for (const row of listed) {
    const chain = threads.chainOf(row.id);
    const head = chain[0];
    const newest = chain.at(-1);
    if (!head || !newest || chain.length < 2) {
      if (!done.has(row.id)) out.push(row);
      done.add(row.id);
      continue;
    }
    if (done.has(head.conversation)) continue;
    done.add(head.conversation);
    const base = byId.get(head.conversation) ??
      rowOf(head.agent, head.conversation) ?? {
        // NOTE: The head's own row is gone (deleted, or never read in):
        // the thread still lists under its id, titled by this session.
        ...row,
        id: head.conversation,
        agent: head.agent,
      };
    const last =
      byId.get(newest.conversation) ??
      rowOf(newest.agent, newest.conversation) ??
      row;
    out.push({
      ...base,
      updatedAt: last.updatedAt,
      working: last.working,
      card: last.card,
      subagents: last.subagents,
      background: last.background,
      // The rail draws every agent the thread ran on, not only the head's.
      ...agentsOf(chain),
    });
  }
  return out;
}

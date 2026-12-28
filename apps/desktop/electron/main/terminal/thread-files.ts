// Archive, restore and delete of a chat that is several sessions (BE-80): a
// thread is one row on the rail, so what the user does to the row is done to
// every session of it, or to none. Left to its first session alone, the
// newest one's row brought the chat straight back.
//
// A session whose transcript is gone already is passed over: its thread
// reads without it too. One whose transcript cannot be read stops it all.
// Nothing here imports Electron: the caller hands in what moves one session's
// files (`agent-archive.ts`, `agent-delete.ts`).
import type { HarnessAgent } from "../../../shared/harness";
import type { TerminalAgent } from "../../../shared/terminal";
import { type RailThreadSession, sessionsOfRow } from "./thread-rail";

/** One session of a chat, on a CLI whose files Lanework may move. */
export interface ThreadFile {
  agent: TerminalAgent;
  id: string;
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * `sessions` as files to move.
 *
 * @param canMove Which CLIs' sessions can be.
 * @throws Before anything moved, when one of them cannot.
 */
export function threadFiles(
  sessions: readonly RailThreadSession[],
  canMove: (agent: HarnessAgent) => agent is TerminalAgent,
  why: string,
): ThreadFile[] {
  return sessions.map(({ agent, conversation }) => {
    if (!canMove(agent)) throw new Error(why);
    return { agent, id: conversation };
  });
}

/**
 * The files of `sessions` an archive can hold.
 *
 * NOTE: Never refused for the others: a chat whose first session alone was
 * archived by an earlier version, with a later one on a CLI that has no
 * archive, could then neither be brought back nor deleted.
 *
 * @throws When none of them can be in one.
 */
export function archivedFiles(
  sessions: readonly RailThreadSession[],
  canMove: (agent: HarnessAgent) => agent is TerminalAgent,
): ThreadFile[] {
  const files = sessions.flatMap(({ agent, conversation }) =>
    canMove(agent) ? [{ agent, id: conversation }] : [],
  );
  if (files.length === 0) throw new Error("This agent has no archive.");
  return files;
}

/**
 * The files to act on, newest first, so a chat's row goes last. All are
 * looked at before the first is touched.
 *
 * @throws When one cannot be read.
 */
async function present(
  files: readonly ThreadFile[],
  has: (file: ThreadFile) => Promise<boolean>,
): Promise<ThreadFile[]> {
  // A chat of one session: what acts on it says itself what is wrong.
  if (files.length < 2) return [...files];
  const there = await Promise.all(files.map(has));
  return files.filter((_, at) => there[at]).reverse();
}

/**
 * Move every session of a chat.
 *
 * @param has Whether a session's file is where it is moved from; throws when
 *   it cannot tell. Not asked for a chat of one session.
 * @param back Undoes `move`.
 * @returns The sessions moved.
 * @throws When one could not be moved, the others moved back; or when none
 *   has a file.
 */
export async function moveThread(
  files: readonly ThreadFile[],
  has: (file: ThreadFile) => Promise<boolean>,
  move: (file: ThreadFile) => Promise<void>,
  back: (file: ThreadFile) => Promise<void>,
): Promise<ThreadFile[]> {
  const moved: ThreadFile[] = [];
  for (const file of await present(files, has)) {
    try {
      await move(file);
      moved.push(file);
    } catch (error) {
      if (moved.length === 0) throw error;
      const stuck: string[] = [];
      for (const done of moved.reverse())
        await back(done).catch(() => stuck.push(done.id));
      throw new Error(
        stuck.length === 0
          ? `One part of this chat could not be moved, so none was: ${reasonOf(error)}`
          : `One part of this chat could not be moved (${reasonOf(error)}), and ${stuck.length} could not be put back: ${stuck.join(", ")}`,
      );
    }
  }
  if (moved.length === 0)
    throw new Error("That conversation has no file here.");
  return moved;
}

/**
 * Delete every session of a chat, newest first: one that fails leaves the
 * chat on the rail, to delete again.
 *
 * @param has As for {@link moveThread}.
 * @returns The sessions deleted.
 * @throws When one could not be deleted, saying how many were; or when none
 *   has a file.
 */
export async function deleteThread(
  files: readonly ThreadFile[],
  has: (file: ThreadFile) => Promise<boolean>,
  remove: (file: ThreadFile) => Promise<void>,
): Promise<ThreadFile[]> {
  const gone: ThreadFile[] = [];
  for (const file of await present(files, has)) {
    try {
      await remove(file);
      gone.push(file);
    } catch (error) {
      if (gone.length === 0) throw error;
      throw new Error(
        `This chat has ${files.length} parts. The newest ${gone.length} were deleted, the rest were not: ${reasonOf(error)}. Delete it again.`,
      );
    }
  }
  if (gone.length === 0) throw new Error("That conversation has no file here.");
  return gone;
}

/** What a session's transcript says of it. */
export interface SessionFacts {
  title: string;
  updatedAt: string;
}

/**
 * The chats `named` stand for, each once, with its sessions: an agent may
 * name any session of one, and the whole chat is what moves.
 */
export function wholeChats<T extends { agent: string; id: string }>(
  named: readonly T[],
): { chat: T; sessions: readonly RailThreadSession[] }[] {
  const out = new Map<string, { chat: T; sessions: RailThreadSession[] }>();
  for (const chat of named) {
    const sessions = sessionsOfRow(chat.agent as HarnessAgent, chat.id);
    const head = sessions[0]?.conversation ?? chat.id;
    if (!out.has(head)) out.set(head, { chat, sessions: [...sessions] });
  }
  return [...out.values()];
}

/**
 * A whole chat's title, its first session's, and when its newest was last
 * written: what the user is shown before an agent moves it.
 *
 * @param describe A session's own; null when it has no file, and the one
 *   next to it answers.
 */
export async function chatFacts(
  sessions: readonly RailThreadSession[],
  describe: (session: RailThreadSession) => Promise<SessionFacts | null>,
): Promise<SessionFacts | null> {
  const first = async (from: readonly RailThreadSession[]) => {
    for (const session of from) {
      const facts = await describe(session);
      if (facts) return facts;
    }
    return null;
  };
  const oldest = await first(sessions);
  if (!oldest || sessions.length < 2) return oldest;
  const newest = await first([...sessions].reverse());
  return { ...oldest, updatedAt: (newest ?? oldest).updatedAt };
}

import { create } from "zustand";
import { ipcMessage } from "#/lib/ipc-error";
import { desktopSurface } from "#/server/desktop";
import {
  TERMINAL_AGENTS,
  TERMINAL_LIMITS,
  type TerminalAgent,
  type TerminalSession,
} from "../../shared/terminal";
import { notify } from "./notify";
import { useSidePane } from "./side-pane";

/**
 * Per-project revision of the shell list.
 *
 * NOTE: A list read that started before an open or a close must not land
 * after it. It would bring back the tab just closed, or drop the one just
 * opened. Every local change bumps the counter; a read checks it on return.
 */
const revision = new Map<string, number>();
const bump = (project: string) =>
  revision.set(project, (revision.get(project) ?? 0) + 1);

/**
 * The CLIs whose conversations the rail lists: all of them while a check has
 * yet to finish, so none is hidden on a guess.
 */
export const listableAgents = (
  state: Pick<TerminalState, "agents" | "agentsAsked" | "agentsAnswered">,
): readonly TerminalAgent[] =>
  state.agentsAsked && !state.agentsAnswered ? TERMINAL_AGENTS : state.agents;

/**
 * Says what went wrong on the island: a shell may be started from a menu or a
 * file, where no terminal is on screen to say it in.
 */
function tell(title: string, error: unknown, fallback: string) {
  notify("error", title, {
    id: "terminal",
    description: ipcMessage(error, fallback),
  });
}

interface StartOptions {
  /** A folder of the repository Files shows for `folder`; else the project's. */
  at?: { path: string; folder: number };
  /** The launcher tab it was picked in, whose place it takes. */
  replaceKey?: string;
}

interface TerminalState {
  /**
   * Each project's shells, as the host last listed them. Each has a tab in
   * the project's side pane (`syncTerminals`), so none runs unseen.
   */
  sessions: Record<string, TerminalSession[] | undefined>;
  /** A start in flight, so a second press cannot start two. */
  spawning: boolean;
  /** The agent CLIs this machine has, as last asked. */
  agents: TerminalAgent[];
  /** The CLIs were asked for once, answered or not: the rail stops waiting. */
  agentsAsked: boolean;
  /**
   * A check finished. Until then an empty `agents` means "not known", never
   * "none installed".
   */
  agentsAnswered: boolean;
  loadAgents: () => Promise<void>;
  refresh: (project: string) => Promise<void>;
  /** Start a shell, as a tab of `slug`'s side pane that is then shown. */
  start: (
    slug: string,
    project: string,
    options?: StartOptions,
  ) => Promise<void>;
  close: (project: string, id: string) => Promise<void>;
  /** Mark a session whose shell exited, keeping its tab. */
  markExited: (project: string, id: string, code: number) => void;
}

export const useTerminal = create<TerminalState>()((set, get) => ({
  sessions: {},
  spawning: false,
  agents: [],
  agentsAsked: false,
  agentsAnswered: false,

  loadAgents: async () => {
    try {
      const agents = await desktopSurface("terminal").agents();
      if (agents.join() !== get().agents.join()) set({ agents });
      if (!get().agentsAnswered) set({ agentsAnswered: true });
    } catch {
      // Not asked, or not answered: what was known before still stands.
    } finally {
      if (!get().agentsAsked) set({ agentsAsked: true });
    }
  },

  refresh: async (project) => {
    const mine = revision.get(project) ?? 0;
    try {
      // NOTE: Shells only (FE-26/D6). The host runs agents too, but they
      // belong to the main view and `useAgentTerminals` lists them. A Claude
      // started from the rail must never turn up as a tab here.
      const listed = (await desktopSurface("terminal").list(project)).filter(
        (session) => session.kind === "shell",
      );
      if ((revision.get(project) ?? 0) !== mine) return;
      set((state) => ({ sessions: { ...state.sessions, [project]: listed } }));
    } catch (error) {
      tell(
        "Could not list the terminals",
        error,
        "This project's terminals may not all have a tab.",
      );
    }
  },

  start: async (slug, project, { at, replaceKey } = {}) => {
    if (get().spawning) return;
    if ((get().sessions[project]?.length ?? 0) >= TERMINAL_LIMITS.perProject) {
      notify("warning", `At most ${TERMINAL_LIMITS.perProject} terminals`, {
        id: "terminal",
        description: "Close one of this project's terminals first.",
      });
      return;
    }
    set({ spawning: true });
    try {
      const surface = desktopSurface("terminal");
      // A first guess at the size; the view's attach sets the real one
      // before anything is drawn.
      const session = at
        ? await surface.spawnAt(project, 80, 24, at.path, at.folder)
        : await surface.spawn(project, 80, 24, "shell");
      bump(project);
      set((state) => ({
        sessions: {
          ...state.sessions,
          [project]: [
            ...(state.sessions[project] ?? []).filter(
              (entry) => entry.id !== session.id,
            ),
            session,
          ],
        },
      }));
      useSidePane.getState().openTerminal(slug, session.id, replaceKey);
      // The bump dropped any list on its way, and the first may have failed:
      // read again, or the shells that ran before would have no tab.
      void get().refresh(project);
    } catch (error) {
      tell("Could not start a terminal", error, "The shell did not start.");
    } finally {
      set({ spawning: false });
    }
  },

  close: async (project, id) => {
    bump(project);
    set((state) => ({
      sessions: {
        ...state.sessions,
        [project]: (state.sessions[project] ?? []).filter(
          (session) => session.id !== id,
        ),
      },
    }));
    try {
      await desktopSurface("terminal").kill(id);
    } catch (error) {
      tell("Could not close that terminal", error, "Its shell may still run.");
      // Still running: its tab comes back.
      await get().refresh(project);
    }
  },

  markExited: (project, id, code) =>
    set((state) => ({
      sessions: {
        ...state.sessions,
        [project]: (state.sessions[project] ?? []).map((session) =>
          session.id === id && !session.exit
            ? { ...session, exit: { code, signal: null } }
            : session,
        ),
      },
    })),
}));

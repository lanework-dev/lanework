import { create } from "zustand";
import type { RunningChat } from "../../shared/conversation";

/**
 * The live agents of every project, for the bottom bar (FE-277).
 *
 * Read again when an engine starts or ends a turn, asks the person something
 * or is let go, never on a timer. Main answers from memory, so one read is
 * cheap; those that come while one is on its way share the next.
 */
interface RunningAgentsState {
  chats: RunningChat[];
  refresh: () => Promise<void>;
  /**
   * Follow the engines, after one read.
   *
   * @returns The unsubscribe.
   */
  watch: () => () => void;
}

/** The read on its way, and whether another was asked for meanwhile. */
let reading: Promise<void> | null = null;
let again = false;

export const useRunningAgents = create<RunningAgentsState>((set, get) => ({
  chats: [],

  refresh: () => {
    if (reading) {
      again = true;
      return reading;
    }
    const surface = window.desktop?.conversation;
    if (!surface) return Promise.resolve();
    reading = (async () => {
      do {
        again = false;
        try {
          const chats = await surface.runningChats();
          if (JSON.stringify(chats) !== JSON.stringify(get().chats))
            set({ chats });
        } catch {
          // The bar keeps what it last knew.
        }
      } while (again);
      reading = null;
    })();
    return reading;
  },

  watch: () => {
    const surface = window.desktop?.conversation;
    if (!surface) return () => {};
    const refresh = () => void get().refresh();
    // The state each conversation was last heard in: a `state` that changes
    // only its queue says nothing new here.
    const heard = new Map<string, string>();
    const offEvents = surface.onEvent((event) => {
      if (event.type === "permission" || event.type === "permission-done") {
        refresh();
        return;
      }
      if (event.type !== "state") return;
      const key = `${event.project}\n${event.conversation}`;
      if (heard.get(key) === event.engine.state) return;
      heard.set(key, event.engine.state);
      refresh();
    });
    const offEnded = surface.onRunningChanged(refresh);
    refresh();
    return () => {
      offEvents();
      offEnded();
    };
  },
}));

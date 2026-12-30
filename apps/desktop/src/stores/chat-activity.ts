import { create } from "zustand";
import type { ChatActivity } from "../../shared/conversation";

/**
 * What every running turn does now, in every project (FE-299).
 *
 * Main tells it, and only while something here follows: the first row on
 * screen starts it, the last one gone (or the window hidden) stops it.
 */
interface ChatActivityState {
  byKey: Record<string, ChatActivity>;
  /**
   * Follow while the caller shows an activity.
   *
   * @returns The end of it.
   */
  follow: () => () => void;
}

export const activityKey = (project: string, conversation: string) =>
  `${project}\n${conversation}`;

/** `next`, or `last` itself when it says the same: its row does not redraw. */
const same = <T>(last: T | undefined, next: T): T =>
  last !== undefined && JSON.stringify(last) === JSON.stringify(next)
    ? last
    : next;

function merged(
  last: ChatActivity | undefined,
  next: ChatActivity,
): ChatActivity {
  if (!last) return next;
  const subagents = next.subagents.map((sub) =>
    same(
      last.subagents.find((entry) => entry.id === sub.id),
      sub,
    ),
  );
  return {
    ...next,
    step: same(last.step, next.step),
    subagents: same(last.subagents, subagents),
  };
}

let followers = 0;
let stop: (() => void) | null = null;

export const useChatActivity = create<ChatActivityState>((set) => {
  const begin = () => {
    const surface = window.desktop?.conversation;
    if (!surface || stop || document.visibilityState === "hidden") return;
    let gone = false;
    const off = surface.onActivityChanged(({ changed, ended }) =>
      set((state) => {
        const byKey = { ...state.byKey };
        for (const { project, conversation } of ended)
          delete byKey[activityKey(project, conversation)];
        for (const entry of changed) {
          const key = activityKey(entry.project, entry.conversation);
          byKey[key] = merged(byKey[key], entry);
        }
        return { byKey };
      }),
    );
    stop = () => {
      gone = true;
      off();
      void surface.unfollowActivity().catch(() => {});
    };
    void surface
      .followActivity()
      .then((all) => {
        if (gone) return;
        set((state) => ({
          byKey: Object.fromEntries(
            all.map((entry) => {
              const key = activityKey(entry.project, entry.conversation);
              return [key, merged(state.byKey[key], entry)];
            }),
          ),
        }));
      })
      // The rows keep their titles and times without it.
      .catch(() => {});
  };
  const end = () => {
    stop?.();
    stop = null;
  };
  const seen = () => {
    if (document.visibilityState === "hidden") end();
    else begin();
  };
  return {
    byKey: {},
    follow: () => {
      followers += 1;
      if (followers === 1) {
        document.addEventListener("visibilitychange", seen);
        begin();
      }
      return () => {
        followers -= 1;
        if (followers) return;
        document.removeEventListener("visibilitychange", seen);
        end();
        set({ byKey: {} });
      };
    },
  };
});

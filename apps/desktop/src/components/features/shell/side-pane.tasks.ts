import { useEffect } from "react";
import type { AgentSession } from "#/../shared/terminal";
import type { SidePaneTab } from "#/stores/side-pane";
import { useSidePane } from "#/stores/side-pane";

/**
 * The conversations with a running task in a tab that nobody reads now: the
 * tab on screen reads its own conversation's (`ShellTaskView`).
 */
export function unreadTaskChats(
  tabs: SidePaneTab[],
  active: SidePaneTab,
): string[] {
  const chats = new Set<string>();
  for (const tab of tabs)
    if (tab.kind === "task" && tab.task.status === "running")
      chats.add(tab.conversation);
  if (active.kind === "task") chats.delete(active.conversation);
  return [...chats];
}

/**
 * Keeps the marks of one conversation's hidden task tabs right.
 *
 * NOTE: Reads its task list only when the number of tasks it has running
 * moves, which is when one of them may have ended. Never their output.
 */
export function TaskTabsWatch({
  slug,
  project,
  conversation,
  session,
}: {
  slug: string;
  project: string;
  conversation: string;
  session: AgentSession | undefined;
}) {
  const running = session?.background.running;
  const total = session?.background.total;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the counts are the cue to read
  useEffect(() => {
    let gone = false;
    window.desktop?.terminal
      .agentBackgroundTasks(project, conversation)
      .then((tasks) => {
        if (!gone)
          useSidePane.getState().updateTasks(slug, conversation, tasks);
      })
      // The marks stay as they were: opening the tab says what is wrong.
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [slug, project, conversation, running, total]);
  return null;
}

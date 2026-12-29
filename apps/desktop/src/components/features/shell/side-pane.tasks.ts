import { useEffect } from "react";
import {
  type AgentSession,
  isTerminalAgent,
  workflowAgentKey,
} from "#/../shared/terminal";
import { useRun } from "#/components/features/orchestration/run-view.data";
import { subagentKey } from "#/stores/agent-sessions";
import type {
  SidePaneRunTab,
  SidePaneSubagentTab,
  SidePaneTab,
} from "#/stores/side-pane";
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

/**
 * Keeps the mark of one hidden run's tab right (FE-310): the tab on screen
 * reads its own run (`RunView`). A paused one too, as it may go on.
 */
export function RunTabWatch({
  tab,
  project,
}: {
  tab: SidePaneRunTab;
  project: string;
}) {
  const { run } = useRun(project, tab.id);
  // Not read yet, or not readable: the mark stays as it was.
  const working = run === undefined ? undefined : run?.status === "active";
  useEffect(() => {
    if (working !== undefined)
      useSidePane.getState().setRunWorking(tab.key, working);
  }, [tab.key, working]);
  return null;
}

/** The rail's row of a sub-agent. A workflow's agent has none (FE-01/D5). */
function listedRow(
  tab: SidePaneSubagentTab,
  sessions: AgentSession[] | undefined,
) {
  if (tab.run) return null;
  const session = sessions?.find((entry) => entry.id === tab.conversation);
  const sub = session?.subagents.find((entry) => entry.id === tab.sub);
  return session && sub ? { session, sub } : null;
}

/** Whether a sub-agent's tab spins: as its row does, else as last read. */
export function isSubagentWorking(
  tab: SidePaneSubagentTab,
  sessions: AgentSession[] | undefined,
  live: Record<string, boolean>,
): boolean {
  const row = listedRow(tab, sessions);
  if (!row) return tab.working ?? false;
  return live[subagentKey(row.session, row.sub)] ?? row.sub.working;
}

/**
 * The tabs of working sub-agents that neither the rail lists nor a view
 * reads now: the tab on screen reads its own transcript (`SubagentView`).
 */
export function unreadSubagents(
  tabs: SidePaneTab[],
  active: SidePaneTab,
  sessions: AgentSession[] | undefined,
): SidePaneSubagentTab[] {
  return tabs.filter(
    (tab) =>
      tab.kind === "subagent" &&
      tab.key !== active.key &&
      tab.working === true &&
      !listedRow(tab, sessions),
  ) as SidePaneSubagentTab[];
}

/**
 * Keeps the mark of one such tab right: read once it is hidden, and again
 * when a task of its conversation may have ended; its own writes say the rest.
 */
export function SubagentTabWatch({
  tab,
  project,
  session,
}: {
  tab: SidePaneSubagentTab;
  project: string;
  session: AgentSession | undefined;
}) {
  const { key, conversation, sub, agent = "claude", run = null } = tab;
  const running = session?.background.running;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the count is the cue to read
  useEffect(() => {
    const surface = window.desktop?.terminal;
    if (!surface || !isTerminalAgent(agent)) return;
    let gone = false;
    const tell = (working: boolean) => {
      if (!gone) useSidePane.getState().setSubagentWorking(key, working);
    };
    surface
      .agentSubagent(project, agent, conversation, sub, run)
      .then((transcript) => tell(transcript.working))
      // The mark stays as it was: opening the tab says what is wrong.
      .catch(() => {});
    const which = run ? workflowAgentKey(run, sub) : sub;
    const off = surface.onAgentActivity((activity) => {
      if (
        activity.project === project &&
        activity.agent === agent &&
        activity.id === conversation &&
        activity.subagent === which
      )
        tell(activity.working);
    });
    return () => {
      gone = true;
      off();
    };
  }, [key, project, agent, conversation, sub, run, running]);
  return null;
}

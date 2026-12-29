import { desktopSurface } from "#/server/desktop";
import { type SidePaneTab, useSidePane } from "#/stores/side-pane";
import { useTerminal } from "#/stores/terminal";

type TerminalTab = Extract<SidePaneTab, { kind: "terminal" }>;

function terminalTabs(slug: string): TerminalTab[] {
  return useSidePane
    .getState()
    .tabs.filter(
      (tab): tab is TerminalTab => tab.kind === "terminal" && tab.slug === slug,
    );
}

/** Put the keys in the pane's terminal, which draws itself a moment later. */
function focusTerminal() {
  let tries = 0;
  const step = () => {
    const field = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="side-pane"] .xterm-helper-textarea',
    );
    field?.focus();
    if ((field && document.activeElement === field) || ++tries > 20) return;
    requestAnimationFrame(step);
  };
  step();
}

/**
 * View › Open Terminal (⌘`): the terminal in front, else a tab of one, else a
 * shell with no tab yet, else a new one.
 */
export async function showTerminal(slug: string, project: string) {
  // Just after a load the list is still on its way: a shell may be running.
  if (!useTerminal.getState().sessions[project])
    await useTerminal.getState().refresh(project);
  const pane = useSidePane.getState();
  if (pane.slug !== slug) return;
  const { sessions, start } = useTerminal.getState();
  const live = (sessions[project] ?? []).filter((session) => !session.exit);
  const tabs = terminalTabs(slug);
  const tab =
    tabs.find((item) => item.key === pane.activeId) ??
    tabs.find((item) => live.some(({ id }) => id === item.sessionId)) ??
    tabs[0];
  if (tab) pane.selectTab(tab.key);
  else if (live[0]) pane.openTerminal(slug, live[0].id);
  else return start(slug, project);
  focusTerminal();
}

/** Has the host list the shells as their tabs stand, for the next reload. */
export function saveTerminalOrder(slug: string, project: string) {
  const ids = terminalTabs(slug).map((tab) => tab.sessionId);
  desktopSurface("terminal")
    .reorder(project, ids)
    // Only the order after a reload is lost.
    .catch(() => {});
}

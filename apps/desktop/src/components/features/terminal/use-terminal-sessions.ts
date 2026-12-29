import { useEffect } from "react";
import { useTerminal } from "#/stores/terminal";

/**
 * Keeps one project's terminal list current.
 *
 * Re-lists on entering the project, and whenever the host says its list
 * changed (an exit, another window). Cheap before the terminal is ever used:
 * main answers a list with no pty host running with `[]` and starts nothing,
 * and listening for changes opens no port.
 *
 * NOTE: Called by the app shell, not a terminal's view: a closed side pane
 * mounts none, and its tabs still have to follow the shells.
 */
export function useTerminalSessions(project: string | null) {
  const refresh = useTerminal((state) => state.refresh);
  useEffect(() => {
    if (!project) return;
    void refresh(project);
    return window.desktop?.terminal.onChange((changed) => {
      if (changed === project || changed === "*") void refresh(project);
    });
  }, [project, refresh]);
}

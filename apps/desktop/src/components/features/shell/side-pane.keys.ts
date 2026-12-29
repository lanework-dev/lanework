import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { projectKeyOf } from "#/lib/project-key";
import { useBoard } from "#/stores/board";
import { closePage } from "#/stores/browser";
import { useFiles } from "#/stores/files";
import { islandConsumedEscape } from "#/stores/island";
import { type SidePaneTab, useSidePane } from "#/stores/side-pane";
import { useTerminal } from "#/stores/terminal";
import { closeFileTab } from "./side-pane.files";

/** Closes a tab with what it holds: a file asks first, a shell ends. */
export function closeSidePaneTab(tab: SidePaneTab) {
  if (tab.kind === "file") return closeFileTab(tab);
  if (tab.kind === "terminal") {
    const project = projectKeyOf(useBoard.getState().projects, tab.slug);
    if (project) void useTerminal.getState().close(project, tab.sessionId);
  }
  if (tab.kind === "browser") return closePage(tab.key);
  useSidePane.getState().closeTab(tab.key);
}

/** ⌘W: the open file of a Files tab first, then the tab, then the panel. */
function closeActive() {
  const { tabs, activeId, closeAll } = useSidePane.getState();
  const tab = tabs.find((item) => item.key === activeId) ?? tabs[0];
  if (!tab) return closeAll();
  const { active, requestClose } = useFiles.getState();
  if (tab.kind === "files" && active) return requestClose([active]);
  closeSidePaneTab(tab);
}

const POPUP =
  '[role="menu"][data-open], [role="listbox"][data-open], [role="dialog"][data-open], [role="alertdialog"][data-open]';
const TOOLTIP = '[data-slot="tooltip-content"][data-open]';

/**
 * What puts an expanded side panel back beside the page, besides its button.
 *
 * - The page asked for: a new address, the one it already has (a notification
 *   of the chat under the panel, ⌘N on New issue), or the rail's row of it.
 *   Not an address the page only rewrites, as a new chat does once it has its
 *   id.
 * - Esc, when nothing nearer takes it: a terminal, a field, a pop-up, a turn
 *   to stop.
 */
export function useShrinkSidePane(expanded: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!expanded) return;
    const shrink = () => useSidePane.getState().setExpanded(false);
    const stop = router.history.subscribe(({ action }) => {
      if (action.type !== "REPLACE") shrink();
    });
    // The history hears nothing of a move to where it is.
    const stopSame = router.subscribe("onBeforeNavigate", ({ hrefChanged }) => {
      if (!hrefChanged) shrink();
    });
    const onClick = ({ target }: MouseEvent) => {
      if (
        target instanceof Element &&
        target.closest('.app-sidebar [aria-current="page"]')
      )
        shrink();
    };
    // On its way down: a pop-up is gone by the key's end.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (document.querySelector(POPUP)) return;
      const [target] = event.composedPath();
      if (target instanceof HTMLInputElement) return;
      if (target instanceof Element && target.closest(".xterm")) return;
      // A tooltip closes on it too and keeps it from the rest, but nobody means
      // the tooltip: it is open over the very button that expanded the panel.
      const tooltip = document.querySelector(TOOLTIP);
      // Once all have heard it: a chat stops its turn on the same key.
      window.setTimeout(() => {
        if (islandConsumedEscape.has(event)) return;
        if (tooltip || !event.defaultPrevented) shrink();
      });
    };
    document.addEventListener("click", onClick);
    window.addEventListener("keydown", onKey, true);
    return () => {
      stop();
      stopSame();
      document.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [expanded, router]);
}

/**
 * ⌘W closes the side panel's tab and ⌘T opens a new one, the panel with it.
 *
 * - Last clicked or focused in the panel: its ⌘W comes before the page's.
 * - Anywhere else, a page with a tab of its own (Files, Skills) closes that
 *   one. Those listen on `document`, so they have answered by the time the
 *   key reaches `window`.
 * - ⌃W and ⌃T typed in a terminal are the shell's.
 */
export function useSidePaneKeys(slug: string | undefined) {
  useEffect(() => {
    let inPane = false;
    const onReach = (event: Event) => {
      inPane =
        event.target instanceof Element &&
        !!event.target.closest('[data-testid="side-pane"]');
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (!event.metaKey && !event.ctrlKey) return;
      const key = event.key.toLowerCase();
      if (key !== "w" && key !== "t") return;
      const target = event.target instanceof Element ? event.target : null;
      if (!event.metaKey && target?.closest(".xterm")) return;
      if (target?.closest('[role="dialog"], [role="alertdialog"]')) return;

      const { open, openLauncher } = useSidePane.getState();
      if (key === "w") {
        if (!open) return;
        if (event.eventPhase === Event.CAPTURING_PHASE && !inPane) return;
      } else if (!slug) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Held down, it would close every tab in turn.
      if (event.repeat) return;
      if (key === "w") closeActive();
      else if (slug) {
        openLauncher(slug);
        inPane = true;
      }
    };
    window.addEventListener("pointerdown", onReach, true);
    window.addEventListener("focusin", onReach, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onReach, true);
      window.removeEventListener("focusin", onReach, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [slug]);
}

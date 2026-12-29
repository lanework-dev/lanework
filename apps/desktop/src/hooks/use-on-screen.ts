import { useRouterState } from "@tanstack/react-router";
import { useMemo } from "react";
import { frontTab, type SidePaneTab, useSidePane } from "#/stores/side-pane";

interface OnScreen {
  /** The window's own path, seen or covered. */
  path: string;
  /** Whether the page at `path` is seen: no side panel is expanded over it. */
  pageShown: boolean;
  /** The side panel's tab in front; null while the panel is shut. */
  paneTab: SidePaneTab | null;
  /**
   * What is seen, as paths: the page's, and that of the chat or terminal the
   * panel's tab shows.
   */
  shown: string[];
}

/** The page of a chat, as the router and main spell it. */
export function chatPath(slug: string, conversation: string): string {
  return `/w/${encodeURIComponent(slug)}/agents/chat/${encodeURIComponent(conversation)}`;
}

/** The page of an agent's terminal, spelled the same way. */
export function terminalPath(slug: string, terminal: string): string {
  return `/w/${encodeURIComponent(slug)}/agents/${encodeURIComponent(terminal)}`;
}

function tabPath(tab: SidePaneTab): string | null {
  if (tab.kind === "conversation") return chatPath(tab.slug, tab.id);
  if (tab.kind === "terminal") return terminalPath(tab.slug, tab.sessionId);
  return null;
}

/** The project of `path`, whose shell has the side panel; none in Settings. */
function projectOf(path: string): string | null {
  const slug = /^\/w\/([^/]+)/.exec(path)?.[1];
  if (!slug) return null;
  try {
    return decodeURIComponent(slug);
  } catch {
    return null;
  }
}

/**
 * What the user can see in this window: the one answer to "is this chat being
 * looked at". Main's banners, the unread marks and the question island all
 * take it from here.
 *
 * NOTE: Not the address alone. A page under the expanded side panel is not
 * seen, and a chat in the panel is.
 */
export function useOnScreen(): OnScreen {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const slug = projectOf(path);
  const pageShown = useSidePane((state) => slug === null || !state.expanded);
  const paneTab = useSidePane((state) =>
    slug === null || !state.open ? null : frontTab(state, slug),
  );
  const pane = paneTab ? tabPath(paneTab) : null;
  return useMemo(
    () => ({
      path,
      pageShown,
      paneTab,
      shown: [...(pageShown ? [path] : []), ...(pane ? [pane] : [])],
    }),
    [path, pageShown, paneTab, pane],
  );
}

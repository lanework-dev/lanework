// Which web page the user looks at (FE-287): only there does an agent wait for
// its cursor to reach a control.
import { BrowserWindow, type WebContents } from "electron";

let watched: { host: WebContents; tab: string; still: boolean } | null = null;

/**
 * What the window has on screen.
 *
 * @param tab The tab whose page is drawn, or null for none.
 * @param still The user asked for reduced motion: nothing glides.
 */
export function setWatched(
  host: WebContents,
  tab: string | null,
  still: boolean,
): void {
  if (tab !== null) watched = { host, tab, still };
  else if (watched?.host === host) watched = null;
}

/** Whether `tab` is on screen, and whether its cursor glides; null if not. */
export function watching(
  host: WebContents,
  tab: string | null,
): { still: boolean } | null {
  if (!watched || watched.host !== host || watched.tab !== tab) return null;
  const window = BrowserWindow.fromWebContents(host);
  return window?.isVisible() && !window.isMinimized()
    ? { still: watched.still }
    : null;
}

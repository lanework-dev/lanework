// Which project the window shows, so a link can open in its Browser tab
// (FE-286). None while the window is in Settings, locked or closed.
import type { WebContents } from "electron";
import { browserChannels, isPageUrl } from "../../../shared/browser";
import { sendTo } from "../ipc";

let shown: { host: WebContents; slug: string } | null = null;

export function setShown(host: WebContents, slug: string | null): void {
  if (slug === null) {
    if (shown?.host === host) shown = null;
    return;
  }
  if (shown?.host !== host) {
    const forget = () => {
      if (shown?.host === host) shown = null;
    };
    host.once("destroyed", forget);
    // A page loaded again says so itself once it can take a link.
    host.once("did-start-loading", forget);
  }
  shown = { host, slug };
}

/** Open `url` in a tab of the project on screen; false when none is. */
export function openInTab(url: string): boolean {
  if (!shown || shown.host.isDestroyed() || !isPageUrl(url)) return false;
  sendTo(shown.host, browserChannels.openTab, [shown.slug, url]);
  return true;
}

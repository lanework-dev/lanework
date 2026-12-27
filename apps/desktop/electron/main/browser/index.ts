// The Browser tab's channels (FE-286). The window names a tab and what it
// should do; the page, its profile and its limits are main's (`guests.ts`,
// `profile.ts`).
import {
  BROWSER_ACTIONS,
  type BrowserAction,
  browserChannels,
  isPageUrl,
} from "../../../shared/browser";
import { broadcast, handle } from "../ipc";
import { arity } from "../ipc-args";
import {
  allGuests,
  type Guest,
  go,
  guestOf,
  nameGuest,
  pageOf,
  reload,
} from "./guests";
import { pickOn } from "./pick";
import { clearProfile } from "./profile";
import { setShown } from "./shown";

/** Longer than any tab's key, which holds a project's slug. */
const NAME_MAX = 300;

function name(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > NAME_MAX)
    throw new Error("A name is required");
  return value;
}

/** The page of the tab `value` names, in the window that asks. */
function guest(value: unknown, sender: Electron.WebContents): Guest {
  const found = guestOf(name(value));
  if (!found || found.host !== sender) throw new Error("That tab has no page");
  return found;
}

function act(on: Guest, action: BrowserAction): void {
  const { contents } = on;
  const history = contents.navigationHistory;
  if (action === "stop") contents.stop();
  else if (action === "reload") reload(on);
  else if (action === "back" && history.canGoBack()) history.goBack();
  else if (action === "forward" && history.canGoForward()) history.goForward();
}

export function registerBrowser(devUrl?: string): void {
  handle(browserChannels.attach, devUrl, (args, sender) => {
    const value = (arity(args, 1)[0] ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(value.contentsId)) throw new Error("No such page");
    return pageOf(
      nameGuest(sender, {
        tab: name(value.tab),
        slug: name(value.slug),
        project: name(value.project),
        contentsId: value.contentsId as number,
      }),
    );
  });
  handle(browserChannels.navigate, devUrl, (args, sender) => {
    const [tab, url] = arity(args, 2);
    if (!isPageUrl(url)) throw new Error("An http(s) address is required");
    go(guest(tab, sender), url);
  });
  handle(browserChannels.act, devUrl, (args, sender) => {
    const [tab, action] = arity(args, 2);
    if (!BROWSER_ACTIONS.includes(action as BrowserAction))
      throw new Error("Unknown action");
    act(guest(tab, sender), action as BrowserAction);
  });
  handle(browserChannels.pick, devUrl, (args, sender) =>
    pickOn(guest(arity(args, 1)[0], sender)),
  );
  handle(browserChannels.cancelPick, devUrl, (args, sender) => {
    guest(arity(args, 1)[0], sender).cancelPick?.();
  });
  handle(browserChannels.clear, devUrl, async (args) => {
    arity(args, 0);
    // Closed first: an open page could write back what it holds.
    for (const { contents } of allGuests()) contents.close();
    try {
      await clearProfile();
    } finally {
      broadcast(browserChannels.cleared, null);
    }
  });
  handle(browserChannels.setProject, devUrl, (args, sender) => {
    const [slug] = arity(args, 1);
    setShown(sender, slug === null ? null : name(slug));
  });
}

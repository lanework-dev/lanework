// The Browser tab's channels (FE-286). The window names a tab and what it
// should do; the page, its profile and its limits are main's (`guests.ts`,
// `profile.ts`).
import {
  BROWSER_ACTIONS,
  type BrowserAction,
  browserChannels,
  isPageUrl,
  parseBrowserFile,
} from "../../../shared/browser";
import { broadcast, handle } from "../ipc";
import { arity } from "../ipc-args";
import {
  agentsAllowed,
  allowAgents,
  setUserControl,
  toldControl,
} from "./agent";
import {
  allGuests,
  type Guest,
  go,
  guestOf,
  nameGuest,
  openFile,
  pageOf,
  reload,
} from "./guests";
import { pickOn } from "./pick";
import { clearProfile } from "./profile";
import { setShown } from "./shown";
import { setWatched } from "./watched";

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
    const file = value.file ? parseBrowserFile(value.file) : null;
    const on = nameGuest(sender, {
      tab: name(value.tab),
      slug: name(value.slug),
      project: name(value.project),
      contentsId: value.contentsId as number,
    });
    // Named again as its project's key is read: the file is open by then.
    if (file && !on.asked && !on.agent) void openFile(on, file);
    return pageOf(on);
  });
  handle(browserChannels.navigate, devUrl, (args, sender) => {
    const [tab, url] = arity(args, 2);
    if (!isPageUrl(url)) throw new Error("An http(s) address is required");
    const on = guest(tab, sender);
    on.agent?.userActed();
    go(on, url);
  });
  handle(browserChannels.act, devUrl, (args, sender) => {
    const [tab, action] = arity(args, 2);
    if (!BROWSER_ACTIONS.includes(action as BrowserAction))
      throw new Error("Unknown action");
    const on = guest(tab, sender);
    on.agent?.userActed();
    act(on, action as BrowserAction);
  });
  handle(browserChannels.pick, devUrl, (args, sender) => {
    const on = guest(arity(args, 1)[0], sender);
    on.agent?.userActed();
    return pickOn(on);
  });
  handle(browserChannels.cancelPick, devUrl, (args, sender) => {
    guest(arity(args, 1)[0], sender).cancelPick?.();
  });
  handle(browserChannels.clear, devUrl, async (args) => {
    arity(args, 0);
    broadcast(browserChannels.clearing, true);
    // Closed first: an open page could write back what it holds.
    for (const { contents } of allGuests()) contents.close();
    try {
      // NOTE: 20 ms on an idle Mac, over 20 s on a busy one (FE-306).
      await clearProfile();
    } finally {
      broadcast(browserChannels.clearing, false);
    }
  });
  handle(browserChannels.control, devUrl, (args, sender) => {
    const [tab, taken] = arity(args, 2);
    if (typeof taken !== "boolean") throw new Error("Taken or handed back");
    setUserControl(guest(tab, sender).tab ?? "", taken);
  });
  handle(browserChannels.refName, devUrl, (args) => {
    const [conversation, ref, card] = arity(args, 3);
    const told = toldControl(name(conversation), name(ref), name(card));
    return told?.words ?? null;
  });
  handle(browserChannels.agentsAllowed, devUrl, (args) => {
    arity(args, 0);
    return agentsAllowed();
  });
  handle(browserChannels.allowAgents, devUrl, (args) => {
    const [on] = arity(args, 1);
    if (typeof on !== "boolean") throw new Error("On or off");
    allowAgents(on);
  });
  handle(browserChannels.watch, devUrl, (args, sender) => {
    const [tab, still] = arity(args, 2);
    if (typeof still !== "boolean") throw new Error("Still or not");
    setWatched(sender, tab === null ? null : name(tab), still);
  });
  handle(browserChannels.setProject, devUrl, (args, sender) => {
    const [slug] = arity(args, 1);
    setShown(sender, slug === null ? null : name(slug));
  });
}

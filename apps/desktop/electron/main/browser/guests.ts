// The pages of the Browser tabs (FE-286): which `<webview>` may exist, what it
// is made with, where it may go, and the one list of them.
//
// NOTE: `webviewTag` lets the window make guests, so nothing the element says
// is taken: main refuses any profile but the Browser's, builds the web
// preferences itself, and gives a page no preload at all. With none, a page
// has no `ipcRenderer` in any world, and so no way to a Lanework channel.
import type { BrowserWindow, WebContents, WebPreferences } from "electron";
import {
  BROWSER_APP_KEYS,
  BROWSER_PARTITION,
  type BrowserAppKey,
  type BrowserAttach,
  type BrowserFile,
  type BrowserPage,
  type BrowserProblem,
  browserChannels,
  isPageUrl,
} from "../../../shared/browser";
import { plainLine } from "../../../shared/pick";
import { sendTo } from "../ipc";
import type { Watch } from "../watch";
import {
  dropGrant,
  fileAt,
  type Grant,
  grantFile,
  grantOf,
  isGrantFrame,
  isPageScheme,
  PageFileError,
  type PageFrame,
} from "./page-files";
import { reloadInPlace } from "./page-scroll";
import { watchPageFiles } from "./page-watch";
import {
  browserProfile,
  type FailedRequest,
  notePress,
  onDownloadRefused,
  onPageRequest,
  onRequestFailed,
  pressedWithin,
  spendPress,
} from "./profile";

/** The agent that has a page (BE-77); `agent.ts` decides, this file asks it. */
export interface GuestAgent {
  /** The user pressed or typed in the page, or used its toolbar. */
  userActed: () => void;
  /** Whether the page may go to `url`. No also ends the agent's hold. */
  mayGo: (url: string) => boolean;
  /** As `mayGo`, before each request for the page itself is sent. */
  mayLoad: (url: string) => Promise<boolean>;
  /** A request of the page's top document failed (BE-81). */
  requestFailed: (request: FailedRequest) => void;
  /** The page is gone. */
  closed: () => void;
}

/** One page: what the toolbar, Pick and (BE-77) an agent's tools act on. */
export interface Guest {
  /** The side panel's key of its tab; null until the window names it. */
  tab: string | null;
  /** The project its tab is in; null until then. */
  slug: string | null;
  /** That project's key, as conversations are filed; null until then. */
  project: string | null;
  /** The page. Its address now is `contents.getURL()`. */
  contents: WebContents;
  /** The window's own page, which holds the `<webview>`. */
  host: WebContents;
  problem: BrowserProblem | null;
  /** The address of a page that did not load, which `getURL` does not have. */
  failedUrl: string | null;
  /** Ends a Pick on this page as Esc does; null while none runs. */
  cancelPick: (() => void) | null;
  /** The agent whose tab this is; null for the user's own. */
  agent: GuestAgent | null;
  /** The project's file the tab is about to show (FE-290); null once it did. */
  file: BrowserFile | null;
  /** Whether the tab's file was asked for: a tab opens one only once. */
  asked: boolean;
  /** What lets the page be served; null until `file` was found. */
  grant: Grant | null;
}

/** Every page main admitted, by its `webContents.id`. */
const guests = new Map<number, Guest>();

/** The windows that may hold pages. */
const hosts = new Set<WebContents>();

/** The page of the window that makes tabs, or null with none open. */
export function pageHost(): WebContents | null {
  return [...hosts].filter((host) => !host.isDestroyed()).at(-1) ?? null;
}

let wasNamed: (guest: Guest) => void = () => {};

/** Hear of each page as its tab is named, before it can go anywhere. */
export function onNamed(listener: (guest: Guest) => void): void {
  wasNamed = listener;
}

onPageRequest(
  async (id, url) => (await guests.get(id)?.agent?.mayLoad(url)) ?? true,
);

/** Whether `frame` is the top one of `contents`; one gone since is not. */
function isTopFrame(
  contents: WebContents,
  frame: Electron.WebFrameMain | null | undefined,
): boolean {
  try {
    return (
      !!frame &&
      !contents.isDestroyed() &&
      frame.frameTreeNodeId === contents.mainFrame.frameTreeNodeId
    );
  } catch {
    // Electron throws of a frame that went away.
    return false;
  }
}

onRequestFailed((id, request) => {
  const guest = guests.get(id);
  if (
    guest?.agent &&
    (request.resourceType === "mainFrame" ||
      (request.resourceType !== "subFrame" &&
        isTopFrame(guest.contents, request.frame)))
  )
    guest.agent.requestFailed(request);
});

/** Every open page. */
export function allGuests(): Guest[] {
  return [...guests.values()];
}

/** The page of `tab`, or undefined when it has none. */
export function guestOf(tab: string): Guest | undefined {
  return allGuests().find((guest) => guest.tab === tab);
}

const TITLE_MAX = 120;

export function pageOf(guest: Guest): BrowserPage {
  const { contents, problem, failedUrl } = guest;
  const url = failedUrl ?? contents.getURL();
  const file =
    fileAt(url) ?? (!url || url === "about:blank" ? guest.file : null);
  const title = contents.getTitle();
  return {
    // What a file is served at is main's own.
    url: file ? "" : url,
    file,
    // A page with no title goes by its address.
    title:
      problem || (file && (title === url || isPageScheme(title)))
        ? ""
        : plainLine(title, TITLE_MAX),
    loading: contents.isLoadingMainFrame(),
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
    problem,
  };
}

function report(guest: Guest): void {
  if (guest.tab === null || guest.contents.isDestroyed()) return;
  sendTo(guest.host, browserChannels.page, [guest.tab, pageOf(guest)]);
}

/**
 * Name an admitted page's tab and project.
 *
 * @throws When main admitted no such page, or not for this window.
 */
export function nameGuest(
  host: WebContents,
  { contentsId, tab, slug, project }: BrowserAttach,
): Guest {
  const guest = guests.get(contentsId);
  if (!guest || guest.host !== host) throw new Error("No such page");
  guest.tab = tab;
  guest.slug = slug;
  guest.project = project;
  wasNamed(guest);
  return guest;
}

/** The web preferences of every page: all of them, and only these. */
const PREFERENCES = {
  partition: BROWSER_PARTITION,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  navigateOnDragDrop: false,
  // An alert() is a native sheet on the window, with nothing on it to say a
  // page is asking.
  disableDialogs: true,
  disableHtmlFullscreenWindowResize: true,
} as const satisfies WebPreferences;

/**
 * Where `guest`'s tab may be: an address, the blank page one can write itself,
 * or a file of the project the user opened in this very tab.
 */
function isTabUrl(guest: Guest, value: string): boolean {
  return (
    value === "about:blank" ||
    isPageUrl(value) ||
    (guest.grant !== null && grantOf(value) === guest.grant)
  );
}

/** Where a frame inside a page may go: also what a page writes itself. */
function isFrameUrl(value: string): boolean {
  return /^(https?|data|blob|about):/i.test(value);
}

/** Let `window` hold pages, and only as decided here. */
export function guardGuests(window: BrowserWindow): void {
  const host = window.webContents;
  hosts.add(host);
  host.once("destroyed", () => hosts.delete(host));
  host.on("will-attach-webview", (event, preferences, params) => {
    // An agent's tab starts blank: `agent.ts` has it before it goes anywhere.
    if (
      params.partition !== BROWSER_PARTITION ||
      !(isPageUrl(params.src) || params.src === "about:blank")
    ) {
      event.preventDefault();
      return;
    }
    browserProfile();
    // Emptied first: a key the element or a later Electron adds is dropped.
    for (const key of Object.keys(preferences))
      delete (preferences as Record<string, unknown>)[key];
    Object.assign(preferences, PREFERENCES);
  });
  host.on("did-attach-webview", (_event, contents) => admit(host, contents));
}

/** Keys that do nothing alone: ⌘ on its way to an app shortcut. */
const MODIFIERS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock"]);

function admit(host: WebContents, contents: WebContents): void {
  const id = contents.id;
  const guest: Guest = {
    tab: null,
    slug: null,
    project: null,
    contents,
    host,
    problem: null,
    failedUrl: null,
    cancelPick: null,
    agent: null,
    file: null,
    asked: false,
    grant: null,
  };
  guests.set(id, guest);
  const changed = () => report(guest);

  // Where it may go. `will-*` is not asked for a load the window starts on
  // the element, so what gets past it is stopped as it starts.
  const mayGo = (url: string, isMainFrame: boolean) =>
    isMainFrame
      ? isTabUrl(guest, url) && (guest.agent?.mayGo(url) ?? true)
      : isFrameUrl(url);
  // To a project's file, only from a page of the same grant (FE-290). A web
  // page that has the address, one in a frame of that very page too, may not.
  const isOwnLink = (url: string, from: PageFrame | null | undefined) =>
    guest.grant !== null &&
    grantOf(url) === guest.grant &&
    isGrantFrame(from, guest.grant);
  let toStop: string | null = null;
  contents.on("will-frame-navigate", (event) => {
    const may = isPageScheme(event.url)
      ? isOwnLink(event.url, event.initiator) &&
        (!event.isMainFrame || mayGo(event.url, true))
      : mayGo(event.url, event.isMainFrame);
    if (may) return;
    event.preventDefault();
    toStop = null;
  });
  contents.on("will-redirect", (event) => {
    // No server sends a tab on to a file.
    if (isPageScheme(event.url) || !mayGo(event.url, event.isMainFrame))
      event.preventDefault();
  });
  contents.on("did-start-navigation", (event) => {
    if (!event.isMainFrame) return;
    if (!mayGo(event.url, true)) {
      toStop = event.url;
      // NOTE: Not inside this event: Chromium is still in the middle of
      // starting the load, and a stop here ends the whole app (SIGTRAP).
      setImmediate(() => {
        if (toStop !== event.url || contents.isDestroyed()) return;
        toStop = null;
        contents.stop();
      });
      return;
    }
    if (event.isSameDocument) return;
    guest.cancelPick?.();
    guest.problem = null;
    guest.failedUrl = null;
    guest.grant?.used.clear();
    changed();
  });
  // A page may not hold on to its tab with a "Leave?" it draws nowhere.
  contents.on("will-prevent-unload", (event) => event.preventDefault());

  // A pop-up is a new tab, one for each press; without a press it is nothing.
  contents.setWindowOpenHandler(({ url }) => {
    if (isPageUrl(url) && pressedWithin(contents, 2_000) && guest.slug) {
      spendPress(contents);
      sendTo(host, browserChannels.openTab, [guest.slug, url]);
    } else if (
      // Another of the project's files opens in this tab, which has the grant.
      // Who asked is not said here, so no frame may be a web page's.
      pressedWithin(contents, 2_000) &&
      contents.mainFrame.framesInSubtree.every((frame) => isOwnLink(url, frame))
    ) {
      spendPress(contents);
      go(guest, url);
    }
    return { action: "deny" };
  });

  // Never skipped, never asked: the tab says what is wrong. A client
  // certificate would name the user, so none is offered; a server that asks
  // for a name and password gets none, and its own 401 page shows.
  contents.on("certificate-error", (event, _url, _error, _cert, callback) => {
    event.preventDefault();
    callback(false);
  });
  contents.on("select-client-certificate", (event, _url, _list, callback) => {
    event.preventDefault();
    try {
      (callback as unknown as () => void)();
    } catch {
      // Refused without an answer too: no certificate went out.
    }
  });
  contents.on("login", (event, _details, _info, callback) => {
    event.preventDefault();
    callback();
  });

  contents.on("did-fail-load", (_event, code, name, url, isMainFrame) => {
    // -3 is a load another one replaced, or Stop.
    if (!isMainFrame || code === -3) return;
    const grant = grantOf(url);
    guest.problem = grant
      ? { kind: "file", code: grant.problem }
      : {
          // Chromium's certificate errors are -200 to -299.
          kind: code <= -200 && code > -300 ? "certificate" : "failed",
          code: name || String(code),
        };
    guest.failedUrl = grant || isPageUrl(url) ? url : null;
    changed();
  });
  contents.on("render-process-gone", (_event, { reason }) => {
    guest.cancelPick?.();
    guest.failedUrl = contents.getURL();
    guest.problem = { kind: "crashed", code: reason };
    changed();
  });
  contents.on("did-start-loading", changed);
  contents.on("did-stop-loading", changed);
  let blank = false;
  contents.on("did-navigate", (_event, url) => {
    // The blank page a file's tab starts with is nowhere to go back to.
    if (blank && grantOf(url)) contents.navigationHistory.clear();
    blank = url === "about:blank";
    // Once somewhere, the tab is what it shows, not the file it was opened for.
    if (!blank) guest.file = null;
    // Stopped too late: a tab with such a page is closed, whatever it is.
    if (isTabUrl(guest, url)) changed();
    else setImmediate(() => contents.isDestroyed() || contents.close());
  });
  contents.on("did-navigate-in-page", changed);
  contents.on("page-title-updated", changed);

  contents.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type !== "mouseDown") return;
    // Always the user's: an agent acts inside the page, not by input events.
    guest.agent?.userActed();
    notePress(contents);
    sendTo(host, browserChannels.pressed, null);
  });
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "Escape" && guest.cancelPick) {
      event.preventDefault();
      guest.cancelPick();
      return;
    }
    if (takeKey(guest, input)) event.preventDefault();
    else {
      notePress(contents);
      if (!MODIFIERS.has(input.key)) guest.agent?.userActed();
    }
  });

  let focused = false;
  contents.on("focus", () => {
    focused = true;
  });
  contents.on("blur", () => {
    focused = false;
  });
  contents.once("destroyed", () => {
    guests.delete(id);
    guest.cancelPick?.();
    guest.agent?.closed();
    letGo(guest);
    // The keys were going to the page: they are the window's again.
    if (focused && !host.isDestroyed()) host.focus();
  });
}

/**
 * Act on the app's own keys pressed in a page. The rest are the page's, and
 * one it leaves alone goes on to the menu (⌘C, ⌘, and ⌘B among them).
 */
function takeKey(guest: Guest, input: Electron.Input): boolean {
  const mac = process.platform === "darwin";
  const command = mac
    ? input.meta && !input.control
    : input.control && !input.meta;
  if (!command || input.alt) return false;
  const key = input.key.toLowerCase();
  // Not the menu's Reload, which would load all of Lanework again.
  if (key === "r") {
    guest.agent?.userActed();
    if (!input.isAutoRepeat) reload(guest, input.shift);
    return true;
  }
  if (input.shift) return false;
  const history = guest.contents.navigationHistory;
  if (key === "[" || key === "]") guest.agent?.userActed();
  if (key === "[") {
    if (history.canGoBack()) history.goBack();
    return true;
  }
  if (key === "]") {
    if (history.canGoForward()) history.goForward();
    return true;
  }
  if (!(BROWSER_APP_KEYS as readonly string[]).includes(key)) return false;
  if (input.isAutoRepeat || guest.tab === null) return true;
  // What the key opens types in the window, not in the page.
  guest.host.focus();
  sendTo(guest.host, browserChannels.key, [guest.tab, key as BrowserAppKey]);
  return true;
}

/** The folder of a project a file is in; see `pageRoot`. */
type FindRoot = (slug: string, file: BrowserFile) => Promise<string>;

let findRoot: FindRoot = async () => {
  throw new PageFileError("missing");
};

/** Main's answer to where a project's files are: set once, as the app starts. */
export function setPageRoot(find: FindRoot): void {
  findRoot = find;
}

/** The watch of each file's folder: as long as its tab. */
const watches = new WeakMap<Guest, Watch>();

function letGo(guest: Guest): void {
  watches.get(guest)?.close();
  watches.delete(guest);
  if (guest.grant) dropGrant(guest.grant.id);
  guest.grant = null;
}

/**
 * Show a file of the tab's project (FE-290), found and checked here.
 *
 * Only for a tab the user opened it in from the app: this is what makes a
 * grant, and nothing a page or an agent does gets here.
 */
export async function openFile(guest: Guest, file: BrowserFile): Promise<void> {
  const { contents } = guest;
  guest.file = file;
  guest.asked = true;
  try {
    if (guest.slug === null) throw new PageFileError("missing");
    const root = await findRoot(guest.slug, file);
    const { grant, url } = await grantFile(root, file, contents.id);
    await started(contents);
    if (contents.isDestroyed()) return dropGrant(grant.id);
    letGo(guest);
    guest.grant = grant;
    const watch = watchPageFiles(grant, () => refresh(guest, grant));
    if (watch) watches.set(guest, watch);
    go(guest, url);
  } catch (error) {
    if (contents.isDestroyed()) return;
    // No folder to look in reads the same: the file is not there.
    guest.problem = {
      kind: "file",
      code: error instanceof PageFileError ? error.problem : "missing",
    };
    report(guest);
  }
}

/**
 * Wait for a new tab's blank page: it is still on its way when the tab is
 * named, and a load begun before it is there may be dropped for it.
 */
async function started(contents: WebContents): Promise<void> {
  if (contents.isDestroyed() || !contents.isLoading()) return;
  await new Promise<void>((resolve) => {
    contents.once("did-stop-loading", () => resolve());
    contents.once("destroyed", () => resolve());
  });
}

/** A file of the page was written: show it, unless the tab is elsewhere. */
function refresh(guest: Guest, grant: Grant): void {
  const { contents, failedUrl, problem } = guest;
  if (contents.isDestroyed() || problem?.kind === "crashed") return;
  if (grantOf(failedUrl ?? contents.getURL()) !== grant) return;
  // A new page would end the Pick in the user's hand.
  if (guest.cancelPick) setTimeout(() => refresh(guest, grant), 500);
  else reload(guest);
}

/** Load the page again; one that never loaded, from its address. */
export function reload(guest: Guest, fresh = false): void {
  const { contents, failedUrl } = guest;
  if (guest.file && !guest.grant) void openFile(guest, guest.file);
  else if (failedUrl) void contents.loadURL(failedUrl).catch(() => {});
  else if (fresh) contents.reloadIgnoringCache();
  else if (grantOf(contents.getURL())) void reloadInPlace(contents);
  else contents.reload();
}

/** Go to `url`, which the caller checked. A failure shows in the tab. */
export function go(guest: Guest, url: string): void {
  void guest.contents.loadURL(url).catch(() => {});
}

onDownloadRefused((contents) => {
  const guest = guests.get(contents.id);
  if (guest) sendTo(guest.host, browserChannels.downloadRefused, null);
});

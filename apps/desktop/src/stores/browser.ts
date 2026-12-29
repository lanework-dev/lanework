// The web pages of the side panel's Browser tabs (FE-286), as main reports
// them. The tabs themselves are in `side-pane.ts`; the pages are main's.
import { create } from "zustand";
import {
  type BrowserFile,
  type BrowserPage,
  isPageUrl,
  isSameFile,
} from "#/../shared/browser";
import type {
  AgentCursor,
  AgentTab,
  BrowserAgent,
} from "#/../shared/browser-agent";
import { findDesktopSurface } from "#/server/desktop";
import { useBoard } from "./board";
import { type HandedPick, mainComposer } from "./composer-handoff";
import { useFiles } from "./files";
import { notify } from "./notify";
import { browserTabs, useSidePane } from "./side-pane";

interface BrowserState {
  /** By tab key; none for a tab that never had a page. */
  pages: Record<string, BrowserPage | undefined>;
  /** The tab whose place is on screen: its page is drawn over it. */
  shown: string | null;
  /** The tab whose page Pick waits on. */
  picking: string | null;
  /** What was picked in `tab` with no chat beside it: which one is asked. */
  picked: (HandedPick & { tab: string }) | null;
  /** The tab whose new page takes the keys: its address was just typed. */
  focusing: string | null;
  /** By tab key: the chat whose agent has it (BE-77). */
  agents: Record<string, BrowserAgent | undefined>;
  /** By tab key: where that agent's cursor stands, while it works (FE-287). */
  cursors: Record<string, AgentCursor | undefined>;
  /** The profile is being cleared: no tab has a page meanwhile. */
  clearing: boolean;
  /** Moves when the profile was cleared: every page is made again. */
  epoch: number;
}

export const useBrowser = create<BrowserState>(() => ({
  pages: {},
  shown: null,
  picking: null,
  picked: null,
  focusing: null,
  agents: {},
  cursors: {},
  clearing: false,
  epoch: 0,
}));

/** The host of `url`, as it really is (punycode), or null. */
export function pageHost(url: string | null | undefined): string | null {
  return url && isPageUrl(url) ? new URL(url).host : null;
}

export function setPage(tab: string, page: BrowserPage): void {
  // A late report must not bring back a closed page, nor a closed tab's.
  if (useBrowser.getState().clearing) return;
  if (!browserTabs(useSidePane.getState()).some(({ key }) => key === tab))
    return;
  useBrowser.setState(({ pages }) => ({ pages: { ...pages, [tab]: page } }));
  // Crashed, or never loaded: there is nothing to point at.
  if (page.problem) dropCursor(tab);
}

function dropCursor(tab: string): void {
  useBrowser.setState((state) => {
    if (!state.cursors[tab]) return state;
    const { [tab]: _was, ...cursors } = state.cursors;
    return { cursors };
  });
}

/** An agent acts at `cursor`; null for an act with no place of its own. */
export function setCursor(tab: string, cursor: AgentCursor | null): void {
  useBrowser.setState(({ agents, cursors }) => {
    if (agents[tab]?.state !== "working") return {};
    const at = cursor ?? cursors[tab] ?? { x: 0.5, y: 0.5, pressed: false };
    return { cursors: { ...cursors, [tab]: at } };
  });
}

/** What main says of the agent that has `tab`; null once none does. */
export function setAgent(tab: string, agent: BrowserAgent | null): void {
  useBrowser.setState(({ agents }) => {
    const { [tab]: _was, ...rest } = agents;
    return { agents: agent ? { ...rest, [tab]: agent } : rest };
  });
  if (agent?.state !== "working") dropCursor(tab);
}

/** Make the tab an agent of `project` asked for, blank: main takes it from there. */
export function openAgentTab({ project, id }: AgentTab): void {
  const found = useBoard
    .getState()
    .projects.find((entry) => (entry.id ?? entry.slug) === project);
  if (found) useSidePane.getState().addAgentTab(found.slug, id);
}

/** Go to `url` in `tab`, which makes its page when it has none yet. */
export function navigateTab(tab: string, url: string): void {
  useBrowser.setState({ focusing: tab });
  if (!useBrowser.getState().pages[tab]) {
    useSidePane.getState().setBrowserPage(tab, url);
    return;
  }
  void findDesktopSurface("browser")
    ?.navigate(tab, url)
    .catch(() => {});
}

/** Close a Browser tab: its page ends, and the chat beside it has the keys. */
export function closePage(tab: string): void {
  useSidePane.getState().closeTab(tab);
  mainComposer()?.focus();
}

/** Show a port of this project: in the tab that has it, else in a new one. */
export function openPort(port: number): void {
  const pane = useSidePane.getState();
  if (!pane.slug) return;
  const { pages } = useBrowser.getState();
  const origin = `http://localhost:${port}`;
  const open = pane.tabs.find(
    (tab) =>
      tab.kind === "browser" &&
      (pages[tab.key]?.url ?? tab.url ?? "").startsWith(`${origin}/`),
  );
  if (open) pane.selectTab(open.key);
  else pane.openBrowser(pane.slug, `${origin}/`);
}

/** Show a project's file as a page (FE-290): in the tab that has it, else in a new one. */
export function openPageFile(slug: string, file: BrowserFile): void {
  const pane = useSidePane.getState();
  const { pages } = useBrowser.getState();
  const open = pane.tabs.find((tab) => {
    if (tab.kind !== "browser" || tab.slug !== slug) return false;
    // Where the tab is now, which a link may have changed.
    const page = pages[tab.key];
    const has = page ? page.file : tab.file;
    return has ? isSameFile(has, file) : false;
  });
  if (open) pane.selectTab(open.key);
  else pane.openBrowserFile(slug, file);
}

/**
 * Show the code of a page's file, in a tab beside it.
 *
 * @param inMain The Files page is in the main view: it shows it, not a tab.
 */
export async function openPageCode(
  slug: string,
  { folder, conversation, path }: BrowserFile,
  inMain: boolean,
): Promise<void> {
  const pane = useSidePane.getState();
  if (folder === "session") {
    if (conversation) pane.openSessionFile(slug, conversation, path);
    return;
  }
  const linked =
    folder > 0
      ? (await findDesktopSurface("projects")?.folder.list(slug))?.[folder]
      : undefined;
  const at = linked && { index: folder, path: linked.path };
  useFiles.getState().reveal(slug, path, { folder: at });
  if (!inMain) pane.openFile(slug, path, at);
}

/**
 * Pick an element of `tab`'s page into the chat beside it. With none beside
 * it, the element waits as `picked`: the tab asks which chat it is for.
 */
export async function pickInto(tab: string): Promise<void> {
  const surface = findDesktopSurface("browser");
  if (!surface) return;
  if (useBrowser.getState().picking === tab) return surface.cancelPick(tab);
  // The page takes the keys too, so Esc reaches it.
  useBrowser.setState({ picking: tab, focusing: tab, picked: null });
  try {
    const picked = await surface.pick(tab);
    if (!picked) return;
    const picture = new File([new Uint8Array(picked.png)], "element.png", {
      type: "image/png",
    });
    const { hints } = picked;
    // Asked now, not before: the chat may have closed, or opened, while the
    // pointer was over the page.
    if (mainComposer()?.pick(picture, hints)) return;
    // Its tab may be gone too, and the question with it.
    if (useBrowser.getState().shown === tab)
      useBrowser.setState({ picked: { tab, picture, hints } });
  } catch (error) {
    console.error("Pick could not read the page", error);
    notify("error", "Could not pick that element", { project: null });
  } finally {
    useBrowser.setState(({ picking }) =>
      picking === tab ? { picking: null } : {},
    );
  }
}

/**
 * The profile is being cleared, its pages closed, or no longer is: each tab
 * then opens the page it was at again.
 */
export function setClearing(on: boolean): void {
  const { clearing, pages, epoch } = useBrowser.getState();
  if (clearing === on) return;
  const pane = useSidePane.getState();
  for (const tab of browserTabs(pane)) {
    const page = pages[tab.key];
    if (page?.file) pane.setBrowserPage(tab.key, page.file);
    else if (isPageUrl(page?.url)) pane.setBrowserPage(tab.key, page.url);
  }
  useBrowser.setState({
    clearing: on,
    pages: {},
    picking: null,
    picked: null,
    epoch: epoch + 1,
  });
}

/** Forget every cookie, sign-in and stored file of the pages, and say how it went. */
export async function clearBrowsingData(): Promise<void> {
  const surface = findDesktopSurface("browser");
  if (!surface || useBrowser.getState().clearing) return;
  // At once: main's own word of it comes a moment later.
  setClearing(true);
  try {
    await surface.clear();
    notify("success", "Browsing data cleared", { project: null });
  } catch (error) {
    console.error("Unable to clear the browsing data", error);
    notify("error", "Could not clear the browsing data", {
      description: "Some of it may still be there. Try again.",
      project: null,
    });
  }
  // Main says so too, unless it never got to it.
  setClearing(false);
}

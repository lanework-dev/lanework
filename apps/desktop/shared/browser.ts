// The Browser tab (FE-286): a web page in the side panel, in a profile of its
// own. Main owns every page (`electron/main/browser/`); the window only says
// which tab should do what, and draws what main tells it.

import type { AgentCursor, AgentTab, BrowserAgent } from "./browser-agent";
import type { PickHints } from "./pick";

/** The pages' one profile, apart from Lanework's own session. */
export const BROWSER_PARTITION = "persist:lanework-browser";

export const browserChannels = {
  attach: "browser:attach",
  navigate: "browser:navigate",
  act: "browser:act",
  pick: "browser:pick",
  cancelPick: "browser:cancel-pick",
  clear: "browser:clear",
  setProject: "browser:set-project",
  watch: "browser:watch",
  control: "browser:control",
  refName: "browser:ref-name",
  agentsAllowed: "browser:agents-allowed",
  allowAgents: "browser:allow-agents",
  /** Main → renderer. */
  page: "browser:page",
  openTab: "browser:open-tab",
  key: "browser:key",
  pressed: "browser:pressed",
  downloadRefused: "browser:download-refused",
  clearing: "browser:clearing",
  agent: "browser:agent",
  agentTab: "browser:agent-tab",
  agentCursor: "browser:agent-cursor",
} as const;

export const BROWSER_ACTIONS = ["back", "forward", "reload", "stop"] as const;
export type BrowserAction = (typeof BROWSER_ACTIONS)[number];

/** Why a tab shows no page. */
export interface BrowserProblem {
  /** `file`: a project's file, whose `code` is `missing` or `refused`. */
  kind: "certificate" | "failed" | "crashed" | "file";
  /** Chromium's name for it, such as `ERR_CONNECTION_REFUSED`. */
  code: string;
}

/**
 * A project's file shown as a page (FE-290), as the window names it. Main finds
 * the folder; the address it serves the page at never leaves main.
 */
export interface BrowserFile {
  /** A linked folder's index, or `"session"` for `conversation`'s worktree. */
  folder: number | "session";
  conversation?: string;
  /** Relative to that folder's repository. */
  path: string;
}

/** Whether the Browser tab can show `path` as a page. */
export function isPageFile(path: string): boolean {
  return /\.html?$/i.test(path);
}

export function isSameFile(a: BrowserFile, b: BrowserFile): boolean {
  return (
    a.folder === b.folder &&
    a.conversation === b.conversation &&
    a.path === b.path
  );
}

/**
 * `value` from the window as a file.
 *
 * @throws When it is not one. Whether it is there is asked later.
 */
export function parseBrowserFile(value: unknown): BrowserFile {
  const { folder, conversation, path } = (value ?? {}) as Partial<BrowserFile>;
  if (typeof path !== "string" || !path || path.length > 4096)
    throw new Error("A file is required");
  if (folder === "session" && typeof conversation === "string")
    return { folder, conversation, path };
  if (typeof folder !== "number" || !Number.isInteger(folder) || folder < 0)
    throw new Error("That is not one of this project's folders");
  return { folder, path };
}

/** What a tab's page is, for its toolbar and its name. */
export interface BrowserPage {
  /** Empty for a project's file: `file` says which. */
  url: string;
  file: BrowserFile | null;
  /** Text from the page: one capped line. */
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  problem: BrowserProblem | null;
}

/** An element picked on a page: its picture and what is known of it. */
export interface BrowserPick {
  png: Uint8Array;
  hints: PickHints;
}

/**
 * The app's keys a page never gets, by `KeyboardEvent.key`. Reload, back and
 * forward are not here: main does those to the page itself.
 */
export const BROWSER_APP_KEYS = ["l", "w", "t", "k", "p", "o", "n"] as const;
export type BrowserAppKey = (typeof BROWSER_APP_KEYS)[number];

/** Which tab a page is in. */
export interface BrowserAttach {
  /** The side panel's key of the tab. */
  tab: string;
  /** The project whose panel has it. */
  slug: string;
  /** That project's key, as its conversations and terminals are filed. */
  project: string;
  /** The element's `getWebContentsId()`. */
  contentsId: number;
  /** The project's file a blank page is to show (FE-290). */
  file?: BrowserFile | null;
}

export interface DesktopBrowserApi {
  /** Name the page in a `<webview>` this window made. */
  attach: (page: BrowserAttach) => Promise<BrowserPage>;
  /** Rejects for anything but an http(s) address without credentials. */
  navigate: (tab: string, url: string) => Promise<void>;
  act: (tab: string, action: BrowserAction) => Promise<void>;
  /** Let the user pick an element of the page; null when they cancel. */
  pick: (tab: string) => Promise<BrowserPick | null>;
  cancelPick: (tab: string) => Promise<void>;
  /** Forget every cookie, login and stored file of the pages' profile. */
  clear: () => Promise<void>;
  /** The project on screen, where a link may open a tab; null for none. */
  setProject: (slug: string | null) => Promise<void>;
  /**
   * The tab whose page is on screen, or null: only there does an agent wait
   * for its cursor. `still` is the user's wish for reduced motion.
   */
  watch: (tab: string | null, still: boolean) => Promise<void>;
  /** Take the page from the agent that uses the tab, or hand it back. */
  control: (tab: string, taken: boolean) => Promise<void>;
  /**
   * What the control `ref` was as the permission card `card` came up, such as
   * `the button "Save"`; null when no page was read to say.
   */
  refName: (
    conversation: string,
    ref: string,
    card: string,
  ) => Promise<string | null>;
  /** Whether agents may use this project's own pages (BE-77). */
  agentsAllowed: () => Promise<boolean>;
  allowAgents: (on: boolean) => Promise<void>;
  onPage: (listener: (tab: string, page: BrowserPage) => void) => () => void;
  /** A link, or a page's pop-up, wants a new tab in this project. */
  onOpenTab: (listener: (slug: string, url: string) => void) => () => void;
  /** One of {@link BROWSER_APP_KEYS}, pressed with ⌘ in the page. */
  onKey: (listener: (tab: string, key: BrowserAppKey) => void) => () => void;
  /** The mouse went down in the page, which this document never sees. */
  onPressed: (listener: () => void) => () => void;
  onDownloadRefused: (listener: () => void) => () => void;
  /**
   * True as the profile starts to be cleared, its pages closed; false once
   * that is over, done or failed: open them anew.
   */
  onClearing: (listener: (on: boolean) => void) => () => void;
  /** Which chat's agent has a tab, and how; null once none does. */
  onAgent: (
    listener: (tab: string, agent: BrowserAgent | null) => void,
  ) => () => void;
  /** An agent needs a tab: a blank one, which main then takes. */
  onAgentTab: (listener: (tab: AgentTab) => void) => () => void;
  /**
   * Where an agent acts on its page. Null for an act with no place: its cursor
   * stays where it is, or stands in the middle.
   */
  onAgentCursor: (
    listener: (tab: string, cursor: AgentCursor | null) => void,
  ) => () => void;
}

/** An address a tab may show: http(s), with no user or password in it. */
export function isPageUrl(value: unknown): value is string {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password
  );
}

/** The longest address the user or a link may give. */
const ADDRESS_MAX = 4096;

const LOCAL =
  /^(?:localhost|[\w-]+(?:\.[\w-]+)*\.localhost|127\.0\.0\.1|\[::1\])$/i;

/** Whether `url` is a page of this machine, which has no use for https. */
export function isLocalPage(url: URL): boolean {
  return LOCAL.test(url.hostname);
}

/**
 * What was typed in the address bar, as an address: https for a bare host,
 * http for this machine's own.
 *
 * NOTE: No search engine: what is no address is null, and sent nowhere.
 */
export function parseAddress(typed: string): string | null {
  const text = typed.trim();
  if (!text || text.length > ADDRESS_MAX || /\s/.test(text)) return null;
  if (/^https?:\/\//i.test(text))
    return isPageUrl(text) ? new URL(text).href : null;
  // `host`, `host:port` or `host/path`. Another scheme never looks like one:
  // what follows its colon is no port.
  const host = /^(\[[\da-f:]+\]|[^/?#:@[\]\\]+)(?::\d{1,5})?(?=[/?#]|$)/i.exec(
    text,
  )?.[1];
  if (!host) return null;
  const local = LOCAL.test(host);
  if (!local && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    // A word is not a host: a real one ends in a domain that has a letter.
    if (!/\.[^.\d][^.]*\.?$/.test(host)) return null;
  }
  const url = `${local ? "http" : "https"}://${text}`;
  return isPageUrl(url) ? new URL(url).href : null;
}

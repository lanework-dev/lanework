// What an agent may do with a page of its project's own server in the Browser
// tab (BE-77): the three actions, how each is read, and what the window is
// told. Where an agent may be is main's (`electron/main/browser/agent.ts`).
import { isLocalPage, isPageUrl, parseAddress } from "./browser";
import type { ConversationAgent } from "./conversation";
import { ControlInputError } from "./orchestration";

/** Env: `1` on a process whose lanework-control offers the browser tools. */
export const BROWSER_TOOLS_ENV = "LANEWORK_CONTROL_BROWSER";

export const BROWSER_ACTION_NAMES = [
  "browser.open",
  "browser.look",
  "browser.act",
] as const;
export type BrowserToolAction = (typeof BROWSER_ACTION_NAMES)[number];

export function isBrowserAction(value: unknown): value is BrowserToolAction {
  return (BROWSER_ACTION_NAMES as readonly unknown[]).includes(value);
}

/** Which of them the tool `name` of a chat is: `open`, `look` or `act`. */
export function browserTool(name: string): string | null {
  return (
    /^mcp__lanework_control__browser_(open|look|act)$/.exec(name)?.[1] ?? null
  );
}

export const PAGE_ACTS = ["press", "type", "key", "choose", "scroll"] as const;
export type PageAct = (typeof PAGE_ACTS)[number];

/** The longest text one `type` puts in a field. */
export const TYPE_MAX = 2_000;
/** The longest text a look waits for. */
export const WAIT_TEXT_MAX = 200;

export interface BrowserToolInputs {
  "browser.open": { url: string };
  "browser.look": { picture: boolean; waitFor?: string; gone: boolean };
  "browser.act": { do: PageAct; ref?: string; text?: string };
}

/** What every browser action answers. */
export interface BrowserToolResult {
  /** What the agent reads. What a page said is inside its `<page>` marks. */
  text: string;
  /** The page as a picture, when asked for: base64. */
  picture?: { data: string; mimeType: "image/jpeg" | "image/png" };
}

/**
 * `value` as an address an agent may open, or null: a page on this machine,
 * by one of the names that can mean nothing else.
 */
export function agentAddress(value: unknown): string | null {
  const url = typeof value === "string" ? parseAddress(value) : null;
  return url && isAgentPage(url) ? url : null;
}

/** Whether a page at `url` is one an agent may see. Its port is not checked. */
export function isAgentPage(url: string): boolean {
  return isPageUrl(url) && isLocalPage(new URL(url));
}

/** The port `url` is served from. */
export function portOf(url: string): number {
  const { port, protocol } = new URL(url);
  return port ? Number(port) : protocol === "https:" ? 443 : 80;
}

const MODIFIERS = "(?:(?:Shift|Control|Alt|Meta)\\+){0,3}";
const KEYS =
  "(?:Enter|Escape|Space|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|[!-~])";
const KEY = new RegExp(`^${MODIFIERS}${KEYS}$`);

/** Whether `value` is a key `browser.act` can press: `Enter`, `Meta+k`. */
export function isAgentKey(value: string): boolean {
  return KEY.test(value);
}

function fail(message: string): never {
  throw new ControlInputError(message);
}

function flag(value: unknown, name: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") fail(`${name} must be true or false`);
  return value;
}

type Raw = Record<string, unknown>;

/** The fields each action takes, and its input once checked. */
export const BROWSER_PARSERS: {
  [A in BrowserToolAction]: {
    fields: string[];
    parse: (input: Raw) => BrowserToolInputs[A];
  };
} = {
  "browser.open": {
    fields: ["url"],
    parse: ({ url }) => {
      const address = agentAddress(url);
      if (!address)
        fail(
          "url must be a page on this machine: localhost:<port>/path, *.localhost, 127.0.0.1 or [::1]. Other sites are the user's alone.",
        );
      return { url: address };
    },
  },
  "browser.look": {
    fields: ["picture", "waitFor", "gone"],
    parse: (input) => {
      const out: BrowserToolInputs["browser.look"] = {
        picture: flag(input.picture, "picture"),
        gone: flag(input.gone, "gone"),
      };
      if (input.waitFor !== undefined) {
        if (typeof input.waitFor !== "string" || !input.waitFor.trim())
          fail("waitFor must be a text of the page");
        if (input.waitFor.length > WAIT_TEXT_MAX)
          fail(`waitFor is longer than ${WAIT_TEXT_MAX} characters`);
        out.waitFor = input.waitFor.trim();
      } else if (out.gone) fail("gone goes with waitFor");
      return out;
    },
  },
  "browser.act": {
    fields: ["do", "ref", "text"],
    parse: (input) => {
      const act = input.do as PageAct;
      if (!PAGE_ACTS.includes(act))
        fail(`do must be one of ${PAGE_ACTS.join(", ")}`);
      const out: BrowserToolInputs["browser.act"] = { do: act };
      if (input.ref !== undefined) {
        if (typeof input.ref !== "string" || !/^e\d{1,7}$/.test(input.ref))
          fail("ref must be one browser_look gave, such as e12");
        out.ref = input.ref;
      } else if (act === "press" || act === "type" || act === "choose")
        fail(`${act} needs a ref from browser_look`);
      if (input.text !== undefined) {
        if (typeof input.text !== "string") fail("text must be a string");
        if (input.text.length > TYPE_MAX)
          fail(`text is longer than ${TYPE_MAX} characters`);
        out.text = input.text;
      } else if (act === "type" || act === "choose" || act === "key")
        fail(`${act} needs text`);
      if (act === "key" && !isAgentKey(out.text ?? ""))
        fail(
          "text must be one key, such as Enter, Escape, ArrowDown or Meta+k. Use do: type for text.",
        );
      if (
        act === "scroll" &&
        !out.ref &&
        !["up", "down", "top", "bottom"].includes(out.text ?? "")
      )
        fail("scroll needs a ref, or text: up, down, top or bottom");
      return out;
    },
  },
};

/** The chat that uses a tab, as the tab shows it. */
export interface BrowserAgent {
  /** The CLI the chat runs on: whose name its cursor has. */
  agent: ConversationAgent;
  /** The chat's name: one capped line. */
  title: string;
  /**
   * `working`: a turn uses the page. `idle`: the chat may use it again.
   * `paused`: the user took over, until they hand it back.
   */
  state: "working" | "idle" | "paused";
}

/**
 * Where an agent's cursor stands on its page (FE-287), in shares of the
 * page's width and height: 0 to 1.
 */
export interface AgentCursor {
  x: number;
  y: number;
  /** It just pressed there. */
  pressed: boolean;
}

/** What the window needs to make an agent's tab. */
export interface AgentTab {
  /** The project's key, as its conversations are filed. */
  project: string;
  /** The tab's own id: main knows the page that comes back by it. */
  id: string;
}

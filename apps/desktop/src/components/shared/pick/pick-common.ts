// What Pick (FE-280) and Measure Layout (FE-297) share on the page: taking the
// window's events, the element under the pointer, and what is known of it.
//
// NOTE: Loaded only behind `__LW_PICK__`, so a release does not have this file.
import type { ViewCommand } from "#/../shared/desktop";
import {
  type PickHints,
  type PickRect,
  parsePickHints,
} from "#/../shared/pick";

/**
 * Every event a menu, popover or tooltip closes on. Base UI listens on the
 * document and on the elements; the window's capture phase comes before both.
 */
const SWALLOWED = [
  "pointerdown",
  "pointerup",
  "pointermove",
  "pointerover",
  "pointerout",
  "pointerenter",
  "pointerleave",
  "pointercancel",
  "mousedown",
  "mouseup",
  "mousemove",
  "mouseover",
  "mouseout",
  "mouseenter",
  "mouseleave",
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "touchstart",
  "touchmove",
  "touchend",
  "wheel",
  "dragstart",
  "focus",
  "blur",
  "focusin",
  "focusout",
] as const;

/** One of the tools: what the View menu calls it, and its key with ⇧⌘. */
export interface Tool {
  command: ViewCommand;
  /** `KeyboardEvent.code`. */
  code: string;
}

/** The tool that has the window now. There is one at most. */
let active: { tool: Tool; stop: () => void } | null = null;

/** ⇧⌘ and the tool's key, as a browser's own "inspect element". Ctrl off macOS. */
const isShortcut = (event: KeyboardEvent, { code }: Tool) =>
  event.code === code &&
  event.shiftKey &&
  !event.altKey &&
  event.metaKey !== event.ctrlKey &&
  (event.metaKey || !navigator.userAgent.includes("Mac"));

export const isRunning = (tool: Tool): boolean => active?.tool === tool;

/** The layer a tool draws in: over all of the window, and in no one's way. */
export function newSheet(): HTMLElement {
  const own = document.createElement("div");
  // Last in the page and `no-drag`, so the title bar can be pointed at too: a
  // drag region takes the mouse before the page does.
  own.className =
    "fixed inset-0 z-[2147483647] cursor-crosshair select-none [-webkit-app-region:no-drag]";
  return own;
}

/**
 * Put `own` over the window and give every event to the tool alone, ending
 * the tool that had them.
 *
 * @param on.key A key without ⌘ or Ctrl; `ends` for the tool's own shortcut,
 * which always ends it.
 * @param on.ended The tool lost the window to another one or a reload.
 * @returns Gives the events back to the page. `own` stays, for a last word.
 */
export function takeWindow(
  tool: Tool,
  own: HTMLElement,
  on: {
    event: (event: Event) => void;
    key: (event: KeyboardEvent, ends: boolean) => void;
    ended?: () => void;
  },
): () => void {
  active?.stop();
  document.body.append(own);
  const onEvent = (event: Event) => {
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
    on.event(event);
  };
  const onKey = (event: KeyboardEvent) => {
    const ends = isShortcut(event, tool);
    // A menu item's ⌘ key still works; a plain one would act on the menu.
    if (!ends && event.key !== "Escape" && (event.metaKey || event.ctrlKey))
      return;
    event.stopImmediatePropagation();
    event.preventDefault();
    on.key(event, ends);
  };
  const release = () => {
    for (const type of SWALLOWED)
      window.removeEventListener(type, onEvent, { capture: true });
    window.removeEventListener("keydown", onKey, { capture: true });
    if (active?.tool === tool) active = null;
  };
  for (const type of SWALLOWED)
    window.addEventListener(type, onEvent, { capture: true, passive: false });
  window.addEventListener("keydown", onKey, { capture: true });
  active = {
    tool,
    stop: () => {
      release();
      own.remove();
      on.ended?.();
    },
  };
  return release;
}

/**
 * Start a tool on its shortcut and its item in the View menu, for as long as
 * the window lives: Settings is outside the app shell, and it is looked at too.
 *
 * @returns Stops listening, and the tool.
 */
export function listenForTool(tool: Tool, start: () => void): () => void {
  const onShortcut = (event: KeyboardEvent) => {
    if (isRunning(tool) || event.repeat || !isShortcut(event, tool)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    start();
  };
  window.addEventListener("keydown", onShortcut, { capture: true });
  const unlisten = window.desktop?.onViewCommand((command) => {
    if (command === tool.command && !isRunning(tool)) start();
  });
  return () => {
    if (isRunning(tool)) active?.stop();
    unlisten?.();
    window.removeEventListener("keydown", onShortcut, { capture: true });
  };
}

/** A clear sheet over the window, such as the one under an open menu. */
function isBlankSheet(element: Element): boolean {
  if (element.childElementCount || element.textContent) return false;
  const { width, height } = element.getBoundingClientRect();
  if (width < innerWidth || height < innerHeight) return false;
  const style = getComputedStyle(element);
  return (
    style.backgroundImage === "none" &&
    /^(transparent|rgba\(.*, 0\))$/.test(style.backgroundColor)
  );
}

/** The element a person means at a point: never the tool's own, nor a clear sheet. */
export function elementAt(x: number, y: number, own: Element): Element | null {
  const found = document
    .elementsFromPoint(x, y)
    .find((element) => !own.contains(element) && !isBlankSheet(element));
  if (!found) return null;
  // An icon is one thing, and a button that is only an icon is the button.
  const icon = found.closest("svg");
  const holder = icon?.parentElement;
  if (!icon || !holder) return found;
  const only = holder.childElementCount === 1 && !holder.textContent?.trim();
  return only && holder.matches("button, a, [role]") ? holder : icon;
}

/** What of `element` is on screen: not what a scrolled pane cuts off. */
export function visibleRect(element: Element): PickRect {
  const box = element.getBoundingClientRect();
  let { left, top, right, bottom } = box;
  let at: Element | null = element;
  while (at && getComputedStyle(at).position !== "fixed") {
    at = at.parentElement;
    if (!at || at === document.documentElement) break;
    if (getComputedStyle(at).overflow === "visible") continue;
    const clip = at.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  left = Math.max(left, 0);
  top = Math.max(top, 0);
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.min(right, innerWidth) - left),
    height: Math.max(0, Math.min(bottom, innerHeight) - top),
  };
}

/**
 * The element's own hints. Only `source` may come from an element around it,
 * for one a library drew with no stamp of its own.
 */
export function hintsOf(element: Element): PickHints {
  const text = [...element.childNodes]
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent ?? "")
    .join(" ");
  const attribute = (name: string) => element.getAttribute(name) ?? undefined;
  return (
    parsePickHints({
      source: element.closest("[data-lw-src]")?.getAttribute("data-lw-src"),
      slot: attribute("data-slot"),
      label: attribute("aria-label"),
      text,
      classes: attribute("class"),
      route: location.pathname,
    }) ?? {}
  );
}

/** Two frames drawn, so what was just hidden is off the screen. */
const drawn = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    // A covered window may draw no frames.
    setTimeout(resolve, 250);
  });

/**
 * Copy the part of the window at `rect` as a picked element: its picture and
 * hints, as one clipboard entry that a composer pastes. Hide what the tool drew
 * first, or it is in the picture.
 */
export async function copyElement(
  rect: PickRect,
  hints: PickHints,
): Promise<void> {
  await drawn();
  const surface = window.desktop?.pick;
  if (!surface) throw new Error("no desktop");
  await surface.copy(rect, hints);
}

// Pick's session on the page (FE-280): the hover box, and the click that
// copies. Plain DOM, not React: nothing of the app may render, take the focus
// or see an event while it runs, or an open menu would close.
//
// NOTE: Loaded only behind `__LW_PICK__`, so a release does not have this file.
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

/** How long the box says how the copy went. */
const SAID_MS = 1100;

let stop: (() => void) | null = null;

/** ⇧⌘C, a browser's own "inspect element". Ctrl off macOS. */
const isShortcut = (event: KeyboardEvent) =>
  event.code === "KeyC" &&
  event.shiftKey &&
  !event.altKey &&
  event.metaKey !== event.ctrlKey &&
  (event.metaKey || !navigator.userAgent.includes("Mac"));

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

/** The element a person means at a point: never Pick's own, nor a clear sheet. */
function elementAt(x: number, y: number, own: Element): Element | null {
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
function visibleRect(element: Element): PickRect {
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
function hintsOf(element: Element): PickHints {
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

/** Arm Pick: the next click copies what is under it. Esc cancels. */
export function startPick(): void {
  if (stop) return;
  const own = document.createElement("div");
  // Last in the page and `no-drag`, so the title bar can be picked too: a
  // drag region takes the mouse before the page does.
  own.className =
    "fixed inset-0 z-[2147483647] cursor-crosshair select-none [-webkit-app-region:no-drag]";
  const box = document.createElement("div");
  box.className =
    "border-primary bg-primary/10 pointer-events-none fixed hidden rounded-sm border-2";
  const said = document.createElement("div");
  said.setAttribute("role", "status");
  said.className =
    "bg-foreground text-background pointer-events-none fixed hidden rounded-md px-2 py-1 text-xs";
  own.append(box, said);
  document.body.append(own);

  let copying = false;
  const place = (rect: PickRect | null) => {
    box.classList.toggle("hidden", !rect);
    if (!rect) return;
    box.style.left = `${rect.x}px`;
    box.style.top = `${rect.y}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  };

  const say = (text: string, rect: PickRect) => {
    said.textContent = text;
    said.classList.remove("hidden");
    const { width, height } = said.getBoundingClientRect();
    const below = rect.y + rect.height + 6;
    said.style.left = `${Math.max(8, Math.min(rect.x, innerWidth - width - 8))}px`;
    said.style.top = `${below + height < innerHeight ? below : Math.max(8, rect.y - height - 6)}px`;
  };

  const pick = async (element: Element) => {
    copying = true;
    const rect = visibleRect(element);
    const hints = hintsOf(element);
    place(null);
    let message = "Copied";
    try {
      await drawn();
      const surface = window.desktop?.pick;
      if (!surface) throw new Error("no desktop");
      await surface.copy(rect, hints);
    } catch (error) {
      console.error("Pick could not copy", error);
      message = "Could not copy";
    }
    release();
    // The page is the user's again; only the word stays a moment.
    own.classList.add("pointer-events-none");
    say(message, rect);
    setTimeout(() => own.remove(), SAID_MS);
  };

  const onEvent = (event: Event) => {
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
    if (copying) return;
    if (event instanceof PointerEvent) {
      if (event.type === "pointermove") {
        const element = elementAt(event.clientX, event.clientY, own);
        place(element && visibleRect(element));
      } else if (event.type === "pointerout" && !event.relatedTarget)
        place(null);
      else if (event.type === "click" && event.button === 0) {
        const element = elementAt(event.clientX, event.clientY, own);
        if (element) void pick(element);
      }
    }
  };
  const onKey = (event: KeyboardEvent) => {
    const cancels = event.key === "Escape" || isShortcut(event);
    // A menu item's ⌘ key still works; a plain one would act on the menu.
    if (!cancels && (event.metaKey || event.ctrlKey)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (cancels && !copying) {
      release();
      own.remove();
    }
  };

  const release = () => {
    for (const type of SWALLOWED)
      window.removeEventListener(type, onEvent, { capture: true });
    window.removeEventListener("keydown", onKey, { capture: true });
    stop = null;
  };
  for (const type of SWALLOWED)
    window.addEventListener(type, onEvent, { capture: true, passive: false });
  window.addEventListener("keydown", onKey, { capture: true });
  stop = () => {
    release();
    own.remove();
  };
}

const onShortcut = (event: KeyboardEvent) => {
  if (stop || event.repeat || !isShortcut(event)) return;
  event.stopImmediatePropagation();
  event.preventDefault();
  startPick();
};

let unlisten: (() => void) | undefined;

/**
 * Listen for the shortcut and View › Pick an Element, for as long as the window lives: Settings is
 * outside the app shell, and its elements are picked too.
 */
export function listenForPick(): void {
  // The same function twice is one listener.
  window.addEventListener("keydown", onShortcut, { capture: true });
  unlisten ??= window.desktop?.onViewCommand((command) => {
    if (command === "pick-element") startPick();
  });
}

// A saved edit loads this file again: the old copy lets go first.
import.meta.hot?.dispose(() => {
  stop?.();
  unlisten?.();
  window.removeEventListener("keydown", onShortcut, { capture: true });
});

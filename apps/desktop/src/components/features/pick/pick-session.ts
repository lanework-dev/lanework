// Pick's session on the page (FE-280): the hover box, and the click that
// copies. Plain DOM, not React: nothing of the app may render, take the focus
// or see an event while it runs, or an open menu would close.
//
// NOTE: Loaded only behind `__LW_PICK__`, so a release does not have this file.
import type { PickRect } from "#/../shared/pick";
import {
  copyElement,
  elementAt,
  hintsOf,
  isRunning,
  listenForTool,
  newSheet,
  type Tool,
  takeWindow,
  visibleRect,
} from "#/components/shared/pick/pick-common";

const PICK: Tool = { command: "pick-element", code: "KeyC" };

/** How long the box says how the copy went. */
const SAID_MS = 1100;

/** Arm Pick: the next click copies what is under it. Esc cancels. */
export function startPick(): void {
  if (isRunning(PICK)) return;
  const own = newSheet();
  const box = document.createElement("div");
  box.className =
    "border-primary bg-primary/10 pointer-events-none fixed hidden rounded-sm border-2";
  const said = document.createElement("div");
  said.setAttribute("role", "status");
  said.className =
    "bg-foreground text-background pointer-events-none fixed hidden rounded-md px-2 py-1 text-xs";
  own.append(box, said);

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
      await copyElement(rect, hints);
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
    if (copying || !(event instanceof PointerEvent)) return;
    if (event.type === "pointermove") {
      const element = elementAt(event.clientX, event.clientY, own);
      place(element && visibleRect(element));
    } else if (event.type === "pointerout" && !event.relatedTarget) place(null);
    else if (event.type === "click" && event.button === 0) {
      const element = elementAt(event.clientX, event.clientY, own);
      if (element) void pick(element);
    }
  };
  const release = takeWindow(PICK, own, {
    event: onEvent,
    key: (event, ends) => {
      if (copying || !(ends || event.key === "Escape")) return;
      release();
      own.remove();
    },
  });
}

let unlisten: (() => void) | undefined;

/** Listen for the shortcut and View › Pick an Element. */
export function listenForPick(): void {
  unlisten ??= listenForTool(PICK, startPick);
}

// A saved edit loads this file again: the old copy lets go first. Accepted
// here, as `dispose` runs only for the module that accepts the update.
import.meta.hot?.dispose(() => unlisten?.());
import.meta.hot?.accept((next) => next?.listenForPick());

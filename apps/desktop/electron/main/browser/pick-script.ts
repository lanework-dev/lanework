// What Pick runs in a web page (FE-286). `pick.ts` sends this function's own
// text, so it may use nothing from outside itself.

/**
 * The hover box, and the click that answers.
 *
 * NOTE: It never reads a field's `.value`: what is typed, a password above
 * all, is in no hint.
 *
 * @returns The element's rectangle and hints, once the box is off the screen;
 *   null when it was called off.
 */
function pick(): Promise<unknown> {
  const world = globalThis as typeof globalThis & { __stopPick?: () => void };
  world.__stopPick?.();
  return new Promise((resolve) => {
    // A closed shadow root: the page's styles do not reach the box.
    const own = document.createElement("div");
    own.style.cssText =
      "all:initial;position:fixed;inset:0;z-index:2147483647;cursor:crosshair";
    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;display:none;box-sizing:border-box;pointer-events:none;border:2px solid #2563eb;border-radius:3px;background:rgb(37 99 235/.12)";
    own.attachShadow({ mode: "closed" }).append(box);
    // Above an open modal <dialog> too, which is in the top layer.
    own.setAttribute("popover", "manual");
    document.documentElement.append(own);
    try {
      own.showPopover();
    } catch {
      // Without it the box is only under a modal dialog.
    }

    const elementAt = (x: number, y: number) =>
      document.elementsFromPoint(x, y).find((element) => element !== own);
    const visible = (element: Element) => {
      let { left, top, right, bottom } = element.getBoundingClientRect();
      let at: Element | null = element;
      while (at && getComputedStyle(at).position !== "fixed") {
        at = at.parentElement;
        if (!at || at === document.body || at === document.documentElement)
          break;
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
    };
    const place = (element: Element | undefined) => {
      box.style.display = element ? "block" : "none";
      if (!element) return;
      const rect = visible(element);
      box.style.left = `${rect.x}px`;
      box.style.top = `${rect.y}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
    };

    const selectorOf = (element: Element) => {
      const parts: string[] = [];
      let at: Element | null = element;
      while (at && parts.length < 5) {
        if (at.id) {
          parts.unshift(`#${CSS.escape(at.id)}`);
          break;
        }
        const { localName, parentElement }: Element = at;
        const alike = [...(parentElement?.children ?? [])].filter(
          (other) => other.localName === localName,
        );
        parts.unshift(
          CSS.escape(localName) +
            (alike.length > 1 ? `:nth-of-type(${alike.indexOf(at) + 1})` : ""),
        );
        at = parentElement;
      }
      return parts.join(" > ");
    };
    // Only where a dev server already wrote it on the element or around it.
    const sourceOf = (element: Element) => {
      for (const name of [
        "data-lw-src",
        "data-tsd-source",
        "data-v-inspector",
      ]) {
        const value = element.closest(`[${name}]`)?.getAttribute(name);
        const at = /^\/?(.+?:\d+)(?::\d+)?$/.exec(value ?? "")?.[1];
        if (at) return at;
      }
      const near = element.closest("[data-inspector-relative-path]");
      return near
        ? `${near.getAttribute("data-inspector-relative-path")}:${near.getAttribute("data-inspector-line")}`
        : undefined;
    };
    const cut = (value: string | null | undefined) => value?.slice(0, 2_000);
    const hintsOf = (element: Element) => ({
      source: cut(sourceOf(element)),
      label: cut(element.getAttribute("aria-label")),
      // A <textarea>'s own text is what it held at first: a value too.
      text: element.matches("textarea, script, style")
        ? undefined
        : cut(
            [...element.childNodes]
              .filter((node) => node.nodeType === Node.TEXT_NODE)
              .map((node) => node.textContent ?? "")
              .join(" "),
          ),
      classes: cut(element.getAttribute("class")),
      tag: element.localName,
      selector: cut(selectorOf(element)),
    });

    // The window's capture phase is before anything of the page.
    const types = [
      "pointerdown pointerup pointermove pointerover pointerout pointerenter",
      "pointerleave pointercancel mousedown mouseup mousemove mouseover",
      "mouseout mouseenter mouseleave click dblclick auxclick contextmenu",
      "touchstart touchmove touchend dragstart",
    ]
      .join(" ")
      .split(" ");
    const release = () => {
      for (const type of types) removeEventListener(type, onEvent, true);
      removeEventListener("keydown", onKey, true);
      own.remove();
      world.__stopPick = undefined;
    };
    function onEvent(event: Event) {
      event.stopImmediatePropagation();
      if (event.cancelable) event.preventDefault();
      // The page can make events, but not one the browser calls trusted.
      if (!event.isTrusted || !(event instanceof PointerEvent)) return;
      const element = elementAt(event.clientX, event.clientY);
      if (event.type === "pointermove") place(element);
      else if (event.type === "pointerout" && !event.relatedTarget)
        place(undefined);
      else if (event.type === "click" && event.button === 0 && element) {
        const answer = { rect: visible(element), hints: hintsOf(element) };
        release();
        // Two frames, so the box is in no picture.
        const done = () => resolve(answer);
        requestAnimationFrame(() => requestAnimationFrame(done));
        setTimeout(done, 250);
      }
    }
    // Main sees Esc first; this is for a key that came another way.
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || !event.isTrusted) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      world.__stopPick?.();
    }
    addEventListener("keydown", onKey, true);
    for (const type of types)
      addEventListener(type, onEvent, { capture: true, passive: false });
    world.__stopPick = () => {
      release();
      resolve(null);
    };
  });
}

export const pickScript = pick.toString();

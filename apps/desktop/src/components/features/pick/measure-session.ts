// Measure Layout's session on the page (FE-297): the gaps and paddings of what
// is under the pointer, as bands across the window with their pixels at its
// side. Plain DOM and no focus, as Pick (`pick-session.ts`), so an open menu
// stays open and is measured too.
//
// NOTE: Loaded only behind `__LW_PICK__`, so a release does not have this file.
import {
  type Axis,
  type Box,
  type Distance,
  distanceOf,
  type Gap,
  gapFault,
  gapLine,
  layoutLine,
  paddingSpaces,
  pixels,
  type Space,
  sameBox,
  spread,
  textLine,
} from "#/../shared/measure";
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
import { boxOf, type Measured, measure } from "./measure-parts";

const MEASURE: Tool = { command: "measure-layout", code: "KeyL" };

/** How long the panel says how the copy went. */
const SAID_MS = 1100;
/** The page may move with no event to tell: an animation, a late picture. */
const LOOK_MS = 250;

/** A band across the window. */
interface Band extends Space {
  kind: "gap" | "padding" | "distance";
  /** Where the element is on the other axis: its hatch ends there. */
  across: [number, number];
  fault: string | null;
  /** Only between its own row's ends, and unlabelled: another row's gap. */
  short: boolean;
  /** The held element's, while the distance from it is what one looks at. */
  faint: boolean;
}

interface Mark {
  bands: Band[];
  pill: HTMLElement;
  at: number;
  size: number;
}

/** How far the window's own buttons go at its top left (macOS). */
const BUTTONS = { width: 84, height: 34 };
const EDGE = 6;

const make = (className: string, text?: string) => {
  const element = document.createElement("div");
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};

const middle = ({ from, to }: Space) => (from + to) / 2;

const tone = (band: Band) =>
  band.fault ? "text-tone-amber" : "text-tone-rose";

/** `box` as `left`, `top`, `width` and `height` of `element`. */
function put(element: HTMLElement, { left, top, right, bottom }: Box): void {
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
  element.style.width = `${right - left}px`;
  element.style.height = `${bottom - top}px`;
}

const bandBox = (space: Space, [start, end]: [number, number]): Box =>
  space.axis === "x"
    ? { left: space.from, right: space.to, top: start, bottom: end }
    : { top: space.from, bottom: space.to, left: start, right: end };

function drawBand(band: Band): HTMLElement {
  const { axis, kind } = band;
  const lines = axis === "x" ? "border-x" : "border-y";
  const look =
    kind === "padding"
      ? "bg-current/4 border-current/35 border-dashed"
      : "bg-current/12 border-current/60";
  const element = make(
    `fixed ${lines} ${look} ${tone(band)} ${band.faint || band.short ? "opacity-50" : ""}`,
  );
  element.dataset.measure = kind;
  element.dataset.axis = axis;
  element.dataset.size = pixels(band.size);
  const whole: [number, number] = [0, axis === "x" ? innerHeight : innerWidth];
  put(element, bandBox(band, band.short ? band.across : whole));
  if (kind !== "padding") return element;
  const hatch = make(
    "fixed opacity-45 bg-[repeating-linear-gradient(135deg,currentColor_0_1px,transparent_1px_5px)]",
  );
  put(hatch, bandBox(band, band.across));
  element.append(hatch);
  return element;
}

function newPill(band: Band): HTMLElement {
  const colors =
    band.kind === "padding"
      ? "bg-background text-tone-rose ring-1 ring-current"
      : band.fault
        ? "bg-tone-amber text-background"
        : "bg-tone-rose text-background";
  const pill = make(
    `fixed flex h-[18px] items-center gap-1 rounded-full px-1.5 text-[11px] leading-none font-medium whitespace-nowrap tabular-nums ${colors}`,
    `${pixels(band.size)}px`,
  );
  pill.dataset.pill = band.kind;
  if (band.fault) pill.append(make("font-normal", band.fault));
  return pill;
}

const label = (band: Band) =>
  `${band.kind} ${pixels(band.size)} ${band.fault ?? ""}`;

/**
 * The pills of `bands` on one side of the window, none over another. Bands
 * beside each other that say the same share a pill. When there are more than
 * fit, the smallest go without one until the pointer is on them.
 */
function drawPills(
  bands: readonly Band[],
  axis: Axis,
  layer: HTMLElement,
  lines: SVGElement,
  pointer: { x: number; y: number } | null,
  /** Where the row of pills at the top is. */
  top: number,
): void {
  const sorted = bands
    .filter((band) => band.axis === axis && !band.short && !band.faint)
    .sort((a, b) => middle(a) - middle(b));
  if (!sorted.length) return;
  const marks: Mark[] = [];
  for (const band of sorted) {
    const last = marks.at(-1);
    const before = last?.bands.at(-1);
    const room = axis === "x" ? 44 : 20;
    if (
      last &&
      before &&
      label(before) === label(band) &&
      middle(band) - middle(before) < room
    )
      last.bands.push(band);
    else marks.push({ bands: [band], pill: newPill(band), at: 0, size: 0 });
  }
  for (const { pill } of marks) layer.append(pill);
  for (const mark of marks) {
    const { offsetWidth, offsetHeight } = mark.pill;
    mark.size = (axis === "x" ? offsetWidth : offsetHeight) + 3;
    mark.at =
      mark.bands.reduce((sum, band) => sum + middle(band), 0) /
      mark.bands.length;
  }
  // The pills at the left start under the row at the top.
  const min =
    axis === "y" ? top + BUTTONS.height : top === EDGE ? BUTTONS.width : EDGE;
  const edge = axis === "x" ? top : EDGE;
  const max = (axis === "x" ? innerWidth : innerHeight) - EDGE;
  const on = axis === "x" ? pointer?.x : pointer?.y;
  const worth = ({ bands: [band] }: Mark) =>
    !band
      ? 0
      : on !== undefined && on >= band.from && on <= band.to
        ? Number.POSITIVE_INFINITY
        : (band.fault ? 1000 : 0) + band.size;
  let shown = marks;
  const total = () => shown.reduce((sum, { size }) => sum + size, 0);
  while (total() > max - min && shown.length > 1) {
    const least = shown.reduce((a, b) => (worth(b) < worth(a) ? b : a));
    least.pill.remove();
    shown = shown.filter((mark) => mark !== least);
  }
  const at = spread(
    shown.map((mark) => mark.at),
    shown.map(({ size }) => size),
    min,
    max,
  );
  const deep = Math.max(
    ...shown.map(({ pill }) =>
      axis === "x" ? pill.offsetHeight : pill.offsetWidth,
    ),
  );
  // The little beam of each band, clear of the longest pill.
  const beam = edge + deep + 10;
  shown.forEach(({ pill, bands: held, size }, index) => {
    const center = at[index] as number;
    const from = center - (size - 3) / 2;
    pill.style.left = `${axis === "x" ? from : edge}px`;
    pill.style.top = `${axis === "x" ? edge : from}px`;
    const out =
      edge + (axis === "x" ? pill.offsetHeight : pill.offsetWidth) + 1;
    for (const band of held) {
      const mid = middle(band);
      const path = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      const point = (along: number, off: number) =>
        axis === "x" ? `${along} ${off}` : `${off} ${along}`;
      const tie =
        held.length > 1 || Math.abs(mid - center) > 1
          ? `M${point(center, out)}L${point(mid, beam)}`
          : "";
      path.setAttribute(
        "d",
        `${tie}M${point(band.from, beam)}L${point(band.to, beam)}` +
          [band.from, band.to]
            .map((end) => `M${point(end, beam - 3)}L${point(end, beam + 3)}`)
            .join(""),
      );
      path.setAttribute("class", `${tone(band)} stroke-current fill-none`);
      lines.append(path);
    }
  });
}

/** The element's gaps and paddings as bands, in what is seen of it. */
function bandsOf(
  element: Element,
  measured: Measured,
  pointer: { x: number; y: number } | null,
): Band[] {
  const { inner, padding, gaps, box } = measured;
  const seen = visibleRect(element);
  const shows = ({ axis, from, to }: Space) =>
    axis === "x"
      ? to > seen.x && from < seen.x + seen.width
      : to > seen.y && from < seen.y + seen.height;
  const span = (axis: Axis): [number, number] =>
    axis === "x"
      ? [Math.max(box.top, seen.y), Math.min(box.bottom, seen.y + seen.height)]
      : [Math.max(box.left, seen.x), Math.min(box.right, seen.x + seen.width)];
  // Of several rows with gaps of their own, only the pointer's go across the
  // window: all of them would be a net over everything.
  const chosen = (axis: Axis): number | undefined => {
    const own = gaps.filter((gap) => gap.axis === axis);
    const at = axis === "x" ? pointer?.y : pointer?.x;
    const near = own.find(
      ({ across: [from, to] }) => at !== undefined && at >= from && at <= to,
    );
    return (near ?? own[0])?.runs[0];
  };
  const runs = { x: chosen("x"), y: chosen("y") };
  const isShort = (gap: Gap) => !gap.runs.includes(runs[gap.axis] as number);
  return [
    ...(padding ? paddingSpaces(inner, padding) : []).map(
      (space): Band => ({
        ...space,
        kind: "padding",
        across: span(space.axis),
        fault: null,
        short: false,
        faint: false,
      }),
    ),
    ...gaps.map(
      (gap): Band => ({
        ...gap,
        kind: "gap",
        fault: gapFault(gap),
        short: isShort(gap),
        faint: false,
      }),
    ),
  ].filter(shows);
}

/** The words for a distance: what is between the two, or around the inner. */
function distanceLine({ kind, spaces }: Distance): string {
  const list = (axis: Axis) =>
    spaces
      .filter((space) => space.axis === axis)
      .map(({ size }) => pixels(size))
      .join(" ");
  if (kind === "overlap") return "They overlap";
  const words = (["x", "y"] as const).flatMap((axis) =>
    list(axis) ? [`${axis} ${list(axis)}`] : [],
  );
  return words.join(", ") || (kind === "inside" ? "Same box" : "They touch");
}

/** What a person calls an element: its component's slot, or what it is. */
function nameOf(element: Element): { name: string; where: string | null } {
  const { slot, label, source } = hintsOf(element);
  return {
    name: slot ?? label ?? element.tagName.toLowerCase(),
    where: source?.split("/").pop() ?? null,
  };
}

function drawPanel(
  element: Element,
  measured: Measured,
  held: boolean,
  distance: { to: Element; line: string } | null,
  said: string | null,
): HTMLElement {
  const panel = make(
    "bg-popover text-popover-foreground ring-foreground/10 fixed flex w-60 flex-col gap-2 rounded-lg p-2.5 text-xs shadow-md ring-1",
  );
  panel.dataset.measure = "panel";
  const { name, where } = nameOf(element);
  const head = make("flex min-w-0 flex-col gap-0.5");
  head.append(make("truncate font-medium", name));
  if (where) head.append(make("text-muted-foreground truncate", where));
  const rows = make(
    "grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 tabular-nums",
  );
  const row = (term: string, value: string) =>
    rows.append(
      make("text-muted-foreground", term),
      make("wrap-anywhere", value),
    );
  const { width, height, radius, text, padding, gaps } = measured;
  row("Size", `${pixels(width)} × ${pixels(height)}`);
  if (padding?.some(Boolean)) row("Padding", padding.map(pixels).join(" "));
  if (gaps.length) row("Gap", gapLine(gaps));
  row("Radius", radius.map(pixels).join(" "));
  if (text) row("Text", textLine(text));
  panel.append(head, rows);
  if (distance) {
    const to = make("border-border flex flex-col gap-0.5 border-t pt-2");
    to.append(
      make(
        "text-muted-foreground truncate",
        `Distance to ${nameOf(distance.to).name}`,
      ),
      make("font-medium tabular-nums", distance.line),
    );
    panel.append(to);
  }
  const keys = make(
    "border-border text-muted-foreground grid grid-cols-2 gap-x-3 gap-y-1 border-t pt-2",
  );
  for (const [key, does] of [
    ["Click", held ? "let go" : "hold"],
    ["↑", "parent"],
    ["C", said ?? "copy"],
    ["Esc", held ? "let go" : "end"],
  ] as const) {
    const pair = make("flex items-center gap-1");
    pair.append(
      make(
        "bg-muted text-muted-foreground flex h-4 min-w-4 items-center justify-center rounded-xs px-1 text-[10px] font-medium",
        key,
      ),
      make(key === "C" && said ? "text-foreground" : "", does),
    );
    keys.append(pair);
  }
  panel.append(keys);
  return panel;
}

const CORNERS = ["bottom-right", "top-right", "bottom-left"] as const;

/**
 * Put the panel in a corner that is not under the pointer and, if there is
 * one, not over the element; it stays where it is while that holds.
 *
 * @returns The corner.
 */
function placePanel(
  panel: HTMLElement,
  last: string,
  pointer: { x: number; y: number } | null,
  element: Box,
): string {
  const { offsetWidth: width, offsetHeight: height } = panel;
  const at = (corner: string): Box => {
    const left = corner.endsWith("right") ? innerWidth - width - 12 : 120;
    const top = corner.startsWith("top") ? 48 : innerHeight - height - 12;
    return { left, top, right: left + width, bottom: top + height };
  };
  const meets = (a: Box, b: Box, room: number) =>
    a.left < b.right + room &&
    a.right > b.left - room &&
    a.top < b.bottom + room &&
    a.bottom > b.top - room;
  const free = (corner: string) =>
    !pointer ||
    !meets(
      at(corner),
      { left: pointer.x, right: pointer.x, top: pointer.y, bottom: pointer.y },
      32,
    );
  const order = [last, ...CORNERS];
  const corner =
    order.find((each) => free(each) && !meets(at(each), element, 4)) ??
    order.find(free) ??
    last;
  const { left, top } = at(corner);
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
  return corner;
}

/**
 * The pointed element and what is around it, each bigger than the last: a
 * parent with the same box would look as if the key did nothing.
 */
function aroundOf(element: Element): Element[] {
  const out = [element];
  let box = boxOf(element);
  for (
    let at = element.parentElement;
    at && at !== document.documentElement;
    at = at.parentElement
  ) {
    const next = boxOf(at);
    if (next.right <= next.left || next.bottom <= next.top) continue;
    if (sameBox(next, box)) continue;
    out.push(at);
    box = next;
  }
  return out;
}

/** The pane around `element` that a wheel turned by `x`, `y` would move. */
function paneFor(element: Element | null, x: number, y: number) {
  const moves = (room: number, at: number, by: number, how: string) =>
    /auto|scroll/.test(how) &&
    room > 1 &&
    (by < 0 ? at > 0 : by > 0 && at < room - 1);
  for (let at = element; at; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    if (
      moves(at.scrollHeight - at.clientHeight, at.scrollTop, y, overflowY) ||
      moves(at.scrollWidth - at.clientWidth, at.scrollLeft, x, overflowX)
    )
      return at;
  }
  return null;
}

/** Start measuring what is under the pointer, until Esc. */
export function startMeasure(): void {
  if (isRunning(MEASURE)) return;
  const own = newSheet();
  own.dataset.measure = "sheet";
  const layer = make("pointer-events-none");
  const status = make("sr-only");
  status.setAttribute("role", "status");
  own.append(layer, status);

  let pointer: { x: number; y: number } | null = null;
  let leaf: Element | null = null;
  /** How many steps out from `leaf` the arrow keys went. */
  let out = 0;
  let held: Element | null = null;
  let corner: string = CORNERS[0];
  let copying = false;
  let said: string | null = null;
  let drawn = "";

  const pointed = (): Element | null => {
    if (!leaf?.isConnected) return null;
    const around = aroundOf(leaf);
    out = Math.min(out, around.length - 1);
    return around[out] ?? leaf;
  };

  const draw = () => {
    if (copying) return;
    let now = pointer && elementAt(pointer.x, pointer.y, own);
    // An unseen input over what it looks like is not what one points at.
    while (now?.parentElement && getComputedStyle(now).opacity === "0")
      now = now.parentElement;
    if (now !== leaf) {
      leaf = now;
      out = 0;
    }
    if (held && !held.isConnected) held = null;
    const under = pointed();
    const element = held ?? under;
    const measured = element && measure(element, own);
    const to = held && under && under !== held ? under : null;
    const distance =
      to && measured ? distanceOf(measured.box, boxOf(to)) : null;
    const bands: Band[] = [];
    if (element && measured) {
      bands.push(
        ...bandsOf(element, measured, held ? null : pointer).map((band) => ({
          ...band,
          faint: Boolean(distance),
        })),
        ...(distance?.spaces ?? []).map(
          (space): Band => ({
            ...space,
            kind: "distance",
            across: [0, 0],
            fault: null,
            short: false,
            faint: false,
          }),
        ),
      );
    }
    // A look that finds nothing moved touches no DOM. Which pills there are
    // may also hang on the pointer.
    const state = JSON.stringify([
      measured,
      to && boxOf(to),
      bands,
      said,
      held !== null,
      innerWidth,
      innerHeight,
      pointer,
    ]);
    if (state === drawn) return;
    drawn = state;
    if (!element || !measured) {
      layer.replaceChildren();
      return;
    }
    const outline = make("border-tone-rose fixed border");
    put(outline, measured.box);
    outline.dataset.measure = held ? "held" : "pointed";
    const lines = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    lines.setAttribute("class", "fixed inset-0 size-full");
    const parts: Element[] = [...bands.map(drawBand), outline];
    if (to) {
      const other = make("border-tone-rose fixed border border-dashed");
      put(other, boxOf(to));
      other.dataset.measure = "pointed";
      parts.push(other);
    }
    layer.replaceChildren(...parts, lines);
    // Bands under the window's buttons (the rail's) have their pills lower,
    // beside them, rather than pushed away along the top.
    const low = bands.some(
      (band) =>
        band.axis === "x" &&
        !band.short &&
        !band.faint &&
        middle(band) < BUTTONS.width,
    );
    const top = low ? BUTTONS.height : EDGE;
    for (const axis of ["x", "y"] as const)
      drawPills(bands, axis, layer, lines, pointer, top);
    const panel = drawPanel(
      element,
      measured,
      held !== null,
      to && distance ? { to, line: distanceLine(distance) } : null,
      said,
    );
    layer.append(panel);
    corner = placePanel(panel, corner, pointer, measured.box);
  };

  /** One drawing for all that happens in a frame; a covered window has none. */
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const redraw = () => {
    if (waiting !== undefined) return;
    const run = () => {
      if (waiting === undefined) return;
      clearTimeout(waiting);
      cancelAnimationFrame(frame);
      waiting = undefined;
      draw();
    };
    waiting = setTimeout(run, 100);
    const frame = requestAnimationFrame(run);
  };

  let sayTimer: ReturnType<typeof setTimeout> | undefined;
  const copy = async () => {
    const element = held ?? pointed();
    if (!element || copying) return;
    copying = true;
    // The sheet stays, so the page sees no pointer; what is drawn on it goes.
    layer.classList.add("invisible");
    try {
      await copyElement(visibleRect(element), {
        ...hintsOf(element),
        layout: layoutLine(measure(element, own)),
      });
      said = "copied";
    } catch (error) {
      console.error("Measure Layout could not copy", error);
      said = "could not copy";
    }
    copying = false;
    layer.classList.remove("invisible");
    status.textContent = said === "copied" ? "Copied" : "Could not copy";
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => {
      said = null;
      status.textContent = "";
      redraw();
    }, SAID_MS);
    redraw();
  };

  /** One turn of the wheel stays with the pane it began on, as it does without us. */
  let pane: { element: Element | null; until: number } | null = null;
  const scroll = (event: WheelEvent) => {
    // With Ctrl it is a pinch.
    if (event.ctrlKey) return;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : 16;
    const [x, y] = [event.deltaX * unit, event.deltaY * unit];
    const now = performance.now();
    if (!pane?.element?.isConnected || now > pane.until)
      pane = {
        element: paneFor(elementAt(event.clientX, event.clientY, own), x, y),
        until: 0,
      };
    pane.until = now + 150;
    pane.element?.scrollBy({ left: x, top: y, behavior: "instant" });
  };

  const off = new AbortController();
  const clean = () => {
    off.abort();
    moved.disconnect();
    clearInterval(looking);
    clearTimeout(waiting);
    clearTimeout(sayTimer);
    waiting = undefined;
  };
  const release = takeWindow(MEASURE, own, {
    ended: clean,
    event: (event) => {
      if (event instanceof WheelEvent) {
        scroll(event);
        return;
      }
      if (!(event instanceof PointerEvent)) return;
      if (event.type === "pointermove" || event.type === "pointerover")
        pointer = { x: event.clientX, y: event.clientY };
      else if (event.type === "pointerout" && !event.relatedTarget)
        pointer = null;
      else if (event.type === "click" && event.button === 0) {
        pointer = { x: event.clientX, y: event.clientY };
        // The page may have moved since the last drawing.
        draw();
        held = held ? null : pointed();
      } else return;
      redraw();
    },
    key: (event, ends) => {
      if (ends || (event.key === "Escape" && !held)) {
        release();
        clean();
        own.remove();
        return;
      }
      if (event.key === "Escape") held = null;
      else if (event.key === "ArrowUp") out += 1;
      else if (event.key === "ArrowDown") out = Math.max(0, out - 1);
      else if (event.code === "KeyC" && !event.repeat) void copy();
      redraw();
    },
  });

  for (const type of ["scroll", "resize", "transitionend", "animationend"])
    window.addEventListener(type, redraw, {
      capture: true,
      passive: true,
      signal: off.signal,
    });
  const moved = new MutationObserver((records) => {
    if (records.some(({ target }) => !own.contains(target))) redraw();
  });
  moved.observe(document.documentElement, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  const looking = setInterval(redraw, LOOK_MS);
}

let unlisten: (() => void) | undefined;

/** Listen for the shortcut and View › Measure Layout. */
export function listenForMeasure(): void {
  unlisten ??= listenForTool(MEASURE, startMeasure);
}

// A saved edit loads this file again: the old copy lets go first.
import.meta.hot?.dispose(() => unlisten?.());

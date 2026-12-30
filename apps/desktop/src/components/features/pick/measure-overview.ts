// The overview of Measure Layout (FE-307): the spaces and sizes of every
// component in the window at once, one colour a kind, with their numbers where
// there is room. `measure-window.ts` reads the page.
//
// NOTE: Loaded only behind `__LW_PICK__`, so a release does not have this file.
import {
  type Box,
  heightOf,
  KINDS,
  type Kind,
  placeNumbers,
  type Want,
  widthOf,
} from "#/../shared/measure";
import { boxOf } from "#/components/shared/pick/measure-parts";
import { type Reading, readWindow, type Shown } from "./measure-window";

/** The least time between two readings of a page that keeps changing. */
const REST_MS = 300;
/** A reading takes at most one part in this many of the time. */
const SHARE = 20;
/** How long after the last turn of the wheel the page is still. */
const SETTLE_MS = 140;
/** What moves with no event to tell, such as an animation, is seen this late. */
const LOOK_MS = 1000;

const SVG = "http://www.w3.org/2000/svg";

/** Each kind's name and colour, here and in the panel. */
export const LOOKS: Record<Kind, { name: string; tone: string }> = {
  padding: { name: "Padding", tone: "text-tone-emerald" },
  margin: { name: "Margin", tone: "text-tone-violet" },
  gap: { name: "Gap", tone: "text-tone-rose" },
  size: { name: "Size", tone: "text-tone-blue" },
};
export const ODD_TONE = "text-tone-amber";

export const make = (className: string, text?: string) => {
  const element = document.createElement("div");
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};

/** A number's chip: `h-[13px]`, `px-[3px]` and `text-[10px]` in pixels. */
const CHIP = { height: 13, pad: 3, font: 10 };

/** How wide `text` is in a chip. All digits count as the widest one. */
function newRuler(): (text: string) => number {
  const context = document.createElement("canvas").getContext("2d");
  const widths = new Map<string, number>();
  if (context)
    context.font = `500 ${CHIP.font}px ${getComputedStyle(document.body).fontFamily}`;
  const of = (char: string) =>
    context?.measureText(char).width ?? CHIP.font * 0.7;
  const digit = Math.max(...[..."0123456789"].map(of));
  const widthOfChar = (char: string) => {
    if (/\d/.test(char)) return digit;
    const known = widths.get(char) ?? of(char);
    widths.set(char, known);
    return known;
  };
  return (text) =>
    Math.ceil(
      [...text].reduce((sum, char) => sum + widthOfChar(char), 0) +
        2 * CHIP.pad,
    );
}

/** Where on its band a number may go: the middle, then near the ends. */
const ALONG = [0.5, 1, 0, 0.75, 0.25];

function placesFor({ axis, boxes }: Shown, width: number): Want["at"] {
  const area = (box: Box) => widthOf(box) * heightOf(box);
  const box = boxes.reduce((a, b) => (area(b) > area(a) ? b : a));
  const { height } = CHIP;
  const [roomX, roomY] = [widthOf(box) - width, heightOf(box) - height];
  if (axis === null) {
    // A size is said inside its own box, or it could be any other's.
    if (roomX < 6 || roomY < 6) return [];
    const [left, right] = [box.left + 3, box.right - width - 3];
    const [top, bottom] = [box.top + 3, box.bottom - height - 3];
    return [
      { left: right, top },
      { left: right, top: bottom },
      { left, top: bottom },
      { left, top },
      { left: box.left + roomX / 2, top: box.top + roomY / 2 },
    ];
  }
  return ALONG.map((part) => {
    const inset = (room: number) =>
      room < 8 ? room / 2 : 4 + (room - 8) * part;
    return axis === "x"
      ? { left: box.left + roomX / 2, top: box.top + inset(roomY) }
      : { left: box.left + inset(roomX), top: box.top + roomY / 2 };
  });
}

/** Which numbers get the room first: the off-scale ones, a gap before a size. */
const WORTH: Record<Kind, number> = { gap: 3, margin: 2, padding: 1, size: 0 };
const worth = ({ odd, kind }: Shown) => (odd ? 10 : 0) + WORTH[kind];

/** How strong a space is drawn: room left over is the least to look at. */
const FILL = {
  said: "opacity-25",
  free: "opacity-8",
  odd: "opacity-45",
} as const;
const stateOf = ({ odd, free }: Shown): keyof typeof FILL =>
  odd ? "odd" : free ? "free" : "said";

const at = (value: number) => Math.round(value * 100) / 100;
const pathOf = (boxes: readonly Box[]) =>
  boxes
    .map(
      ({ left, top, right, bottom }) =>
        `M${at(left)} ${at(top)}H${at(right)}V${at(bottom)}H${at(left)}Z`,
    )
    .join("");

export interface Overview {
  layer: HTMLElement;
  /** The kinds turned off. */
  off: ReadonlySet<Kind>;
  /** How many spaces are off the scale, or null before the first reading. */
  odd: () => number | null;
  read: () => void;
  /** The page may have changed: read it again, soon and not too often. */
  changed: () => void;
  /** The wheel turned: draw nothing until the page is still. */
  scrolled: () => void;
  toggle: (kind: Kind) => void;
  /** Step back behind the details of one component. */
  dim: (on: boolean) => void;
  stop: () => void;
}

/**
 * @param own The tool's layer, no part of the page.
 * @param kept Where no number may go: the panel and the window's buttons.
 * @param onRead Called after each reading.
 */
export function newOverview(
  own: HTMLElement,
  kept: () => Box[],
  onRead: () => void,
): Overview {
  // Contained: what is drawn beside it never lays its numbers out again.
  const layer = make("fixed inset-0 contain-strict");
  layer.dataset.measure = "overview";
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute(
    "class",
    "fixed inset-0 size-full transition-opacity duration-150",
  );
  const numbers = make("");
  layer.append(svg, numbers);
  const off = new Set<Kind>();
  const widthOfText = newRuler();
  let reading: Reading | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When a changing page may be read again. */
  let next = 0;
  let isMoving = false;

  const paint = () => {
    if (!reading) return;
    const shown = reading.shown.filter(({ kind }) => !off.has(kind));
    const wants = [...shown]
      .sort((a, b) => worth(b) - worth(a))
      .map((each) => {
        const width = widthOfText(each.text);
        return { each, width, height: CHIP.height, at: placesFor(each, width) };
      });
    const places = placeNumbers(
      wants,
      [...reading.taken, ...kept()],
      innerWidth,
      innerHeight,
    );
    // One path for all that looks the same: it costs the window one element,
    // and boxes that meet are not darker there.
    const paths = KINDS.flatMap((kind) =>
      (["said", "free", "odd"] as const).flatMap((state) => {
        const like = shown.filter(
          (each) => each.kind === kind && stateOf(each) === state,
        );
        if (!like.length) return [];
        const path = document.createElementNS(SVG, "path");
        const tone = state === "odd" ? ODD_TONE : LOOKS[kind].tone;
        path.setAttribute(
          "class",
          `fill-current ${tone} ${kind === "size" ? "opacity-30" : FILL[state]}`,
        );
        path.setAttribute(
          "d",
          pathOf(like.flatMap((each) => each.edges ?? each.boxes)),
        );
        path.dataset.overview = kind;
        path.dataset.state = state;
        path.dataset.count = String(like.length);
        return [path];
      }),
    );
    const chips = wants.flatMap(({ each, width }, index) => {
      const at = places[index];
      if (!at) return [];
      const chip = make(
        `fixed flex h-[13px] items-center justify-center rounded-[3px] text-[10px] leading-none font-medium tabular-nums ${each.odd ? "bg-tone-amber text-background" : `bg-background/85 ${LOOKS[each.kind].tone}`}`,
        each.text,
      );
      chip.dataset.number = each.kind;
      if (each.odd) chip.dataset.odd = "";
      chip.style.left = `${at.left}px`;
      chip.style.top = `${at.top}px`;
      chip.style.width = `${width}px`;
      return [chip];
    });
    svg.replaceChildren(...paths);
    numbers.replaceChildren(...chips);
  };

  let drawn = "";
  const read = () => {
    clearTimeout(timer);
    timer = undefined;
    const start = performance.now();
    reading = readWindow(own);
    // Many changes of a page move nothing: then nothing is written.
    const state = JSON.stringify([reading.shown, reading.taken, kept()]);
    if (state !== drawn) {
      drawn = state;
      paint();
      onRead();
    }
    const now = performance.now();
    // Opening the tool takes the pointer off the page, and what only shows
    // under it fades out: the second reading does not wait for its share.
    next = now + (next ? Math.max(REST_MS, (now - start) * SHARE) : REST_MS);
    if (isMoving) {
      isMoving = false;
      layer.classList.remove("invisible");
    }
  };
  const changed = () => {
    timer ??= setTimeout(read, Math.max(0, next - performance.now()));
  };
  const looking = setInterval(() => {
    if (document.hidden || !reading) return;
    for (const [element, was] of reading.places) {
      const box = boxOf(element);
      if (
        Math.abs(box.left - was.left) +
          Math.abs(box.top - was.top) +
          Math.abs(box.right - was.right) +
          Math.abs(box.bottom - was.bottom) >
        0.5
      ) {
        changed();
        return;
      }
    }
  }, LOOK_MS);

  return {
    layer,
    off,
    odd: () => reading?.shown.filter(({ odd }) => odd).length ?? null,
    read,
    changed,
    scrolled: () => {
      isMoving = true;
      layer.classList.add("invisible");
      clearTimeout(timer);
      timer = setTimeout(read, SETTLE_MS);
    },
    toggle: (kind) => {
      if (!off.delete(kind)) off.add(kind);
      paint();
    },
    dim: (on) => {
      svg.classList.toggle("opacity-30", on);
      // A dimmed number is no number to read, only a mark on what is. Not
      // drawn at all, they also cost nothing as the pointer moves.
      numbers.classList.toggle("hidden", on);
    },
    stop: () => {
      clearTimeout(timer);
      clearInterval(looking);
    },
  };
}

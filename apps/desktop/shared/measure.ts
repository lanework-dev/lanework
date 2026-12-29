// Measure Layout (FE-297): rectangles in; gaps, paddings, distances and what
// is off the spacing scale out. Pure: the page's side is
// `src/components/features/pick/measure-session.ts`.
//
// Every number is a CSS pixel, as `getBoundingClientRect` gives it.

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** `x`: space between left and right, a vertical band. `y`: a horizontal one. */
export type Axis = "x" | "y";

/** Empty space along one axis. */
export interface Space {
  axis: Axis;
  from: number;
  to: number;
  size: number;
}

export interface Gap extends Space {
  /** The rows or columns it is in: gaps with one in common are siblings. */
  runs: number[];
  /** From where to where on the other axis its row or column goes. */
  across: [number, number];
  /** Off the spacing scale; see {@link isOffGrid}. */
  offGrid: boolean;
  /** What its sibling gaps are, when it is not the same. */
  others: number | null;
}

/** Top, right, bottom, left, in CSS's order. */
export type Sides = [number, number, number, number];

/** Layout rounds to a fraction of a pixel: this much is the same place. */
const SAME = 0.5;

const same = (a: number, b: number) => Math.abs(a - b) <= SAME + 0.01;

/** One decimal at most, and none when whole. */
export const pixels = (value: number): string =>
  String(Math.round(value * 10) / 10 || 0);

export const widthOf = (box: Box) => box.right - box.left;
export const heightOf = (box: Box) => box.bottom - box.top;

export const sameBox = (a: Box, b: Box): boolean =>
  same(a.left, b.left) &&
  same(a.top, b.top) &&
  same(a.right, b.right) &&
  same(a.bottom, b.bottom);

export const union = (a: Box, b: Box): Box => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
});

/** Where both are; null when they only touch, or not even that. */
export function overlap(a: Box, b: Box): Box | null {
  const box = {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
  return widthOf(box) > SAME && heightOf(box) > SAME ? box : null;
}

const start = (box: Box, axis: Axis) => (axis === "x" ? box.left : box.top);
const end = (box: Box, axis: Axis) => (axis === "x" ? box.right : box.bottom);
const other = (axis: Axis): Axis => (axis === "x" ? "y" : "x");

/**
 * The app's spacing has steps of 2 px under 12 px (`gap-0.5`, `gap-1.5`) and
 * of 4 px from there up. Half a pixel off is rounding.
 */
export function isOffGrid(size: number): boolean {
  const step = size < 12 - SAME ? 2 : 4;
  return !same(size, Math.round(size / step) * step);
}

/** `boxes` in groups that share no place on `axis`, in order. */
function groups(boxes: readonly Box[], axis: Axis): Box[][] {
  const out: Box[][] = [];
  let reach = Number.NEGATIVE_INFINITY;
  for (const box of [...boxes].sort(
    (a, b) => start(a, axis) - start(b, axis),
  )) {
    if (!out.length || start(box, axis) >= reach - SAME) out.push([box]);
    else out.at(-1)?.push(box);
    reach = Math.max(reach, end(box, axis));
  }
  return out;
}

/** The size most of them have; of two as common, the smaller. */
function usual(sizes: readonly number[]): number {
  let best = 0;
  let most = 0;
  for (const size of [...sizes].sort((a, b) => a - b)) {
    const count = sizes.filter((each) => same(each, size)).length;
    if (count > most) [best, most] = [size, count];
  }
  return best;
}

/**
 * The gaps between `parts`: first between the rows they make, then in each row
 * between its columns, and so on. Parts side by side are one row, so they are
 * cut the other way at once.
 *
 * - A grid's column gap is in every row and comes once, with all its `runs`.
 * - Parts that touch or overlap have no gap, and that is no sibling either.
 */
export function gapsOf(parts: readonly Box[]): Gap[] {
  const out: Gap[] = [];
  let runs = 0;
  const cut = (boxes: readonly Box[], axis: Axis): boolean => {
    const cells = groups(boxes, axis);
    if (cells.length < 2) return false;
    const run = runs++;
    const all = boxes.reduce<Box>(union, boxes[0] as Box);
    const across: Gap["across"] = [
      start(all, other(axis)),
      end(all, other(axis)),
    ];
    const spaces: Space[] = [];
    let from = Number.NaN;
    for (const cell of cells) {
      const box = cell.reduce<Box>(union, cell[0] as Box);
      const to = start(box, axis);
      if (to - from > SAME) spaces.push({ axis, from, to, size: to - from });
      from = end(box, axis);
    }
    const common = usual(spaces.map(({ size }) => size));
    for (const space of spaces) {
      const others = same(space.size, common) ? null : common;
      const twin = out.find(
        (gap) =>
          gap.axis === axis &&
          same(gap.from, space.from) &&
          same(gap.to, space.to),
      );
      if (twin) {
        twin.runs.push(run);
        twin.across = [
          Math.min(twin.across[0], across[0]),
          Math.max(twin.across[1], across[1]),
        ];
        twin.others ??= others;
      } else
        out.push({
          ...space,
          runs: [run],
          across,
          offGrid: isOffGrid(space.size),
          others,
        });
    }
    for (const cell of cells) if (cell.length > 1) cut(cell, other(axis));
    return true;
  };
  if (!cut(parts, "y")) cut(parts, "x");
  return out;
}

/**
 * The space between `box`'s sides and what is in it.
 *
 * Parts at one end of a longer box (a label in a wide row, a short list in a
 * tall pane) leave free space at the other, which is no padding: that side is
 * what its CSS says. Parts in the middle have the same space on both sides,
 * and that is what one sees as its padding.
 *
 * @param said The padding CSS gives each side, with the margin of the part there.
 */
export function paddingsOf(
  box: Box,
  parts: readonly Box[],
  said: Sides,
): Sides {
  const [first, ...rest] = parts;
  if (!first) return [0, 0, 0, 0];
  const content = rest.reduce(union, first);
  const seen: Sides = [
    content.top - box.top,
    box.right - content.right,
    box.bottom - content.bottom,
    content.left - box.left,
  ];
  return seen.map((size, side) => {
    const facing = seen[(side + 2) % 4] as number;
    const css = said[side] as number;
    const free = size > css + SAME && size > facing + 2 * SAME;
    const value = free ? css : size;
    return value > SAME ? value : 0;
  }) as Sides;
}

/** Each side's padding as the space it takes in `box`. */
export function paddingSpaces(box: Box, sides: Sides): Space[] {
  const [top, right, bottom, left] = sides;
  const spaces: Space[] = [
    { axis: "y", from: box.top, to: box.top + top, size: top },
    { axis: "x", from: box.right - right, to: box.right, size: right },
    { axis: "y", from: box.bottom - bottom, to: box.bottom, size: bottom },
    { axis: "x", from: box.left, to: box.left + left, size: left },
  ];
  return spaces.filter(({ size }) => size > 0);
}

/** {@link paddingSpaces} of one side alone, by its index in `sides`. */
export function sideSpace(
  box: Box,
  sides: Sides,
  index: number,
): Space | undefined {
  const only: Sides = [0, 0, 0, 0];
  only[index] = sides[index] as number;
  return paddingSpaces(box, only)[0];
}

/** `space` as a box that goes from `start` to `end` on the other axis. */
export const spaceBox = (space: Space, [start, end]: [number, number]): Box =>
  space.axis === "x"
    ? { left: space.from, right: space.to, top: start, bottom: end }
    : { top: space.from, bottom: space.to, left: start, right: end };

const holds = (a: Box, b: Box) =>
  a.left <= b.left + SAME &&
  a.top <= b.top + SAME &&
  a.right >= b.right - SAME &&
  a.bottom >= b.bottom - SAME;

export interface Distance {
  /** `apart`: beside each other. `inside`: one in the other, by its sides. */
  kind: "apart" | "inside" | "overlap";
  spaces: Space[];
}

/** How far `a` and `b` are from each other. */
export function distanceOf(a: Box, b: Box): Distance {
  if (holds(a, b) || holds(b, a)) {
    const [out, into] = holds(a, b) ? [a, b] : [b, a];
    return {
      kind: "inside",
      spaces: paddingSpaces(out, [
        Math.max(0, into.top - out.top),
        Math.max(0, out.right - into.right),
        Math.max(0, out.bottom - into.bottom),
        Math.max(0, into.left - out.left),
      ]).filter(({ size }) => size > SAME),
    };
  }
  const spaces: Space[] = [];
  let apart = false;
  for (const axis of ["x", "y"] as const) {
    const [first, next] = start(a, axis) <= start(b, axis) ? [a, b] : [b, a];
    const from = end(first, axis);
    const to = start(next, axis);
    if (to - from >= -SAME) apart = true;
    if (to - from > SAME) spaces.push({ axis, from, to, size: to - from });
  }
  return { kind: apart ? "apart" : "overlap", spaces };
}

/**
 * Where to put labels of `sizes` that want their middles at `at` (in order),
 * so none covers another and all stay between `min` and `max`: labels that
 * would touch become a stack, as near as can be to where they all want to be.
 */
export function spread(
  at: readonly number[],
  sizes: readonly number[],
  min: number,
  max: number,
): number[] {
  interface Stack {
    count: number;
    size: number;
    /** Where each label would have the stack start, added up. */
    wish: number;
    start: number;
  }
  const settle = (stack: Stack): Stack => ({
    ...stack,
    start: Math.max(min, Math.min(stack.wish / stack.count, max - stack.size)),
  });
  const stacks: Stack[] = [];
  at.forEach((middle, index) => {
    const size = sizes[index] as number;
    let stack = settle({ count: 1, size, wish: middle - size / 2, start: 0 });
    for (;;) {
      const above = stacks.at(-1);
      if (!above || above.start + above.size <= stack.start) break;
      stacks.pop();
      stack = settle({
        count: above.count + stack.count,
        size: above.size + stack.size,
        wish: above.wish + stack.wish - stack.count * above.size,
        start: 0,
      });
    }
    stacks.push(stack);
  });
  const out: number[] = [];
  for (const stack of stacks) {
    let from = stack.start;
    for (let left = stack.count; left > 0; left--) {
      const size = sizes[out.length] as number;
      out.push(from + size / 2);
      from += size;
    }
  }
  return out;
}

/** What is amber about a gap, in words; null when nothing is. */
export function gapFault({ offGrid, others }: Gap): string | null {
  const words = [
    ...(offGrid ? ["off grid"] : []),
    ...(others === null ? [] : [`others ${pixels(others)}`]),
  ];
  return words.length ? words.join(", ") : null;
}

/** An element's measurements. */
export interface Layout {
  width: number;
  height: number;
  /** Null for what has no parts, such as an icon. */
  padding: Sides | null;
  gaps: readonly Gap[];
  /** One number, or the four corners' when they differ. */
  radius: readonly number[];
  /** Its text, when it has some of its own. */
  text: { size: number; line: number | null; weight: string } | null;
}

/** `13/20 500`: size, line height and weight. */
export const textLine = ({ size, line, weight }: NonNullable<Layout["text"]>) =>
  `${pixels(size)}${line === null ? "" : `/${pixels(line)}`} ${weight}`;

/** The gaps in a few words: `8 8 12`, or each axis by itself. */
export function gapLine(gaps: readonly Gap[]): string {
  const list = (axis: Axis) => {
    const sizes = gaps
      .filter((gap) => gap.axis === axis)
      .sort((a, b) => a.from - b.from)
      .map(({ size }) => pixels(size));
    if (sizes.length <= 8) return sizes.join(" ");
    // A long list says which gaps it has, the most common first.
    const count = (size: string) =>
      sizes.filter((each) => each === size).length;
    const kinds = [...new Set(sizes)].sort((a, b) => count(b) - count(a));
    return `${kinds.slice(0, 8).join(" ")} (${sizes.length} gaps)`;
  };
  const [x, y] = [list("x"), list("y")];
  return x && y ? `x ${x}, y ${y}` : x || y;
}

/** `240×36, padding 8 12 8 12, gap 8 8 12, radius 8, text 13/20 500`. */
export function layoutLine(layout: Layout): string {
  const { width, height, padding, gaps, radius, text } = layout;
  const gap = gapLine(gaps);
  return [
    `${pixels(width)}×${pixels(height)}`,
    ...(padding?.some((side) => side > 0)
      ? [`padding ${padding.map(pixels).join(" ")}`]
      : []),
    ...(gap ? [`gap ${gap}`] : []),
    ...(radius.some((corner) => corner > 0)
      ? [`radius ${radius.map(pixels).join(" ")}`]
      : []),
    ...(text ? [`text ${textLine(text)}`] : []),
  ].join(", ");
}

/**
 * What the overview (FE-307) shows of every component, in the order of the
 * keys that turn each on and off, 1 to 4.
 */
export const KINDS = ["padding", "margin", "gap", "size"] as const;
export type Kind = (typeof KINDS)[number];

/** A space and what made it. */
export interface Owned extends Space {
  kind: Exclude<Kind, "size">;
}

/**
 * Share `space` out to what made it, so that no pixel of it is drawn twice.
 *
 * A space between two parts can be read as their parent's gap and as a part's
 * margin. The margin owns what CSS gives it, as that is the value to change;
 * `rest` (the parent's gap or padding) owns what is left.
 *
 * @param first The margin of the part before the space, on the side facing it.
 * @param last The same of the part after it.
 */
export function shareOut(
  space: Space,
  rest: "gap" | "padding",
  first: number,
  last: number,
): Owned[] {
  const { axis, from, to, size } = space;
  const [before, after] = [Math.max(0, first), Math.max(0, last)];
  if (before + after <= SAME) return [{ ...space, kind: rest }];
  // Margins that collapsed into each other are one, as big as the space.
  if (before + after > size + SAME) return [{ ...space, kind: "margin" }];
  const piece = (kind: Owned["kind"], start: number, end: number): Owned => ({
    kind,
    axis,
    from: start,
    to: end,
    size: end - start,
  });
  return [
    piece("margin", from, from + before),
    piece(rest, from + before, to - after),
    piece("margin", to - after, to),
  ].filter((each) => each.size > SAME);
}

/** More than this is room the layout left over, unless CSS says the number. */
const CHOSEN = 48;

/**
 * Whether `size` is room left over: a big space that CSS does not give, such
 * as what `justify-between` or an auto margin leaves. It follows the window's
 * size, and nobody chose it.
 *
 * @param said Whether CSS gives this very number.
 */
export const isFree = (size: number, said: boolean): boolean =>
  !said && size > CHOSEN;

/**
 * Whether the overview marks a space as off the scale.
 *
 * Across, a space that CSS does not give is what a line of words left of the
 * width, as beside a centred label: it changes with the words. Down, it is
 * what a chosen height leaves of a line, as in a rail row: that counts.
 */
export const isOdd = (
  { axis, size }: Pick<Space, "axis" | "size">,
  said: boolean,
): boolean =>
  isOffGrid(size) && (said || (axis === "y" && !isFree(size, said)));

/** Whether CSS gives `size` as `value`, but for rounding. */
export const isSaid = (size: number, value: number): boolean =>
  same(size, value);

/** The four edges of `box`, one pixel each and inside it. */
export const outlineOf = (box: Box): Box[] => [
  { ...box, bottom: box.top + 1 },
  { ...box, top: box.bottom - 1 },
  { ...box, top: box.top + 1, bottom: box.bottom - 1, right: box.left + 1 },
  { ...box, top: box.top + 1, bottom: box.bottom - 1, left: box.right - 1 },
];

/** `box` without what `covers` has over it, in pieces that do not overlap. */
export function cutOut(box: Box, covers: readonly Box[]): Box[] {
  let pieces = [box];
  for (const cover of covers)
    pieces = pieces.flatMap((piece) => {
      const hit = overlap(piece, cover);
      if (!hit) return [piece];
      return [
        { ...piece, bottom: hit.top },
        { ...piece, top: hit.bottom },
        { ...piece, top: hit.top, bottom: hit.bottom, right: hit.left },
        { ...piece, top: hit.top, bottom: hit.bottom, left: hit.right },
      ].filter((each) => widthOf(each) > SAME && heightOf(each) > SAME);
    });
  return pieces;
}

/** A number to write, and the places for its top left corner, best first. */
export interface Want {
  width: number;
  height: number;
  at: readonly { left: number; top: number }[];
}

/** The side of a cell of the plan {@link placeNumbers} fills in. */
const CELL = 2;

/**
 * Give each number the first of its places that is free, or none: no number
 * is over another, over anything in `taken`, or out of the window.
 *
 * @param wants The most important first: they get the room.
 */
export function placeNumbers(
  wants: readonly Want[],
  taken: readonly Box[],
  width: number,
  height: number,
): (Box | null)[] {
  // The window as a plan of small cells: a list of boxes would be gone through
  // again for every place of every number.
  const [columns, rows] = [Math.ceil(width / CELL), Math.ceil(height / CELL)];
  const plan = new Uint8Array(columns * rows);
  const cellsOf = ({ left, top, right, bottom }: Box) => ({
    x0: Math.max(0, Math.floor(left / CELL)),
    x1: Math.min(columns, Math.ceil(right / CELL)),
    y0: Math.max(0, Math.floor(top / CELL)),
    y1: Math.min(rows, Math.ceil(bottom / CELL)),
  });
  const take = (box: Box) => {
    const { x0, x1, y0, y1 } = cellsOf(box);
    if (x1 > x0)
      for (let y = y0; y < y1; y++)
        plan.fill(1, y * columns + x0, y * columns + x1);
  };
  const isFree = (box: Box) => {
    if (box.left < 0 || box.top < 0 || box.right > width || box.bottom > height)
      return false;
    const { x0, x1, y0, y1 } = cellsOf(box);
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) if (plan[y * columns + x]) return false;
    return true;
  };
  for (const box of taken) take(box);
  return wants.map((want) => {
    for (const { left, top } of want.at) {
      const box = {
        left,
        top,
        right: left + want.width,
        bottom: top + want.height,
      };
      if (!isFree(box)) continue;
      take(box);
      return box;
    }
    return null;
  });
}

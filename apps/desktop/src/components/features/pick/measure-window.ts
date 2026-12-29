// Every component seen in the window with its spaces (FE-307), read in one pass
// that writes nothing. What it finds is drawn by `measure-overview.ts`.
//
// NOTE: Loaded only behind `__LW_PICK__`, so a release does not have this file.
import {
  type Axis,
  type Box,
  cutOut,
  type Gap,
  isFree,
  isOdd,
  isSaid,
  type Kind,
  type Owned,
  outlineOf,
  overlap,
  pixels,
  sameBox,
  shareOut,
  sideSpace,
  spaceBox,
} from "#/../shared/measure";
import {
  alphaOf,
  boxOf,
  draws,
  edgesOf,
  isAuto,
  type Level,
  levelOf,
  marginOf,
  newPass,
  type Pass,
  paints,
  px,
  SIDES,
  type Side,
  WHOLE,
} from "#/components/shared/pick/measure-parts";

/** One space or size of the overview. */
export interface Shown {
  kind: Kind;
  /** Off the spacing scale. */
  odd: boolean;
  /** A big space no CSS value gives: room left over. */
  free: boolean;
  /** What its number says. */
  text: string;
  /** Null for a size. */
  axis: Axis | null;
  /** What is seen of it: less than all of it under a pane's edge or a menu. */
  boxes: Box[];
  /** What to draw of it, when that is not all of `boxes`: a size's edges. */
  edges?: Box[];
}

export interface Reading {
  shown: Shown[];
  /** Where the page has words and pictures: no number goes over them. */
  taken: Box[];
  /** Where each component was, to tell later whether anything moved. */
  places: Map<Element, Box>;
}

/** The side of an icon in a row of the app. */
const ICON = 16.5;

interface Component {
  element: Element;
  /** What of its box is on screen. */
  seen: Box;
  shown: Shown[];
  taken: Box[];
}

/** Something drawn over what is not in it: a menu, a dialog, a composer. */
interface Cover {
  element: Element;
  box: Box;
}

/** Whether one cannot see through `element`, or not well: glass counts. */
function isCover(element: Element, box: Box, pass: Pass): boolean {
  const style = pass.styleOf(element);
  // A select's list is not placed itself: what is around it is.
  const isPlaced = (each: Element | null) =>
    each && /absolute|fixed/.test(pass.styleOf(each).position);
  if (style.position === "static" && !isPlaced(element.parentElement))
    return false;
  const alpha = alphaOf(style.backgroundColor);
  if (alpha >= 0.5 || style.backdropFilter !== "none") return true;
  // A dialog's backdrop dims all that is behind it.
  if (alpha > 0 && fillsWindow(box)) return true;
  const before = getComputedStyle(element, "::before");
  return before.content !== "none" && before.backdropFilter !== "none";
}

const fillsWindow = (box: Box) =>
  box.left <= 0 &&
  box.top <= 0 &&
  box.right >= innerWidth &&
  box.bottom >= innerHeight;

/** Whether `cover` is drawn over `element` where they meet. */
function isOver(cover: Cover, { element, seen }: Component): boolean {
  const meet = overlap(cover.box, seen);
  if (!meet || cover.element.contains(element)) return false;
  if (element.contains(cover.element)) return true;
  // The page knows what is on top, whatever the z-indexes are.
  for (const hit of document.elementsFromPoint(
    (meet.left + meet.right) / 2,
    (meet.top + meet.bottom) / 2,
  )) {
    if (cover.element.contains(hit)) return true;
    if (element.contains(hit) || hit.contains(element)) return false;
  }
  return false;
}

interface Margin {
  size: number;
  /** Whether it is a value, not `auto`. */
  said: boolean;
}

/** The margins that meet in `gap`: of what is before it, and of what is after. */
function marginsIn(
  { axis, from, to, across }: Gap,
  level: Level,
  pass: Pass,
): [Margin, Margin] {
  const [start, end]: [Side, Side] =
    axis === "x" ? ["left", "right"] : ["top", "bottom"];
  const [low, high]: [Side, Side] =
    axis === "x" ? ["top", "bottom"] : ["left", "right"];
  const most = (touches: (box: Box) => boolean, side: Side): Margin => {
    let size = 0;
    let of: Element | null = null;
    for (const part of level.parts) {
      const { box } = part;
      if (!touches(box) || box[low] >= across[1] || box[high] <= across[0])
        continue;
      const margin = marginOf(part, side, pass);
      if (margin > size) [size, of] = [margin, part.element];
    }
    return { size, said: of !== null && !isAuto(of, side) };
  };
  return [
    most((box) => isSaid(box[end], from), end),
    most((box) => isSaid(box[start], to), start),
  ];
}

const newShown = (
  owned: Owned,
  across: [number, number],
  said: boolean,
): Shown => ({
  kind: owned.kind,
  odd: isOdd(owned, said),
  free: isFree(owned.size, said),
  text: pixels(owned.size),
  axis: owned.axis,
  boxes: [spaceBox(owned, across)],
});

/** The paddings of `level`, less what the margins of its parts take of them. */
function paddingsIn(level: Level, pass: Pass): Shown[] {
  const { inner, padding, css, parts } = level;
  if (!padding) return [];
  const edges = edgesOf(parts);
  // The sides stop at the top and the bottom: a corner is drawn once.
  const across = {
    x: [inner.top + padding[0], inner.bottom - padding[2]],
    y: [inner.left, inner.right],
  } as const satisfies Record<Axis, readonly [number, number]>;
  return SIDES.flatMap((side, index) => {
    const space = sideSpace(inner, padding, index);
    if (!space) return [];
    const part = edges[index];
    const margin = part ? marginOf(part, side, pass) : 0;
    const isFirst = side === "top" || side === "left";
    return shareOut(
      space,
      "padding",
      isFirst ? 0 : margin,
      isFirst ? margin : 0,
    ).map((owned) =>
      newShown(
        owned,
        [...across[space.axis]],
        owned.kind === "margin"
          ? !(part?.element && isAuto(part.element, side))
          : isSaid(owned.size, css[index] as number),
      ),
    );
  });
}

function gapsIn(level: Level, style: CSSStyleDeclaration, pass: Pass) {
  return level.gaps.flatMap((gap) => {
    const [first, last] = marginsIn(gap, level, pass);
    const css = px(gap.axis === "x" ? style.columnGap : style.rowGap);
    return shareOut(gap, "gap", first.size, last.size).map((owned) =>
      newShown(
        owned,
        gap.across,
        owned.kind === "gap"
          ? isSaid(owned.size, css)
          : (owned.from === gap.from && first.size ? first : last).said,
      ),
    );
  });
}

/**
 * Read the window.
 *
 * - A component is what is seen and has a box of its own. Text is part of what
 *   it is in, an SVG is one thing, and a wrapper as big as what is around it
 *   has no size of its own.
 * - What is as small as an icon is one: the bars it may be built of are no
 *   layout to judge.
 * - Each element gives only the spaces between itself and its parts, so none
 *   comes twice, however deep the wrappers go.
 *
 * @param own The tool's own layer.
 */
export function readWindow(own: Element): Reading {
  const all = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const pass = newPass(own, (box) => !overlap(box, all));
  const components: Component[] = [];
  const covers: Cover[] = [];
  const places = new Map<Element, Box>();

  const visit = (element: Element, clip: Box, around: Box | null) => {
    if (element === own) return;
    const style = pass.styleOf(element);
    if (style.display === "none" || style.opacity === "0") return;
    const box = boxOf(element);
    const into = (room: Box, holder: Box | null) => {
      if (element.matches(WHOLE)) return;
      for (const child of (element.shadowRoot ?? element).children)
        visit(child, room, holder);
    };
    // What has no box may still have parts with one.
    if (style.display === "contents" || box.right <= box.left) {
      into(clip, around);
      return;
    }
    if (box.bottom <= box.top) {
      if (style.overflow === "visible") into(clip, around);
      return;
    }
    const limits = style.position === "fixed" ? all : clip;
    const seen = overlap(box, limits);
    // Scrolled away, with all that is in it.
    if (!seen || Math.max(box.right - box.left, box.bottom - box.top) <= 1)
      return;
    if (style.display === "inline" && !element.matches(WHOLE)) {
      into(clip, around);
      return;
    }
    if (style.visibility !== "visible") {
      into(limits, around);
      return;
    }
    if (isCover(element, box, pass)) covers.push({ element, box: seen });
    const level = levelOf(element, pass);
    if (!level.parts.length && !draws(element, pass)) return;
    places.set(element, box);
    const isWhole =
      element.matches(WHOLE) ||
      Math.max(box.right - box.left, box.bottom - box.top) <= ICON;
    const shown = isWhole
      ? []
      : [...paddingsIn(level, pass), ...gapsIn(level, style, pass)];
    // A block of nothing but words is text: its size shows when pointed at.
    const isText =
      level.parts.every((part) => !part.element) && !paints(element, style);
    if (!(around && sameBox(around, box)) && !fillsWindow(box) && !isText)
      shown.push({
        kind: "size",
        odd: false,
        free: false,
        text: `${pixels(box.right - box.left)}×${pixels(box.bottom - box.top)}`,
        axis: null,
        boxes: [box],
        edges: outlineOf(box),
      });
    const taken =
      isWhole || !level.parts.length
        ? [box]
        : level.parts.filter((part) => !part.element).map((part) => part.box);
    components.push({ element, seen, shown, taken });
    if (isWhole) return;
    into(
      style.overflow === "visible"
        ? limits
        : (overlap(limits, level.inner) ?? seen),
      box,
    );
  };
  for (const child of document.body.children) visit(child, all, null);

  const shown: Shown[] = [];
  const taken: Box[] = [];
  for (const component of components) {
    const over = covers
      .filter((cover) => isOver(cover, component))
      .map((cover) => cover.box);
    const visible = (box: Box) => {
      const inside = overlap(box, component.seen);
      return inside ? cutOut(inside, over) : [];
    };
    for (const each of component.shown) {
      const boxes = each.boxes.flatMap(visible);
      if (!boxes.length) continue;
      const edges = each.edges?.flatMap(visible);
      shown.push({ ...each, boxes, ...(edges && { edges }) });
    }
    taken.push(...component.taken.flatMap(visible));
  }
  return { shown, taken, places };
}

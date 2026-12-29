// What Measure Layout (FE-297) measures of an element: its box, the parts one
// sees in it, and its own styles. It only reads the page; the arithmetic is in
// `shared/measure.ts`.
//
// NOTE: Loaded only behind `__LW_PICK__`, so a release does not have this file.
import {
  type Box,
  type Gap,
  gapsOf,
  heightOf,
  type Layout,
  overlap,
  paddingsOf,
  type Sides,
  sameBox,
  union,
  widthOf,
} from "#/../shared/measure";

/** One thing as far as layout goes: what is in it is not looked at. */
export const WHOLE =
  "svg, img, video, canvas, iframe, webview, input, textarea, select, progress, meter";
/** What has text that is in no node of the page. */
const FIELD =
  "textarea, select, input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file])";

/**
 * One pass over the page, in which nothing of it changes, so each element is
 * asked once. For the whole window (FE-307) an element would be asked again by
 * all that is around it.
 */
export interface Pass {
  /** The tool's own layer, which is no part of the page. */
  own: Element;
  styleOf: (element: Element) => CSSStyleDeclaration;
  /** By element: whether anything of it is seen. */
  drawn: Map<Element, boolean>;
  /**
   * Whether a box is out of the window: it counts as a part, and what is in it
   * is not looked at. A long conversation is mostly that, and asking about it
   * would lay out what `content-visibility` spares.
   */
  isAway: (box: Box) => boolean;
}

export function newPass(
  own: Element,
  isAway: Pass["isAway"] = () => false,
): Pass {
  const styles = new Map<Element, CSSStyleDeclaration>();
  return {
    own,
    isAway,
    drawn: new Map(),
    styleOf: (element) => {
      let style = styles.get(element);
      if (!style) {
        style = getComputedStyle(element);
        styles.set(element, style);
      }
      return style;
    },
  };
}

export interface Part {
  box: Box;
  /** Null for text. */
  element: Element | null;
  /** Placed by itself, over or beside the rest. */
  loose: boolean;
}

export const px = (value: string) => Number.parseFloat(value) || 0;

export const boxOf = (element: Element): Box => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return { left, top, right, bottom };
};

/** How opaque a computed colour is, from 0 to 1. */
export function alphaOf(color: string): number {
  if (color === "transparent") return 0;
  // `rgb(255, 0, 0)` ends as `rgba(255, 0, 0, 0)` does, and is a full red.
  if (color.startsWith("rgb(") && !color.includes("/")) return 1;
  const alpha = /[,/] ?([\d.]+)(%?)\)$/.exec(color);
  return alpha ? Number(alpha[1]) / (alpha[2] ? 100 : 1) : 1;
}

const isClear = (color: string) => alphaOf(color) === 0;

const hasGround = (style: CSSStyleDeclaration): boolean =>
  !isClear(style.backgroundColor) ||
  style.backgroundImage !== "none" ||
  style.boxShadow !== "none" ||
  ["top", "right", "bottom", "left"].some(
    (side) =>
      px(style.getPropertyValue(`border-${side}-width`)) > 0 &&
      !isClear(style.getPropertyValue(`border-${side}-color`)),
  );

/** Whether `element` itself leaves a mark: a ground, an edge or a shadow. */
export function paints(element: Element, style: CSSStyleDeclaration): boolean {
  return (
    element.matches(WHOLE) ||
    hasGround(style) ||
    ["::before", "::after"].some((name) => {
      const pseudo = getComputedStyle(element, name);
      const { content, display } = pseudo;
      if (display === "none" || content === "none" || content === "normal")
        return false;
      // With no words and no ground it only widens where a click counts.
      return content !== '""' || hasGround(pseudo);
    })
  );
}

/** Whether anything of `element` is seen. */
export function draws(element: Element, pass: Pass): boolean {
  const known = pass.drawn.get(element);
  if (known !== undefined) return known;
  const style = pass.styleOf(element);
  const is =
    style.display !== "none" &&
    style.visibility === "visible" &&
    style.opacity !== "0" &&
    ([...insideOf(element)].some((node) =>
      node instanceof Text
        ? node.data.trim()
        : node instanceof Element && draws(node, pass),
    ) ||
      paints(element, style));
  pass.drawn.set(element, is);
  return is;
}

const insideOf = (element: Element): NodeListOf<ChildNode> =>
  (element.shadowRoot ?? element).childNodes;

/**
 * The lines `rects` are, each as high as its line of text and not as its
 * letters: that is the box the layout gives a line, and what `items-center` or
 * a padding is measured from.
 */
function linesOf(rects: DOMRectList, lineHeight: string): Box | null {
  const line = px(lineHeight);
  let all: Box | null = null;
  for (const { left, right, top, bottom, width, height } of rects) {
    if (!width || !height) continue;
    const more = line ? (line - height) / 2 : 0;
    const box = { left, right, top: top - more, bottom: bottom + more };
    all = all ? union(all, box) : box;
  }
  return all;
}

/**
 * The parts of `element` that are seen. Text and the inline elements in it are
 * one part, a `display: contents` child is the parts in it.
 */
function collect(element: Element, out: Part[], pass: Pass): void {
  let text: Box | null = null;
  const add = (box: Box | null) => {
    if (box) text = text ? union(text, box) : box;
  };
  const flush = () => {
    if (text) out.push({ box: text, element: null, loose: false });
    text = null;
  };
  for (const node of insideOf(element)) {
    if (node instanceof Text) {
      if (!node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      add(linesOf(range.getClientRects(), pass.styleOf(element).lineHeight));
      continue;
    }
    if (!(node instanceof Element) || node === pass.own) continue;
    const style = pass.styleOf(node);
    if (style.display === "contents") {
      flush();
      collect(node, out, pass);
      continue;
    }
    if (style.display === "inline" && !node.matches(WHOLE)) {
      if (draws(node, pass))
        add(linesOf(node.getClientRects(), style.lineHeight));
      continue;
    }
    const box = boxOf(node);
    // `sr-only` is one pixel, and an empty wrapper none.
    if (Math.max(widthOf(box), heightOf(box)) <= 1) continue;
    if (Math.min(widthOf(box), heightOf(box)) <= 0) continue;
    if (!pass.isAway(box) && !draws(node, pass)) continue;
    flush();
    out.push({
      box,
      element: node,
      loose: style.position === "absolute" || style.position === "fixed",
    });
  }
  flush();
}

/** `box` without the borders of `style`. */
function inBorders(box: Box, style: CSSStyleDeclaration): Box {
  return {
    left: box.left + px(style.borderLeftWidth),
    top: box.top + px(style.borderTopWidth),
    right: box.right - px(style.borderRightWidth),
    bottom: box.bottom - px(style.borderBottomWidth),
  };
}

const paddingOf = (style: CSSStyleDeclaration): Sides => [
  px(style.paddingTop),
  px(style.paddingRight),
  px(style.paddingBottom),
  px(style.paddingLeft),
];

/** The parts of `element` that count, in its own `inner` box. */
function partsOf(
  element: Element,
  inner: Box,
  style: CSSStyleDeclaration,
  pass: Pass,
): Part[] {
  if (element.matches(FIELD)) {
    // Its text is not in the page's nodes: the room it is given stands for it.
    const [top, right, bottom, left] = paddingOf(style);
    const box = {
      left: inner.left + left,
      top: inner.top + top,
      right: inner.right - right,
      bottom: inner.bottom - bottom,
    };
    return [{ box, element: null, loose: false }];
  }
  if (element.matches(WHOLE)) return [];
  let parts: Part[] = [];
  collect(element, parts, pass);
  // What a pane or a truncated line cuts off is not seen.
  if (style.overflow !== "visible")
    parts = parts.flatMap((part) => {
      const box = overlap(part.box, inner);
      return box ? [{ ...part, box }] : [];
    });
  const placed = parts.filter(({ loose }) => !loose);
  // Loose and over the rest (a badge on a corner, a hover's ground), or over
  // everything with nothing in it: it parts nothing.
  return parts.filter(
    ({ box, element: part, loose }) =>
      !loose ||
      !(
        placed.some((each) => overlap(each.box, box)) ||
        (sameBox(union(box, inner), box) &&
          (parts.length > 1 || !part?.childElementCount))
      ),
  );
}

export type Side = "left" | "top" | "right" | "bottom";

/** The margin of `part` on one side. Text has none, and a negative one is no space. */
export const marginOf = (part: Part, side: Side, pass: Pass): number =>
  part.element
    ? Math.max(
        0,
        px(pass.styleOf(part.element).getPropertyValue(`margin-${side}`)),
      )
    : 0;

/** Whether the margin of `element` on `side` is `auto`: room, not a value. */
export const isAuto = (element: Element, side: Side): boolean =>
  element.computedStyleMap().get(`margin-${side}`)?.toString() === "auto";

/** The part nearest to each side of what `parts` are in: top, right, bottom, left. */
export function edgesOf(parts: readonly Part[]): (Part | undefined)[] {
  const at = (side: Side, sign: 1 | -1) =>
    [...parts].sort((a, b) => sign * (a.box[side] - b.box[side]))[0];
  return [at("top", 1), at("right", -1), at("bottom", -1), at("left", 1)];
}

export const SIDES = ["top", "right", "bottom", "left"] as const;

/** What CSS says keeps `parts` off the sides of what they are in. */
function saidBy(
  style: CSSStyleDeclaration,
  parts: readonly Part[],
  pass: Pass,
): Sides {
  const edges = edgesOf(parts);
  return paddingOf(style).map((size, index) => {
    const part = edges[index];
    return size + (part ? marginOf(part, SIDES[index] as Side, pass) : 0);
  }) as Sides;
}

/** One element's own spaces, before anything in it is looked through. */
export interface Level {
  inner: Box;
  parts: Part[];
  /** Null for what has no parts, such as an icon. */
  padding: Sides | null;
  /** The padding its CSS gives, with no margin of a part in it. */
  css: Sides;
  gaps: Gap[];
}

export function levelOf(element: Element, pass: Pass): Level {
  const style = pass.styleOf(element);
  const inner = inBorders(boxOf(element), style);
  const parts = partsOf(element, inner, style, pass);
  const boxes = parts.map((part) => part.box);
  return {
    inner,
    parts,
    padding: boxes.length
      ? paddingsOf(inner, boxes, saidBy(style, parts, pass))
      : null,
    css: paddingOf(style),
    gaps: gapsOf(boxes),
  };
}

/** Whether `element` has text that is its own and not its children's. */
const hasText = (element: Element) =>
  element.matches(FIELD) ||
  [...insideOf(element)].some(
    (node) => node instanceof Text && node.data.trim(),
  );

export interface Measured extends Layout {
  /** The element's own box, borders and all. */
  box: Box;
  /** What its paddings are measured from: the box in its borders. */
  inner: Box;
  /** What CSS gives each side of `inner`: paddings, and the margins of parts. */
  said: Sides;
  /** The space its own margins keep around it. */
  margin: Sides;
}

/**
 * Measure `element` as it is drawn now.
 *
 * @param own The tool's own layer, which is no part of the page.
 */
export function measure(element: Element, own: Element): Measured {
  const pass = newPass(own);
  const style = pass.styleOf(element);
  const box = boxOf(element);
  let inner = inBorders(box, style);
  let parts = partsOf(element, inner, style, pass);
  let said = saidBy(style, parts, pass);
  // A lone wrapper that only groups is looked through: one as big as what it
  // is in, or one that draws nothing itself. The parts are those in it.
  for (;;) {
    const only: Part | undefined = parts.length === 1 ? parts[0] : undefined;
    if (!only?.element || only.element.matches(WHOLE)) break;
    const wrapper = pass.styleOf(only.element);
    const room = inBorders(boxOf(only.element), wrapper);
    const fills = sameBox(only.box, inner);
    if (!fills && paints(only.element, wrapper)) break;
    const within = partsOf(only.element, room, wrapper, pass);
    if (!within.length) break;
    parts = within;
    const more = saidBy(wrapper, parts, pass);
    if (fills) {
      inner = room;
      said = more;
    } else
      said = said.map((size, side) => size + (more[side] as number)) as Sides;
  }
  const boxes = parts.map((part) => part.box);
  const width = widthOf(box);
  const height = heightOf(box);
  // `rounded-full` is a radius no box has; what is drawn is half of a side.
  const corner = (value: string) => {
    const size = value.includes("%")
      ? (px(value) / 100) * Math.min(width, height)
      : px(value);
    return Math.min(size, Math.min(width, height) / 2);
  };
  const corners = [
    corner(style.borderTopLeftRadius),
    corner(style.borderTopRightRadius),
    corner(style.borderBottomRightRadius),
    corner(style.borderBottomLeftRadius),
  ];
  const line = Number.parseFloat(style.lineHeight);
  return {
    box,
    inner,
    said,
    margin: SIDES.map((side) =>
      Math.max(0, px(style.getPropertyValue(`margin-${side}`))),
    ) as Sides,
    width,
    height,
    padding: boxes.length ? paddingsOf(inner, boxes, said) : null,
    gaps: gapsOf(boxes),
    radius: corners.every((each) => each === corners[0])
      ? corners.slice(0, 1)
      : corners,
    text: hasText(element)
      ? {
          size: px(style.fontSize),
          line: Number.isNaN(line) ? null : line,
          weight: style.fontWeight,
        }
      : null,
  };
}

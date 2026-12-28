// What Measure Layout (FE-297) measures of an element: its box, the parts one
// sees in it, and its own styles. It only reads the page; the arithmetic is in
// `shared/measure.ts`.
//
// NOTE: Loaded only behind `__LW_PICK__`, so a release does not have this file.
import {
  type Box,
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
const WHOLE =
  "svg, img, video, canvas, iframe, webview, input, textarea, select, progress, meter";
/** What has text that is in no node of the page. */
const FIELD =
  "textarea, select, input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file])";

interface Part {
  box: Box;
  /** Null for text. */
  element: Element | null;
  /** Placed by itself, over or beside the rest. */
  loose: boolean;
}

const px = (value: string) => Number.parseFloat(value) || 0;

export const boxOf = (element: Element): Box => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return { left, top, right, bottom };
};

const isClear = (color: string) =>
  color === "transparent" || /[,/] ?0\)$/.test(color);

/** Whether `element` itself leaves a mark: a ground, an edge or a shadow. */
function paints(element: Element, style: CSSStyleDeclaration): boolean {
  return (
    element.matches(WHOLE) ||
    !isClear(style.backgroundColor) ||
    style.backgroundImage !== "none" ||
    style.boxShadow !== "none" ||
    ["top", "right", "bottom", "left"].some(
      (side) =>
        px(style.getPropertyValue(`border-${side}-width`)) > 0 &&
        !isClear(style.getPropertyValue(`border-${side}-color`)),
    ) ||
    ["::before", "::after"].some((name) => {
      const { content, display } = getComputedStyle(element, name);
      return display !== "none" && content !== "none" && content !== "normal";
    })
  );
}

/** Whether anything of `element` is seen. */
function draws(element: Element): boolean {
  const style = getComputedStyle(element);
  if (
    style.display === "none" ||
    style.visibility !== "visible" ||
    style.opacity === "0"
  )
    return false;
  return (
    [...insideOf(element)].some((node) =>
      node instanceof Text ? node.data.trim() : isDrawn(node),
    ) || paints(element, style)
  );
}

const isDrawn = (node: Node) => node instanceof Element && draws(node);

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
function collect(element: Element, out: Part[], own: Element): void {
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
      add(
        linesOf(range.getClientRects(), getComputedStyle(element).lineHeight),
      );
      continue;
    }
    if (!(node instanceof Element) || node === own) continue;
    const style = getComputedStyle(node);
    if (style.display === "contents") {
      flush();
      collect(node, out, own);
      continue;
    }
    if (!draws(node)) continue;
    if (style.display === "inline" && !node.matches(WHOLE)) {
      add(linesOf(node.getClientRects(), style.lineHeight));
      continue;
    }
    const box = boxOf(node);
    // `sr-only` is one pixel, and an empty wrapper none.
    if (Math.max(widthOf(box), heightOf(box)) <= 1) continue;
    if (Math.min(widthOf(box), heightOf(box)) <= 0) continue;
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
  own: Element,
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
  collect(element, parts, own);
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

/** How far the part at each side of `parts` keeps off by its own margin. */
function marginsOf(parts: readonly Part[]): Sides {
  const at = (
    side: "left" | "top" | "right" | "bottom",
    sign: 1 | -1,
  ): number => {
    const [last] = [...parts].sort(
      (a, b) => sign * (a.box[side] - b.box[side]),
    );
    return last?.element
      ? Math.max(
          0,
          px(getComputedStyle(last.element).getPropertyValue(`margin-${side}`)),
        )
      : 0;
  };
  return [at("top", 1), at("right", -1), at("bottom", -1), at("left", 1)];
}

/** What CSS says keeps `parts` off the sides of what they are in. */
function saidBy(style: CSSStyleDeclaration, parts: readonly Part[]): Sides {
  const margins = marginsOf(parts);
  return paddingOf(style).map(
    (size, side) => size + (margins[side] as number),
  ) as Sides;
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
}

/**
 * Measure `element` as it is drawn now.
 *
 * @param own The tool's own layer, which is no part of the page.
 */
export function measure(element: Element, own: Element): Measured {
  const style = getComputedStyle(element);
  const box = boxOf(element);
  let inner = inBorders(box, style);
  let parts = partsOf(element, inner, style, own);
  let said = saidBy(style, parts);
  // A lone wrapper that only groups is looked through: one as big as what it
  // is in, or one that draws nothing itself. The parts are those in it.
  for (;;) {
    const only: Part | undefined = parts.length === 1 ? parts[0] : undefined;
    if (!only?.element || only.element.matches(WHOLE)) break;
    const wrapper = getComputedStyle(only.element);
    const room = inBorders(boxOf(only.element), wrapper);
    const fills = sameBox(only.box, inner);
    if (!fills && paints(only.element, wrapper)) break;
    const within = partsOf(only.element, room, wrapper, own);
    if (!within.length) break;
    parts = within;
    const more = saidBy(wrapper, parts);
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

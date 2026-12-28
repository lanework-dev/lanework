// Run with `bun test ./electron/main/pick/measure.test.ts` from apps/desktop.
// FE-297: the arithmetic of Measure Layout (`shared/measure.ts`). It sits here
// as `bun run test:unit` only looks under electron/.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Box,
  distanceOf,
  type Gap,
  gapFault,
  gapLine,
  gapsOf,
  isOffGrid,
  layoutLine,
  paddingSpaces,
  paddingsOf,
  pixels,
  spread,
} from "../../../shared/measure";

/** x, y, width, height. */
const box = (x: number, y: number, w: number, h: number): Box => ({
  left: x,
  top: y,
  right: x + w,
  bottom: y + h,
});
const brief = (gaps: Gap[]) =>
  gaps.map(({ axis, from, size }) => `${axis}${from}+${pixels(size)}`);

test("a row has gaps on x, a column on y, whatever the parts' sizes", () => {
  const row = [box(0, 0, 20, 20), box(28, 4, 50, 12), box(90, 0, 10, 20)];
  assert.deepEqual(brief(gapsOf(row)), ["x20+8", "x78+12"]);
  const column = [box(0, 0, 90, 20), box(10, 26, 20, 10), box(0, 42, 50, 9)];
  assert.deepEqual(brief(gapsOf(column.reverse())), ["y20+6", "y36+6"]);
});

test("a grid gives each gap once; a wrapped row gives each line its own", () => {
  const grid = [0, 60, 120].flatMap((x) =>
    [0, 40].map((y) => box(x, y, 50, 30)),
  );
  const gaps = gapsOf(grid);
  assert.deepEqual(brief(gaps), ["y30+10", "x50+10", "x110+10"]);
  assert.equal(gaps[1]?.runs.length, 2);
  assert.deepEqual(gaps[1]?.across, [0, 70]);
  const wrapped = [
    box(0, 0, 30, 20),
    box(38, 0, 60, 20),
    box(0, 28, 70, 20),
    box(78, 28, 20, 20),
  ];
  const lines = gapsOf(wrapped);
  assert.deepEqual(brief(lines), ["y20+8", "x30+8", "x70+8"]);
  assert.notDeepEqual(lines[1]?.runs, lines[2]?.runs);
});

test("columns of different heights keep their own rows", () => {
  const gaps = gapsOf([
    box(0, 0, 50, 30),
    box(0, 38, 50, 100),
    box(66, 0, 50, 70),
    box(66, 82, 50, 20),
  ]);
  assert.deepEqual(brief(gaps), ["x50+16", "y30+8", "y70+12"]);
  // Each is alone in its column, so neither is unlike the other.
  assert.deepEqual(gaps.map(gapFault), [null, null, null]);
});

test("parts that touch or overlap have no gap, and nothing has none", () => {
  assert.deepEqual(gapsOf([box(0, 0, 10, 10), box(0, 10.4, 10, 10)]), []);
  assert.deepEqual(gapsOf([box(0, 0, 10, 10), box(5, 5, 10, 10)]), []);
  assert.deepEqual(gapsOf([]), []);
  assert.deepEqual(gapsOf([box(0, 0, 10, 10)]), []);
});

test("off the grid: steps of 2 under 12 px, of 4 above, half a pixel free", () => {
  for (const size of [2, 4, 6, 7.6, 8.5, 10, 11.6, 12, 12.5, 16, 63.5, 64])
    assert.equal(isOffGrid(size), false, String(size));
  for (const size of [1, 3, 5, 7, 9, 11, 13, 14, 18, 22, 58])
    assert.equal(isOffGrid(size), true, String(size));
});

test("a gap unlike its siblings says what they are", () => {
  const at = (...sizes: number[]) => {
    let x = 0;
    return gapsOf([
      box(0, 0, 10, 10),
      ...sizes.map((size) => {
        x += 10 + size;
        return box(x, 0, 10, 10);
      }),
    ]).map(gapFault);
  };
  assert.deepEqual(at(8, 8, 12), [null, null, "others 8"]);
  assert.deepEqual(at(8, 8.4, 13), [null, null, "off grid, others 8"]);
  assert.deepEqual(at(13, 13), ["off grid", "off grid"]);
  // Two as common: the smaller is the rule. Touching parts are no sibling.
  assert.deepEqual(at(16, 8), ["others 8", null]);
  assert.deepEqual(at(0, 0, 8), [null]);
});

test("paddings are what is seen; free space at one end is not padding", () => {
  const card = box(0, 0, 240, 36);
  // Fills the width, in the middle of the height.
  assert.deepEqual(
    paddingsOf(card, [box(12, 8, 216, 20)], [0, 12, 0, 12]),
    [8, 12, 8, 12],
  );
  // A short label at the left: the right is its CSS padding.
  assert.deepEqual(
    paddingsOf(card, [box(12, 8, 60, 20)], [0, 12, 0, 12]),
    [8, 12, 8, 12],
  );
  assert.deepEqual(
    paddingsOf(card, [box(0, 0, 60, 36)], [0, 0, 0, 0]),
    [0, 0, 0, 0],
  );
  assert.deepEqual(paddingsOf(card, [], [4, 4, 4, 4]), [0, 0, 0, 0]);
  assert.deepEqual(paddingSpaces(card, [8, 12, 0, 0]), [
    { axis: "y", from: 0, to: 8, size: 8 },
    { axis: "x", from: 228, to: 240, size: 12 },
  ]);
});

test("distance: gaps when apart, four insets when inside", () => {
  const a = box(0, 0, 100, 50);
  assert.deepEqual(distanceOf(a, box(124, 60, 10, 10)), {
    kind: "apart",
    spaces: [
      { axis: "x", from: 100, to: 124, size: 24 },
      { axis: "y", from: 50, to: 60, size: 10 },
    ],
  });
  assert.equal(distanceOf(a, box(100, 0, 9, 9)).kind, "apart");
  assert.equal(distanceOf(a, box(90, 40, 50, 50)).kind, "overlap");
  const inside = distanceOf(box(10, 5, 60, 40), a);
  assert.equal(inside.kind, "inside");
  assert.deepEqual(
    inside.spaces.map(({ size }) => size),
    [5, 30, 5, 10],
  );
});

test("labels that would collide are stacked where they want to be", () => {
  assert.deepEqual(spread([50, 100], [20, 20], 0, 200), [50, 100]);
  assert.deepEqual(spread([50, 54], [20, 20], 0, 200), [42, 62]);
  assert.deepEqual(
    spread([2, 4, 190, 199], [20, 20, 20, 20], 0, 200),
    [10, 30, 170, 190],
  );
  const at = spread([50, 55, 60, 62, 90], [18, 30, 18, 18, 18], 0, 400);
  const sizes = [18, 30, 18, 18, 18];
  for (let i = 1; i < at.length; i++)
    assert.ok(
      (at[i] as number) - (at[i - 1] as number) >=
        ((sizes[i] as number) + (sizes[i - 1] as number)) / 2 - 0.001,
    );
});

test("the line Pick carries", () => {
  assert.equal(
    layoutLine({
      width: 240,
      height: 36.04,
      padding: [8, 12, 8, 12],
      gaps: gapsOf([
        box(0, 0, 10, 10),
        box(18, 0, 10, 10),
        box(36, 0, 10, 10),
        box(58, 0, 10, 10),
      ]),
      radius: [8],
      text: { size: 13, line: 20, weight: "500" },
    }),
    "240×36, padding 8 12 8 12, gap 8 8 12, radius 8, text 13/20 500",
  );
  assert.equal(
    layoutLine({
      width: 16,
      height: 16.25,
      padding: null,
      gaps: [],
      radius: [0],
      text: null,
    }),
    "16×16.3",
  );
  const grid = [0, 60].flatMap((x) => [0, 40].map((y) => box(x, y, 50, 30)));
  assert.equal(gapLine(gapsOf(grid)), "x 10, y 10");
  let y = 0;
  const list = [box(0, 0, 9, 9)];
  for (const size of [20, ...Array<number>(9).fill(12)]) {
    y += 9 + size;
    list.push(box(0, y, 9, 9));
  }
  assert.equal(gapLine(gapsOf(list)), "12 20 (10 gaps)");
});

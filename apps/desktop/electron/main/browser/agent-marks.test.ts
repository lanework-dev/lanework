// The refs on an agent's picture (BE-81).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { drawCanvas, drawRefs, type Pixels } from "./agent-marks";

const blank = (width: number, height: number): Pixels => ({
  data: Buffer.alloc(width * height * 4, 255),
  width,
  height,
});
/** What was drawn on, as `x,y` of each pixel that is not white any more. */
const drawn = ({ data, width }: Pixels) => {
  const out: { x: number; y: number }[] = [];
  for (let at = 0; at < data.length; at += 4)
    if (data[at] !== 255)
      out.push({ x: (at / 4) % width, y: Math.floor(at / 4 / width) });
  return out;
};

describe("the canvas under a page", () => {
  it("shows where the page drew nothing, and nowhere else", () => {
    // Clear, half a black, and a colour of the page's own.
    const pixels = [0, 0, 0, 0, 0, 0, 0, 128, 48, 32, 16, 255];
    const under = (dark: boolean) => {
      const data = Buffer.from(pixels);
      assert.equal(drawCanvas({ data, width: 3, height: 1 }, dark), true);
      return [...data];
    };
    assert.deepEqual(
      under(false),
      [255, 255, 255, 255, 127, 127, 127, 255, 48, 32, 16, 255],
    );
    assert.deepEqual(
      under(true),
      [18, 18, 18, 255, 9, 9, 9, 255, 48, 32, 16, 255],
    );
    assert.equal(drawCanvas(blank(2, 2), false), false);
  });
});

describe("a ref on a picture", () => {
  it("frames its control, its label right above", () => {
    const picture = blank(200, 100);
    drawRefs(picture, [
      { ref: "e1", x: 0.5, y: 0.5, width: 0.25, height: 0.2 },
    ]);
    const at = drawn(picture);
    assert.ok(at.some(({ x, y }) => x === 100 && y === 50));
    assert.ok(at.some(({ x, y }) => x === 149 && y === 69));
    // Nothing of the control itself is drawn on.
    assert.ok(!at.some(({ x, y }) => x > 100 && x < 149 && y > 50 && y < 69));
    assert.ok(at.every(({ x, y }) => x >= 100 && x < 150 && y > 28 && y < 70));
  });

  it("stays on the picture, whatever the page measured", () => {
    const picture = blank(60, 40);
    const before = picture.data.length;
    drawRefs(picture, [
      { ref: "e123456", x: 0.95, y: 0, width: 4, height: 9 },
      { ref: "e2", x: -3, y: -3, width: 1, height: 1 },
    ]);
    assert.equal(picture.data.length, before);
    assert.ok(drawn(picture).length > 0);
  });

  it("does not put one label over another while there is room", () => {
    const alone = blank(300, 200);
    const box = { x: 0.4, y: 0.5, width: 0.1, height: 0.1 };
    drawRefs(alone, [{ ref: "e1", ...box }]);
    const both = blank(300, 200);
    drawRefs(both, [
      { ref: "e1", ...box },
      { ref: "e2", ...box },
    ]);
    // The first label reads as it did alone.
    for (const { x, y } of drawn(alone))
      assert.notEqual(both.data[(y * 300 + x) * 4], 255);
  });
});

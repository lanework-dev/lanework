// Where an agent's cursor may be drawn (FE-287): the numbers are a page's.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cursorAt } from "./cursor";

describe("a point a page measured", () => {
  it("is a share of the page's own size", () => {
    assert.deepEqual(cursorAt({ x: 50, y: 300, width: 200, height: 400 }), {
      x: 0.25,
      y: 0.75,
    });
    assert.deepEqual(cursorAt({ x: 0, y: 400, width: 200, height: 400 }), {
      x: 0,
      y: 1,
    });
  });

  it("is dropped when it is no number, or not in the page", () => {
    const page = { x: 1, y: 1, width: 10, height: 10 };
    for (const value of [
      null,
      undefined,
      "1,1",
      {},
      { ...page, x: Number.NaN },
      { ...page, y: Number.POSITIVE_INFINITY },
      { ...page, x: "1" },
      { ...page, x: -1 },
      { ...page, y: 11 },
      { ...page, width: 0 },
      { ...page, height: -10 },
      { ...page, width: Number.POSITIVE_INFINITY },
    ])
      assert.equal(cursorAt(value), null, JSON.stringify(value));
  });
});

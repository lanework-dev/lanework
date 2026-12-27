// The picture of a picked element: of the window (FE-280), or of a web page in
// the Browser tab (FE-286).
import { type NativeImage, nativeImage, type Rectangle } from "electron";
import { PASTE_MAX } from "../../../shared/conversation";
import type { PickRect } from "../../../shared/pick";

/**
 * The part of the window `value` names, in the window's own points.
 *
 * NOTE: `capturePage` takes window points, not the page's CSS pixels: at a
 * zoom of 1.25 a CSS pixel is 1.25 of them. The display's scale is its own
 * business; a Retina capture only has more pixels.
 *
 * @throws When it is not a rectangle with some part inside the window.
 */
export function windowRect(
  value: unknown,
  zoom: number,
  [width, height]: number[],
): Rectangle {
  const rect = value as Partial<PickRect> | null;
  const sides = [rect?.x, rect?.y, rect?.width, rect?.height];
  if (!sides.every((side) => typeof side === "number" && Number.isFinite(side)))
    throw new Error("Pick needs a rectangle");
  const [x, y, w, h] = sides as [number, number, number, number];
  // Rounded inwards: a point shared with the page around it is left out. The
  // slack keeps a whole number whole after the multiplication.
  const inner = (from: number, size: number, limit: number) => {
    const start = Math.max(0, Math.ceil(from * zoom - 0.01));
    const end = Math.min(limit, Math.floor((from + size) * zoom + 0.01));
    if (size <= 0 || start >= limit || (from + size) * zoom <= 0)
      throw new Error("That element is not in the window");
    return [start, Math.max(1, end - start)] as const;
  };
  const [left, wide] = inner(x, w, width ?? 0);
  const [top, high] = inner(y, h, height ?? 0);
  return { x: left, y: top, width: wide, height: high };
}

/** `image` as a PNG at its full pixels, made smaller until a chat takes it. */
export function pngOf(image: NativeImage): Buffer {
  let png = image.toPNG({
    scaleFactor: Math.max(1, ...image.getScaleFactors()),
  });
  while (png.length > PASTE_MAX) {
    const full = nativeImage.createFromBuffer(png);
    png = full
      .resize({ width: Math.max(1, Math.floor(full.getSize().width * 0.75)) })
      .toPNG();
  }
  return png;
}

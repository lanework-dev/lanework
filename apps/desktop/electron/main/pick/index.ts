// Pick (FE-280): copy one element of the window as a picture and its hints.
//
// NOTE: Dev and the Preview only. The release's renderer is built without
// Pick, and this refuses there too, whatever asks.
import {
  app,
  BrowserWindow,
  ClipboardItem,
  clipboard,
  type NativeImage,
  nativeImage,
  type Rectangle,
  type WebContents,
} from "electron";
import { PASTE_MAX } from "../../../shared/conversation";
import {
  type PickHints,
  type PickRect,
  parsePickHints,
  pickChannels,
  pickHtml,
  pickText,
} from "../../../shared/pick";
import { isPreview } from "../channel";
import { handle } from "../ipc";
import { arity } from "../ipc-args";

/** Whether this build may copy an element: any but the packaged release. */
export function pickAllowed(): boolean {
  return !app.isPackaged || isPreview();
}

/**
 * The part of the window `value` names, in the window's own points.
 *
 * NOTE: `capturePage` takes window points, not the page's CSS pixels: at a
 * zoom of 1.25 a CSS pixel is 1.25 of them. The display's scale is its own
 * business; a Retina capture only has more pixels.
 *
 * @throws When it is not a rectangle with some part inside the window.
 */
function windowRect(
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
function pngOf(image: NativeImage): Buffer {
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

async function copy(
  sender: WebContents,
  rect: unknown,
  hints: PickHints,
): Promise<void> {
  const window = BrowserWindow.fromWebContents(sender);
  if (!window) throw new Error("That window is closed");
  const image = await sender.capturePage(
    windowRect(rect, sender.getZoomFactor(), window.getContentSize()),
  );
  if (image.isEmpty()) throw new Error("The picture came out empty");
  // The keys are fixed here, never the page's: a clipboard type is a
  // capability (`text/uri-list` would write files).
  await clipboard.write([
    new ClipboardItem({
      "image/png": new Blob([new Uint8Array(pngOf(image))], {
        type: "image/png",
      }),
      "text/html": pickHtml(hints),
      "text/plain": pickText(hints),
    }),
  ]);
}

/** Register `pick.copy`, on the asking window only. */
export function registerPick(devUrl: string | undefined): void {
  handle(pickChannels.copy, devUrl, (args, sender) => {
    if (!pickAllowed()) throw new Error("Pick is not part of this build");
    const [rect, value] = arity(args, 2);
    const hints = parsePickHints(value);
    if (!hints) throw new Error("Pick needs at least one hint");
    return copy(sender, rect, hints);
  });
}

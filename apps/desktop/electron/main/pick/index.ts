// Pick (FE-280): copy one element of the window as a picture and its hints.
//
// NOTE: Dev and the Preview only. The release's renderer is built without
// Pick, and this refuses there too, whatever asks.
import {
  app,
  BrowserWindow,
  ClipboardItem,
  clipboard,
  type WebContents,
} from "electron";
import {
  type PickHints,
  parsePickHints,
  pickChannels,
  pickHtml,
  pickText,
} from "../../../shared/pick";
import { isPreview } from "../channel";
import { handle } from "../ipc";
import { arity } from "../ipc-args";
import { pngOf, windowRect } from "./picture";

/** Whether this build may copy an element: any but the packaged release. */
export function pickAllowed(): boolean {
  return !app.isPackaged || isPreview();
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

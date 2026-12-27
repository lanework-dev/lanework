// Pick on a web page (FE-286): the same idea as FE-280, in a page main does
// not trust. The script runs in an isolated world, so the page's own code
// cannot call it or read its answer; what it answers is text from outside.
import { BrowserWindow } from "electron";
import { type BrowserPick, isPageUrl } from "../../../shared/browser";
import { type PickRect, parsePickHints } from "../../../shared/pick";
import { pngOf, windowRect } from "../pick/picture";
import type { Guest } from "./guests";
import { pickScript } from "./pick-script";

/** Ours alone: 0 is the page's world and 999 is a preload's. */
const WORLD = 1286;

/** Run `code` in Pick's world of the page. */
function run(guest: Guest, code: string): Promise<unknown> {
  return guest.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);
}

/** The page's address without what may hold a secret: its query and hash. */
function pageAddress(value: string): string | undefined {
  if (!isPageUrl(value)) return undefined;
  const { origin, pathname } = new URL(value);
  return origin + pathname;
}

/**
 * Let the user click an element of the page.
 *
 * @returns null when they press Esc, the page goes elsewhere or it closes.
 */
export async function pickOn(guest: Guest): Promise<BrowserPick | null> {
  guest.cancelPick?.();
  const { contents, host } = guest;
  let cancel = () => {};
  const cancelled = new Promise<null>((resolve) => {
    cancel = () => resolve(null);
  });
  guest.cancelPick = cancel;
  try {
    contents.focus();
    const answer = await Promise.race([
      run(guest, `(${pickScript})()`),
      cancelled,
    ]);
    if (typeof answer !== "object" || answer === null) return null;
    const { rect, hints } = answer as { rect?: PickRect; hints?: object };
    const known = parsePickHints({
      ...hints,
      route: undefined,
      page: pageAddress(contents.getURL()),
    });
    if (!known) return null;
    const window = BrowserWindow.fromWebContents(host);
    if (!window) return null;
    const image = await contents.capturePage(
      windowRect(rect, contents.getZoomFactor(), window.getContentSize()),
    );
    if (image.isEmpty()) throw new Error("The picture came out empty");
    return { png: new Uint8Array(pngOf(image)), hints: known };
  } finally {
    if (guest.cancelPick === cancel) guest.cancelPick = null;
    if (!contents.isDestroyed() && !contents.isCrashed())
      void run(guest, "globalThis.__stopPick?.()").catch(() => {});
  }
}

// Where a page is scrolled to, kept over a reload (FE-290): in Electron 44 a
// page of our scheme starts at its top again.
import type { WebContents } from "electron";

/** Apart from Pick's, an agent's and the page's own. */
const WORLD = 1290;
/** A page too busy to say is loaded again without. */
const ASK_MS = 250;

/** What runs in the page: sent as its own text, so it uses nothing outside. */
function scrollBack(x: number, y: number): void {
  const until = Date.now() + 3_000;
  let over = false;
  const stop = () => {
    over = true;
  };
  // The user's own scroll wins.
  for (const type of ["wheel", "keydown", "mousedown", "touchstart"])
    addEventListener(type, stop, { once: true, capture: true, passive: true });
  const step = () => {
    if (over) return;
    // Again until all of it is there: a picture still to come moves the rest.
    scrollTo({ left: x, top: y, behavior: "instant" });
    if (document.readyState !== "complete" || Math.abs(scrollY - y) > 1)
      if (Date.now() < until) setTimeout(step, 50);
  };
  step();
}

/** Load the page again, and scroll it back to where it is. */
export async function reloadInPlace(contents: WebContents): Promise<void> {
  const before = contents.getURL();
  const at: unknown = await Promise.race([
    contents
      .executeJavaScriptInIsolatedWorld(WORLD, [{ code: "[scrollX, scrollY]" }])
      .catch(() => null),
    new Promise((resolve) => setTimeout(resolve, ASK_MS, null)),
  ]);
  // It went somewhere else meanwhile: that load is the newer wish.
  if (contents.isDestroyed() || contents.getURL() !== before) return;
  const [x, y] = Array.isArray(at) ? at.map(Number) : [];
  if (x !== undefined && y !== undefined && (x > 0 || y > 0))
    contents.once("dom-ready", () => {
      if (contents.getURL() !== before) return;
      void contents
        .executeJavaScriptInIsolatedWorld(WORLD, [
          { code: `(${scrollBack})(${x}, ${y})` },
        ])
        .catch(() => {});
    });
  contents.reload();
}

// The macOS notification of each prompt a phone sent that waits on the Mac
// (FE-281): shown when the prompt starts to wait, closed when it stops,
// however that came about (answered in the window or on another banner,
// expired, revoked, gateway off, quit).
import type { HeldView } from "./held";

export interface HeldBanners {
  /** The prompts that wait now, after every change. Never throws. */
  changed(list: readonly HeldView[]): void;
}

/**
 * @param show Notify of one prompt, once. `signal` is aborted when it no
 *   longer waits: close the notification, or do not show it.
 */
export function createHeldBanners(
  show: (send: HeldView, signal: AbortSignal) => Promise<void>,
): HeldBanners {
  const waiting = new Map<string, AbortController>();
  return {
    changed(list) {
      const ids = new Set(list.map((send) => send.id));
      for (const [id, controller] of waiting) {
        if (ids.has(id)) continue;
        waiting.delete(id);
        controller.abort();
      }
      for (const send of list) {
        if (waiting.has(send.id)) continue;
        const controller = new AbortController();
        waiting.set(send.id, controller);
        // The island asks too, so a notification that fails costs nothing.
        void show(send, controller.signal).catch(() => {});
      }
    },
  };
}

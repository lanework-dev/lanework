// How the prompts held for each device ended (BE-74), kept so a phone that
// was away hears it on its next `hello` (contract 0.15.0, `send_state`).
//
// NOTE: Memory only, and never the prompt's text. It ends with the app run:
// a phone that sees a new `epoch` treats a prompt still open as unknown.
import type { SendStateEvent } from "@lanework/contracts";

/** How long an ended prompt is kept, per the contract. */
export const SEND_STATES_MS = 24 * 60 * 60_000;
/** Ended prompts kept per device; the oldest goes first. */
export const SEND_STATES_PER_DEVICE = 200;

export interface SendStates {
  add(deviceId: string, event: SendStateEvent): void;
  /** What is kept for `deviceId`, oldest first. */
  list(deviceId: string): SendStateEvent[];
  /** Forget one device's, or every device's when `deviceId` is null. */
  forget(deviceId: string | null): void;
}

export function createSendStates(now: () => number = Date.now): SendStates {
  const kept = new Map<string, { at: number; event: SendStateEvent }[]>();

  /** The device's entries still within the 24 hours. */
  function fresh(deviceId: string) {
    const since = now() - SEND_STATES_MS;
    const entries = (kept.get(deviceId) ?? []).filter(
      (entry) => entry.at > since,
    );
    if (entries.length > 0) kept.set(deviceId, entries);
    else kept.delete(deviceId);
    return entries;
  }

  return {
    add(deviceId, event) {
      const entries = [...fresh(deviceId), { at: now(), event }];
      kept.set(deviceId, entries.slice(-SEND_STATES_PER_DEVICE));
    },
    list: (deviceId) => fresh(deviceId).map((entry) => entry.event),
    forget(deviceId) {
      if (deviceId === null) kept.clear();
      else kept.delete(deviceId);
    },
  };
}

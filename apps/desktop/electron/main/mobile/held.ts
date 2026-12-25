// Prompts a phone sent that wait on the Mac (BE-39 slice 4): the device's
// "Sending requires approval on the Mac" switch is on, so the prompt is held
// in main until the person clicks Allow or Deny, as a pairing request is
// (`pairing.ts`).
//
// NOTE: The phone is told `held: true` at once. One that named
// `sessions.send_state` also gets the prompt's id and hears how it ended
// (BE-74, `HeldDeps.ended`); an older one learns from the transcript. The text
// lives only in memory here, for at most `ttlMs`; it is never audited.
import type { SendState } from "@lanework/contracts";
import type { AuditEntry } from "./audit";
import type { HeldResult } from "./audit-detail";

/** How long a prompt waits for an answer. */
export const HELD_TTL_MS = 120_000;
/** Prompts one device may have waiting, and all devices together. */
export const HELD_PER_DEVICE = 5;
export const HELD_TOTAL = 20;

export interface HeldInput {
  deviceId: string;
  deviceName: string;
  /** The project as the device's share record names it. */
  project: string;
  projectName: string;
  conversation: string;
  /** The whole prompt: sent on Allow, never shown or audited in full. */
  text: string;
  /** The command's idempotency key, for the audit row only. */
  clientId: string;
  /** The phone was given the prompt's id, so it hears how it ended. */
  tell: boolean;
}

/** What the Mac's window sees of a held prompt. */
export interface HeldView {
  id: string;
  deviceId: string;
  deviceName: string;
  project: string;
  projectName: string;
  conversation: string;
  preview: string;
  expiresAt: number;
}

export interface HeldDeps {
  /** Send an allowed prompt; throws when it can no longer go. */
  deliver: (input: HeldInput) => Promise<void>;
  audit: (entry: AuditEntry) => void;
  /** Held prompt `id` ended, for an input with `tell`; not for `forget`. */
  ended: (id: string, input: HeldInput, state: SendState) => void;
  /** Tell the windows the list changed. */
  changed: (list: HeldView[]) => void;
  /** A one-line preview of `text`. */
  preview: (text: string) => string;
  newId: () => string;
  now?: () => number;
  ttlMs?: number;
}

/** How a held send ended: the audit row's `result` (`HELD_RESULTS`). */
export type HeldEnd = HeldResult;

/** What the phone is told for each end. */
const STATES: Record<HeldEnd, SendState> = {
  allowed: "sent",
  denied: "denied",
  expired: "expired",
  dropped: "failed",
  failed: "failed",
};

export interface HeldSends {
  /** Whether `deviceId` may hold one more. */
  room(deviceId: string): boolean;
  /** @returns the held prompt's id, the contract's `sendId`. */
  hold(input: HeldInput): string;
  list(): HeldView[];
  /** @returns false when `id` is not waiting (answered, expired, dropped). */
  answer(id: string, decision: "allow" | "deny"): Promise<boolean>;
  /**
   * Drop one device's prompts, or every prompt when `deviceId` is null. The
   * phone is told `failed`.
   */
  drop(deviceId: string | null): void;
  /** As `drop`, for a revoked device: it is told nothing. */
  forget(deviceId: string | null): void;
}

interface Entry {
  view: HeldView;
  input: HeldInput;
  timer: ReturnType<typeof setTimeout>;
}

export function createHeldSends(deps: HeldDeps): HeldSends {
  const now = deps.now ?? Date.now;
  const ttl = deps.ttlMs ?? HELD_TTL_MS;
  const held = new Map<string, Entry>();

  const list = (): HeldView[] => [...held.values()].map((entry) => entry.view);
  const changed = (): void => deps.changed(list());

  /** Audit how `entry` ended and, unless `quiet`, tell its phone. */
  function finish(entry: Entry, end: HeldEnd, quiet = false): void {
    deps.audit({
      kind: "held_send_outcome",
      deviceId: entry.input.deviceId,
      project: entry.input.project,
      conversation: entry.input.conversation,
      detail: JSON.stringify({
        result: end,
        clientId: entry.input.clientId,
      }),
    });
    if (entry.input.tell && !quiet)
      deps.ended(entry.view.id, entry.input, STATES[end]);
  }

  function close(entry: Entry, end: HeldEnd, quiet = false): void {
    clearTimeout(entry.timer);
    held.delete(entry.view.id);
    finish(entry, end, quiet);
  }

  function closeAll(deviceId: string | null, quiet: boolean): void {
    let any = false;
    for (const entry of [...held.values()]) {
      if (deviceId !== null && entry.input.deviceId !== deviceId) continue;
      close(entry, "dropped", quiet);
      any = true;
    }
    if (any) changed();
  }

  return {
    room(deviceId) {
      if (held.size >= HELD_TOTAL) return false;
      let own = 0;
      for (const entry of held.values())
        if (entry.input.deviceId === deviceId) own += 1;
      return own < HELD_PER_DEVICE;
    },
    hold(input) {
      const id = deps.newId();
      const timer = setTimeout(() => {
        const entry = held.get(id);
        if (!entry) return;
        close(entry, "expired");
        changed();
      }, ttl);
      timer.unref?.();
      held.set(id, {
        input,
        timer,
        view: {
          id,
          deviceId: input.deviceId,
          deviceName: input.deviceName,
          project: input.project,
          projectName: input.projectName,
          conversation: input.conversation,
          preview: deps.preview(input.text),
          expiresAt: now() + ttl,
        },
      });
      changed();
      return id;
    },
    list,
    async answer(id, decision) {
      const entry = held.get(id);
      if (!entry) return false;
      if (decision === "deny") {
        close(entry, "denied");
        changed();
        return true;
      }
      // NOTE: Taken off the list before it is sent: a second click cannot
      // send the same prompt twice.
      let end: HeldEnd = "allowed";
      clearTimeout(entry.timer);
      held.delete(id);
      changed();
      try {
        await deps.deliver(entry.input);
      } catch {
        end = "failed";
      }
      finish(entry, end);
      return true;
    },
    drop: (deviceId) => closeAll(deviceId, false),
    forget: (deviceId) => closeAll(deviceId, true),
  };
}

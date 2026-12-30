// Each instance's quota (FE-196, FE-197/D4a): what Settings and the island
// show beside every instance. Lanework never suggests moving to another
// account (t3code's lesson): the person picks an instance themselves.
//
// NOTE: Read only when a page asks, never on a timer, and kept for
// QUOTA_TTL_MS so a panel that opens and folds does not ask again. Only
// percentages and times leave: the credential is read and used inside
// `instanceUsage`, and nothing here logs.
import type { HarnessInstance, InstanceQuota } from "../../../shared/accounts";
import { instanceUsage, SignInExpired } from "../terminal/usage";
import { recordUsage } from "../terminal/usage-history";
import { probeInstance } from "./instances";

/** How long one instance's reading is kept. */
const QUOTA_TTL_MS = 2 * 60_000;

const cache = new Map<
  string,
  { at: number; reading: Promise<InstanceQuota> }
>();
/** Accounts whose sign-in was started and that have not read since. */
const signingIn = new Set<string>();

/** `instance`'s quota windows, read with its own credential. */
export function instanceQuota(
  instance: HarnessInstance,
): Promise<InstanceQuota> {
  const hit = cache.get(instance.id);
  if (hit && Date.now() - hit.at < QUOTA_TTL_MS) return hit.reading;
  const reading = (async (): Promise<InstanceQuota> => {
    const who = await probeInstance(instance).catch(() => null);
    if (!who?.signedIn)
      return { id: instance.id, signedIn: false, windows: {}, at: Date.now() };
    let windows: InstanceQuota["windows"];
    try {
      windows = await instanceUsage(instance);
    } catch (failure) {
      return {
        id: instance.id,
        signedIn: true,
        windows: {},
        failed: failure instanceof SignInExpired ? "expired" : "failed",
        at: Date.now(),
      };
    }
    const at = Date.now();
    // FE-197: another account's readings feed the forecast island too, as
    // the default's do; the default records its own in `usage.ts`.
    if (!instance.isDefault) record(instance, windows, at);
    return { id: instance.id, signedIn: true, windows, at };
  })();
  cache.set(instance.id, { at: Date.now(), reading });
  void reading.then((quota) => {
    if (quota.signedIn && !quota.failed) signingIn.delete(instance.id);
    // The next ask reads again: a sign-in finishes in Terminal, unheard, and
    // the row must not keep what the account read as before it. Any other
    // failure is kept like a reading, so a service that is down (or says
    // "too many requests") is not asked more often.
    else if (
      (quota.failed === "expired" || signingIn.has(instance.id)) &&
      cache.get(instance.id)?.reading === reading
    )
      cache.delete(instance.id);
  });
  return reading;
}

/** Minutes in each window, as the history keys them. */
const WINDOW_MINUTES = { "five-hour": 300, weekly: 10080 } as const;

/** Record one account's reading in the usage history, once per reading. */
function record(
  instance: HarnessInstance,
  windows: InstanceQuota["windows"],
  at: number,
): void {
  const readings = (["five-hour", "weekly"] as const).flatMap((window) => {
    const read = windows[window];
    return read
      ? [
          {
            usedPercent: read.usedPercent,
            windowMinutes: WINDOW_MINUTES[window],
            resetsAt: read.resetsAt,
          },
        ]
      : [];
  });
  const agent = instance.harness;
  // Antigravity's history is kept per quota group, which one account
  // reading (the fuller group of each window) does not carry.
  if (readings.length > 0 && agent !== "opencode" && agent !== "antigravity")
    recordUsage(agent, readings, at, instance.id);
}

/**
 * `id`'s sign-in was started: drop every kept reading, and keep no failed one
 * of it until it reads.
 */
export function signInStarted(id: string): void {
  signingIn.add(id);
  cache.clear();
}

/**
 * Drop every kept reading: an instance was added, renamed or removed, or its
 * sign-in started, and what it read as may no longer hold.
 */
export function forgetQuotas(): void {
  cache.clear();
}

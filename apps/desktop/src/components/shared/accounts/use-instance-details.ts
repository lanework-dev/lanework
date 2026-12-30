import { useEffect } from "react";
import { useInstances } from "#/stores/instances";
import type { HarnessInstance } from "../../../../shared/accounts";

/**
 * Who each instance is signed in as, and each added one's quota, read when
 * the list changes and again when the window refocuses (the user coming back
 * from signing in in Terminal).
 */
export function useInstanceDetails(
  instances: readonly HarnessInstance[],
  /** Whether the default has a live usage view; without one it is read too. */
  hasLive = true,
) {
  const probe = useInstances((state) => state.probe);
  const readQuota = useInstances((state) => state.readQuota);
  const key = instances.map((entry) => entry.id).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `instances`.
  useEffect(() => {
    if (!key) return;
    const read = () => {
      for (const entry of instances) {
        // The default's quota is the live view the terminal bar polls, when
        // its harness has one.
        const live = entry.isDefault && hasLive;
        // Who first: main keeps a reading for two minutes, and one made while
        // the account was signed out would hide the numbers of the sign-in
        // that just finished.
        void probe(entry.id).then((who) =>
          who?.signedIn && !live ? readQuota(entry.id) : undefined,
        );
      }
    };
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [key, probe, readQuota, hasLive]);
}

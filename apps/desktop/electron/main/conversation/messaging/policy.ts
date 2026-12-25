// Who may message whom, and how often (PD-06/D2, D4). Nothing here imports
// Electron: the question to the user and where the allowed pairs are kept
// (the `messaging` row of the app database's settings, BE-10) are main's
// (deps).
import type { SettingSlot } from "../../app-db/settings";
import type { Endpoint } from "./gateway";
import { isAcross, MessagingError } from "./gateway";

/** The most messages one pair exchanges in an hour, one way (D4). */
export const MESSAGES_PER_HOUR = 20;
const HOUR_MS = 60 * 60_000;

/** The user's answer to the first message of a pair (D2). */
export type Consent = "once" | "always" | "deny";

/** What is kept: the pairs the user always allows. */
export interface AllowedPairs {
  v: 1;
  pairs: string[];
}

/** The kept pairs, checked: anything that is not a pair is dropped. */
export function allowedPairsOf(raw: unknown): AllowedPairs {
  const pairs = (raw as { pairs?: unknown } | null)?.pairs;
  return {
    v: 1,
    pairs: Array.isArray(pairs)
      ? pairs.filter((pair): pair is string => typeof pair === "string")
      : [],
  };
}

export interface MessagingPolicyDeps {
  /** Where the pairs the user always allows are kept. */
  allowed: SettingSlot<AllowedPairs>;
  /** Ask the user about the first message from `from` to `to`. */
  ask: (from: Endpoint, to: Endpoint, preview: string) => Promise<Consent>;
  now?: () => number;
}

/**
 * A pair's key, one way: the heads, which outlive a switch of agent.
 *
 * Within a project it has three parts, as every pair kept before BE-73 does,
 * so those answers still hold. Across projects it has four, both projects
 * among them: no kept pair of one project can ever equal it.
 */
export const pairOf = (from: Endpoint, to: Endpoint): string =>
  isAcross(from, to)
    ? `${from.project}\0${from.head}\0${to.project}\0${to.head}`
    : `${from.project}\0${from.head}\0${to.head}`;

/**
 * The key of the project's Assistant messaging a conductor (BE-17/D6): the
 * two conductors' ids, not their conversations' heads, so the user's answer
 * holds for that conductor's next conversation too, and a conductor with no
 * conversation yet can be asked about before anything starts.
 */
export const conductorPairOf = (
  project: string,
  from: string,
  to: string,
): string => `${project}\0conductor:${from}\0conductor:${to}`;

/** What the user is asked on a pair's first message, in words. */
export function consentQuestion(
  from: Endpoint,
  to: Endpoint,
  preview: string,
): { message: string; detail: string } {
  const cut = `${preview.slice(0, 400)}${preview.length > 400 ? "..." : ""}`;
  // BE-73: both projects by name, and what each answer covers.
  if (isAcross(from, to)) {
    const source = from.projectName ?? from.project;
    const target = to.projectName ?? to.project;
    return {
      message: `${from.name} in ${source} wants to message ${to.name} in ${target}`,
      detail: `${cut}\n\nThis message leaves the project ${source} for the project ${target}. What it asks runs there, with ${to.name}'s own permissions. It shows as a message from ${source}, not from you.\n\nAlways allow covers messages from this conversation to that one only. Don't allow holds until you restart Lanework.`,
    };
  }
  return {
    message: `${from.name} wants to message ${to.name}`,
    // BE-17: a conductor with no conversation yet is started by it.
    detail: `${cut}\n\n${
      to.conversation
        ? `The message reaches ${to.name} as one from another conversation, and shows in both chats.`
        : `${to.name} has no conversation yet: allowing starts one on its own model, with this message as its first turn. Nothing starts if you don't allow it.`
    }`,
  };
}

export function createMessagingPolicy(deps: MessagingPolicyDeps) {
  const now = deps.now ?? Date.now;
  let allowed: Set<string> | null = null;
  const sent = new Map<string, number[]>();
  /** One question per pair at a time: a second message waits on it. */
  const asking = new Map<string, Promise<Consent>>();
  /**
   * Pairs across projects the user refused (BE-73): not asked about again
   * while the app runs, so an agent cannot ask until it is let through.
   */
  const denied = new Set<string>();

  function load(): Set<string> {
    allowed ??= new Set(deps.allowed.get().pairs);
    return allowed;
  }

  /** A failed write is dropped: the pair stays allowed for this run. */
  function save(pairs: Set<string>): void {
    try {
      deps.allowed.set({ v: 1, pairs: [...pairs] });
    } catch {
      // Not saved: the next launch asks again.
    }
  }

  const policy = {
    /**
     * Let the message through, or refuse it: over the hourly limit (D4), or
     * the user did not allow the pair (D2, asked on its first message). A
     * `to` with no conversation yet has an empty `head` and `conversation`.
     *
     * NOTE: The senders' permission modes are never read here, so none of
     * them, full access included, skips the question.
     *
     * @throws {MessagingError} With what the sender is told.
     */
    async admit(
      from: Endpoint,
      to: Endpoint,
      preview: string,
      /** The pair's key instead of the heads' ({@link conductorPairOf}). */
      pair?: string,
    ): Promise<void> {
      const across = isAcross(from, to);
      // Across projects only the two conversations themselves are a pair.
      const key = across ? pairOf(from, to) : (pair ?? pairOf(from, to));
      const refused = () =>
        new MessagingError(
          `The user did not allow ${from.name} to message ${to.name}${across ? ` in ${to.projectName ?? to.project}. That holds: do not try again` : ""}.`,
        );
      /** The pair's messages this hour. @throws At the limit. */
      const recentOf = () => {
        const recent = (sent.get(key) ?? []).filter(
          (at) => now() - at < HOUR_MS,
        );
        if (recent.length >= MESSAGES_PER_HOUR)
          throw new MessagingError(
            `${MESSAGES_PER_HOUR} messages to ${to.name} in the last hour already: wait, or ask the user.`,
          );
        return recent;
      };
      if (denied.has(key)) throw refused();
      recentOf();
      const pairs = load();
      // A pair the user always allowed by its heads, before BE-17, still is.
      const kept =
        pairs.has(key) ||
        (pair !== undefined && to.head !== "" && pairs.has(pairOf(from, to)));
      if (!kept) {
        const open = asking.get(key);
        const answer = open ?? deps.ask(from, to, preview);
        if (!open) {
          asking.set(key, answer);
          void answer.finally(() => asking.delete(key)).catch(() => {});
        }
        const consent = await answer;
        // Across projects, "once" is for the message the user read: one that
        // only waited on that question is asked about itself.
        if (across && open && consent === "once") {
          await policy.admit(from, to, preview);
          return;
        }
        if (consent === "deny") {
          if (across) denied.add(key);
          throw refused();
        }
        if (consent === "always" && !pairs.has(key)) {
          pairs.add(key);
          save(pairs);
        }
      }
      // Counted again: others of the pair may have gone while the user was
      // asked, several of them waiting on the one answer.
      sent.set(key, [...recentOf(), now()]);
    },
  };
  return policy;
}

// Who may message whom, and how often (PD-06/D2, D4), and which projects take
// no part in messages between projects (FE-301). Nothing here imports
// Electron: the question to the user and where the answers are kept (the
// `messaging` row of the app database's settings, BE-10) are main's (deps).
import type { ProjectRef } from "../../../../shared/conductor-sessions";
import type { SettingSlot } from "../../app-db/settings";
import type { Endpoint } from "./gateway";
import { isAcross, MessagingError } from "./gateway";

/** The most messages one pair exchanges in an hour, one way (D4). */
export const MESSAGES_PER_HOUR = 20;
const HOUR_MS = 60 * 60_000;

/** The user's answer to the first message of a pair (D2). */
export type Consent = "once" | "always" | "deny";

/** What is kept of the user's answers. */
export interface MessagingAnswers {
  v: 1;
  /** The pairs the user always allows. */
  pairs: string[];
  /**
   * The projects, by their key, whose messages with other projects the user
   * turned off (FE-301). Any other project has them on.
   */
  off: string[];
}

/** The kept answers, checked: anything that is not one is dropped. */
export function messagingAnswersOf(raw: unknown): MessagingAnswers {
  const kept = raw as { pairs?: unknown; off?: unknown } | null;
  const strings = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === "string")
      : [];
  return { v: 1, pairs: strings(kept?.pairs), off: strings(kept?.off) };
}

export interface MessagingPolicyDeps {
  /** Where the user's answers are kept. */
  answers: SettingSlot<MessagingAnswers>;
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

/** Whether `pair` is one across projects with `project` at either end. */
function crosses(pair: string, project: string): boolean {
  const parts = pair.split("\0");
  return parts.length === 4 && (parts[0] === project || parts[2] === project);
}

const refOf = (end: Endpoint): ProjectRef => ({
  id: end.project,
  name: end.projectName ?? end.project,
});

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

export type MessagingPolicy = ReturnType<typeof createMessagingPolicy>;

export function createMessagingPolicy(deps: MessagingPolicyDeps) {
  const now = deps.now ?? Date.now;
  let allowed: Set<string> | null = null;
  let off: Set<string> | null = null;
  const sent = new Map<string, number[]>();
  /** One question per pair at a time: a second message waits on it. */
  const asking = new Map<string, Promise<Consent>>();
  /**
   * Pairs across projects the user refused (BE-73): not asked about again
   * while the app runs, so an agent cannot ask until it is let through.
   */
  const denied = new Set<string>();

  function load(): Set<string> {
    allowed ??= new Set(deps.answers.get().pairs);
    return allowed;
  }

  function loadOff(): Set<string> {
    off ??= new Set(deps.answers.get().off);
    return off;
  }

  /** @throws When it could not be written; it holds for this run all the same. */
  function save(): void {
    deps.answers.set({ v: 1, pairs: [...load()], off: [...loadOff()] });
  }

  const policy = {
    /** Whether `project` exchanges messages with other projects (FE-301). */
    isOn(project: string): boolean {
      return !loadOff().has(project);
    },

    /**
     * The user's switch for `project`. Off also forgets the pairs always
     * allowed to and from it, so on again asks about each.
     *
     * @throws When it could not be saved; it holds for this run all the same.
     */
    setOn(project: string, on: boolean): void {
      if (on) loadOff().delete(project);
      else {
        loadOff().add(project);
        for (const pair of [...load()])
          if (crosses(pair, project)) load().delete(pair);
      }
      save();
    },

    /**
     * `from` is now filed as `to` (a local board synced to the cloud): its
     * switch goes along, or a project turned off would be on again.
     */
    moved(from: string, to: string): void {
      if (!loadOff().delete(from)) return;
      loadOff().add(to);
      save();
    },

    /**
     * What a sender is told when the user turned any of `projects` off, naming
     * which; null when all are on.
     */
    offReason(...projects: ProjectRef[]): string | null {
      const named = projects
        .filter((project) => !policy.isOn(project.id))
        .map((project) => project.name);
      return named.length
        ? `Messages with other projects are turned off for ${named.join(" and ")}: the user did this in the project's settings. Nothing was sent. Do not try again; tell the user if you need it.`
        : null;
    },

    /**
     * Refuse what would leave or reach a project the user turned off.
     *
     * @throws {MessagingError} With {@link offReason}.
     */
    assertOn(...projects: ProjectRef[]): void {
      const why = policy.offReason(...projects);
      if (why) throw new MessagingError(why);
    },

    /**
     * Let the message through, or refuse it: over the hourly limit (D4), or
     * the user did not allow the pair (D2, asked on its first message). Over
     * all of it, across projects, either project turned off (FE-301): never
     * asked about. A `to` with no conversation yet has an empty `head` and
     * `conversation`.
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
      if (across) policy.assertOn(refOf(from), refOf(to));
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
        // Turned off while the question was open: the answer comes too late,
        // and "always" is not kept.
        if (across) policy.assertOn(refOf(from), refOf(to));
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
          try {
            save();
          } catch {
            // Not saved: the next launch asks again.
          }
        }
      }
      // Counted again: others of the pair may have gone while the user was
      // asked, several of them waiting on the one answer.
      sent.set(key, [...recentOf(), now()]);
    },
  };
  return policy;
}

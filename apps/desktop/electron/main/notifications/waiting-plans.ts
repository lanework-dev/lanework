// The plans that wait for the user's approval, in every project (FE-194):
// what the menu bar lists under "Plans to approve" and the Dock counts.
//
// The rule is the conductor's red dot's (`useWaitingProposals`): the latest
// proposal of a conductor's own conversation, ready, with no run under its id
// and not cancelled on its card.
//
// Told, never asked: main says what a conductor's turn left waiting
// (`conversation/plans.ts`), the engine says which runs exist, and the page
// says which cards were cancelled. What is known is saved, so a plan still
// waiting when the app quit is listed at the next start without reading a
// transcript.
//
// NOTE: Not the Assistant's list: that reads the transcripts itself, by a
// stricter rule (`assistant/attention.ts`), and must not hear of a plan twice.
//
// Nothing here imports Electron: the store is handed in.
import type { ReadyPlan } from "../../../shared/orchestration-proposals";

export interface WaitingPlan extends ReadyPlan {
  /** Its project, by the key its conductor's conversation runs under. */
  project: string;
  /** The conductor's conversation, where the card is. */
  conversation: string;
}

/** What is kept between runs of the app. */
export interface SavedPlans {
  /** Each conductor's latest ready plan, cancelled ones too (Undo). */
  plans: WaitingPlan[];
  /** Proposals cancelled on their card, by id. */
  cancelled: string[];
}

export const NO_PLANS: SavedPlans = { plans: [], cancelled: [] };

const TITLE_MAX = 200;
const CANCELLED_MAX = 500;

/** Saved plans as read back; what is not one is left out. */
export function savedPlans(raw: unknown): SavedPlans {
  const { plans, cancelled } = (raw ?? {}) as Record<string, unknown>;
  const text = (value: unknown): value is string =>
    typeof value === "string" && value.length > 0;
  return {
    plans: (Array.isArray(plans) ? plans : []).flatMap((entry) => {
      const { id, title, project, conversation } = (entry ?? {}) as Record<
        string,
        unknown
      >;
      return text(id) && text(project) && text(conversation)
        ? [{ id, title: text(title) ? title : "", project, conversation }]
        : [];
    }),
    cancelled: (Array.isArray(cancelled) ? cancelled : []).filter(text),
  };
}

export function createWaitingPlans(store: {
  read: () => SavedPlans;
  save: (value: SavedPlans) => void;
  changed: () => void;
}) {
  // Read on the first use: the app's database opens after this module loads.
  let state: {
    /** By conversation: a newer plan takes the place of the last. */
    plans: Map<string, WaitingPlan>;
    cancelled: Set<string>;
  } | null = null;
  const now = () => {
    if (!state) {
      const saved = store.read();
      state = {
        plans: new Map(saved.plans.map((plan) => [plan.conversation, plan])),
        cancelled: new Set(saved.cancelled),
      };
    }
    return state;
  };
  /** Every run seen, by id: a run is named after the plan it came from. */
  const runs = new Set<string>();

  const moved = () => {
    const { plans, cancelled } = now();
    store.save({ plans: [...plans.values()], cancelled: [...cancelled] });
    store.changed();
  };

  return {
    /** `conversation`'s latest plan is `plan` now, or none is ready (null). */
    heard(project: string, conversation: string, plan: ReadyPlan | null): void {
      const { plans } = now();
      const known = plans.get(conversation);
      if (!plan || runs.has(plan.id)) {
        if (plans.delete(conversation)) moved();
        return;
      }
      const title = plan.title.slice(0, TITLE_MAX);
      if (
        known?.id === plan.id &&
        known.title === title &&
        known.project === project
      )
        return;
      plans.set(conversation, { id: plan.id, title, project, conversation });
      moved();
    },

    /** A run is there: the plan it came from was approved. */
    ran(run: string): void {
      if (runs.has(run)) return;
      runs.add(run);
      const { plans } = now();
      for (const plan of [...plans.values()])
        if (plan.id === run) {
          plans.delete(plan.conversation);
          moved();
        }
    },

    /** `conversation` is no conductor's own any more: Reset, or deleted. */
    gone(conversation: string): void {
      if (now().plans.delete(conversation)) moved();
    },

    /**
     * The proposals cancelled on their cards, all of them.
     *
     * @returns Those whose cancel was undone.
     */
    setCancelled(ids: readonly string[]): string[] {
      const next = new Set(ids.slice(0, CANCELLED_MAX));
      const { cancelled } = now();
      const undone = [...cancelled].filter((id) => !next.has(id));
      if (!undone.length && next.size === cancelled.size) return [];
      now().cancelled = next;
      moved();
      return undone;
    },

    /** Every plan known, cancelled or not: which conversations to check. */
    known: (): WaitingPlan[] => [...now().plans.values()],

    /** The plans waiting on the user now. */
    list(): WaitingPlan[] {
      const { plans, cancelled } = now();
      return [...plans.values()].filter((plan) => !cancelled.has(plan.id));
    },
  };
}

export type WaitingPlans = ReturnType<typeof createWaitingPlans>;

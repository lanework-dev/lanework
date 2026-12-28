// Which plan each conductor's conversation leaves waiting for the user
// (FE-194), told to the menu bar and the Dock (`notifications/attention.ts`).
//
// - Looked at when a conductor's turn ends, in whichever project, from the
//   end of its transcript; and taken from the page's own question for the
//   conductor's red dot (`latestProposal`), which reads the same.
// - A conversation let go (Reset) or whose conductor was deleted has none:
//   checked when the rail or the conductors change, for the few plans known.
//
// Nothing here runs on a timer, and it starts no turn and no notification.
import type { ConversationEvent } from "../../../shared/conversation";
import type { TeamLead } from "../../../shared/orchestration";
import type { ReadyPlan } from "../../../shared/orchestration-proposals";
import type { WaitingPlans } from "../notifications/waiting-plans";

export interface PlansDeps {
  plans: Pick<WaitingPlans, "heard" | "gone" | "known">;
  /** The thread a native session is of, by its head. */
  headOf: (conversation: string) => string;
  /**
   * The conductor whose own conversation `head` is, or null.
   *
   * @throws When it cannot be told (the app quits): nothing is dropped then.
   */
  conductorOf: (project: string, head: string) => Promise<string | null>;
  /** Whether that conductor is still there. */
  kept: (project: string, conductor: string) => Promise<boolean>;
  leads: (project: string) => Promise<readonly TeamLead[]>;
  /** The plan at the end of native session `conversation`. */
  read: (
    project: string,
    conversation: string,
    leads: readonly TeamLead[],
  ) => Promise<ReadyPlan | null | undefined>;
}

export function followPlans(deps: PlansDeps) {
  /** `project\0head` of conversations seen running a turn. */
  const running = new Set<string>();
  /** The newest look at each conversation: a slower, older one is dropped. */
  const looks = new Map<string, number>();
  let looked = 0;

  const isOwn = async (project: string, head: string): Promise<boolean> => {
    const conductor = await deps.conductorOf(project, head);
    return conductor !== null && (await deps.kept(project, conductor));
  };

  const ended = async (
    project: string,
    head: string,
    native: string,
  ): Promise<void> => {
    if (!(await isOwn(project, head))) return;
    const mine = ++looked;
    looks.set(head, mine);
    try {
      const plan = await deps.read(project, native, await deps.leads(project));
      if (looks.get(head) !== mine || plan === undefined) return;
      // Reset while it was read.
      if (await isOwn(project, head)) deps.plans.heard(project, head, plan);
    } finally {
      if (looks.get(head) === mine) looks.delete(head);
    }
  };

  return {
    onEvent(event: ConversationEvent): void {
      if (event.type !== "state" || typeof event.conversation !== "string")
        return;
      const head = deps.headOf(event.conversation);
      const key = `${event.project}\0${head}`;
      const { state } = event.engine;
      if (state === "running" || state === "starting") {
        running.add(key);
        return;
      }
      if (!running.delete(key) || state === "terminal") return;
      void ended(event.project, head, event.conversation).catch(
        () => undefined,
      );
    },

    /** What the page's question was answered for conversation `head`. */
    async answered(
      project: string,
      head: string,
      plan: ReadyPlan | null | undefined,
    ): Promise<void> {
      if (plan === undefined || !(await isOwn(project, head))) return;
      deps.plans.heard(project, head, plan);
    },

    /**
     * Drop the plans of conversations that are no conductor's own now.
     *
     * @param project Null for every project.
     * @param deleted Whether a conductor may be gone too. The rail, which
     *   changes far more often, only lets a conversation go.
     */
    async recheck(project: string | null, deleted: boolean): Promise<void> {
      for (const plan of deps.plans.known()) {
        if (project !== null && plan.project !== project) continue;
        const own = deleted
          ? await isOwn(plan.project, plan.conversation)
          : await deps.conductorOf(plan.project, plan.conversation);
        if (!own) deps.plans.gone(plan.conversation);
      }
    },
  };
}

// What needs the person (FE-136/D4, D6): one `runs` notification when a run
// gets its report, an attention count on the dock badge, and a list in the
// menu bar.
//
// - The count: chats and run workers waiting on input, proposals awaiting
//   approval, and finished runs whose report is not seen yet.
// - The list has those and the board's waiting cards (FE-194/D2), by kind
//   (`attention-menu.ts`).
//
// NOTE: Told, never asked: every source calls {@link refresh} when it
// changed. Nothing here runs on a timer (see `menu-bar/index.ts`).
import { app } from "electron";
import { attentionChannels } from "../../../shared/desktop";
import type { NotificationTarget } from "../../../shared/notifications";
import {
  type OrchestrationEvent,
  type OrchestrationRun,
  orchestrationChannels,
  type RunReport,
} from "../../../shared/orchestration";
import { getSetting, setSetting } from "../app-db/settings";
import { inPool } from "../in-pool";
import { handle, onBroadcast } from "../ipc";
import { arity, id, slug } from "../ipc-args";
import { setAttentionSections } from "../menu-bar";
import { orchestrationMain } from "../orchestration";
import { menuBarProjects } from "../projects";
import { projectsInHand } from "../projects/session";
import {
  onWaitingCardsChanged,
  type WaitingCard,
  waitingCards,
} from "../projects/waiting-cards";
import {
  type AttentionItem,
  type AttentionRow,
  attentionSections,
  dockCount,
  nameAnd,
  shorten,
} from "./attention-menu";
import { notify, openTarget } from "./index";
import { createWaitingPlans, NO_PLANS, savedPlans } from "./waiting-plans";

/** A report older than this when first seen is old news, not a finish. */
const FRESH_MS = 2 * 60_000;

/** What one run contributes, kept in place of the whole run. */
interface RunAttention {
  project: string;
  lead: string;
  /** Tasks waiting on the person, with the request that makes each one new. */
  waiting: {
    task: string;
    title: string;
    /** Its worker's conversation, once it has one. */
    conversation: string | null;
    request: string;
    /** What it needs, after its title. */
    needs: string;
  }[];
  report: RunReport | null;
}

const runs = new Map<string, RunAttention>();
/** Reports the person opened, by run id. Kept for the life of the app. */
const seenReports = new Set<string>();
/** Items the person opened from the menu bar, by item key. */
const dismissed = new Set<string>();
/** Runs that already got their notification. */
const notified = new Set<string>();

/** A chat whose engine waits on the user (FE-194). */
export interface WaitingChat {
  /** Its project, by the key the engines run it under. */
  project: string;
  conversation: string;
  /** What it is called: its title, its conductor, or its agent. */
  title: string;
  /** It asks a question, rather than for a permission. */
  asking: boolean;
}

let chats: WaitingChat[] = [];

const PLANS_KEY = "waiting-plans";

/**
 * The plans awaiting approval: `conversation/plans.ts` and the runs tell it.
 * One stays listed until it is approved, cancelled or replaced: opening it
 * from the menu bar does not hide it.
 */
export const waitingPlans = createWaitingPlans({
  read: () => getSetting(PLANS_KEY, savedPlans, NO_PLANS),
  save: (value) => {
    try {
      setSetting(PLANS_KEY, value);
    } catch (error) {
      // This run still lists them; the next one starts from the last saved.
      console.warn("Unable to save the waiting plans", error);
    }
  },
  changed: () => refresh(),
});

/**
 * Take in the chats that wait on the user now, as the awaiting ledger has
 * them. One stays listed until its request is answered, wherever that is:
 * opening it from the menu bar does not hide it.
 */
export function setWaitingChats(next: WaitingChat[]): void {
  chats = next;
  refresh();
}

/** The projects in hand, by id and by slug: how an item is named. */
let projects = new Map<string, { slug: string; name: string }>();
let learning = false;

/**
 * Read the names again, and list once more when they changed what is known.
 * From what main holds: the service is not asked.
 */
async function learnProjects(): Promise<void> {
  if (learning) return;
  learning = true;
  try {
    // NOTE: Kept over a list that is empty for a moment (dropped while it is
    // read again), or its items would lose their place.
    const next = new Map(projects);
    let moved = false;
    for (const { id, slug, name } of await projectsInHand())
      for (const key of [slug, id]) {
        if (!key) continue;
        const known = next.get(key);
        if (known?.slug === slug && known.name === name) continue;
        next.set(key, { slug, name });
        moved = true;
      }
    if (!moved) return;
    projects = next;
    refresh();
  } finally {
    learning = false;
  }
}

/** The slug an item is grouped and opened by, for a run or a proposal. */
const slugOf = (project: string) => projects.get(project)?.slug ?? project;

function chatItem(chat: WaitingChat): AttentionItem[] {
  const slug = projects.get(chat.project)?.slug;
  // Not named yet: `learnProjects` lists it once it is.
  if (!slug) return [];
  return [
    {
      key: `chat:${chat.project}:${chat.conversation}`,
      kind: "blocked",
      project: slug,
      label: nameAnd(
        chat.title,
        chat.asking ? "is asking" : "needs permission",
      ),
      target: { kind: "session", slug, conversation: chat.conversation },
    },
  ];
}

function cardItem(card: WaitingCard): AttentionItem[] {
  const slug = projects.get(card.project)?.slug;
  if (!slug) return [];
  const name = [card.taskId, card.title].filter(Boolean).join(" ");
  return [
    {
      key: `card:${card.project}:${card.id}`,
      kind: "card",
      project: slug,
      label: shorten(
        card.why === "review" ? `Review ${name}` : `Decide ${name}`,
      ),
      target: { kind: "card", slug, card: card.taskId ?? card.id },
    },
  ];
}

/** "3 done, 1 failed, 1 needs you", leaving out what is zero. */
export function reportSummary(report: RunReport): string {
  const parts: string[] = [];
  if (report.done.length) parts.push(`${report.done.length} done`);
  if (report.failed.length) parts.push(`${report.failed.length} failed`);
  if (report.needsYou.length)
    parts.push(
      `${report.needsYou.length} ${report.needsYou.length === 1 ? "needs" : "need"} you`,
    );
  return parts.join(", ") || "Nothing to report";
}

/** Every item that needs the person right now, oldest source first. */
export function attentionItems(): AttentionItem[] {
  const items: AttentionItem[] = [];
  // A worker its run already lists is not listed again as a chat.
  const workers = new Set(
    [...runs.values()].flatMap((run) =>
      run.waiting.map((task) => task.conversation),
    ),
  );
  for (const chat of chats)
    if (!workers.has(chat.conversation)) items.push(...chatItem(chat));
  for (const [runId, run] of runs) {
    const target: NotificationTarget = {
      kind: "run",
      slug: slugOf(run.project),
      conversation: run.lead,
      run: runId,
    };
    for (const task of run.waiting) {
      const key = `worker:${runId}:${task.task}:${task.request}`;
      if (dismissed.has(key)) continue;
      items.push({
        key,
        kind: "blocked",
        project: slugOf(run.project),
        label: nameAnd(task.title, task.needs),
        target,
      });
    }
    if (run.report && !run.report.seen && !seenReports.has(runId)) {
      items.push({
        key: `report:${runId}`,
        kind: "report",
        project: slugOf(run.project),
        label: shorten(`Run finished with ${reportSummary(run.report)}`),
        target,
      });
    }
  }
  for (const plan of waitingPlans.list()) {
    const slug = projects.get(plan.project)?.slug;
    if (!slug || dismissedProposals.has(plan.id)) continue;
    items.push({
      key: `plan:${plan.id}`,
      kind: "plan",
      project: slug,
      label: shorten(`Approve ${plan.title || "a plan"}`),
      target: { kind: "session", slug, conversation: plan.conversation },
    });
  }
  for (const card of waitingCards.list()) items.push(...cardItem(card));
  return items;
}

/** Proposals the user denied from the Assistant's list, by id. */
const dismissedProposals = new Set<string>();

type ProposalsListener = () => void;
const proposalsListeners = new Set<ProposalsListener>();

/**
 * Hear a proposal denied, or its cancel undone: the Assistant's list leaves
 * it out ({@link isDismissedProposal}). Returns the unsubscribe.
 *
 * NOTE: Not the plans of the menu bar, which the Assistant reads by itself.
 */
export function onProposalsChanged(listener: ProposalsListener): () => void {
  proposalsListeners.add(listener);
  return () => proposalsListeners.delete(listener);
}

function proposalsChanged(): void {
  for (const listener of proposalsListeners) {
    try {
      listener();
    } catch (error) {
      console.error("A proposals listener failed", error);
    }
  }
}

/**
 * Take a proposal off the attention count and the menu bar: the user denied
 * it from the Assistant's list (FE-206). Its card in the chat is the page's
 * to draw; nothing runs until someone approves it there.
 */
/** Whether the user denied proposal `id` from the Assistant's list. */
export function isDismissedProposal(id: string): boolean {
  return dismissedProposals.has(id);
}

export function dismissProposal(id: string): void {
  dismissedProposals.add(id);
  refresh();
  proposalsChanged();
}

let lastSignature = "";

/** A press on a row: go there, and drop what is seen by being opened. */
function open(row: AttentionRow): void {
  const key = row.key ?? "";
  if (key.startsWith("report:")) seenReports.add(key.slice("report:".length));
  // A chat goes when it is answered, a plan too, and a card when it moves.
  else if (key.startsWith("worker:")) dismissed.add(key);
  openTarget(row.target);
  refresh();
}

/** Push the current items to the dock and the menu bar when they changed. */
function refresh(): void {
  const items = attentionItems();
  const sections = attentionSections(
    items,
    (project) => projects.get(project)?.name ?? null,
  );
  const signature = JSON.stringify([dockCount(items), sections]);
  void learnProjects().catch(() => undefined);
  if (signature === lastSignature) return;
  lastSignature = signature;
  const count = dockCount(items);
  if (process.platform === "darwin")
    app.dock?.setBadge(count ? String(count) : "");
  setAttentionSections(
    sections.map((section) => ({
      header: section.header,
      rows: section.rows.map((row) => ({
        label: row.label,
        open: () => open(row),
      })),
    })),
  );
}

function summarize(run: OrchestrationRun): RunAttention {
  const live = run.status === "active" || run.status === "paused";
  return {
    project: run.project,
    lead: run.lead,
    waiting: live
      ? run.tasks.flatMap((task) => {
          if (task.needsInput)
            return [
              {
                task: task.id,
                title: task.title,
                conversation: task.conversation ?? null,
                request: task.needsInput.requestId,
                needs: "needs your input",
              },
            ];
          // BE-64: sent back too often, another round is the user's to allow.
          if (task.returnAsk)
            return [
              {
                task: task.id,
                title: task.title,
                conversation: task.conversation ?? null,
                request: `return-${task.returnAsk.at}`,
                needs: "was sent back too often",
              },
            ];
          return [];
        })
      : [],
    report: run.report ?? null,
  };
}

/**
 * Take in a run as the engine broadcast it. Idempotent: the run's entry is
 * replaced, and a run is notified once, so the same event twice changes
 * nothing. {@link registerAttention} hears every `orchestration:changed`
 * broadcast and passes it here.
 */
export function observeRun(event: OrchestrationEvent): void {
  const run = event.run;
  waitingPlans.ran(run.id);
  const next = summarize(run);
  if (!next.waiting.length && !next.report) runs.delete(run.id);
  else runs.set(run.id, next);

  const report = next.report;
  if (
    report &&
    !notified.has(run.id) &&
    Date.now() - report.finishedAt < FRESH_MS
  ) {
    notified.add(run.id);
    void notify({
      kind: "runs",
      title: run.status === "finished" ? "Run finished" : "Run stopped",
      body: reportSummary(report),
      target: {
        kind: "run",
        slug: run.project,
        conversation: run.lead,
        run: run.id,
      },
      occurredAt: report.finishedAt,
    });
  } else if (report) notified.add(run.id);
  refresh();
}

/**
 * Read the runs the engine already has, so a report left unseen when the app
 * quit still counts (FE-136/D6). Nothing is notified for them: a report that
 * old is not news.
 */
async function loadStoredRuns(): Promise<void> {
  // NOTE: Read a few projects at a time; observed in order.
  const byProject = await inPool(await menuBarProjects(), 8, (project) =>
    orchestrationMain.runs(project.slug),
  );
  for (const runs of byProject)
    for (const run of runs) observeRun({ project: run.project, run });
}

/** Register the channels that mark a report seen and list the proposals. */
export function registerAttention(devUrl: string | undefined): void {
  onBroadcast((channel, payload) => {
    if (channel === orchestrationChannels.changed)
      observeRun(payload as OrchestrationEvent);
  });
  handle(
    attentionChannels.markReportSeen,
    devUrl,
    async (args): Promise<void> => {
      const [project, runId] = arity(args, 2);
      slug(project);
      const run = id(runId, "A run is required");
      seenReports.add(run);
      refresh();
      // Saved on the run, so it stays seen after a restart.
      await orchestrationMain.markReportSeen(run);
    },
  );
  handle(attentionChannels.setCancelledPlans, devUrl, (args): void => {
    const [list] = arity(args, 1);
    if (!Array.isArray(list) || list.length > 500)
      throw new Error("A list of proposals is required.");
    const undone = waitingPlans.setCancelled(list.map((entry) => id(entry)));
    // A cancel denies the proposal on the Assistant's list too (its card
    // does): undone, it waits again in both.
    let again = false;
    for (const proposal of undone)
      again = dismissedProposals.delete(proposal) || again;
    if (!again) return;
    refresh();
    proposalsChanged();
  });
  onWaitingCardsChanged(refresh);
  void loadStoredRuns().catch((error: unknown) =>
    console.warn("Unable to read stored runs for attention", error),
  );
}

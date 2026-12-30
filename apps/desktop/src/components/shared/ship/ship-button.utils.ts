import { commitPlan } from "#/components/shared/repo/commit-plan";
import type { ShipStep } from "#/stores/ship";
import type { ShipBranch, ShipGitHub, ShipPull } from "../../../../shared/git";
import type { BoardChecklistItem } from "../../../../shared/projects";
import type { WorktreeFile } from "../../../../shared/worktree";

/** Where a step stands. `next` has something to press; `waiting` does not. */
export type StepState = "done" | "next" | "waiting" | "failed" | "reading";

export interface StepView {
  state: StepState;
  /** The few words beside the step's name. */
  note: string;
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** The checks a merge waits on: the required ones, or all when none is. */
function checksNote({ checks, rulesRead }: ShipPull): StepView {
  if (!rulesRead) return { state: "failed", note: "Not known" };
  const required = checks.filter((check) => check.required);
  const shown = required.length ? required : checks;
  if (!shown.length) return { state: "done", note: "None" };
  const failed = shown.filter((check) => check.state === "failed").length;
  const waiting = shown.filter(
    (check) => check.state === "pending" || check.state === "missing",
  ).length;
  // Checks nobody requires never hold the merge up.
  const blocks = required.length > 0;
  if (failed)
    return { state: blocks ? "failed" : "done", note: `${failed} failed` };
  if (waiting)
    return {
      state: blocks ? "waiting" : "done",
      note: `${waiting} not finished`,
    };
  return { state: "done", note: `${shown.length} passed` };
}

/**
 * Each step as git, GitHub and the board have it now.
 *
 * Worked out from what was just read, never from what was pressed here: a
 * branch pushed from a terminal or merged on GitHub reads the same.
 */
export function shipSteps({
  branch,
  files,
  github,
  hasCard,
  cardDone,
}: {
  branch: ShipBranch;
  files: WorktreeFile[];
  github: ShipGitHub | null;
  hasCard: boolean;
  cardDone: boolean;
}): Record<ShipStep, StepView> {
  const pull: ShipPull | null = github?.kind === "ready" ? github.pull : null;
  const merged = pull?.state === "merged";
  const changes = commitPlan(files).scope.length;
  const count = branch.commits.length;
  const later: StepView = { state: "waiting", note: "" };
  const reading: StepView = { state: "reading", note: "" };

  const commit: StepView = changes
    ? { state: "next", note: `${plural(changes, "file")} to commit` }
    : branch.onDefault
      ? count
        ? { state: "next", note: `${plural(count, "commit")} to move` }
        : { state: "waiting", note: "No changes" }
      : count || pull
        ? { state: "done", note: count ? plural(count, "commit") : "" }
        : { state: "waiting", note: "No changes" };

  // GitHub's word on where the branch is, once it is there; until then what
  // git last saw of `origin`.
  const remoteHead = github?.kind === "ready" ? github.remoteHead : undefined;
  const pushed =
    remoteHead === undefined
      ? branch.published && branch.toPush === 0
      : remoteHead !== null && remoteHead === branch.head;
  const push: StepView = merged
    ? { state: "done", note: "" }
    : branch.onDefault || (!count && !pull)
      ? later
      : !branch.hasRemote
        ? { state: "failed", note: "" }
        : pushed
          ? { state: "done", note: "On origin" }
          : remoteHead && branch.toPush === 0
            ? { state: "failed", note: "origin has newer commits" }
            : {
                state: "next",
                note: branch.toPush
                  ? `${plural(branch.toPush, "commit")} to push`
                  : "Not on origin",
              };

  const open: StepView = pull
    ? { state: "done", note: `#${pull.number}` }
    : github === null
      ? reading
      : github.kind === "blocked"
        ? // Said early: nothing after the push works until it is put right.
          { state: "failed", note: "" }
        : push.state === "done"
          ? { state: "next", note: "" }
          : later;

  const checks: StepView = !pull
    ? later
    : merged
      ? { state: "done", note: "" }
      : checksNote(pull);

  const merge: StepView = !pull
    ? later
    : merged
      ? { state: "done", note: `Into ${pull.baseRef}` }
      : { state: pull.refusal === null ? "next" : "waiting", note: "" };

  const done: StepView = !hasCard
    ? { state: "waiting", note: "No issue" }
    : cardDone
      ? { state: "done", note: "" }
      : { state: merged ? "next" : "waiting", note: "" };

  return { commit, push, pull: open, checks, merge, done };
}

/**
 * The verify items nobody has ticked. Alternatives ("pick ONE") count as
 * ticked once one of them is.
 */
export function untickedVerify(
  items: BoardChecklistItem[] | null,
): BoardChecklistItem[] {
  const rows = (items ?? []).filter((item) => item.section === "verify");
  const picked = new Set(
    rows.filter((item) => item.checked).map((item) => item.group),
  );
  return rows.filter(
    (item) => !item.checked && !(item.group && picked.has(item.group)),
  );
}

/** The title and body a pull request starts from, both editable. */
export function pullDraft(
  branch: ShipBranch,
  card: { taskId: string | null; title: string } | null,
): { title: string; body: string } {
  const { commits } = branch;
  const only = commits.length === 1 ? commits[0] : null;
  const title = (only?.subject ?? card?.title ?? commits[0]?.subject ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 256);
  const said = only
    ? only.body
    : commits
        .map((commit) => `- ${commit.subject}`)
        .reverse()
        .join("\n");
  // A lone commit's own body may name the card already.
  const named = card?.taskId ? `Card: ${card.taskId}` : "";
  const twice = said.split("\n").some((line) => line.trim() === named);
  return {
    title,
    body: [said, twice ? "" : named].filter(Boolean).join("\n\n"),
  };
}

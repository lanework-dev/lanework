import {
  ArrowDown01Icon,
  ArrowUpRight01Icon,
  CheckmarkCircle02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useId, useState } from "react";
import type {
  OrchestrationRun,
  OrchestrationTask,
} from "#/../shared/orchestration";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { BRANCH, Branch, BranchGuide } from "#/components/shared/agents/branch";
import { StatusPing } from "#/components/shared/agents/status-ping";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { taskLabel, taskTone } from "#/lib/orchestration-status";
import { cn } from "#/lib/utils";
import { useSidePane } from "#/stores/side-pane";
import { runTime, taskTime, taskWaves } from "./run-steps.utils";

/**
 * The runs the user folded or unfolded by hand, by `slug:run`.
 *
 * For the app's session only, as the Sessions panel's own open state is:
 * leaving the chat and coming back finds each run as it was left.
 */
const chosenIn = new Map<string, boolean>();

/** A row of the Sessions panel: its height, its text, its hover and focus. */
const ROW =
  "focus-visible:ring-accent-brand flex h-8 w-full min-w-0 items-center text-left text-[length:calc(13px*var(--lw-font-scale,1))] outline-none focus-visible:ring-2 focus-visible:ring-inset";

/** The user's own word is what a task waits on: more scope, or a round. */
const waitsOnYou = (task: OrchestrationTask, run: OrchestrationRun): boolean =>
  (run.status === "active" || run.status === "paused") &&
  ((task.status === "queued" && Boolean(task.scopeApproval?.length)) ||
    Boolean(task.returnAsk && !task.accepted));

/**
 * A run waits on the user: paused, or one of its workers does.
 *
 * NOTE: Not when a worker asks for a permission or an answer: that is the
 * lead's to give (`NeedsInput`).
 */
const runWaitsOnYou = (run: OrchestrationRun): boolean =>
  run.status === "paused" || run.tasks.some((task) => waitsOnYou(task, run));

/**
 * One run in the conductor's Sessions panel (FE-310): a row that unfolds into
 * its workers, and a small button that opens the whole run in the side pane.
 *
 * Unfolded at first while it runs or waits on the user. It stays as it is
 * when it settles: a list does not fold while it is being read.
 */
export function LeadRunRow({
  slug,
  run,
  title,
  now,
}: {
  slug: string;
  run: OrchestrationRun;
  /** Its proposal's title; undefined while none is known. */
  title: string | undefined;
  now: number;
}) {
  const id = useId();
  const key = `${slug}:${run.id}`;
  const waiting = runWaitsOnYou(run);
  const going = run.status === "active";
  const [open, setOpen] = useState(
    () => chosenIn.get(key) ?? (going || waiting),
  );
  const name = title ?? "Run";
  return (
    <li>
      <div className="group/run relative">
        <button
          type="button"
          onClick={() => {
            chosenIn.set(key, !open);
            setOpen(!open);
          }}
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${name}, ${going ? "running" : run.status}${waiting ? ", waiting for you" : ""}`}
          className={cn(
            ROW,
            "group-hover/run:bg-foreground/[0.03] gap-2 ps-3",
            // The button beside it stays: its place is kept free.
            waiting ? "pe-9" : "pe-3",
          )}
        >
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className={cn(
              "text-muted-foreground size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
              !open && "-rotate-90",
            )}
            strokeWidth={2}
            aria-hidden="true"
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    going && !waiting && "text-breathe",
                    run.status === "stopped" && "text-muted-foreground",
                  )}
                />
              }
            >
              {name}
            </TooltipTrigger>
            <TooltipContent className="max-w-sm">{name}</TooltipContent>
          </Tooltip>
          <span
            className={cn(
              "flex shrink-0 items-center gap-2 text-xs tabular-nums",
              waiting
                ? "text-destructive"
                : // Gives its place to the button; it keeps its width, so
                  // the title does not move.
                  "text-muted-foreground group-hover/run:invisible group-has-focus-visible/run:invisible",
            )}
          >
            {(going || waiting) && (
              <StatusPing
                inline
                tone={waiting ? "awaiting" : "working"}
                className="ring-0"
              />
            )}
            {waiting ? "Waiting for you" : runTime(run, now)}
          </span>
        </button>
        {/* NOTE: A sibling laid over the row's end: the row is a button, and
            a button cannot hold another. */}
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() =>
                  useSidePane
                    .getState()
                    .openRun({ slug, id: run.id, title, working: going })
                }
                aria-label={`Open the run “${name}”`}
                className={cn(
                  "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-accent-brand absolute end-1.5 top-1 grid size-6 place-items-center rounded-md transition-colors outline-none focus-visible:ring-2",
                  !waiting &&
                    "opacity-0 group-hover/run:opacity-100 group-has-focus-visible/run:opacity-100",
                )}
              />
            }
          >
            <HugeiconsIcon
              icon={ArrowUpRight01Icon}
              className="size-3.5"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </TooltipTrigger>
          <TooltipContent>Open the run</TooltipContent>
        </Tooltip>
      </div>
      <div id={id} hidden={!open} className="relative">
        {/* From under the chevron; the workers' marks sit under the title. */}
        <BranchGuide className="start-4.5 bottom-[22px]" />
        <ul aria-label={`Workers of “${name}”`} className="flex flex-col">
          {taskWaves(run.tasks)
            .flat()
            .map((task) => (
              <li key={task.id}>
                <LeadRunWorker slug={slug} run={run} task={task} now={now} />
              </li>
            ))}
        </ul>
      </div>
    </li>
  );
}

/** How a worker's row ends: how long it works, or the word for its state. */
function workerState(
  task: OrchestrationTask,
  run: OrchestrationRun,
  now: number,
): { shown: string | null; spoken: string; tone: string } {
  if (waitsOnYou(task, run))
    return {
      shown: "Waiting for you",
      spoken: "waiting for you",
      tone: "text-destructive",
    };
  if (task.status === "running")
    return task.needsInput
      ? {
          shown: "Waiting",
          spoken: "waiting for the conductor",
          tone: taskTone(task),
        }
      : {
          shown: taskTime(task, run, now),
          spoken: "working",
          tone: "text-muted-foreground",
        };
  const label = taskLabel(task);
  return { shown: label, spoken: label.toLowerCase(), tone: taskTone(task) };
}

/**
 * One worker of a run, hung under it as the rail hangs a sub-agent. It opens
 * the worker's own conversation in the side pane, read-only: the conductor is
 * the one that talks to it. One that has not started has none to open.
 */
function LeadRunWorker({
  slug,
  run,
  task,
  now,
}: {
  slug: string;
  run: OrchestrationRun;
  task: OrchestrationTask;
  now: number;
}) {
  const state = workerState(task, run, now);
  const busy = task.status === "running" || task.status === "cancelling";
  const awaiting = waitsOnYou(task, run);
  const { conversation } = task;
  const unstarted = conversation
    ? null
    : task.status === "queued"
      ? "This worker has not started yet"
      : "This worker never started";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            // Not `disabled`: its tooltip says why, to the keyboard as well.
            aria-disabled={unstarted ? true : undefined}
            aria-description={unstarted ?? undefined}
            aria-busy={busy || undefined}
            aria-label={`${task.title}, ${state.spoken}`}
            onClick={() => {
              if (conversation)
                useSidePane.getState().openConversation({
                  slug,
                  id: conversation,
                  title: task.title,
                });
            }}
            className={cn(
              ROW,
              BRANCH,
              "gap-2 ps-8 pe-3",
              unstarted ? "cursor-default" : "hover:bg-foreground/[0.03]",
            )}
          />
        }
      >
        <Branch className="start-4.5" />
        <span className="relative flex shrink-0">
          <AgentMark
            kind={task.agent}
            className={cn("size-4", unstarted && "opacity-60")}
          />
          {(busy || awaiting) && (
            <StatusPing tone={awaiting ? "awaiting" : "working"} />
          )}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            busy && !task.needsInput ? "text-breathe" : "text-muted-foreground",
          )}
        >
          {task.title}
        </span>
        <span className={cn("shrink-0 text-xs tabular-nums", state.tone)}>
          {state.spoken === "done" ? (
            // The row's name says it; the word gives its room to the title.
            <HugeiconsIcon
              icon={CheckmarkCircle02Icon}
              data-done=""
              className="size-4"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          ) : (
            state.shown
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm flex-col items-start gap-1">
        <span>{task.title}</span>
        {unstarted && <span className="opacity-70">{unstarted}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

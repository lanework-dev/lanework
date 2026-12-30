// Several steps on a page in one call (BE-81): one after the other, each as a
// call of its own would do it, until one fails, the page becomes another one or
// something ends the call. What ran is known at every moment, so whatever ends
// it can say so.
import type {
  BrowserToolInputs,
  PageStep,
} from "../../../shared/browser-agent";
import { ControlInputError } from "../../../shared/orchestration";

/**
 * The steps `act` is a list of, or null for a single one.
 *
 * @param listed Whether the caller's permission card lists them
 *   (`cardListsSteps`): one Allow would else be for acts nobody saw.
 */
export function stepsOf(
  act: BrowserToolInputs["browser.act"],
  listed: boolean,
): PageStep[] | null {
  if (!("steps" in act)) return null;
  if (!listed)
    throw new ControlInputError(
      "Your permission card cannot list several steps, so the user would allow what they do not see. Act one step at a time: do, with its ref and text.",
    );
  return act.steps;
}

/** How far a call's steps got. */
export interface StepRun {
  total: number;
  done: number;
  /** The next one was given to the page, which has not answered yet. */
  sent: boolean;
}

export const newRun = (total: number): StepRun => ({
  total,
  done: 0,
  sent: false,
});

const named = (from: number, to: number) =>
  from === to ? `Step ${from}` : `Steps ${from} to ${to}`;

/** Which steps ran and which did not; `failed` is one more that did not. */
export function ranSaid(
  { total, done, sent }: StepRun,
  failed = false,
): string {
  const rest = done + (sent || failed ? 2 : 1);
  return [
    ...(done ? [`${named(1, done)} ran.`] : []),
    ...(sent ? [`Step ${done + 1} may have run.`] : []),
    ...(done || sent ? [] : ["No step ran."]),
    ...(rest <= total && (done || sent || failed)
      ? [`${named(rest, total)} did not run.`]
      : []),
  ].join(" ");
}

/** What one step did. */
export interface StepResult {
  /** The page is another one than before it. */
  moved: boolean;
  /** The page did not say whether it took the step. */
  unsure: boolean;
}

/**
 * Do `steps` in order. `run` always says how far they got.
 *
 * @param one Does one step, and calls `sent` right before the page gets it, or
 *   with false once the page did not take it. It asks every limit itself, each
 *   time.
 * @param held Throws when the page is no longer the caller's: nothing goes on.
 * @param until No step but the first starts after this moment.
 * @returns Why it stopped before the end, or null when all of them ran.
 */
export async function runSteps<Step>(
  run: StepRun,
  steps: readonly Step[],
  one: (step: Step, sent: (isOut?: boolean) => void) => Promise<StepResult>,
  held: () => void,
  until: number,
): Promise<{ why: string; failed: boolean } | null> {
  for (const [at, step] of steps.entries()) {
    if (at && Date.now() > until)
      return { why: "This call ran out of time.", failed: false };
    let result: StepResult;
    try {
      result = await one(step, (isOut = true) => {
        run.sent = isOut;
      });
    } catch (error) {
      held();
      return {
        why: `Step ${at + 1} ${run.sent ? "was given to the page, and then" : "failed"}: ${error instanceof Error ? error.message : String(error)}`,
        failed: true,
      };
    }
    if (result.unsure)
      return {
        why: `The page did not say whether it took step ${at + 1}; check it.`,
        failed: true,
      };
    run.sent = false;
    run.done = at + 1;
    if (result.moved && run.done < steps.length)
      return {
        why: `The page is another one since step ${at + 1}, and the rest was for the one before.`,
        failed: false,
      };
  }
  return null;
}

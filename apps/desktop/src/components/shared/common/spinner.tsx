import type { ComponentProps } from "react";
import { cn } from "#/lib/utils";

/**
 * What is going on, each with its own motion:
 *
 * - `thinking`: an agent at work.
 * - `reading`: opening or loading content.
 * - `searching`: a search in progress.
 * - `sending`: sending, pushing, publishing, downloading, installing.
 * - `scanning`: a refresh, a check, a list being loaded, a sign-in awaited.
 */
export type SpinnerKind =
  | "thinking"
  | "scanning"
  | "reading"
  | "sending"
  | "searching";

/** One step of every motion, in ms. */
const STEP = 100;
/** A dot whose turn it is not. */
const OFF = 0.1;
const FADE = [1, 1, 0.65, 0.3];

interface Motion {
  /** Steps in one cycle. */
  steps: number;
  /** The step each cell lights up at, row by row; null: always lit. */
  starts: (number | null)[];
  /** A lit cell's opacity, a step at a time. The keyframes in `app.css` say
      the same: change both. */
  levels: number[];
  /** The step reduced motion stands on. */
  still: number;
}

const MOTIONS: Record<SpinnerKind, Motion> = {
  thinking: {
    steps: 8,
    starts: [0, 1, 2, 7, null, 3, 6, 5, 4],
    levels: [0.6],
    still: 1,
  },
  scanning: {
    steps: 9,
    starts: [0, 1, 2, 1, 2, 3, 2, 3, 4],
    levels: FADE,
    still: 3,
  },
  reading: {
    steps: 13,
    starts: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    levels: FADE,
    still: 3,
  },
  sending: {
    steps: 7,
    starts: [2, 1, 2, 1, 0, 1, 2, 1, 2],
    levels: FADE,
    still: 1,
  },
  searching: {
    steps: 13,
    starts: [0, 1, 2, 5, 4, 3, 6, 7, 8],
    levels: [1, 1, 1, 0.65],
    still: 3,
  },
};

/** What a cell shows while nothing moves: its level at the still step. */
function stillOpacity({ steps, levels, still }: Motion, start: number) {
  return levels[(still - start + steps) % steps] ?? OFF;
}

/**
 * The app's one spinner: a 3×3 grid of dots, its motion told by `kind`.
 *
 * Sized by `className` (`size-4` unless given), drawn in the text's colour.
 * Every cell runs its kind's keyframes offset by a negative delay, so all are
 * mid-cycle from the first frame. Reduced motion stands on one frame, a
 * window behind another pauses it (see `app.css`).
 *
 * Decorative: the words beside it, or a labelled parent, say what is going on.
 */
export function Spinner({
  kind = "thinking",
  className,
  ...props
}: { kind?: SpinnerKind } & Omit<ComponentProps<"span">, "children">) {
  const motion = MOTIONS[kind];
  return (
    <span
      aria-hidden="true"
      {...props}
      data-spinner={kind}
      className={cn("grid size-4 shrink-0 place-content-center", className)}
    >
      {motion.starts.map((start, cell) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed cells
          key={cell}
          data-lit={start === null ? "" : undefined}
          style={
            start === null
              ? undefined
              : {
                  opacity: stillOpacity(motion, start),
                  animationDelay: `${(start - motion.steps) * STEP}ms`,
                }
          }
        />
      ))}
    </span>
  );
}

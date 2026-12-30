import { useCallback, useState } from "react";
import { create } from "zustand";
import type { PickHints } from "#/../shared/pick";

declare global {
  /**
   * Whether this renderer has Pick (FE-280) and Measure Layout (FE-297): the
   * dev server and a Preview, set by `vite.config.ts`. A constant, so a
   * release drops the code.
   */
  const __LW_PICK__: boolean;
}

/** A pasted element whose hints go with the next message. */
export interface PendingPick {
  /** The key of the attachment that is its picture. */
  key: string;
  hints: PickHints;
  /** False when it came back from the queue without its picture. */
  picture: boolean;
}

const NONE: PendingPick[] = [];
let locals = 0;

/** By draft, beside its attachments: it survives navigation, not app exit. */
const usePicks = create<Record<string, PendingPick[]>>()(() => ({}));

/** The picked elements in one composer's draft, and how to change them. */
export function useDraftPicks(project: string, draftKey?: string) {
  const [local] = useState(() => `local ${++locals}`);
  const id = draftKey ? JSON.stringify([project, draftKey]) : local;
  const picks = usePicks((state) => state[id] ?? NONE);
  const setPicks = useCallback(
    (update: (previous: PendingPick[]) => PendingPick[]) =>
      usePicks.setState((state) => ({ [id]: update(state[id] ?? NONE) })),
    [id],
  );
  return [picks, setPicks] as const;
}

// What one screen hands to the composer of a chat on another (FE-215): the
// Files editor's "Ask Assistant" leaves the selection here, opens the
// Assistant, and its composer takes it once it is on screen.
import { type RefObject, useEffect } from "react";
import { create } from "zustand";
import type { PickHints } from "#/../shared/pick";
import { notify } from "./notify";

/** For the project's Assistant, whichever conductor id it has. */
export const ASSISTANT_HANDOFF = "@assistant";
/** For a conversation's own composer. */
export const chatHandoff = (conversation: string) => `chat:${conversation}`;
/** For the composer of a project's new-conversation page. */
export const newChatHandoff = (slug: string) => `new-chat:${slug}`;

/** An element picked in a page: its picture, and what it says it is. */
export interface HandedPick {
  picture: File;
  hints: PickHints;
}

interface Handoff {
  /** The conductor whose composer takes it, or one of the names above. */
  lead: string;
  /** Text, or an element picked in a page (FE-311). */
  what: string | HandedPick;
}

/**
 * How long an element waits for its composer, ms: a long conversation takes a
 * while to read. One put there after that would come out of nowhere.
 */
const PICK_WAIT_MS = 15_000;

interface HandoffState {
  pending: Handoff | null;
  hand: (lead: string, what: string) => void;
  /** What waits for `lead`, now taken; null when nothing does. */
  take: (lead: string) => Handoff["what"] | null;
}

export const useComposerHandoff = create<HandoffState>((set, get) => ({
  pending: null,
  hand: (lead, what) => set({ pending: { lead, what } }),
  take: (lead) => {
    const pending = get().pending;
    if (!pending || pending.lead !== lead) return null;
    set({ pending: null });
    return pending.what;
  },
}));

/** Says that no chat has the element that was picked. */
export function sayNotAdded(slug: string): void {
  notify("info", "Element not added to a chat", {
    project: slug,
    inbox: false,
  });
}

/** The project of the element that waits, for what is said of it. */
let pickedIn = "";

/** Hands `pick` to `lead`, which has a moment to take it. */
export function handPick(lead: string, pick: HandedPick, slug: string): void {
  pickedIn = slug;
  useComposerHandoff.setState({ pending: { lead, what: pick } });
  setTimeout(() => {
    if (useComposerHandoff.getState().pending?.what === pick) losePick(lead);
  }, PICK_WAIT_MS);
}

/** Drops the element that waits for `lead`, if one does, and says so. */
function losePick(lead: string): void {
  const { pending } = useComposerHandoff.getState();
  if (pending?.lead !== lead || typeof pending.what === "string") return;
  useComposerHandoff.setState({ pending: null });
  sayNotAdded(pickedIn);
}

/** For a chat that is known to have no composer: `lead` takes no element. */
export function useNoComposer(lead: string | null): void {
  const waiting = useComposerHandoff(
    (state) => lead !== null && state.pending?.lead === lead,
  );
  useEffect(() => {
    if (waiting && lead) losePick(lead);
  }, [waiting, lead]);
}

/**
 * Puts what was handed to `lead` into its composer, once the composer is on
 * screen (a conversation still being read has none yet).
 *
 * @param stays Whether the composer is sure to stay: an element waits for it,
 *   or it would go with a page that turns out to be a terminal's.
 */
export function useHandoffInto(
  lead: string | null | undefined,
  composer: RefObject<
    (Pick<MainComposer, "pick"> & { insert: (text: string) => void }) | null
  >,
  stays = true,
) {
  const waiting = useComposerHandoff(
    (state) =>
      lead != null &&
      state.pending?.lead === lead &&
      (stays || typeof state.pending.what === "string"),
  );
  useEffect(() => {
    if (!waiting || !lead) return;
    let frame = 0;
    let tries = 0;
    const land = () => {
      const target = composer.current;
      if (!target) {
        if (++tries < 120) frame = requestAnimationFrame(land);
        else losePick(lead);
        return;
      }
      const what = useComposerHandoff.getState().take(lead);
      if (!what) return;
      if (typeof what === "string") target.insert(what);
      else if (!target.pick(what.picture, what.hints)) sayNotAdded(pickedIn);
    };
    land();
    return () => cancelAnimationFrame(frame);
  }, [waiting, lead, composer]);
}

/** What the side panel may do to the chat beside it (FE-286). */
interface MainComposer {
  focus: () => void;
  /** @returns Whether it took the element: one that shows no field does not. */
  pick: (picture: File, hints: PickHints) => boolean;
}

let main: RefObject<MainComposer | null> | null = null;

/** The composer of the chat on the page; null when it has none. */
export function mainComposer(): MainComposer | null {
  return main?.current ?? null;
}

/** Offers `composer` as {@link mainComposer}, unless its chat is in the panel. */
export function useMainComposer(
  composer: RefObject<MainComposer | null>,
  onPage: boolean,
) {
  useEffect(() => {
    if (!onPage) return;
    main = composer;
    return () => {
      if (main === composer) main = null;
    };
  }, [composer, onPage]);
}

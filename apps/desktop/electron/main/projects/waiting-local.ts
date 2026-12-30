// The local boards' half of the cards that wait (FE-194): read from main's
// own store when it says it changed, and at the start. Never on a timer of
// its own: the store's one watch (`watchLocalStore`) and this window's own
// writes are what call for a read.
import { authChannels } from "../../../shared/auth";
import { projectChannels } from "../../../shared/projects";
import { readRecord } from "../auth/store";
import { onBroadcast } from "../ipc";
import { localBoard } from "./local-backend";
import { localList, mayReadBoards } from "./session";
import { waitingCards } from "./waiting-cards";

/** The local boards whose cards are held now. */
const held = new Set<string>();

/**
 * Read which cards wait on these local boards, or on all of them when none
 * is named. A board that is gone (deleted, moved to the cloud, or the window
 * signed out) is forgotten.
 */
export async function readLocalWaiting(
  ids: readonly string[] = [],
): Promise<void> {
  try {
    const boards = (await mayReadBoards()) ? await localList() : [];
    const live = new Set(boards.flatMap((board) => board.id ?? []));
    const gone = [...held].filter((id) => !live.has(id));
    for (const id of gone) held.delete(id);
    waitingCards.forget(gone);
    for (const id of ids.length ? ids : live) {
      const board = live.has(id) ? localBoard(id) : null;
      if (!board) continue;
      const { columns, cards } = board.waiting();
      held.add(id);
      waitingCards.local(id, columns, cards);
    }
  } catch (error) {
    // A busy store: the next change reads it again.
    console.warn("Could not read the local cards that wait", error);
  }
}

/** Whose boards are held. */
async function accountKey(): Promise<string> {
  const record = await readRecord();
  return record
    ? JSON.stringify([record.apiUrl, record.machineId, record.userId])
    : "";
}

/** Follow the local store and the session. Call once. */
export function followWaitingCards(): void {
  let account = accountKey();
  onBroadcast((channel, payload) => {
    if (channel === projectChannels.localChanged)
      void readLocalWaiting(payload as string[]);
    if (channel !== authChannels.changed) return;
    // Another account's cards are not this one's. The same account going
    // offline and back keeps what it had.
    const before = account;
    account = accountKey();
    void Promise.all([before, account]).then(([was, is]) => {
      if (was !== is) waitingCards.forget(waitingCards.projects());
      return readLocalWaiting();
    });
  });
  void readLocalWaiting();
}

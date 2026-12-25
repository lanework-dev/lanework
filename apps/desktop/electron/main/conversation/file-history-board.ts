// The project's own board, as file_history reads it (BE-66): one card by its
// task id, local or cloud. The credential stays here.
import { lookupCard } from "../projects/client";
import { knownProject, LOCAL_RECORD, localTarget } from "../projects/session";
import type { HistoryBoard, HistoryCard } from "./file-history";

/** How long a cloud card is reused: an agent asks for file after file. */
const FRESH_MS = 60_000;
const KEPT_MAX = 500;

const kept = new Map<
  string,
  { at: number; card: Promise<HistoryCard | null> }
>();

/**
 * The board of `project`; null when it has none.
 *
 * @throws When the project cannot be resolved: signed out, or offline before
 *   its list was read.
 */
export async function historyBoard(project: string): Promise<HistoryBoard> {
  const { record, project: known } = await knownProject(project);
  const board = known.id;
  if (!board) return null;
  if (record === LOCAL_RECORD) {
    const local = await localTarget(board);
    return local && { lookup: async (taskId) => local.lookup(taskId) };
  }
  return {
    lookup: (taskId) => {
      const key = [record.apiUrl, record.userId, board, taskId].join("\0");
      const hit = kept.get(key);
      if (hit && Date.now() - hit.at < FRESH_MS) return hit.card;
      const card = lookupCard(record, board, taskId).then(
        (found) =>
          found && {
            id: found.id,
            taskId: found.taskId,
            title: found.title,
            createdAt: found.createdAt,
          },
      );
      kept.delete(key);
      kept.set(key, { at: Date.now(), card });
      if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value as string);
      // A failure is not an answer: the next call asks again.
      card.catch(() => {
        if (kept.get(key)?.card === card) kept.delete(key);
      });
      return card;
    },
  };
}

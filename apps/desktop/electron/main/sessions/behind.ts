import { stat } from "node:fs/promises";
import type { SessionStore } from "../../session-store/store";
import { ingestOne } from "./pull";

/**
 * Read on each conversation of `project` whose row says something still runs
 * (a turn, a background task) while its transcript is longer than what was
 * read of it: the write that ended it was never heard (BE-76).
 *
 * NOTE: One query and one `stat` per such row, a few at most; a transcript
 * is read only when it grew, from where the last read stopped. A row at rest
 * is not looked at, however many there are.
 *
 * @param home The agents' home (`agentHomeDir()`).
 * @returns Whether a row now says something else is running.
 */
export async function readBehind(
  store: SessionStore,
  project: string,
  home: string,
): Promise<boolean> {
  let changed = false;
  for (const row of store.claimingWork(project)) {
    const info = await stat(row.file).catch(() => null);
    if (!info || info.size <= (row.size ?? 0)) continue;
    const before = store.getSession(row.key);
    try {
      await ingestOne(
        store,
        { agent: row.agent, file: row.file },
        { project, folder: row.folder, home },
      );
    } catch {
      // Unreadable now: the other rows are still read.
      continue;
    }
    const after = store.getSession(row.key);
    if (
      before?.working !== after?.working ||
      before?.background.running !== after?.background.running
    )
      changed = true;
  }
  return changed;
}

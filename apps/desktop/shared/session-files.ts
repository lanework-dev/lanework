// What a chat edited beside what its details panel lists already (FE-311).
//
// The panel's list is read per conversation (`readAgentFiles`): what the chat
// and its sessions edited in the repository each runs in. The chat's own edits
// (`SessionFiles`, FE-309) are every one of them, wherever they are.
import type { SessionFile, SessionFiles, SessionFolder } from "./conversation";

/** What a chat edited that the panel's own list of files leaves out. */
export interface MoreFiles {
  /** In the folder it runs in: another CLI's edits, and those of now. */
  here: SessionFolder | null;
  /** In every other folder: a worktree, a clone, anywhere else. */
  elsewhere: SessionFolder[];
}

/**
 * Whether `file` lies in the folder its chat runs in: main then names it by
 * its path from there, and any other file by its whole one.
 *
 * NOTE: Both names must end alike. A worktree kept inside the project is under
 * that folder too, and is not it.
 */
const isHere = ({ id, path }: SessionFile) =>
  path === id || path.endsWith(`/${id}`);

/**
 * The files of `found`, the chat's own edits, that are not listed yet, each
 * under its folder.
 *
 * NOTE: By whole paths. The two lists are not told from the same folder (one
 * by repository, the other by the project's folders), and `src/a.ts` of a
 * worktree is not the project's.
 *
 * @param listed The files listed already, by their whole paths.
 */
export function moreFiles(
  found: SessionFiles | null,
  listed: ReadonlySet<string>,
): MoreFiles {
  const more: MoreFiles = { here: null, elsewhere: [] };
  for (const folder of found?.folders ?? []) {
    const files = folder.files.filter(
      ({ path }) =>
        !listed.has(`${folder.real}/${path}`) &&
        // A link inside the repository, which the list does not follow.
        !listed.has(`${folder.path}/${path}`),
    );
    if (files.length === 0) continue;
    if (folder.files.some(isHere)) more.here = { ...folder, files };
    else more.elsewhere.push({ ...folder, files });
  }
  return more;
}

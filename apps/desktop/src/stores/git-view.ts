import { create } from "zustand";
import { type HistoryFile, sameHistoryFile } from "#/lib/history-search";

export type GitTab = "changes" | "history";

interface GitPlace {
  /** The tab last shown. */
  tab: GitTab;
  /** The commit last open in History, or null when none was. */
  sha: string | null;
  /** The file History was narrowed to, or null for all of it (FE-282). */
  file: HistoryFile | null;
}

/**
 * Where each project's Git view was left (FE-130/D4, D9).
 *
 * The rail's one Git entry opens the tab last used, and the History tab
 * returns to the commit last open there, so going to Changes and back does
 * not lose it.
 *
 * NOTE: Not persisted, like `last-route.ts`: a relaunch reads the repository
 * again, and a commit from before it may have been rewritten since.
 */
interface GitViewState {
  bySlug: Record<string, GitPlace>;
  /** What History showed is left as it was when omitted (Changes is shown). */
  remember: (
    slug: string,
    tab: GitTab,
    history?: Pick<GitPlace, "sha" | "file">,
  ) => void;
  /**
   * The project `slug` is opened: the others go back to their whole History.
   * A commit of a second folder goes with its file, as only that names it.
   */
  enter: (slug: string) => void;
}

export const useGitView = create<GitViewState>((set) => ({
  bySlug: {},
  remember: (slug, tab, history) =>
    set((state) => {
      const current = state.bySlug[slug];
      const { sha, file } = history ?? current ?? { sha: null, file: null };
      return current?.tab === tab &&
        current.sha === sha &&
        sameHistoryFile(current.file, file)
        ? state
        : { bySlug: { ...state.bySlug, [slug]: { tab, sha, file } } };
    }),
  enter: (slug) =>
    set((state) => ({
      bySlug: Object.fromEntries(
        Object.entries(state.bySlug).map(([key, place]) => [
          key,
          key === slug || !place.file
            ? place
            : {
                ...place,
                sha: place.file.folder > 0 ? null : place.sha,
                file: null,
              },
        ]),
      ),
    })),
}));

import { useState } from "react";

/** A file asked for this recently is why the view is here. */
const JUST_NOW_MS = 1000;

/**
 * Whether the file open in a store is being read, for a view that shows one
 * column at a time and has no address to say it (Changes and Files).
 *
 * - A file opened while the view is there is; one still open from before is
 *   not, so the list comes first.
 * - One opened just before the view was made is what it was made for: a link
 *   in a chat, Go to File.
 *
 * @param mark The store's last opening, a new object for each.
 * @param place What the store shows (the project): another starts at its list.
 * @param resumes It starts at the file still open instead.
 * @param mine False for an opening in the other view of the same store, the
 *   page's or the side panel's: this one stays as it is.
 */
export function useOpened(
  mark: { at: number } | null,
  place: string,
  { resumes = false, mine = true }: { resumes?: boolean; mine?: boolean } = {},
) {
  const [at, setAt] = useState(() => ({
    mark,
    /** The last opening that was this view's. */
    asked: mark,
    place,
    reading:
      resumes || (mine && mark !== null && Date.now() - mark.at < JUST_NOW_MS),
  }));
  if (at.mark !== mark)
    setAt(
      mine
        ? { mark, asked: mark, place, reading: mark !== null }
        : { ...at, mark },
    );
  else if (at.place !== place) setAt({ ...at, place, reading: resumes });
  return {
    /** A new object for each opening (`useListDetail`'s `asked`). */
    asked: at.asked,
    reading: at.reading,
    read: () => setAt((now) => ({ ...now, reading: true })),
    leave: () => setAt((now) => ({ ...now, reading: false })),
  };
}

import { createContext, useCallback, useContext } from "react";
import { useSidePane } from "#/stores/side-pane";

/** True for what the shell draws as the page, not as a side panel's tab. */
export const PageContext = createContext(false);

/**
 * Asks whether this is a page under the expanded side panel.
 *
 * NOTE: Every key a page takes on `window` or `document` has to ask first:
 * `inert` keeps the focus out of a covered page, not such a listener, and
 * nobody means a page they cannot see. The same component in a tab of the
 * panel is told no. The function never changes, so an effect may hold it.
 * Whether a chat is being looked at is `useOnScreen`'s to say.
 */
export function useCovered(): () => boolean {
  const page = useContext(PageContext);
  return useCallback(() => page && useSidePane.getState().expanded, [page]);
}

/** The same, for what has to act as it is covered and uncovered. */
export function useIsCovered(): boolean {
  const page = useContext(PageContext);
  return useSidePane((state) => page && state.expanded);
}

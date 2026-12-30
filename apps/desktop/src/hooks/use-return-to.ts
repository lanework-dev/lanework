import {
  type HistoryLocation,
  type NavigateOptions,
  type RegisteredRouter,
  useRouter,
  type ValidateNavigateOptions,
} from "@tanstack/react-router";
import { useCallback, useEffect } from "react";

/**
 * The address of each entry in the window's history, by its index. The
 * History API does not say what is behind the current one; an entry from
 * before a reload is unknown.
 */
const trail: (string | undefined)[] = [];

/** Going back takes a moment: a second press in it would go back twice. */
let goingBack = false;

const indexOf = (location: HistoryLocation): number =>
  location.state?.__TSR_index ?? 0;

/** Keeps the trail. Once, at the root: Settings is outside `AppShell`. */
export function useHistoryTrail(): void {
  const { history } = useRouter();
  useEffect(() => {
    trail[indexOf(history.location)] = history.location.href;
    return history.subscribe(({ location, action }) => {
      goingBack = false;
      const index = indexOf(location);
      // A push drops what was ahead, as the browser does.
      if (action.type === "PUSH") trail.length = index;
      trail[index] = location.href;
    });
  }, [history]);
}

/** One address, whatever order its search is written in. */
function sameAddress(a: string, b: string): boolean {
  const [one, two] = [a, b].map((href) => {
    const url = new URL(href, "app://lanework");
    url.searchParams.sort();
    return `${url.pathname}?${url.searchParams}`;
  });
  return one === two;
}

/**
 * A callback that closes an open item: to the list it was opened from.
 *
 * - The list one entry back is gone back to; otherwise the item's own entry
 *   becomes the list. Either way the window's Go back does not open the item
 *   again, and opening and closing adds nothing.
 * - A list under other filters is another list: the ones in the address now
 *   are kept.
 *
 * @param list The list's address.
 * @param alias Another way to write it.
 */
export function useReturnTo() {
  const router = useRouter();
  return useCallback(
    <const TList, const TAlias = TList>(
      list: ValidateNavigateOptions<RegisteredRouter, TList>,
      alias?: ValidateNavigateOptions<RegisteredRouter, TAlias>,
    ) => {
      const { history } = router;
      const isList = (href: string | undefined) =>
        href !== undefined &&
        [list, alias].some(
          (address) =>
            address &&
            sameAddress(
              href,
              router.buildLocation(address as NavigateOptions).href,
            ),
        );
      if (goingBack || isList(history.location.href)) return;
      if (isList(trail[indexOf(history.location) - 1])) {
        goingBack = true;
        history.back();
      } else
        void router.navigate({ ...(list as NavigateOptions), replace: true });
    },
    [router],
  );
}

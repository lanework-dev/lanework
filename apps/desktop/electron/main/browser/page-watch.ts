// A page of the project's files follows them (FE-290): once one it loaded is
// written, it loads again.
import { sep } from "node:path";
import { type Watch, watchPath } from "../watch";
import type { Grant } from "./page-files";

/** Quiet for this long: an agent writes a file many times over. */
const QUIET_MS = 300;
/** Never quiet: shown as it is after this long. */
const MOST_MS = 2_000;

/**
 * Call `changed` after a file the page asked for was written, made or removed.
 *
 * NOTE: The folder, not the files: an editor that writes a new file over the
 * old one ends a file's own watch.
 *
 * @returns The watch, or null when the folder is gone.
 */
export function watchPageFiles(
  grant: Grant,
  changed: () => void,
): Watch | null {
  let timer: NodeJS.Timeout | null = null;
  let since = 0;
  const watch = watchPath(
    grant.dir,
    {
      recursive: true,
      persistent: false,
      ignore: ["**/.git/**", "**/node_modules/**"],
    },
    (events) => {
      const ours = events.some(
        // No name: events were lost, so it may be one of them.
        ({ name }) =>
          name === null || grant.used.has(name.split(sep).join("/")),
      );
      if (!ours) return;
      const now = Date.now();
      if (timer) clearTimeout(timer);
      else since = now;
      timer = setTimeout(
        () => {
          timer = null;
          changed();
        },
        Math.max(0, Math.min(QUIET_MS, since + MOST_MS - now)),
      );
    },
  );
  return (
    watch && {
      close: () => {
        if (timer) clearTimeout(timer);
        watch.close();
      },
    }
  );
}

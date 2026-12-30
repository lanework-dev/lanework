import { useEffect } from "react";
import { useProjectKey } from "./use-project-key";

/**
 * Call `read` when the project's git status may have moved: the window takes
 * the focus again, or an agent of the project ends a turn while the window
 * shows. Never on a timer and never by a file watcher (FE-22/D10).
 *
 * NOTE: A hidden window reads nothing at a turn's end: it reads on the focus
 * that brings it back.
 *
 * @param read Keep its identity stable, or it subscribes again each render.
 */
export function useGitReads(slug: string | undefined, read: () => void): void {
  const project = useProjectKey(slug);
  useEffect(() => {
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [read]);

  useEffect(() => {
    const surface = window.desktop?.conversation;
    if (!surface || !project) return;
    // The conversations read for since their last turn: an idle engine says
    // "idle" again for other things, a changed queue among them. One not
    // heard of yet may have been at work before this mounted, so it reads.
    const settled = new Set<string>();
    return surface.onEvent((event) => {
      if (event.type !== "state" || event.project !== project) return;
      const { state } = event.engine;
      if (state === "running") settled.delete(event.conversation);
      else if (state !== "starting" && !settled.has(event.conversation)) {
        settled.add(event.conversation);
        if (!document.hidden) read();
      }
    });
  }, [project, read]);
}

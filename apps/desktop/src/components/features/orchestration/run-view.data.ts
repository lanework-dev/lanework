import { useCallback, useEffect, useState } from "react";
import type { OrchestrationRun } from "#/../shared/orchestration";
import { ipcMessage } from "#/lib/ipc-error";

interface RunRead {
  /** Undefined until read; null when the project has no such run. */
  run: OrchestrationRun | null | undefined;
  /** Why it could not be read; null once it was. */
  error: string | null;
}

/**
 * One run, read from main and followed by main's own events: it needs no
 * chat on screen, so it stays right after its lead's is left or closed.
 *
 * `put` takes the run an action answered with. An older one than the run
 * held is dropped, whichever way it came.
 */
export function useRun(
  project: string | null,
  id: string,
): RunRead & { put: (run: OrchestrationRun) => void } {
  const [read, setRead] = useState<RunRead>({ run: undefined, error: null });
  const put = useCallback(
    (run: OrchestrationRun) =>
      setRead((held) =>
        held.run && held.run.updatedAt > run.updatedAt
          ? held
          : { run, error: null },
      ),
    [],
  );
  useEffect(() => {
    const surface = window.desktop?.orchestration;
    if (!project || !surface) return;
    let gone = false;
    // Before the read, so a change while it is on its way is not missed.
    const off = surface.onChange((event) => {
      if (event.project === project && event.run.id === id) put(event.run);
    });
    surface
      .run(project, id)
      .then((run) => {
        if (gone) return;
        if (run) put(run);
        else setRead((held) => (held.run ? held : { run: null, error: null }));
      })
      .catch((caught: unknown) => {
        if (gone) return;
        const error = ipcMessage(caught, "Lanework could not read it.");
        setRead((held) => (held.run ? held : { run: undefined, error }));
      });
    return () => {
      gone = true;
      off();
    };
  }, [project, id, put]);
  return { ...read, put };
}

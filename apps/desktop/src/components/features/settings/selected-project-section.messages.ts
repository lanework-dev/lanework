import { useCallback, useEffect, useState } from "react";
import { useProjectKey } from "#/hooks/use-project-key";
import { ipcMessage } from "#/lib/ipc-error";

/**
 * The project's switch for messages with other projects (FE-301), as main
 * keeps it. `on` is null until it is read.
 */
export function useProjectMessages(slug: string): {
  on: boolean | null;
  error: string | null;
  change: (on: boolean) => void;
} {
  const project = useProjectKey(slug);
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const surface = window.desktop?.conversation;
    setOn(null);
    setError(null);
    if (!project || !surface) return;
    let gone = false;
    surface.projectMessages(project).then(
      (next) => !gone && setOn(next),
      (reason) =>
        !gone && setError(ipcMessage(reason, "Could not read this setting.")),
    );
    return () => {
      gone = true;
    };
  }, [project]);

  const change = useCallback(
    (next: boolean) => {
      const surface = window.desktop?.conversation;
      if (!project || !surface) return;
      setOn(next);
      setError(null);
      surface.setProjectMessages(project, next).catch((reason: unknown) => {
        setError(
          ipcMessage(
            reason,
            "Could not save this. It holds until Lanework quits.",
          ),
        );
        // What main goes by now.
        surface.projectMessages(project).then(setOn, () => {});
      });
    },
    [project],
  );

  return { on, error, change };
}

import { useEffect, useState } from "react";
import { XtermPane } from "#/components/shared/terminal/xterm-pane";
import { Button } from "#/components/ui/button";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useTerminal } from "#/stores/terminal";

/**
 * One of the project's shells, in a tab of the side pane.
 *
 * Only a view: another tab, another project or a closed pane takes it off the
 * screen, and the shell runs on in the host (FE-19/D4). Closing its own tab is
 * what stops it.
 */
export function TerminalView({
  project,
  sessionId,
}: {
  project: string;
  sessionId: string;
}) {
  const session = useTerminal((state) =>
    state.sessions[project]?.find((entry) => entry.id === sessionId),
  );
  const { enabled: broadcastEnabled } = useBroadcast();
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (!broadcastEnabled) setRevealed(false);
  }, [broadcastEnabled]);

  return (
    <section
      aria-label="Terminal"
      className="bg-background relative h-full min-h-0"
    >
      {session && <XtermPane session={session} />}
      {broadcastEnabled && !revealed && (
        <div
          data-testid="terminal-broadcast-overlay"
          className="bg-background/95 absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 backdrop-blur-xs"
        >
          <p className="text-muted-foreground text-xs font-medium">
            Hidden in Broadcast mode
          </p>
          <Button variant="outline" size="sm" onClick={() => setRevealed(true)}>
            Show
          </Button>
        </div>
      )}
    </section>
  );
}

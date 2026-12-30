import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { findDesktopSurface } from "#/server/desktop";
import { notify } from "#/stores/notify";

/**
 * Says that the browser chosen for links is gone, when main finds it so
 * (FE-285). Main sends it once: the choice is back on the default by then.
 *
 * NOTE: Call it at the root: a link opens from Settings too, which is outside
 * `AppShell`. The notice waits for the app's island, and is in the Inbox.
 */
export function useLinkFallback(): void {
  const navigate = useNavigate();
  useEffect(
    () =>
      findDesktopSurface("links")?.onFellBack((name) => {
        notify("warning", `${name} is no longer on this Mac`, {
          description: "Links open in the system default again.",
          project: null,
          action: {
            label: "Choose browser",
            onClick: () => void navigate({ to: "/settings/browser" }),
          },
        });
      }),
    [navigate],
  );
}

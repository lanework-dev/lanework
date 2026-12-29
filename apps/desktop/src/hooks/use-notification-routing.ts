import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useOnScreen } from "./use-on-screen";

/** Where the menu bar's "N more" goes (FE-194). */
const SCREENS = {
  assistant: "/w/$slug/assistant",
  inbox: "/w/$slug/inbox",
  issues: "/w/$slug/issues",
} as const;

/**
 * The window's half of OS notifications.
 *
 * - Tells main what is on screen, so a focused window is not told what it
 *   already shows (FE-70/D2a).
 * - Goes where a clicked notification points (FE-70/D5).
 *
 * NOTE: Call it at the root, not in {@link AppShell}. Settings is outside that
 * shell, and a click from there must still open the conversation or pull
 * request.
 */
export function useNotificationRouting(): void {
  const navigate = useNavigate();
  const { path, shown } = useOnScreen();

  useEffect(() => {
    window.desktop?.notifications.reportLocation(path, shown);
  }, [path, shown]);

  useEffect(
    () =>
      window.desktop?.notifications.onOpen((target) => {
        // FE-136: a run opens its lead's chat, where the run panel is.
        if (target.kind === "session" || target.kind === "run")
          void navigate({
            to: "/w/$slug/agents/chat/$conversation",
            params: { slug: target.slug, conversation: target.conversation },
          });
        else if (target.kind === "card")
          void navigate({
            to: "/w/$slug/issues/$taskId",
            params: { slug: target.slug, taskId: target.card },
          });
        else if (target.kind === "screen")
          void navigate({
            to: SCREENS[target.screen],
            params: { slug: target.slug },
          });
        else
          void navigate({
            to: "/w/$slug/inbox/pulls/$number",
            params: { slug: target.slug, number: String(target.number) },
            search: { tab: "all", status: "open" },
          });
      }),
    [navigate],
  );
}

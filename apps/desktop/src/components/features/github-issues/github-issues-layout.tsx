import { Outlet, useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { ListDetail } from "#/components/shared/navigation/list-detail";
import { useListDetail } from "#/hooks/use-list-detail";
import { useReturnTo } from "#/hooks/use-return-to";
import { useGitHubIssues } from "#/stores/github-issues";
import { GitHubIssuesList } from "./github-issues-list";

/**
 * Inbox's Issues tab: the repo's GitHub issues in a list that stays, and one
 * issue beside it (FE-203).
 *
 * The same shape as {@link PullsLayout}, with the same column, so the list
 * keeps its width when the tab changes.
 *
 * NOTE: Re-read on focus, never on a timer (FE-75/D7). A window nobody is
 * looking at has nobody to show a change to, and a poll would spend the
 * user's `gh` budget per interval per open window.
 */
export function GitHubIssuesLayout() {
  const { slug } = useParams({ from: "/_app/w/$slug/inbox/issues" });
  const open = useGitHubIssues((state) => state.open);
  const refresh = useGitHubIssues((state) => state.refresh);

  const { number = null } = useParams({ strict: false });
  const returnTo = useReturnTo();
  const control = useListDetail({
    id: "lanework:inbox",
    open: number,
    back: "Back to the issues",
    onBack: () => returnTo({ to: "/w/$slug/inbox/issues", params: { slug } }),
  });

  useEffect(() => {
    void open(slug);
  }, [open, slug]);

  useEffect(() => {
    const onFocus = () => void refresh(slug);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh, slug]);

  return (
    <ListDetail
      control={control}
      handle="Resize issue list"
      collapsible
      list={
        <aside
          aria-label="GitHub issues"
          className="flex h-full min-h-0 flex-col"
        >
          <GitHubIssuesList />
        </aside>
      }
      detail={<Outlet />}
    />
  );
}

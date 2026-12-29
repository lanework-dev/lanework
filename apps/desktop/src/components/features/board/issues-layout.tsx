import {
  Outlet,
  useMatch,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { ListDetail } from "#/components/shared/navigation/list-detail";
import { useListDetail } from "#/hooks/use-list-detail";
import { useReturnTo } from "#/hooks/use-return-to";
import { isEmptyBoard } from "#/lib/board-view";
import { parseIssueSearch } from "#/lib/issue-search";
import { useBoard } from "#/stores/board";
import { usePresencePoll } from "#/stores/board-presence";
import { useLayout } from "#/stores/layout";
import { useCloudFeatures } from "#/stores/session";
import { IssuesList } from "./issues-list";
import { RequestChangesDialog } from "./request-changes-dialog";
import { StaleMoveDialog } from "./stale-move-dialog";

/**
 * The issues screen: a list that stays, and one issue beside it.
 *
 * The same shape as {@link PullsLayout}. The list lives here, not in a child
 * route, so moving between issues never remounts it and it keeps its scroll.
 */
export function IssuesLayout() {
  const { slug } = useParams({ from: "/_app/w/$slug/issues" });
  const project = useBoard(
    (state) => state.projects.find((entry) => entry.slug === slug) ?? null,
  );
  // Nobody else is on a local board, so there is nothing to poll (FE-52/D10).
  const { presence } = useCloudFeatures(project);
  usePresencePoll(presence ? (project?.id ?? null) : null);

  const focusMode = useLayout((state) => state.focusMode);
  const exitFocusMode = useLayout((state) => state.exitFocusMode);
  const onIndex = useMatch({
    from: "/_app/w/$slug/issues/",
    shouldThrow: false,
  });
  const { taskId = "new" } = useParams({ strict: false });

  // A move into Review or Done refused for evidence (FE-119/D3), whichever
  // control made it: open that card, where the checklist scrolls to the
  // first box named and spends the focus. A card with no task id opens by its
  // card id, which the detail route resolves too.
  const navigate = useNavigate();
  const rawSearch = useSearch({ from: "/_app/w/$slug/issues" });
  const returnTo = useReturnTo();
  const control = useListDetail({
    id: "lanework:issues",
    open: onIndex ? null : taskId,
    back: "Back to the issues",
    onBack: () =>
      returnTo({
        to: "/w/$slug/issues",
        params: { slug },
        search: parseIssueSearch(rawSearch),
      }),
  });
  const listRef = control.panelRef;
  const evidenceFocus = useBoard((state) => state.evidenceFocus);
  const clearEvidenceFocus = useBoard((state) => state.clearEvidenceFocus);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per refusal, with the filters as they are then
  useEffect(() => {
    if (!evidenceFocus) return;
    void navigate({
      to: "/w/$slug/issues/$taskId",
      params: { slug, taskId: evidenceFocus.taskId ?? evidenceFocus.cardId },
      search: parseIssueSearch(rawSearch),
    });
  }, [evidenceFocus, clearEvidenceFocus, navigate, slug]);

  // NOTE: Focus mode is left behind when this screen is. It collapses the
  // rail, which has no control of its own; a mode that outlived the screen
  // that offers the toggle would strand somebody with no sidebar.
  useEffect(() => exitFocusMode, [exitFocusMode]);

  useEffect(() => {
    const panel = listRef.current;
    if (!panel) return;
    if (focusMode) panel.collapse();
    else panel.expand();
  }, [focusMode, listRef]);

  // Back on a narrow page's list: it has no toggle to leave the mode with.
  const listOnly = control.narrow === true && !control.reading;
  useEffect(() => {
    if (focusMode && listOnly) exitFocusMode();
  }, [focusMode, listOnly, exitFocusMode]);

  // An empty board has nothing to list or to pick: the index's one empty
  // state (`IssuesEmpty`) takes the whole screen. Writing the first issue
  // brings the two panes.
  const empty = useBoard((state) =>
    state.view ? isEmptyBoard(state.view) : false,
  );
  if (onIndex && empty) return <Outlet />;

  return (
    <>
      <ListDetail
        control={control}
        handle="Resize issue list"
        collapsible
        list={
          <aside aria-label="Issues" className="flex h-full min-h-0 flex-col">
            <IssuesList />
          </aside>
        }
        detail={<Outlet />}
      />
      {/* Every move off a Review lane asks here, whichever control made it. */}
      <RequestChangesDialog />
      <StaleMoveDialog />
    </>
  );
}

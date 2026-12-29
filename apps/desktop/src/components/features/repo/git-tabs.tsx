import { Clock01Icon, GitCompareIcon } from "@hugeicons/core-free-icons";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, useCallback, useRef } from "react";
import { SegmentedControl } from "#/components/shared/common/segmented-control";
import { historySearch } from "#/lib/history-search";
import { type GitTab, useGitView } from "#/stores/git-view";

/**
 * A callback that shows one tab of the Git view.
 *
 * History opens on the commit last open there, and on the file it was
 * narrowed to (FE-130/D9), so going to Changes and back lands on the same.
 *
 * @param listFirst One column shows at a time: the tab is over the list, so
 *   it opens the list, not the commit in its place.
 */
export function useGitTabNavigate(slug: string, listFirst: boolean) {
  const navigate = useNavigate();
  return useCallback(
    (tab: GitTab) => {
      if (tab === "changes") {
        void navigate({ to: "/w/$slug/changes", params: { slug } });
        return;
      }
      const place = useGitView.getState().bySlug[slug];
      const sha = listFirst ? null : place?.sha;
      const search = historySearch(place?.file ?? null);
      void (sha
        ? navigate({
            to: "/w/$slug/history/$sha",
            params: { slug, sha },
            search,
          })
        : navigate({ to: "/w/$slug/history", params: { slug }, search }));
    },
    [navigate, slug, listFirst],
  );
}

/**
 * The Git view's two tabs, at the top of the list column (FE-130/D11).
 *
 * The same pill as Inbox's Pull requests/Issues, in the same place: drawn
 * through `SourceHeader`, above the column's search box. Each tab is an address
 * (`/changes`, `/history/$sha`), so Back moves between them, and `go` does the
 * navigating. ←/→ (and Home/End) move between the two.
 */
export function GitTabs({
  tab,
  changed,
  go,
}: {
  tab: GitTab;
  /** How many files changed, for the Changes tab's badge. */
  changed: number;
  go: (tab: GitTab) => void;
}) {
  const box = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next: GitTab | null =
      event.key === "ArrowLeft" || event.key === "Home"
        ? "changes"
        : event.key === "ArrowRight" || event.key === "End"
          ? "history"
          : null;
    if (!next) return;
    event.preventDefault();
    if (next !== tab) go(next);
    // Changes is the first button, History the second.
    box.current
      ?.querySelectorAll("button")
      [next === "changes" ? 0 : 1]?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only routes arrow keys from the buttons inside it.
    <div ref={box} className="shrink-0" onKeyDown={onKeyDown}>
      <SegmentedControl
        label="Commits"
        semantics="current"
        value={tab}
        onChange={go}
        options={[
          {
            value: "changes",
            label: "Changes",
            icon: GitCompareIcon,
            badge: changed,
          },
          { value: "history", label: "History", icon: Clock01Icon },
        ]}
      />
    </div>
  );
}

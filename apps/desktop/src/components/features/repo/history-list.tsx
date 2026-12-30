import {
  Clock01Icon,
  GitCommitIcon,
  RefreshIcon,
  SquareArrowUp02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useParams } from "@tanstack/react-router";
import { Fragment, useEffect, useRef } from "react";
import { AccountOrb } from "#/components/shared/common/account-orb";
import {
  LIST_ACTION,
  LIST_ACTION_ICON,
} from "#/components/shared/common/list-search";
import { Spinner } from "#/components/shared/common/spinner";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  HeldReadAction,
  RepoMessage,
} from "#/components/shared/repo/repo-empty";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  type HistoryFile,
  historySearch,
  sameHistoryFile,
} from "#/lib/history-search";
import { relativeTime } from "#/lib/relative-time";
import { cardKey, useWorktree } from "#/stores/worktree";
import type {
  CommitSummary,
  FileCommitSummary,
} from "../../../../shared/worktree";
import { CommitCards } from "./history-list.cards";

/**
 * Repository › History: HEAD's commits, newest first (FE-22/D11).
 *
 * - A page of 100, and the next page when the last row scrolls into view,
 *   except while searching, when loading more is an explicit action.
 * - The ↑ at a subject's end marks a commit no remote branch has yet: what
 *   the next push sends.
 *
 * NOTE: The mark beside an author is an orb seeded by their email, not a
 * Gravatar. It is drawn from nothing but the commit, so opening History sends
 * no request anywhere about who wrote this repository.
 *
 * The search box is not drawn here: it sits in the column's header with the
 * tabs (`GitLayout`), as Inbox's does, and its query comes in as a prop.
 */
export function HistoryList({
  query,
  file,
  paneSays,
  onOpen,
}: {
  query: string;
  /** Only this file's commits, each with its cards (FE-282). */
  file: HistoryFile | null;
  /** The pane is on `HistoryEmpty`, which says there is no commit. */
  paneSays: boolean;
  /** A commit was pressed, the one on screen too. */
  onOpen: () => void;
}) {
  const params = useParams({ strict: false }) as { slug?: string };
  const slug = params.slug ?? "";
  const {
    commits,
    more,
    loading,
    read,
    error,
    titles,
    loadMore: moreHistory,
    reopen,
  } = useHistorySource(slug, file);
  const refresh = useWorktree((state) => state.refresh);
  const askAgain = useWorktree((state) => state.askAgain);
  const sentinel = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? commits.filter((commit) =>
        [
          commit.subject,
          commit.authorName,
          commit.authorEmail,
          commit.sha,
          ...(commit.cards ?? []).flatMap(({ taskId }) => [
            taskId,
            titles[cardKey({ taskId, at: commit.at ?? 0 })] ?? "",
          ]),
        ].some((value) => value.toLowerCase().includes(needle)),
      )
    : commits;
  const now = Date.now();
  const dayFormatter = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !more || loading || needle || !commits.length) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void moreHistory();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [more, moreHistory, loading, needle, commits.length]);

  if (!commits.length) {
    if (error)
      return (
        <RepoMessage title="The history could not be read" description={error}>
          <HeldReadAction
            message={error}
            onRetry={async (refusal) => {
              if (refusal === "refused") await askAgain(slug, file?.folder);
              await refresh();
              await reopen();
            }}
          />
        </RepoMessage>
      );
    // Not read yet is a loading state, not "No commits yet".
    return loading || !read ? (
      <ListSkeleton label="Reading the history" lines={2} rows={7} />
    ) : paneSays ? null : file ? (
      <RepoMessage
        title="No commits yet"
        description="This file is not in a commit of this branch. Commit it from Changes and its history starts here."
      />
    ) : (
      <RepoMessage
        title="No commits yet"
        description="Make the first commit from Changes and it appears here."
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav
        aria-label="Commits"
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-1.5 pb-1.5"
      >
        {visible.map((commit, index) => {
          const date = new Date(commit.authoredAt);
          const previous = visible[index - 1];
          const startsDay =
            !previous ||
            date.toDateString() !==
              new Date(previous.authoredAt).toDateString();

          return (
            <Fragment key={commit.sha}>
              {startsDay && (
                <h2 className="text-muted-foreground px-2.5 pt-4 pb-2 text-xs font-medium first:pt-2">
                  {dayFormatter.format(date)}
                </h2>
              )}
              {/* The link covers the row; a card's own link lies over it. */}
              <div className="hover:bg-foreground/[0.04] has-[>[aria-current]]:bg-foreground/[0.06] relative flex min-w-0 flex-col gap-1.5 rounded-md px-2.5 py-2">
                <Link
                  to="/w/$slug/history/$sha"
                  params={{ slug, sha: commit.sha }}
                  search={historySearch(file)}
                  onClick={onOpen}
                  className="focus-visible:after:ring-accent-brand flex min-w-0 flex-col gap-1 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[length:calc(13px*var(--lw-font-scale,1))]">
                      {commit.subject}
                    </span>
                    {commit.unpushed && (
                      <span
                        role="img"
                        aria-label="Not pushed yet"
                        title="Not pushed yet"
                        className="text-muted-foreground flex shrink-0"
                      >
                        <HugeiconsIcon
                          icon={SquareArrowUp02Icon}
                          className="size-3.5"
                          strokeWidth={1.8}
                          aria-hidden="true"
                        />
                      </span>
                    )}
                  </span>
                  <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
                    <AccountOrb seed={commit.authorEmail} className="size-4" />
                    <span className="min-w-0 truncate">
                      {commit.authorName}
                    </span>
                    <time
                      dateTime={commit.authoredAt}
                      className="flex shrink-0 items-center gap-1"
                    >
                      <HugeiconsIcon
                        icon={Clock01Icon}
                        className="size-3"
                        strokeWidth={1.8}
                        aria-hidden="true"
                      />
                      {relativeTime(commit.authoredAt, now)}
                    </time>
                    <span className="flex min-w-0 items-center gap-1 font-mono">
                      <HugeiconsIcon
                        icon={GitCommitIcon}
                        className="size-3 shrink-0"
                        strokeWidth={1.8}
                        aria-hidden="true"
                      />
                      <span className="truncate">{commit.shortSha}</span>
                    </span>
                  </span>
                </Link>
                {commit.cards && commit.cards.length > 0 && (
                  <CommitCards
                    slug={slug}
                    cards={commit.cards}
                    at={commit.at ?? 0}
                    titles={titles}
                  />
                )}
              </div>
            </Fragment>
          );
        })}
        {needle && !visible.length && (
          <Empty role="status" className="flex-none py-6">
            <EmptyHeader>
              <EmptyTitle>No matches</EmptyTitle>
              <EmptyDescription>
                No matching commits in the loaded history.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {needle && more && (
          <Button
            variant="outline"
            className="mx-2.5 my-2 self-start"
            disabled={loading}
            onClick={() => void moreHistory()}
          >
            Load more commits
          </Button>
        )}
        <div ref={sentinel} className="h-px shrink-0" />
        {loading && (
          <ListSkeleton
            label="Loading more commits"
            lines={2}
            rows={2}
            className="px-0"
          />
        )}
        {error && (
          <p role="alert" className="text-destructive px-2.5 py-2 text-xs">
            {error}
          </p>
        )}
      </nav>
    </div>
  );
}

/** A commit of either list; only a file's names its cards. */
type ListedCommit = CommitSummary &
  Partial<Pick<FileCommitSummary, "at" | "cards">>;

const NO_COMMITS: ListedCommit[] = [];
const NO_TITLES: Record<string, string | null> = {};

/** What the list draws: the whole History, or one file's (FE-282). */
export function useHistorySource(slug: string, file: HistoryFile | null) {
  const history = useWorktree((state) => state.history);
  const historyMore = useWorktree((state) => state.historyMore);
  const historyLoading = useWorktree((state) => state.historyLoading);
  const historyRead = useWorktree((state) => state.historyRead);
  const historyError = useWorktree((state) => state.historyError);
  const moreHistory = useWorktree((state) => state.moreHistory);
  const openHistory = useWorktree((state) => state.openHistory);
  const fileHistory = useWorktree((state) => state.fileHistory);
  const moreFileHistory = useWorktree((state) => state.moreFileHistory);
  const openFileHistory = useWorktree((state) => state.openFileHistory);
  if (!file)
    return {
      commits: history as ListedCommit[],
      more: historyMore,
      loading: historyLoading,
      read: historyRead,
      error: historyError,
      titles: NO_TITLES,
      loadMore: moreHistory,
      reopen: () => openHistory(slug),
    };
  // Another file's answer is never drawn under this one's name.
  const held =
    fileHistory?.slug === slug && sameHistoryFile(fileHistory.file, file)
      ? fileHistory
      : null;
  return {
    commits: held?.commits ?? NO_COMMITS,
    more: held?.more ?? false,
    loading: held?.loading ?? true,
    read: held?.read ?? false,
    error: held?.error ?? null,
    titles: held?.titles ?? NO_TITLES,
    loadMore: moreFileHistory,
    reopen: () => openFileHistory(slug, file),
  };
}

/**
 * History's Refresh, beside the search box in the column's header, as Inbox
 * keeps its Refresh beside its list's search.
 */
export function HistoryRefresh({ file }: { file: HistoryFile | null }) {
  const params = useParams({ strict: false }) as { slug?: string };
  const slug = params.slug ?? "";
  const refresh = useWorktree((state) => state.refresh);
  const { loading, reopen } = useHistorySource(slug, file);
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Refresh history"
      title="Refresh"
      disabled={loading}
      onClick={() => void refresh().then(() => (slug ? reopen() : undefined))}
      className={LIST_ACTION}
    >
      {loading ? (
        <Spinner kind="scanning" className={LIST_ACTION_ICON} />
      ) : (
        <HugeiconsIcon
          icon={RefreshIcon}
          strokeWidth={1.8}
          aria-hidden="true"
          className={LIST_ACTION_ICON}
        />
      )}
    </Button>
  );
}

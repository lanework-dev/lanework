import {
  Clock01Icon,
  Copy01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AccountOrb } from "#/components/shared/common/account-orb";
import { type LoadSides, PatchView } from "#/components/shared/diff/patch-view";
import { DocumentSkeleton } from "#/components/shared/loading/skeletons";
import { RepoMessage } from "#/components/shared/repo/repo-empty";
import { Button } from "#/components/ui/button";
import { type HistoryFile, sameHistoryFile } from "#/lib/history-search";
import { desktopSurface } from "#/server/desktop";
import { useWorktree } from "#/stores/worktree";
import type { CommitSummary } from "../../../../shared/worktree";
import { DiffToolbar } from "./diff-toolbar";

/** "26 Sep 2026" — a commit's day, in the reader's locale. */
function day(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
}

function CopySha({ sha }: { sha: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => {
        void navigator.clipboard
          .writeText(sha)
          .then(() => setCopied(true))
          .catch(() => {});
      }}
    >
      <HugeiconsIcon
        icon={copied ? Tick02Icon : Copy01Icon}
        strokeWidth={1.8}
        data-icon="inline-start"
        aria-hidden="true"
      />
      {copied ? "Copied" : "Commit SHA"}
    </Button>
  );
}

function CommitHeader({ commit }: { commit: CommitSummary }) {
  return (
    <header className="border-sidebar-border flex gap-3 border-b px-4 py-3">
      <AccountOrb seed={commit.authorEmail} className="size-9" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
              {commit.authorName}
            </span>
            <span className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs">
              <span className="truncate">{commit.authorEmail}</span>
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
                {day(commit.authoredAt)}
              </time>
            </span>
          </div>
          <CopySha sha={commit.sha} />
        </div>
        <p className="text-[length:calc(13px*var(--lw-font-scale,1))] break-words">
          {commit.subject}
        </p>
        {commit.body && (
          <p className="text-muted-foreground text-xs/relaxed break-words whitespace-pre-wrap">
            {commit.body}
          </p>
        )}
      </div>
    </header>
  );
}

/**
 * One commit: who, when, why, and what it changed (FE-22/D11).
 *
 * The header rides inside the diff's scroller, above the first file, so a
 * long commit scrolls it away instead of pinning a block of prose over the
 * code somebody came to read.
 *
 * The commit is a prop, not read from the URL: the History tab stays mounted
 * while Changes is shown (FE-130/D9), and keeps the commit it had open.
 *
 * With `file`, History shows that file alone (FE-282): the commit is read in
 * the file's folder, and its diff opens on the file, by the name it had then.
 *
 * @param pressedAt Moves with each press on a commit, so pressing the open
 *   one again brings its file back on screen.
 */
export function CommitDetail({
  slug,
  sha,
  file = null,
  pressedAt = 0,
}: {
  slug: string;
  sha: string;
  file?: HistoryFile | null;
  pressedAt?: number;
}) {
  const folder = file?.folder ?? 0;
  const change = useWorktree((state) => state.commit);
  const error = useWorktree((state) => state.commitError);
  const openCommit = useWorktree((state) => state.openCommit);
  const diffStyle = useWorktree((state) => state.diffStyle);

  useEffect(() => {
    void openCommit(slug, sha, folder);
  }, [openCommit, slug, sha, folder]);

  // The list knows the file's name at this commit. Opened by a link before
  // the list is read, the name waits for it; not in the list, it is today's.
  const path = useWorktree((state) => {
    if (!file) return null;
    const { fileHistory } = state;
    if (!fileHistory?.read || !sameHistoryFile(fileHistory.file, file))
      return null;
    return (
      fileHistory.commits.find((commit) => commit.sha === sha)?.path ??
      file.path
    );
  });
  const focus = useMemo(
    () => (path ? { path, at: pressedAt } : null),
    [path, pressedAt],
  );

  const counts = useMemo(
    () => new Map((change?.files ?? []).map((file) => [file.path, file])),
    [change],
  );

  /**
   * Reads both sides of a file for expanding around a hunk.
   *
   * NOTE: Both sides come from git, never from disk: the file as it is now
   * has nothing to do with a commit made last week. `<sha>^` is the first
   * parent; a root commit has none, and its old side is empty.
   */
  const loadSides = useCallback<LoadSides>(
    async (oldPath, newPath) => {
      const [oldText, newText] = await Promise.all([
        desktopSurface("worktree").fileText(
          slug,
          oldPath,
          {
            kind: "rev",
            rev: `${sha}^`,
          },
          folder,
        ),
        desktopSurface("worktree").fileText(
          slug,
          newPath,
          {
            kind: "rev",
            rev: sha,
          },
          folder,
        ),
      ]);
      return { oldText: oldText ?? "", newText: newText ?? "" };
    },
    [sha, slug, folder],
  );

  if (error && change?.commit.sha !== sha)
    return (
      <RepoMessage title="That commit could not be read" description={error} />
    );
  if (!change?.commit.sha.startsWith(sha.slice(0, 7)))
    return <DocumentSkeleton label="Reading the commit" code />;

  const additions = change.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = change.files.reduce((sum, file) => sum + file.deletions, 0);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <DiffToolbar additions={additions} deletions={deletions} />
      <PatchView
        // NOTE: Keyed by the commit. Fold state belongs to one commit's files,
        // and carrying it into another's folds files that are not the same.
        key={change.commit.sha}
        patch={change.patch}
        counts={counts}
        loadSides={loadSides}
        diffStyle={diffStyle}
        focus={focus}
        header={<CommitHeader commit={change.commit} />}
      />
    </div>
  );
}

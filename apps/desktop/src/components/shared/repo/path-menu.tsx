import { useNavigate } from "@tanstack/react-router";
import { type ComponentProps, useEffect, useState } from "react";
import { isPageFile } from "#/../shared/browser";
import {
  type IgnoreTarget,
  opensByDefault,
  type PathGit,
} from "#/../shared/worktree";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "#/components/ui/context-menu";
import { useProjectKey } from "#/hooks/use-project-key";
import { historySearch } from "#/lib/history-search";
import { ipcMessage } from "#/lib/ipc-error";
import { openPageFile } from "#/stores/browser";
import { parentDir, useFiles } from "#/stores/files";
import { notify } from "#/stores/notify";
import { IGNORE_FILES, ignorePath } from "#/stores/path-git";
import { useTerminal } from "#/stores/terminal";
import { useWorktree } from "#/stores/worktree";

/** The `@pierre/trees` row an event happened on; its path crosses the shadow root. */
export function rowPath(event: Event): string | undefined {
  const row = event
    .composedPath()
    .find(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && node.dataset.itemPath !== undefined,
    );
  return row?.dataset.itemPath;
}

export interface PathMenuItemsProps {
  /** Path relative to the repository root; a trailing `/` marks a folder. */
  path: string;
  /** Absolute path to the repository root, used by Copy Path. */
  root: string | null;
  /** Project slug, used for worktree actions, terminal, and Open in Files. */
  slug: string | null;
  /** Linked folder index when the tree shows a secondary worktree. */
  folder?: number;
  /** Whether `path` is a folder (defaults to `path.endsWith("/")`). */
  isFolder?: boolean;
  /**
   * Whether the path exists on disk locally. When false, items that need the
   * local file are hidden; in a pull request's tree they are greyed out, as
   * the answer comes after the menu opened.
   */
  exists?: boolean;
  /**
   * The row of a pull request's tree, whose file may not be in this checkout.
   */
  pull?: {
    /**
     * The pull request's own path for it, a folder's ending in `/`: what git
     * is asked about, where `path` may be another file that ends the same.
     * Null when the pull request is of another repository.
     */
    path: string | null;
    /** Its page on GitHub at the pull request's commit. */
    permalink: string | null;
  };
  /** Whether to include "Open in Files" (hidden inside the Files tree itself). */
  showOpenInFiles?: boolean;
}

/**
 * Whether the repository the tree shows has a GitHub remote, as it was when
 * the menu opened: an item must not appear under the pointer.
 */
function useOnGitHub(slug: string | null, folder: number): boolean {
  const primary = useWorktree(
    (state) =>
      state.slug === slug &&
      state.state?.kind === "ready" &&
      state.state.github,
  );
  const other = useFiles(
    (state) =>
      state.slug === slug &&
      state.folder === folder &&
      state.folderStatus?.kind === "ready" &&
      state.folderStatus.github,
  );
  const [onGitHub] = useState(folder === 0 ? primary : other);
  return onGitHub;
}

/**
 * Where `path` stands with git, asked once as the menu opens on it. Null
 * until the answer is there, and when there is none.
 */
function usePathGit(
  slug: string | null,
  path: string | null,
  folder: number,
  pull: boolean,
): PathGit | null {
  const key = JSON.stringify([slug, path, folder, pull]);
  const [answer, setAnswer] = useState<{ key: string; git: PathGit }>();
  useEffect(() => {
    const surface = window.desktop?.worktree;
    if (!slug || !path || !surface) return;
    let cancelled = false;
    void surface
      .pathGit(slug, path, folder, pull)
      .then((git) => {
        if (!cancelled) setAnswer({ key, git });
      })
      // Its items stay greyed out. A repository whose reads the user refused
      // answers every read this way.
      .catch((error: unknown) => console.warn(error));
    return () => {
      cancelled = true;
    };
  }, [slug, path, folder, pull, key]);
  // Another row's answer, while this one's is on its way, is not this one's.
  return answer?.key === key ? answer.git : null;
}

/**
 * Shared path actions for file-tree and change-list context menus: Finder,
 * Terminal, Default App, Open in Files, the git group, and clipboard paths.
 *
 * A folder's path drops any trailing `/`.
 */
export function PathMenuItems({
  path,
  root,
  slug,
  folder,
  isFolder,
  exists = true,
  pull,
  showOpenInFiles = true,
}: PathMenuItemsProps) {
  const navigate = useNavigate();
  const revealInFiles = useFiles((state) => state.reveal);
  const terminalKey = useProjectKey(slug ?? undefined);
  const startTerminal = useTerminal((state) => state.start);

  const isDir = isFolder ?? path.endsWith("/");
  const relative = path.replace(/\/+$/, "");
  const absolute = root ? `${root.replace(/\/+$/, "")}/${relative}` : null;
  const surface = window.desktop?.worktree;

  // git's name for the row; `pull.path` says why it may not be `path`.
  const gitPath = pull ? pull.path : path;
  const git = usePathGit(slug, gitPath, folder ?? 0, pull !== undefined);
  const onGitHub = useOnGitHub(slug, folder ?? 0) || pull !== undefined;
  const permalink = pull ? pull.permalink : (git?.permalink ?? null);

  // Failures (the file went away, a refused executable) have no row to show
  // on; the menu has already closed. Logged, never thrown into the tree.
  const run = (action: () => Promise<void>) =>
    void action().catch((error: unknown) => console.warn(error));
  const copy = (text: string) => run(() => navigator.clipboard.writeText(text));

  const openInTerminal = () => {
    if (!slug || !terminalKey) return;
    const dir = isDir ? relative : parentDir(relative).replace(/\/$/, "");
    void startTerminal(slug, terminalKey, {
      at: { path: dir, folder: folder ?? 0 },
    });
  };

  const openInFiles = () => {
    if (!slug) return;
    // Files opens file tabs; a folder falls back to Reveal in Finder, as
    // `file-opener.tsx` does.
    if (isDir) {
      if (!surface) return;
      run(() => surface.reveal(slug, relative, folder));
      return;
    }
    revealInFiles(slug, relative);
    void navigate({ to: "/w/$slug/files", params: { slug } });
  };

  // Its own commits in Commits › History, read in the folder the tree shows
  // (FE-282). git may know a file that is not on disk, so it stays then.
  const openHistory = () => {
    if (!slug || !gitPath) return;
    void navigate({
      to: "/w/$slug/history",
      params: { slug },
      search: historySearch({ path: gitPath, folder: folder ?? 0 }),
    });
  };

  const ignore = (target: IgnoreTarget) => {
    if (!slug || !gitPath) return;
    void ignorePath(slug, gitPath, target, {
      folder: folder ?? 0,
      shown: !pull,
    });
  };

  const openPermalink = () => {
    if (!permalink) return;
    window.desktop?.conversation.openLink(permalink).catch((error: unknown) =>
      notify("error", "Could not open the permalink", {
        description: ipcMessage(error, "The browser did not open."),
      }),
    );
  };
  const copyPermalink = () => {
    if (!permalink) return;
    navigator.clipboard.writeText(permalink).catch((error: unknown) =>
      notify("error", "Could not copy the permalink", {
        description: ipcMessage(error, "The clipboard is not available."),
      }),
    );
  };

  return (
    <>
      {(exists || pull) && (
        <>
          <ContextMenuItem
            disabled={!exists || !surface || !slug}
            onClick={() =>
              slug &&
              surface &&
              run(() => surface.reveal(slug, relative, folder))
            }
          >
            Reveal in Finder
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!exists || !terminalKey}
            onClick={openInTerminal}
          >
            Open in Terminal
          </ContextMenuItem>
          <ContextMenuItem
            // Opening an app or a script runs it; main refuses those too. A
            // folder is refused as well (files only): Reveal in Finder opens it.
            disabled={
              !exists || !surface || !slug || isDir || !opensByDefault(relative)
            }
            onClick={() =>
              slug &&
              surface &&
              run(() => surface.openDefault(slug, relative, folder))
            }
          >
            Open in Default App
          </ContextMenuItem>
          {!isDir && isPageFile(relative) && (
            <ContextMenuItem
              disabled={!exists || !surface || !slug}
              onClick={() =>
                slug &&
                openPageFile(slug, { folder: folder ?? 0, path: relative })
              }
            >
              Open in Browser
            </ContextMenuItem>
          )}
          {showOpenInFiles && (
            <ContextMenuItem
              disabled={!exists || !slug || (isDir && !surface)}
              onClick={openInFiles}
            >
              Open in Files
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
        </>
      )}
      {(["gitignore", "exclude"] as const).map((target) => (
        <ContextMenuItem
          key={target}
          disabled={!git?.ignorable}
          onClick={() => ignore(target)}
        >
          Add to {IGNORE_FILES[target]}
        </ContextMenuItem>
      ))}
      {!isDir && (
        <ContextMenuItem
          // Files and Changes offer it at once: a file with no commit says so
          // on the page it opens.
          disabled={!surface || !slug || !gitPath || (pull && !git?.committed)}
          onClick={openHistory}
        >
          View History
        </ContextMenuItem>
      )}
      {onGitHub && (
        <>
          <ContextMenuItem disabled={!permalink} onClick={openPermalink}>
            Open File Permalink
          </ContextMenuItem>
          <ContextMenuItem disabled={!permalink} onClick={copyPermalink}>
            Copy File Permalink
          </ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={!absolute}
        onClick={() => absolute && copy(absolute)}
      >
        Copy Path
      </ContextMenuItem>
      <ContextMenuItem onClick={() => copy(relative)}>
        Copy Relative Path
      </ContextMenuItem>
    </>
  );
}

/** Standalone context menu popup wrapping {@link PathMenuItems}. */
export function PathMenu({
  finalFocus,
  ...props
}: PathMenuItemsProps &
  Pick<ComponentProps<typeof ContextMenuContent>, "finalFocus">) {
  return (
    <ContextMenuContent finalFocus={finalFocus}>
      <PathMenuItems {...props} />
    </ContextMenuContent>
  );
}

import { ipcMessage } from "#/lib/ipc-error";
import { desktopSurface } from "#/server/desktop";
import { useFiles } from "#/stores/files";
import { notify } from "#/stores/notify";
import { useWorktree } from "#/stores/worktree";
import type { IgnoreTarget } from "../../shared/worktree";

/** What the user reads for each ignore file. */
export const IGNORE_FILES: Record<IgnoreTarget, string> = {
  gitignore: ".gitignore",
  exclude: ".git/info/exclude",
};

/**
 * Make git ignore one path, then read Files, Changes and the rail's counts
 * again (FE-283).
 *
 * A failure, and a rule another one wins over, are said in a toast.
 *
 * @param path From the repository's top; a folder may end in `/`.
 * @param shown Whether the tree it was asked from shows the result. One that
 *   does not (a pull request's files) gets a toast for success too.
 */
export async function ignorePath(
  slug: string,
  path: string,
  target: IgnoreTarget,
  { folder, shown }: { folder: number; shown: boolean },
): Promise<void> {
  const name = path.replace(/\/$/, "").split("/").pop() ?? path;
  const file = IGNORE_FILES[target];
  try {
    const result = await desktopSurface("worktree").ignore(
      slug,
      path,
      target,
      folder,
    );
    if (result.kind === "kept")
      notify("warning", `git still does not ignore ${name}`, {
        description: result.by
          ? `The rule is in ${file}, but line ${result.by.line} of ${result.by.file} wins over it: ${result.by.rule}`
          : `The rule is in ${file}, but another one wins over it.`,
        project: slug,
      });
    else if (!shown)
      notify("success", `Added ${name} to ${file}`, {
        project: slug,
        inbox: false,
      });
  } catch (error) {
    notify("error", `Could not add ${name} to ${file}`, {
      description: ipcMessage(error, "The file could not be written."),
      project: slug,
    });
  }
  // After a failure too: it often means the tree was out of date.
  if (useFiles.getState().slug === slug) void useFiles.getState().refresh();
  if (useWorktree.getState().slug === slug)
    void useWorktree.getState().refresh();
}

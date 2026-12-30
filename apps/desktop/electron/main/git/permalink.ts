// The GitHub permalink of a path in a repository (FE-283).
//
// It points at the newest commit GitHub already has that contains the path,
// so it always opens. That is read from the remote-tracking refs, never from
// the network: what was pushed or fetched here is what GitHub is known to
// have. A remote branch that moved on or was deleted since still had the
// commit.
//
// NOTE: Electron-free, so a unit run can call it. The caller has asked the
// folder's trust answer (`assertReadable`).
import { permalinkUrl, type RepoRef } from "../../../shared/git";
import { githubRepo, listRemotes } from "./remote";
import { gitReadOut } from "./runner";

/**
 * The newest commits of HEAD's history that a branch of `remotes` has, newest
 * first.
 *
 * - One when HEAD is pushed (itself) or its unpushed commits sit on one
 *   pushed commit. More when an unpushed merge joins pushed branches.
 * - None when nothing in HEAD's history was pushed. A shallow clone that
 *   cannot connect the two answers none as well.
 *
 * @throws When the repository has no commit yet.
 */
async function pushedCommits(
  top: string,
  remotes: string[],
): Promise<string[]> {
  const raw = await gitReadOut(top, [
    "rev-list",
    "--boundary",
    "--timestamp",
    "HEAD",
    "--not",
    ...remotes.map((name) => `--remotes=${name}`),
  ]);
  // No line at all: every commit of HEAD is on the remote.
  if (!raw.trim())
    return [(await gitReadOut(top, ["rev-parse", "HEAD"])).trim()];
  return raw
    .split("\n")
    .map((line) => /^(\d+) -([0-9a-f]+)$/.exec(line))
    .filter((match) => match !== null)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .map((match) => match[2]);
}

/**
 * What `path` is at `sha`. Null when it is not there, and for a submodule,
 * which GitHub has no page for under this repository.
 */
async function kindAt(
  top: string,
  sha: string,
  path: string,
): Promise<"blob" | "tree" | null> {
  const entry = await gitReadOut(top, ["ls-tree", "-z", sha, "--", path]);
  const type = /^\d+ (\w+) /.exec(entry)?.[1];
  return type === "blob" || type === "tree" ? type : null;
}

/** Whether a branch of `remote` has the commit. */
async function remoteHas(
  top: string,
  remote: string,
  sha: string,
): Promise<boolean> {
  const refs = await gitReadOut(top, [
    "for-each-ref",
    `--contains=${sha}`,
    "--count=1",
    "--format=%(refname)",
    `refs/remotes/${remote}/`,
  ]);
  return refs.trim() !== "";
}

/**
 * The permalink of `path`, or null when the repository has no GitHub remote
 * or GitHub does not have the path under this name yet.
 *
 * A file renamed or added in unpushed commits has none until the push, and
 * one deleted from the pushed branch has none either.
 *
 * @param path From the repository's top, with no trailing `/`.
 */
export async function permalink(
  top: string,
  path: string,
): Promise<string | null> {
  const github: { name: string; repo: RepoRef }[] = [];
  for (const { name, url } of await listRemotes(top)) {
    const repo = githubRepo(url);
    // `origin` first: with a fork and its parent both here, a commit that is
    // on both links to the one this checkout came from.
    if (repo) github[name === "origin" ? "unshift" : "push"]({ name, repo });
  }
  if (!github.length) return null;
  const commits = await pushedCommits(
    top,
    github.map(({ name }) => name),
  );
  for (const sha of commits) {
    const kind = await kindAt(top, sha, path);
    if (!kind) continue;
    for (const { name, repo } of github)
      if (github.length === 1 || (await remoteHas(top, name, sha)))
        return permalinkUrl(repo, sha, path, kind);
  }
  return null;
}

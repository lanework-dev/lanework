// Which GitHub repository a git remote's URL names.
//
// NOTE: Electron-free and off the network, so a unit run can call it. An SSH
// alias for github.com (`git@work:owner/repo`) is not told apart from another
// host here; `detect` in `index.ts` asks `gh` about one.
import { parseRepoRef, type RepoRef } from "../../../shared/git";
import { gitReadOut } from "./runner";

/** The host of a remote URL in any of git's forms, lower-cased. */
export function remoteHost(url: string): string | null {
  const scheme = /^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(url);
  if (scheme) return scheme[1].toLowerCase();
  const scp = /^(?:[^@/:]+@)?([^/:]+):/.exec(url);
  return scp ? scp[1].toLowerCase() : null;
}

/** Whether a remote's URL points at github.com. */
export function onGitHub(url: string): boolean {
  const host = remoteHost(url);
  return (
    host === "github.com" ||
    host === "www.github.com" ||
    host === "ssh.github.com"
  );
}

/**
 * The GitHub repository a remote's URL names, or null.
 *
 * Only `owner` and `repo` come out: a user name, password, token or port in
 * the URL stays behind.
 */
export function githubRepo(url: string): RepoRef | null {
  if (!onGitHub(url)) return null;
  const path = url
    .trim()
    .replace(/^[a-z+]+:\/\/[^/]+\/+/i, "")
    .replace(/^(?:[^@/:]+@)?[^/:]+:\/*/, "")
    .replace(/\/+$/, "");
  return parseRepoRef(path);
}

export interface Remote {
  name: string;
  /** Where it is fetched from; empty when it has no URL. */
  url: string;
}

/** The repository's remotes, as `git remote -v` lists them. */
export async function listRemotes(top: string): Promise<Remote[]> {
  const remotes = new Map<string, string>();
  for (const line of (await gitReadOut(top, ["remote", "-v"])).split("\n")) {
    const [name = "", rest = ""] = line.split("\t");
    if (!name) continue;
    // `(push)` lines repeat the name; a partial clone adds `[blob:none]`.
    const url = /^(.*) \(fetch\)(?: \[.*\])?$/.exec(rest)?.[1];
    remotes.set(name, url ?? remotes.get(name) ?? "");
  }
  return [...remotes].map(([name, url]) => ({ name, url }));
}

// The newest commits of one file or folder of a project: for the agents'
// file_history tool (BE-66, `fileCommits`) and for View History in the file
// trees' menu (FE-282, `followFile`). Reads git only; the board side is
// `conversation/file-history.ts`.
//
// `fileCommits`:
// - The path is an agent's text. It is resolved on disk, symlinks included,
//   and must stay inside the folder. git gets it after `--`, and
//   `--literal-pathspecs` (runner.ts) keeps it from being a pattern.
// - The read is one the app makes on its own, so the folder's trust answer
//   (`trust-gate.ts`) is asked for first.
//
// NOTE: Electron-free, so a unit run can call it.
import { realpath, stat } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import type { CommitSummary } from "../../../shared/worktree";
import { gitRead } from "./runner";
import { readsVerdict } from "./trust-gate";

const TIMEOUT_MS = 10_000;
/** Somebody waits on a skeleton here, not an agent on an answer. */
const FOLLOW_TIMEOUT_MS = 60_000;

export interface FileCommit {
  /** Abbreviated. */
  sha: string;
  /** The author's day as they wrote it, `YYYY-MM-DD`. */
  day: string;
  /** Unix ms: the earlier of the author and commit times. */
  at: number;
  subject: string;
  /** The message after its subject. */
  body: string;
}

export interface FileCommits {
  /** Newest first. */
  commits: FileCommit[];
  /** Older commits exist. */
  more: boolean;
  /** Whether the path is on disk now. */
  exists: boolean;
}

/** Fields per commit in {@link LOG_FORMAT}. */
const FIELDS = 5;
// NUL between fields and, with `-z`, between commits: the one byte a commit
// message cannot hold, so no message can pass for a row of its own.
const LOG_FORMAT = "--format=%h%x00%aI%x00%cI%x00%s%x00%b";

/** The commits in `git log -z` output of {@link LOG_FORMAT}. */
export function parseFileLog(stdout: string): FileCommit[] {
  const parts = stdout.split("\0");
  const commits: FileCommit[] = [];
  for (let i = 0; i + FIELDS <= parts.length; i += FIELDS) {
    const [sha = "", authored = "", committed = "", subject = "", body = ""] =
      parts.slice(i, i + FIELDS);
    commits.push({
      sha,
      day: authored.slice(0, 10),
      at: Math.min(Date.parse(authored), Date.parse(committed)),
      subject,
      body,
    });
  }
  return commits;
}

/** A commit that touched the file {@link followFile} was asked about. */
export interface FollowedCommit extends CommitSummary {
  /** The file's path at this commit. */
  path: string;
  /** Unix ms: the earlier of the author and commit times. */
  at: number;
}

/** Fields per commit in {@link FOLLOW_FORMAT}. */
const FOLLOW_FIELDS = 8;
const FOLLOW_FORMAT =
  "--format=%H%x00%h%x00%an%x00%ae%x00%aI%x00%cI%x00%s%x00%b";
/** A `--name-status` letter, which git puts on a line of its own. */
const NAME_STATUS = /^\n?([A-Z])\d*$/;

/**
 * The commits in `git log -z --name-status` output of {@link FOLLOW_FORMAT}.
 *
 * @param path The file's path, for a commit git names no file under.
 */
export function parseFollowedLog(
  stdout: string,
  path: string,
): FollowedCommit[] {
  const parts = stdout.split("\0");
  const commits: FollowedCommit[] = [];
  let i = 0;
  let current = path;
  while (i + FOLLOW_FIELDS <= parts.length) {
    const [
      sha = "",
      shortSha = "",
      authorName = "",
      authorEmail = "",
      authoredAt = "",
      committedAt = "",
      subject = "",
      body = "",
    ] = parts.slice(i, i + FOLLOW_FIELDS);
    i += FOLLOW_FIELDS;
    const status = NAME_STATUS.exec(parts[i] ?? "")?.[1];
    let before = current;
    if (status) {
      // A rename or a copy names the old path first, then the new one.
      const moved = status === "R" || status === "C";
      current = parts[i + (moved ? 2 : 1)] || current;
      before = (moved && parts[i + 1]) || current;
      i += moved ? 3 : 2;
    }
    commits.push({
      sha,
      shortSha,
      subject,
      body: body.trim(),
      authorName,
      authorEmail,
      authoredAt,
      path: current,
      at: Math.min(Date.parse(authoredAt), Date.parse(committedAt)),
    });
    current = before;
  }
  return commits;
}

const OUTSIDE =
  "That path is outside this project's folder. Give a path inside it, relative to the folder.";

/** `full` with its symlinks resolved; what does not exist is kept as named. */
async function realOf(
  full: string,
): Promise<{ path: string; exists: boolean }> {
  const rest: string[] = [];
  for (let at = full; ; at = dirname(at)) {
    const real = await realpath(at).catch(() => null);
    if (real) return { path: join(real, ...rest), exists: rest.length === 0 };
    if (dirname(at) === at) return { path: full, exists: false };
    rest.unshift(basename(at));
  }
}

/**
 * `path` as a path relative to the real `folder`.
 *
 * @throws When it leaves the folder, itself or through a symlink.
 */
export async function pathInFolder(
  folder: string,
  path: string,
): Promise<{ root: string; path: string; exists: boolean }> {
  const root = await realpath(folder).catch(() => null);
  if (!root) throw new Error("This project's folder is not on this machine.");
  const real = await realOf(resolve(folder, path));
  const rel = relative(root, real.path);
  if (rel.split(/[\\/]/)[0] === ".." || isAbsolute(rel))
    throw new Error(OUTSIDE);
  return { root, path: rel || ".", exists: real.exists };
}

/**
 * `git log -z` of `path` in `root`, at most `count` commits. Empty when the
 * repository has no commit yet.
 */
async function logOf(
  root: string,
  path: string,
  count: number,
  args: readonly string[],
  timeout = TIMEOUT_MS,
): Promise<string> {
  try {
    const { stdout } = await gitRead(
      root,
      [
        "log",
        "-z",
        `--max-count=${count}`,
        "--encoding=UTF-8",
        ...args,
        "--",
        path,
      ],
      // The C locale: the two failures below are read from git's own words.
      { timeout, env: { ...process.env, LC_ALL: "C" } },
    );
    return stdout;
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    if (/does not have any commits yet/i.test(said)) return "";
    if (/not a git repository/i.test(said))
      throw new Error(
        "This project's folder is not a git repository, so it has no history.",
      );
    throw error;
  }
}

/**
 * At most `limit` commits that touched the file `path` of the repository at
 * `top`, across its renames, newest first.
 *
 * NOTE: The path is git's own name for the file, never resolved on disk: a
 * tracked link has the link's history, and a file deleted here still has its
 * own. The caller has asked the folder's trust answer (`assertReadable`).
 *
 * @throws When the path is absolute or leaves the repository.
 */
export async function followFile(
  top: string,
  path: string,
  limit: number,
): Promise<{ commits: FollowedCommit[]; more: boolean }> {
  if (!path || isAbsolute(path) || path.split(/[\\/]/).includes(".."))
    throw new Error("That file is not in this repository.");
  const commits = parseFollowedLog(
    await logOf(
      top,
      path,
      limit + 1,
      ["--follow", "--name-status", FOLLOW_FORMAT],
      FOLLOW_TIMEOUT_MS,
    ),
    path,
  );
  return { commits: commits.slice(0, limit), more: commits.length > limit };
}

/**
 * At most `limit` commits that touched `path`, across a file's renames.
 *
 * No commits is an answer (`commits: []`): the path is untracked or missing,
 * or the repository has no commit yet.
 *
 * @throws When the path is outside `folder`, the folder is no git repository,
 *   or the user does not let the app read its git.
 */
export async function fileCommits(
  folder: string,
  path: string,
  limit: number,
): Promise<FileCommits> {
  const target = await pathInFolder(folder, path);
  const verdict = await readsVerdict(folder);
  if (verdict !== "run")
    throw new Error(
      verdict === "refused"
        ? "The user does not let Lanework run git in this folder, because its git settings can run programs. Do not work around it."
        : "Lanework could not check this folder's git settings, so it did not run git in it.",
    );
  const isFolder = await stat(join(target.root, target.path)).then(
    (info) => info.isDirectory(),
    () => false,
  );
  const commits = parseFileLog(
    await logOf(target.root, target.path, limit + 1, [
      // `--follow` is for one file; a folder's log is read as it is named.
      ...(isFolder ? [] : ["--follow"]),
      "--abbrev=8",
      LOG_FORMAT,
    ]),
  );
  return {
    commits: commits.slice(0, limit),
    more: commits.length > limit,
    exists: target.exists,
  };
}

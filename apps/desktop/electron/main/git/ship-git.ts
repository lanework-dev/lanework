// Ship's local half: the branch as git has it, and the refusals before a
// commit or a push. Electron-free.
//
// NOTE: The writes themselves are in `worktree.ts`, the one module that writes
// to a user's folder. This file decides whether they may run.
import {
  MAX_SHIP_COMMITS,
  SHIP_REMOTE,
  type ShipBranch,
  type ShipCommit,
  type ShipCommitRequest,
  type ShipPushRequest,
} from "../../../shared/git";
import type { WorktreeFile } from "../../../shared/worktree";
import { gitReadOut as out, gitRead as read } from "./runner";
import {
  commit,
  createBranch,
  networkEnv,
  pushBranch,
  remotes,
  status,
} from "./worktree";

/** What a write says when the repository is not what the screen showed. */
const MOVED = "The repository changed since this was shown. Check it again.";

/** What counts as the default branch when nothing says which one is. */
const USUAL_DEFAULTS = ["main", "master"];

function same(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
}

/**
 * Why `name` cannot be a branch Ship works on, or null.
 *
 * Git's own rules are asked of git ({@link newBranchName}). These are the two
 * that matter to an argument list: nothing an option could be read from, and
 * nothing that names a ref of another kind.
 */
export function branchNameError(name: string): string | null {
  if (!name || name.length > 250) return "Give the branch a name.";
  if (name.startsWith("-")) return "A branch name cannot start with a dash.";
  if (/^refs\//i.test(name) || /^(?:HEAD|@)$/i.test(name))
    return `${name} is not a name for a branch.`;
  if (/[\s:~^?*[\\\p{Cc}]/u.test(name))
    return "A branch name cannot hold spaces or any of : ~ ^ ? * [ \\";
  return null;
}

async function refExists(top: string, ref: string): Promise<boolean> {
  const { code } = await read(top, ["rev-parse", "--verify", "--quiet", ref], {
    ok: [1, 128],
  });
  return code === 0;
}

/** HEAD's branch (null when detached) and commit (null when there is none). */
async function head(
  top: string,
): Promise<{ name: string | null; sha: string | null }> {
  const [ref, sha] = await Promise.all([
    read(top, ["symbolic-ref", "--quiet", "--short", "HEAD"], { ok: [1] }),
    read(top, ["rev-parse", "--verify", "--quiet", "HEAD"], { ok: [1] }),
  ]);
  return {
    name: ref.code === 0 ? ref.stdout.trim() || null : null,
    sha: sha.code === 0 ? sha.stdout.trim() || null : null,
  };
}

/** The default branch this machine last saw on `origin`, or null. */
async function remoteHead(top: string): Promise<string | null> {
  const prefix = `refs/remotes/${SHIP_REMOTE}/`;
  const { stdout, code } = await read(
    top,
    ["symbolic-ref", "--quiet", `${prefix}HEAD`],
    { ok: [1] },
  );
  const ref = stdout.trim();
  return code === 0 && ref.startsWith(prefix) ? ref.slice(prefix.length) : null;
}

/**
 * The names Ship never commits on, best known first.
 *
 * What GitHub said and what `origin/HEAD` says are both refused, so a default
 * branch renamed since the last fetch is caught by either. With neither, the
 * usual names and the user's `init.defaultBranch` are.
 */
async function defaultNames(
  top: string,
  told: string | null,
): Promise<string[]> {
  const known = [told, await remoteHead(top)].filter(
    (name): name is string => name !== null,
  );
  if (known.length) return [...new Set(known)];
  const { stdout, code } = await read(
    top,
    ["config", "--get", "init.defaultBranch"],
    { ok: [1] },
  );
  const own = code === 0 ? stdout.trim() : "";
  return [...USUAL_DEFAULTS, ...(own ? [own] : [])];
}

/** The commits in a `rev-list` range, newest first, and how many there are. */
async function commitsIn(
  top: string,
  range: string[],
): Promise<{ commits: ShipCommit[]; count: number }> {
  const [raw, count] = await Promise.all([
    out(top, [
      "log",
      `--max-count=${MAX_SHIP_COMMITS}`,
      "--format=%H%x1f%s%x1f%b%x1e",
      ...range,
    ]),
    out(top, ["rev-list", "--count", ...range]),
  ]);
  const commits = raw
    .split("\x1e")
    .map((record) => record.replace(/^\n/, "").split("\x1f"))
    .filter(([sha]) => sha)
    .map(([sha, subject = "", body = ""]) => ({
      sha,
      subject,
      body: body.trim(),
    }));
  return { commits, count: Number.parseInt(count, 10) || 0 };
}

/**
 * The branch, read from git now.
 *
 * @param told The default branch GitHub last named for this repository.
 */
export async function shipBranch(
  top: string,
  told: string | null,
): Promise<ShipBranch> {
  const [{ name, sha }, defaults, names] = await Promise.all([
    head(top),
    defaultNames(top, told),
    remotes(top),
  ]);
  const onDefault =
    name !== null && defaults.some((entry) => same(entry, name));
  // The first default this repository has a branch for, `origin`'s copy first.
  let base: string | null = null;
  let defaultBranch: string | null = null;
  for (const entry of defaults) {
    const ref = (await refExists(top, `refs/remotes/${SHIP_REMOTE}/${entry}`))
      ? `refs/remotes/${SHIP_REMOTE}/${entry}`
      : !onDefault && (await refExists(top, `refs/heads/${entry}`))
        ? `refs/heads/${entry}`
        : null;
    if (!ref) continue;
    base = ref;
    defaultBranch = entry;
    break;
  }
  const tracking = name ? `refs/remotes/${SHIP_REMOTE}/${name}` : null;
  const published = tracking !== null && (await refExists(top, tracking));
  const answer: ShipBranch = {
    name,
    head: sha,
    defaultBranch: defaultBranch ?? (onDefault ? name : null) ?? told,
    onDefault,
    hasRemote: names.includes(SHIP_REMOTE),
    commits: [],
    toPush: 0,
    published,
  };
  // On a default branch `origin` has no copy of, every commit would read as
  // new work. Nothing here says which ones are.
  if (!sha || (onDefault && !base)) return answer;
  const { commits, count } = await commitsIn(
    top,
    base ? ["HEAD", "--not", base] : ["HEAD", "--not", "--remotes"],
  );
  answer.commits = commits;
  answer.toPush =
    published && tracking
      ? Number.parseInt(
          await out(top, ["rev-list", "--count", "HEAD", "--not", tracking]),
          10,
        ) || 0
      : count;
  return answer;
}

/** Whether every commit of `sha` is in `of`; false when git lacks either. */
export async function contains(
  top: string,
  of: string,
  sha: string,
): Promise<boolean> {
  const { code } = await read(top, ["merge-base", "--is-ancestor", sha, of], {
    ok: [1, 128],
  });
  return code === 0;
}

/**
 * Check a name for a branch that does not exist yet.
 *
 * @throws When git would not take it, it is a default branch's name, or it is
 *   taken here or on `origin`.
 */
async function newBranchName(
  top: string,
  name: string,
  defaults: string[],
): Promise<string> {
  const wrong = branchNameError(name);
  if (wrong) throw new Error(wrong);
  const { code } = await read(top, ["check-ref-format", `refs/heads/${name}`], {
    ok: [1],
  });
  if (code !== 0) throw new Error(`git does not accept ${name} as a name.`);
  if ([...defaults, ...USUAL_DEFAULTS].some((entry) => same(entry, name)))
    throw new Error(`${name} is a default branch. Choose another name.`);
  if (
    (await refExists(top, `refs/heads/${name}`)) ||
    (await refExists(top, `refs/remotes/${SHIP_REMOTE}/${name}`))
  )
    throw new Error(`A branch named ${name} already exists.`);
  return name;
}

/**
 * Make a branch at the current commit and check it out, for commits that were
 * made on the default branch. It writes no commit.
 *
 * @throws When `from` is not the default branch checked out now.
 */
export async function shipStartBranch(
  top: string,
  from: string,
  name: string,
  told: string | null,
): Promise<void> {
  const [now, defaults] = await Promise.all([
    head(top),
    defaultNames(top, told),
  ]);
  if (now.name !== from) throw new Error(MOVED);
  if (!now.sha) throw new Error("This repository has no commit yet.");
  if (!defaults.some((entry) => same(entry, from)))
    throw new Error(`${from} is not the default branch.`);
  await createBranch(top, await newBranchName(top, name, defaults));
}

/** The files a commit in `mode` takes, as the commit box counts them. */
function scopeOf(
  files: WorktreeFile[],
  mode: ShipCommitRequest["mode"],
): string[] {
  const staged = files.filter((file) => file.staged !== "none");
  if (mode === "staged") return staged.map((file) => file.path);
  // With something staged, "every tracked change" is not what was shown.
  if (staged.length) return [];
  return files
    .filter((file) => file.status !== "untracked")
    .map((file) => file.path);
}

/**
 * Commit exactly what the step showed, on a branch that is not the default.
 *
 * On the default branch the new branch is made first, in the same press: the
 * commit never lands on the default one. If the commit then fails, the new
 * branch stays checked out with the changes untouched.
 *
 * @throws When the branch or the files are not the ones shown, a file is in
 *   conflict, or git refuses the commit (git's own words).
 */
export async function shipCommit(
  top: string,
  request: ShipCommitRequest,
  told: string | null,
): Promise<void> {
  const [now, defaults, tree] = await Promise.all([
    head(top),
    defaultNames(top, told),
    status(top),
  ]);
  if (!now.name) throw new Error("Check out a branch to commit on it.");
  if (now.name !== request.branch || tree.kind !== "ready")
    throw new Error(MOVED);
  if (tree.files.some((file) => file.status === "conflicted"))
    throw new Error("Resolve the conflicted files before committing.");
  const scope = scopeOf(tree.files, request.mode);
  const shown = new Set(request.files);
  if (
    !scope.length ||
    scope.length !== shown.size ||
    scope.some((path) => !shown.has(path))
  )
    throw new Error(
      "The changes moved since this was shown. Check them again.",
    );
  if (defaults.some((entry) => same(entry, request.branch))) {
    if (!request.newBranch)
      throw new Error(
        `Ship does not commit to ${request.branch}. Name a new branch for it.`,
      );
    if (!now.sha) throw new Error("This repository has no commit yet.");
    await createBranch(
      top,
      await newBranchName(top, request.newBranch, defaults),
    );
  } else if (request.newBranch) throw new Error(MOVED);
  await commit(top, request.message, request.mode);
}

/** `owner/name` at the end of a remote URL, in lower case. */
function repoTail(url: string): string {
  return url
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .split(/[/:]/)
    .slice(-2)
    .join("/")
    .toLowerCase();
}

/**
 * The one address a push to `origin` goes to.
 *
 * @throws When there is not exactly one, or it is not the repository `origin`
 *   is read from: the pull request would then be opened somewhere else.
 */
async function pushAddress(top: string): Promise<string> {
  const lines = (text: string) => text.split("\n").filter(Boolean);
  const [to, from] = await Promise.all([
    out(top, ["remote", "get-url", "--push", "--all", SHIP_REMOTE]).then(lines),
    out(top, ["remote", "get-url", SHIP_REMOTE]).then(lines),
  ]);
  if (to.length !== 1 || !from[0] || repoTail(to[0]) !== repoTail(from[0]))
    throw new Error(
      `${SHIP_REMOTE} pushes to another place than it reads from. Push this branch in a terminal.`,
    );
  return to[0];
}

/**
 * The remote's default branch, asked of the remote itself.
 *
 * NOTE: `git ls-remote`, not `gh` and not `origin/HEAD`: it works without the
 * GitHub CLI, and it is the address about to be pushed to that answers. What
 * this machine remembers may be a rename behind.
 */
async function askDefault(
  top: string,
  address: string,
): Promise<string | null> {
  const raw = await out(top, ["ls-remote", "--symref", "--", address, "HEAD"], {
    timeout: 60_000,
    env: networkEnv(),
  });
  return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(raw)?.[1] ?? null;
}

/**
 * Push the branch the step showed to `origin`, and nothing else.
 *
 * @throws When the branch or its commit is not the one shown, `origin` is
 *   missing, a mirror or points elsewhere, the branch is a default one, or
 *   the default branch cannot be told. Otherwise with git's own words.
 */
export async function shipPush(
  top: string,
  request: ShipPushRequest,
  told: string | null,
): Promise<void> {
  const now = await head(top);
  if (now.name !== request.branch || now.sha !== request.head)
    throw new Error(MOVED);
  const wrong = branchNameError(request.branch);
  if (wrong) throw new Error(wrong);
  if (!(await remotes(top)).includes(SHIP_REMOTE))
    throw new Error(`This repository has no remote named ${SHIP_REMOTE}.`);
  const refuse = (name: string) =>
    new Error(`Ship does not push to ${name}, the default branch.`);
  if (
    (await defaultNames(top, told)).some((entry) => same(entry, request.branch))
  )
    throw refuse(request.branch);
  // A mirror push sends every ref, forced.
  const mirror = await read(
    top,
    ["config", "--type=bool", "--get", `remote.${SHIP_REMOTE}.mirror`],
    { ok: [1] },
  );
  if (mirror.stdout.trim() === "true")
    throw new Error(
      `${SHIP_REMOTE} is a mirror: a push would replace every branch on it. Push this branch in a terminal.`,
    );
  const real = await askDefault(top, await pushAddress(top));
  if (!real)
    throw new Error(
      `${SHIP_REMOTE} did not say which branch is its default, so nothing was pushed.`,
    );
  if (same(real, request.branch)) throw refuse(request.branch);
  await pushBranch(top, SHIP_REMOTE, request.branch);
}

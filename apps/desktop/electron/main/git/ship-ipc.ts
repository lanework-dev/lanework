// Ship's channels (FE-279): one handler a step, and each starts one write.
//
// NOTE: Every refusal is made here or in the files this calls, from a fresh
// read. A button the sheet hides is a hint; this is the rule.
import {
  type GitAccount,
  MERGE_METHODS,
  type MergeMethod,
  type RepoRef,
  type RepoState,
  type ShipBranch,
  type ShipCommitRequest,
  type ShipGitHub,
  type ShipMergeRequest,
  type ShipPullRequest,
  type ShipPushRequest,
  sameRepo,
  selectedRepo,
  shipChannels,
} from "../../../shared/git";
import { arity, int, oneOf, slug as slugArg } from "../ipc-args";
import { GitHubError } from "./gh";
import {
  branchNameError,
  contains,
  shipBranch,
  shipCommit,
  shipPush,
  shipStartBranch,
} from "./ship-git";
import { createPull, readShip, type ShipRepos } from "./ship-github";
import {
  handleRepository,
  readableRepository,
  repositoryTop,
} from "./worktree-ipc";

/** What the pull-request side of `git/index.ts` lends Ship. */
export interface ShipHost {
  /** Who `gh` is signed in as, asked again unless it was fine last time. */
  account: () => Promise<GitAccount>;
  repo: (slug: string) => Promise<RepoState>;
  /** Runs a `gh` call and keeps the account in step with what it learned. */
  withGh: <T>(work: () => Promise<T>) => Promise<T>;
  /** The one merge path, shared with the pull request screen. */
  merge: (
    ref: RepoRef,
    number: number,
    method: MergeMethod,
    headSha: string,
  ) => Promise<void>;
  /** Drop the cached lists a write made stale. */
  forget: (ref: RepoRef) => void;
}

const FULL_SHA = /^[0-9a-f]{40,64}$/i;

/** The most files one commit names; the Changes screen lists fewer. */
const MAX_FILES = 50_000;

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("That is not a step of Ship.");
  return value as Record<string, unknown>;
}

/** @throws When it is blank, too long, or `lines` is false and it has some. */
function words(
  value: unknown,
  max: number,
  message: string,
  lines = false,
): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(message);
  const text = value.trim();
  if (text.length > max) throw new Error("That text is too long.");
  if (text.includes("\0") || (!lines && /\p{Cc}/u.test(text)))
    throw new Error("That text holds characters that cannot be sent.");
  return text;
}

function branchArg(value: unknown): string {
  if (typeof value !== "string") throw new Error("A branch is required.");
  const wrong = branchNameError(value);
  if (wrong) throw new Error(wrong);
  return value;
}

function shaArg(value: unknown): string {
  if (typeof value !== "string" || !FULL_SHA.test(value))
    throw new Error("A full commit is required.");
  return value;
}

function commitArgs(value: unknown): ShipCommitRequest {
  const given = fields(value);
  const { files } = given;
  if (
    !Array.isArray(files) ||
    !files.length ||
    files.length > MAX_FILES ||
    !files.every(
      (path): path is string =>
        typeof path === "string" && path !== "" && path.length <= 4_096,
    )
  )
    throw new Error("There is nothing to commit.");
  return {
    branch: branchArg(given.branch),
    newBranch: given.newBranch === null ? null : branchArg(given.newBranch),
    message: words(
      given.message,
      20_000,
      "Write a commit message first.",
      true,
    ),
    mode: oneOf(given.mode, ["staged", "tracked"]),
    files,
  };
}

function pushArgs(value: unknown): ShipPushRequest {
  const given = fields(value);
  return { branch: branchArg(given.branch), head: shaArg(given.head) };
}

function pullArgs(value: unknown): ShipPullRequest {
  const given = fields(value);
  const { body } = given;
  if (typeof body !== "string" || body.length > 60_000)
    throw new Error("That description is too long.");
  return {
    branch: branchArg(given.branch),
    head: shaArg(given.head),
    base: branchArg(given.base),
    title: words(given.title, 256, "Give the pull request a title."),
    body,
  };
}

function mergeArgs(value: unknown): ShipMergeRequest {
  const given = fields(value);
  return {
    number: int(given.number, 1, 1_000_000_000, "A pull request is required."),
    method: oneOf(given.method, MERGE_METHODS, "That is not a merge method."),
    headSha: shaArg(given.headSha),
  };
}

/** Why there is no GitHub to ask, in the sentence the step shows. */
function blocked(error: unknown): ShipGitHub {
  if (!(error instanceof GitHubError)) throw error;
  const reasons = {
    missing: "missing",
    auth: "logged-out",
    network: "offline",
    timeout: "offline",
  } as const;
  return {
    kind: "blocked",
    reason:
      error.kind in reasons
        ? reasons[error.kind as keyof typeof reasons]
        : "failed",
    message: error.message,
  };
}

/** Register Ship's handlers. */
export function registerShip(devUrl: string | undefined, host: ShipHost): void {
  /**
   * The default branch GitHub last named, by project.
   *
   * A second opinion for the git-only steps, which must also work without
   * `gh`. A push asks the remote again whatever this holds.
   */
  const told = new Map<string, string>();
  /** The projects a step is running for: one write at a time in each. */
  const running = new Set<string>();

  async function alone<T>(slug: string, work: () => Promise<T>): Promise<T> {
    if (running.has(slug))
      throw new Error("Another step is still running. Wait for it to finish.");
    running.add(slug);
    try {
      return await work();
    } finally {
      running.delete(slug);
    }
  }

  const branchOf = (slug: string, top: string): Promise<ShipBranch> =>
    shipBranch(top, told.get(slug) ?? null);

  /** The project's repos, or null when `origin` is not on GitHub. */
  async function reposOf(slug: string): Promise<ShipRepos | null> {
    const state = await host.repo(slug);
    const base = selectedRepo(state);
    return state.kind === "detected" && base
      ? { base, head: state.repo }
      : null;
  }

  /** GitHub's side, read now for the branch checked out now. */
  async function look(
    slug: string,
    top: string,
    repos: ShipRepos,
    again = true,
  ): Promise<{ branch: ShipBranch } & Awaited<ReturnType<typeof readShip>>> {
    const branch = await branchOf(slug, top);
    const { name, head } = branch;
    const found = await host.withGh(() =>
      readShip(repos, {
        name: branch.onDefault ? null : name,
        head,
        toPush: branch.toPush,
        isIn: async (sha) =>
          head !== null && (head === sha || contains(top, sha, head)),
      }),
    );
    // A fork's parent may name another default than the fork itself.
    if (sameRepo(repos.base, repos.head) && told.get(slug) !== found.base) {
      told.set(slug, found.base);
      // This branch was read under another default. Read it under this one, or
      // its pull request stays unseen until the next look.
      if (again && branch.onDefault) return look(slug, top, repos, false);
    }
    return { branch, ...found };
  }

  async function reposFor(slug: string): Promise<ShipRepos> {
    const repos = await reposOf(slug);
    if (!repos)
      throw new Error("This project's folder is not a GitHub repository.");
    return repos;
  }

  handleRepository(
    shipChannels.branch,
    devUrl,
    async (args): Promise<ShipBranch> => {
      const [name] = arity(args, 1);
      const slug = slugArg(name);
      return branchOf(slug, await readableRepository(slug));
    },
  );

  handleRepository(
    shipChannels.github,
    devUrl,
    async (args): Promise<ShipGitHub> => {
      const [name] = arity(args, 1);
      const slug = slugArg(name);
      const top = await readableRepository(slug);
      try {
        const account = await host.account();
        if (account.kind === "missing")
          return {
            kind: "blocked",
            reason: "missing",
            message:
              "The GitHub CLI (gh) is not installed. Install it and run `gh auth login` in a terminal.",
          };
        if (account.kind === "logged-out")
          return {
            kind: "blocked",
            reason: "logged-out",
            message:
              "The GitHub CLI is not signed in. Run `gh auth login` in a terminal.",
          };
        if (account.kind === "unreachable")
          return {
            kind: "blocked",
            reason: "offline",
            message: "GitHub did not answer. Check your connection.",
          };
        const repos = await reposOf(slug);
        if (!repos)
          return {
            kind: "blocked",
            reason: "not-github",
            message: "This repository has no origin remote on GitHub.",
          };
        const { base, remoteHead, pull } = await look(slug, top, repos);
        return { kind: "ready", repo: repos.base, base, remoteHead, pull };
      } catch (error) {
        return blocked(error);
      }
    },
  );

  handleRepository(
    shipChannels.startBranch,
    devUrl,
    async (args): Promise<void> => {
      const [name, from, to] = arity(args, 3);
      const slug = slugArg(name);
      const branch = branchArg(from);
      const next = branchArg(to);
      await alone(slug, async () =>
        shipStartBranch(
          await repositoryTop(slug),
          branch,
          next,
          told.get(slug) ?? null,
        ),
      );
    },
  );

  handleRepository(shipChannels.commit, devUrl, async (args): Promise<void> => {
    const [name, given] = arity(args, 2);
    const slug = slugArg(name);
    const request = commitArgs(given);
    await alone(slug, async () =>
      shipCommit(await repositoryTop(slug), request, told.get(slug) ?? null),
    );
  });

  handleRepository(shipChannels.push, devUrl, async (args): Promise<void> => {
    const [name, given] = arity(args, 2);
    const slug = slugArg(name);
    const request = pushArgs(given);
    await alone(slug, async () =>
      shipPush(await repositoryTop(slug), request, told.get(slug) ?? null),
    );
  });

  handleRepository(
    shipChannels.openPull,
    devUrl,
    async (args): Promise<void> => {
      const [name, given] = arity(args, 2);
      const slug = slugArg(name);
      const request = pullArgs(given);
      await alone(slug, async () => {
        const repos = await reposFor(slug);
        const { branch, base, remoteHead, pull } = await look(
          slug,
          await repositoryTop(slug),
          repos,
        );
        if (
          branch.name !== request.branch ||
          branch.head !== request.head ||
          base !== request.base
        )
          throw new Error(
            "The branch or its base changed since this was shown. Check it again.",
          );
        if (branch.onDefault || request.branch === base)
          throw new Error(`${base} cannot be merged into itself.`);
        if (pull?.state === "open")
          throw new Error(`Pull request #${pull.number} is already open.`);
        if (remoteHead !== request.head)
          throw new Error("Push the branch before opening a pull request.");
        await host.withGh(() => createPull(repos, request));
        host.forget(repos.base);
      });
    },
  );

  handleRepository(shipChannels.merge, devUrl, async (args): Promise<void> => {
    const [name, given] = arity(args, 2);
    const slug = slugArg(name);
    const request = mergeArgs(given);
    await alone(slug, async () => {
      const repos = await reposFor(slug);
      const { pull } = await look(slug, await repositoryTop(slug), repos);
      if (pull?.number !== request.number)
        throw new Error(
          `#${request.number} is not the pull request of the branch checked out now.`,
        );
      if (pull.headSha.toLowerCase() !== request.headSha.toLowerCase())
        throw new Error(
          "The pull request has new commits since this was shown. Check them first.",
        );
      if (pull.refusal) throw new Error(pull.refusal);
      if (!pull.methods.includes(request.method))
        throw new Error("This repository does not allow that merge method.");
      await host.merge(
        repos.base,
        request.number,
        request.method,
        request.headSha,
      );
    });
  });
}

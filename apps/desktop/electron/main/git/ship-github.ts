// Ship's GitHub half: the branch's pull request, what its base asks of a
// merge, and opening one. Everything goes through `gh.ts`.
import {
  type MergeMethod,
  parsePullUrl,
  type RepoRef,
  type ShipPull,
  type ShipPullRequest,
  sameRepo,
} from "../../../shared/git";
import {
  graphql,
  list,
  record,
  repoArg,
  same,
  str,
  toMergeable,
  toPolicy,
  toState,
} from "./client";
import { GitHubError, gh, ghJson } from "./gh";
import {
  type BaseRules,
  baseRules,
  mergeRefusal,
  shipChecks,
} from "./ship-rules";

/** The branch on this machine, as a read of its pull request needs it. */
export interface LocalBranch {
  /** Null when there is nothing to look a pull request up by. */
  name: string | null;
  head: string | null;
  /** Commits `origin` lacked when git last saw it. */
  toPush: number;
  /** Whether every local commit is in the commit `sha`. */
  isIn: (sha: string) => Promise<boolean>;
}

/** The repos of a checkout: where a pull request goes and where it is from. */
export interface ShipRepos {
  base: RepoRef;
  /** `origin`: the same repo, or the fork it is read as the parent of. */
  head: RepoRef;
}

/** What the base branch asks for; null when GitHub did not say. */
async function readRules(
  ref: RepoRef,
  base: string,
): Promise<BaseRules | null> {
  const branch = encodeURIComponent(base);
  const repo = repoArg(ref);
  try {
    const [rules, protection, queue] = await Promise.all([
      ghJson(["api", `repos/${repo}/rules/branches/${branch}?per_page=100`])
        // A private repo on a free plan has no rulesets to read.
        .catch((error: unknown) => {
          if (
            error instanceof GitHubError &&
            /upgrade to github/i.test(error.said)
          )
            return [];
          throw error;
        }),
      ghJson([
        "api",
        `repos/${repo}/branches/${branch}`,
        "--jq",
        ".protection // {}",
      ]),
      graphql(
        "query($owner: String!, $name: String!, $branch: String!) { repository(owner: $owner, name: $name) { mergeQueue(branch: $branch) { id } } }",
        { owner: ref.owner, name: ref.repo, branch: base },
      ),
    ]);
    const repository = record(queue.repository);
    if (!repository) return null;
    return baseRules(rules, protection, repository.mergeQueue != null);
  } catch {
    // Not "nothing is required": the merge refuses on null.
    return null;
  }
}

/** The fields of a pull request's detail the last three steps draw. */
const FIELDS = [
  "number",
  "title",
  "url",
  "state",
  "isDraft",
  "headRefName",
  "baseRefName",
  "headRefOid",
  "mergeable",
  "mergeStateStatus",
  "statusCheckRollup",
].join(",");

/**
 * The number of the branch's pull request: the open one, else a merged one
 * that already holds every local commit.
 *
 * - Matched on the head repository's owner too: another fork's branch of the
 *   same name is somebody else's work.
 * - A merged pull request the branch has moved on from is not it. The new
 *   commits need one of their own.
 */
async function findPull(
  repos: ShipRepos,
  local: LocalBranch,
): Promise<number | null> {
  if (!local.name) return null;
  const rows = list(
    await ghJson([
      "pr",
      "list",
      "--repo",
      repoArg(repos.base),
      `--head=${local.name}`,
      "--state",
      "all",
      "--limit",
      "30",
      "--json",
      "number,state,headRefName,headRefOid,headRepositoryOwner",
    ]),
  )
    .map(record)
    .filter(
      (row): row is Record<string, unknown> =>
        typeof row?.number === "number" &&
        row.headRefName === local.name &&
        same(str(record(row.headRepositoryOwner)?.login), repos.head.owner),
    )
    .sort((a, b) => Number(b.number) - Number(a.number));
  const open = rows.find((row) => str(row.state) === "OPEN");
  if (open) return Number(open.number);
  for (const row of rows) {
    const sha = str(row.headRefOid);
    if (str(row.state) === "MERGED" && sha && (await local.isIn(sha)))
      return Number(row.number);
  }
  return null;
}

/** The branch's commit on GitHub, or null when it is not there. */
async function readRemoteHead(
  ref: RepoRef,
  branch: string | null,
): Promise<string | null> {
  if (!branch) return null;
  try {
    const sha = await gh([
      "api",
      `repos/${repoArg(ref)}/branches/${encodeURIComponent(branch)}`,
      "--jq",
      ".commit.sha",
    ]);
    return sha.trim() || null;
  } catch (error) {
    if (error instanceof GitHubError && error.kind === "not-found") return null;
    throw error;
  }
}

/** One pull request with its checks and whether it may be merged now. */
async function readPull(
  ref: RepoRef,
  number: number,
  policy: { canMerge: boolean; methods: MergeMethod[] } | null,
  unpushed: number,
): Promise<ShipPull> {
  const data = record(
    await ghJson([
      "pr",
      "view",
      String(number),
      "--repo",
      repoArg(ref),
      "--json",
      FIELDS,
    ]),
  );
  const headSha = str(data?.headRefOid);
  const base = str(data?.baseRefName);
  if (!data || !headSha || !base)
    throw new GitHubError("failed", "The GitHub CLI returned unreadable data.");
  const state = toState(str(data.state));
  const rules = state === "open" ? await readRules(ref, base) : null;
  const checks = shipChecks(data.statusCheckRollup, rules?.required ?? []);
  const methods = (policy?.methods ?? []).filter(
    (method) => !rules?.methods || rules.methods.includes(method),
  );
  const draft = data.isDraft === true;
  return {
    number,
    title: str(data.title) ?? "",
    url: str(data.url) ?? "",
    state,
    draft,
    headRef: str(data.headRefName) ?? "",
    baseRef: base,
    headSha,
    checks,
    // Only an open pull request's rules are asked for.
    rulesRead: state !== "open" || rules !== null,
    methods,
    refusal: mergeRefusal({
      state,
      draft,
      base,
      mergeable: toMergeable(str(data.mergeable)),
      mergeState: str(data.mergeStateStatus)?.toLowerCase() ?? null,
      canMerge: policy?.canMerge ?? null,
      methods,
      rules,
      checks,
      unpushed,
    }),
  };
}

/**
 * The repository's default branch, and the branch as GitHub has it now: its
 * commit and its pull request.
 *
 * @throws {@link GitHubError} when `gh` cannot answer either.
 */
export async function readShip(
  repos: ShipRepos,
  local: LocalBranch,
): Promise<{
  base: string;
  remoteHead: string | null;
  pull: ShipPull | null;
}> {
  const [raw, number, remoteHead] = await Promise.all([
    ghJson([
      "repo",
      "view",
      repoArg(repos.base),
      "--json",
      "defaultBranchRef,viewerPermission,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed",
    ]),
    findPull(repos, local),
    readRemoteHead(repos.head, local.name),
  ]);
  const info = record(raw);
  const base = str(record(info?.defaultBranchRef)?.name);
  if (!info || !base)
    throw new GitHubError(
      "failed",
      "This GitHub repository has no default branch yet. Push its first branch in a terminal.",
    );
  // GitHub's own word first: a clone of one branch keeps no copy of the
  // others to count against.
  const unpushed = remoteHead === local.head ? 0 : local.toPush;
  return {
    base,
    remoteHead,
    pull:
      number === null
        ? null
        : await readPull(repos.base, number, toPolicy(info), unpushed),
  };
}

/**
 * Open a pull request for a branch that is already on GitHub.
 *
 * NOTE: `--flag=value` for everything typed, so a title that starts with a
 * dash stays a title, and the body on stdin. `--head` also keeps `gh` from
 * pushing anything itself. The caller has checked the branch, the base and
 * that no pull request is open.
 *
 * @throws {@link GitHubError} when GitHub refuses it.
 */
export async function createPull(
  repos: ShipRepos,
  request: ShipPullRequest,
): Promise<void> {
  const from = sameRepo(repos.base, repos.head)
    ? request.branch
    : `${repos.head.owner}:${request.branch}`;
  const said = await gh(
    [
      "pr",
      "create",
      "--repo",
      repoArg(repos.base),
      `--base=${request.base}`,
      `--head=${from}`,
      `--title=${request.title}`,
      "--body-file",
      "-",
    ],
    { input: request.body, timeoutMs: 60_000 },
  );
  if (!said.split(/\s+/).some((word) => parsePullUrl(word)))
    throw new GitHubError(
      "failed",
      "GitHub did not confirm the pull request. Refresh to see whether it was opened.",
    );
}

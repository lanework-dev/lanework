// What a base branch asks of a merge, and whether Ship may merge now.
//
// Electron-free and pure: GitHub's JSON in, an answer out. `ship-github.ts`
// reads the JSON; both the sheet and the merge itself use the same answer.
import {
  MERGE_METHODS,
  type MergeMethod,
  type PullState,
  type ShipCheck,
} from "../../../shared/git";

/** What the base branch's rulesets and classic protection ask for. */
export interface BaseRules {
  /** The names of the checks a merge needs, as GitHub states them. */
  required: string[];
  /** The methods a ruleset allows, or null when none narrows them. */
  methods: MergeMethod[] | null;
  /** The branch merges through a queue, where `gh pr merge` is auto-merge. */
  queue: boolean;
}

type Row = Record<string, unknown>;

function row(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : null;
}

/** The `context` of each entry of a required-check list. */
function contexts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === "string" ? entry : row(entry)?.context))
    .filter((name): name is string => typeof name === "string" && name !== "");
}

/**
 * The rules of one base branch.
 *
 * @param rules `GET /repos/{owner}/{repo}/rules/branches/{branch}`: every
 *   active ruleset rule on it.
 * @param protection The `protection` of `GET …/branches/{branch}`: the classic
 *   rules, which anyone who can read the branch may see.
 * @throws When `rules` is not a list. A shape this code does not know must not
 *   read as "nothing is required".
 */
export function baseRules(
  rules: unknown,
  protection: unknown,
  queued: boolean,
): BaseRules {
  if (!Array.isArray(rules))
    throw new Error("GitHub's branch rules were not readable.");
  const required = new Set<string>();
  let methods: MergeMethod[] | null = null;
  let queue = queued;
  for (const entry of rules) {
    const rule = row(entry);
    const parameters = row(rule?.parameters);
    if (rule?.type === "merge_queue") queue = true;
    if (rule?.type === "required_status_checks")
      for (const name of contexts(parameters?.required_status_checks))
        required.add(name);
    const allowed = parameters?.allowed_merge_methods;
    if (rule?.type === "pull_request" && Array.isArray(allowed))
      methods = (methods ?? [...MERGE_METHODS]).filter((method) =>
        allowed.includes(method),
      );
  }
  const classic = row(row(protection)?.required_status_checks);
  // `off` keeps a list of names nobody enforces.
  if (classic && classic.enforcement_level !== "off")
    for (const name of [
      ...contexts(classic.contexts),
      ...contexts(classic.checks),
    ])
      required.add(name);
  return { required: [...required], methods, queue };
}

/** One entry of `statusCheckRollup`, in what a merge needs of it. */
function runState(node: Row): ShipCheck["state"] {
  const word = String(
    node.__typename === "StatusContext"
      ? node.state
      : node.conclusion || node.status,
  ).toUpperCase();
  // GitHub counts a skipped or neutral run as satisfying a required check.
  if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(word)) return "passed";
  if (
    [
      "QUEUED",
      "IN_PROGRESS",
      "PENDING",
      "WAITING",
      "REQUESTED",
      "EXPECTED",
    ].includes(word)
  )
    return "pending";
  // FAILURE, ERROR, TIMED_OUT, CANCELLED, STALE, ACTION_REQUIRED, and any
  // word this code does not know.
  return "failed";
}

/** The worst of several runs of one name comes first. */
const WORST: ShipCheck["state"][] = ["failed", "missing", "pending", "passed"];

/**
 * The checks on the head commit, required ones first.
 *
 * - Of several runs of one check in one workflow only the newest counts: the
 *   older ones were re-run.
 * - One name from two workflows is one row in its worse state.
 * - A required check with no run at all is `missing`, not absent.
 */
export function shipChecks(rollup: unknown, required: string[]): ShipCheck[] {
  const latest = new Map<string, { name: string; at: string; node: Row }>();
  for (const entry of Array.isArray(rollup) ? rollup : []) {
    const node = row(entry);
    const name = node?.name ?? node?.context;
    if (!node || typeof name !== "string" || !name) continue;
    const key = `${String(node.workflowName ?? "")}\n${name}`;
    const at = typeof node.startedAt === "string" ? node.startedAt : "";
    const seen = latest.get(key);
    if (!seen || at >= seen.at) latest.set(key, { name, at, node });
  }
  const byName = new Map<string, ShipCheck>();
  for (const { name, node } of latest.values()) {
    const state = runState(node);
    const seen = byName.get(name);
    if (seen && WORST.indexOf(seen.state) <= WORST.indexOf(state)) continue;
    const url = node.detailsUrl ?? node.targetUrl;
    byName.set(name, {
      name,
      required: required.includes(name),
      state,
      url: typeof url === "string" && url ? url : null,
    });
  }
  for (const name of required)
    if (!byName.has(name))
      byName.set(name, { name, required: true, state: "missing", url: null });
  return [...byName.values()].sort(
    (a, b) =>
      Number(b.required) - Number(a.required) || a.name.localeCompare(b.name),
  );
}

/** Everything the decision to merge is made from. */
export interface MergeFacts {
  state: PullState;
  draft: boolean;
  base: string;
  /** Null while GitHub is still working it out. */
  mergeable: boolean | null;
  /** GitHub's `mergeStateStatus`, lower case. */
  mergeState: string | null;
  /** Null when the login's rights could not be read. */
  canMerge: boolean | null;
  methods: MergeMethod[];
  /** Null when the base branch's rules could not be read. */
  rules: BaseRules | null;
  checks: ShipCheck[];
  /** Local commits the pull request does not have. */
  unpushed: number;
}

function names(checks: ShipCheck[]): string {
  return checks.map((check) => check.name).join(", ");
}

/**
 * Why Ship will not merge now, or null when it may.
 *
 * NOTE: What could not be read refuses. "I could not ask which checks are
 * required" is not "none are".
 */
export function mergeRefusal(facts: MergeFacts): string | null {
  if (facts.state === "merged") return "This pull request is already merged.";
  if (facts.state === "closed") return "This pull request is closed.";
  if (facts.draft)
    return "This pull request is a draft. Mark it ready for review on GitHub first.";
  if (facts.unpushed > 0)
    return facts.unpushed === 1
      ? "One commit is not pushed yet. Push it first, or the merge leaves it out."
      : `${facts.unpushed} commits are not pushed yet. Push them first, or the merge leaves them out.`;
  if (facts.canMerge === null || !facts.rules)
    return `Could not read what ${facts.base} requires before a merge. Refresh to try again.`;
  if (!facts.canMerge)
    return "Your GitHub login may not merge in this repository.";
  if (facts.rules.queue)
    return `${facts.base} merges through a merge queue, which Ship does not use. Merge this pull request on GitHub.`;
  const required = facts.checks.filter((check) => check.required);
  const failed = required.filter((check) => check.state === "failed");
  if (failed.length) return `Required checks failed: ${names(failed)}.`;
  const waiting = required.filter((check) => check.state !== "passed");
  if (waiting.length)
    return `Required checks have not passed yet: ${names(waiting)}.`;
  if (facts.mergeable === false || facts.mergeState === "dirty")
    return `This branch conflicts with ${facts.base}. Resolve the conflicts and push again.`;
  if (facts.mergeState === "behind")
    return `${facts.base} moved on. Update this branch with it and push again.`;
  if (facts.mergeState === "blocked")
    return `The rules of ${facts.base} block this merge. See what is missing, such as a review, on GitHub.`;
  if (facts.mergeable === null || !facts.mergeState)
    return "GitHub is still working out whether this can be merged. Refresh in a moment.";
  if (!["clean", "unstable", "has_hooks"].includes(facts.mergeState))
    return "GitHub has not confirmed that this can be merged. Refresh in a moment.";
  if (!facts.methods.length)
    return "This repository allows none of the merge methods.";
  return null;
}

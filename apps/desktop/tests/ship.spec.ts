// Ship (FE-279): a branch from its changes to the merge. The first cases drive
// main's own guards under Node, on a throwaway repository whose `origin` pushes
// to a bare one beside it; the last boots the app and presses the Commit step.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import {
  branchNameError,
  shipBranch,
  shipCommit,
  shipPush,
  shipStartBranch,
} from "../electron/main/git/ship-git";
import {
  baseRules,
  type MergeFacts,
  mergeRefusal,
  shipChecks,
} from "../electron/main/git/ship-rules";
import { writeFolders } from "../electron/main/projects/store";
import { shipBranchName, shipTaskId } from "../shared/git";
import {
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
  waitForApp,
} from "./auth-fixtures";
import { electron } from "./electron";

test.skip(process.platform === "win32", "These drive a POSIX git.");

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** `main` with one pushed commit and one tracked file changed since. */
async function makeRepo(): Promise<{
  root: string;
  repo: string;
  bare: string;
}> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lanew-ship-")));
  const bare = join(root, "acme", "widgets.git");
  const repo = join(root, "work");
  await mkdir(repo);
  git(root, "init", "-q", "--bare", "-b", "main", bare);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "remote", "add", "origin", "https://github.com/acme/widgets.git");
  git(repo, "remote", "set-url", "--push", "origin", bare);
  await writeFile(join(repo, "notes.md"), "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  git(repo, "push", "-q", "origin", "main");
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  await writeFile(join(repo, "notes.md"), "one\ntwo\n");
  return { root, repo, bare };
}

const request = (over: object = {}) => ({
  branch: "main",
  newBranch: "fe-1-notes" as string | null,
  message: "feat: notes",
  mode: "tracked" as const,
  files: ["notes.md"],
  ...over,
});

test("a branch is named from the card, and names it back", () => {
  expect(shipBranchName("FE-278", "Element picker")).toBe(
    "fe-278-element-picker",
  );
  expect(shipBranchName("FE-1", "Trình chọn đồ thị")).toBe(
    "fe-1-trinh-chon-do-thi",
  );
  expect(shipBranchName("FE-1", "word ".repeat(40)).length).toBeLessThan(61);
  expect(shipTaskId("fe-278-element-picker")).toBe("FE-278");
  expect(shipTaskId("team/fe-278")).toBe("FE-278");
  expect(shipTaskId("main")).toBeNull();
});

test("a name that could be an option or another ref is refused", () => {
  for (const name of ["", "--force", "refs/tags/v1", "HEAD", "@", "a b", "a:b"])
    expect(branchNameError(name), name).not.toBeNull();
  expect(branchNameError("fe-1-notes")).toBeNull();
});

test("a commit on the default branch goes to a new one", async () => {
  const { root, repo } = await makeRepo();
  try {
    const main = git(repo, "rev-parse", "main");
    await expect(
      shipCommit(repo, request({ newBranch: null }), null),
    ).rejects.toThrow("does not commit to main");
    // Files that are not the ones shown.
    await expect(
      shipCommit(repo, request({ files: ["other.md"] }), null),
    ).rejects.toThrow("changes moved");
    await expect(
      shipCommit(repo, request({ newBranch: "master" }), null),
    ).rejects.toThrow("default branch");
    expect(git(repo, "symbolic-ref", "--short", "HEAD")).toBe("main");

    await shipCommit(repo, request(), null);
    expect(git(repo, "rev-parse", "main")).toBe(main);
    expect(await shipBranch(repo, null)).toMatchObject({
      name: "fe-1-notes",
      onDefault: false,
      toPush: 1,
      published: false,
      commits: [{ subject: "feat: notes" }],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("commits made on the default branch move to a new one", async () => {
  const { root, repo } = await makeRepo();
  try {
    git(repo, "commit", "-qam", "feat: on main");
    await expect(
      shipStartBranch(repo, "other", "fe-1-notes", null),
    ).rejects.toThrow("changed since");
    await shipStartBranch(repo, "main", "fe-1-notes", null);
    expect((await shipBranch(repo, null)).commits).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a push sends one branch, and never the default one or a tag", async () => {
  const { root, repo, bare } = await makeRepo();
  try {
    const push = (branch: string, told: string | null = null) =>
      shipPush(repo, { branch, head: git(repo, "rev-parse", "HEAD") }, told);
    const main = git(bare, "rev-parse", "main");
    git(repo, "commit", "-qam", "feat: on main");
    await expect(push("main")).rejects.toThrow("does not push to main");
    // The remote's own answer refuses, whatever this machine was told.
    await expect(push("main", "develop")).rejects.toThrow(
      "does not push to main",
    );

    git(repo, "switch", "-qc", "fe-1-notes");
    git(repo, "tag", "-am", "v1", "v1");
    git(repo, "config", "push.followTags", "true");
    git(repo, "config", "remote.origin.mirror", "true");
    await expect(push("fe-1-notes")).rejects.toThrow("mirror");
    git(repo, "config", "--unset", "remote.origin.mirror");
    await expect(
      shipPush(repo, { branch: "fe-1-notes", head: "0".repeat(40) }, null),
    ).rejects.toThrow("changed since");

    await push("fe-1-notes");
    expect(git(bare, "rev-parse", "fe-1-notes")).toBe(
      git(repo, "rev-parse", "HEAD"),
    );
    expect(git(bare, "rev-parse", "main")).toBe(main);
    expect(git(bare, "tag")).toBe("");

    // Rewritten since: a plain push is refused, and nothing forces it.
    const sent = git(bare, "rev-parse", "fe-1-notes");
    git(repo, "commit", "-q", "--amend", "-m", "feat: rewritten");
    await expect(push("fe-1-notes")).rejects.toThrow();
    expect(git(bare, "rev-parse", "fe-1-notes")).toBe(sent);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the required checks come from GitHub, both kinds of rule", () => {
  const rules = baseRules(
    [
      {
        type: "required_status_checks",
        parameters: { required_status_checks: [{ context: "e2e" }] },
      },
      {
        type: "pull_request",
        parameters: { allowed_merge_methods: ["squash"] },
      },
    ],
    { required_status_checks: { contexts: ["unit"], checks: [] } },
    false,
  );
  expect(rules).toEqual({
    required: ["e2e", "unit"],
    methods: ["squash"],
    queue: false,
  });
  // A shape nobody knows is not "nothing is required".
  expect(() => baseRules({ message: "?" }, {}, false)).toThrow();
});

test("a merge waits for every required check", () => {
  const run = (name: string, conclusion: string, startedAt = "1") => ({
    __typename: "CheckRun",
    name,
    workflowName: "CI",
    status: conclusion ? "COMPLETED" : "IN_PROGRESS",
    conclusion,
    startedAt,
  });
  const facts = (rollup: unknown[], over: Partial<MergeFacts> = {}) =>
    mergeRefusal({
      state: "open",
      draft: false,
      base: "main",
      mergeable: true,
      mergeState: "clean",
      canMerge: true,
      methods: ["squash"],
      rules: { required: ["unit"], methods: null, queue: false },
      checks: shipChecks(rollup, ["unit"]),
      unpushed: 0,
      ...over,
    });
  const green = [run("unit", "SUCCESS")];
  expect(facts(green)).toBeNull();
  // One nobody requires may fail.
  expect(facts([...green, run("docs", "FAILURE")])).toBeNull();
  // The newest run of a check is the one that counts.
  expect(
    facts([run("unit", "FAILURE", "1"), run("unit", "SUCCESS", "2")]),
  ).toBe(null);
  expect(facts([run("unit", "FAILURE")])).toContain("failed: unit");
  expect(facts([run("unit", "CANCELLED")])).toContain("failed: unit");
  expect(facts([run("unit", "")])).toContain("not passed yet: unit");
  expect(facts([])).toContain("not passed yet: unit");
  expect(facts(green, { rules: null })).toContain("Could not read");
  expect(
    facts(green, { rules: { required: [], methods: null, queue: true } }),
  ).toContain("merge queue");
  expect(facts(green, { unpushed: 2 })).toContain("not pushed yet");
  expect(facts(green, { draft: true })).toContain("draft");
  expect(facts(green, { canMerge: false })).toContain("may not merge");
  expect(facts(green, { mergeable: null })).not.toBeNull();
  expect(facts(green, { mergeState: "blocked" })).not.toBeNull();
});

test("the sheet commits to a new branch, and says gh is missing", async () => {
  const { root, repo } = await makeRepo();
  const plane = await startStubPlane({
    projects: [
      {
        id: "ws-alpha",
        slug: "alpha",
        name: "Alpha",
        path: null,
        baseBranch: null,
      },
    ],
  });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  });
  const home = join(root, "home");
  const profile = join(root, "profile");
  await mkdir(home);
  await mkdir(profile);
  await seedCredential(home, plane.origin);
  const previous = process.env.LANEWORK_HOME;
  process.env.LANEWORK_HOME = home;
  await writeFolders(
    {
      machineId: "test-machine",
      userId: "test-user",
      apiUrl: plane.origin,
      name: "test-machine",
      secret: "lw_mch_test-secret",
      owner: null,
    } satisfies MachineRecord,
    "alpha",
    [repo],
  );
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;
  const app = await electron.launch({
    args: [process.cwd()],
    env: {
      ...launchEnv({ profile, home, apiUrl: plane.origin }),
      LANEWORK_GH_PATH: join(root, "no-such-gh"),
    },
  });
  try {
    const page = await app.firstWindow();
    await waitForApp(page);
    await page.goto("app://lanework/w/alpha/changes");
    await page
      .getByRole("button", { name: "Ship", exact: true })
      .click({ timeout: 15_000 });
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText("(gh) is not installed")).toBeVisible();
    const commit = sheet.getByRole("button", {
      name: /Create branch and commit/,
    });
    await expect(commit).toBeDisabled();
    await sheet.getByLabel("New branch").fill("fe-1-notes");
    await sheet.getByLabel("Commit message").fill("feat: notes");
    await commit.click();

    // The next step waits for its own press.
    await expect(
      sheet.getByRole("button", { name: "Push branch" }),
    ).toBeVisible();
    expect(git(repo, "log", "-1", "--format=%s", "fe-1-notes")).toBe(
      "feat: notes",
    );
    expect(git(repo, "log", "-1", "--format=%s", "main")).toBe("init");
    expect(git(repo, "branch", "-r")).toBe("origin/main");
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile, root);
  }
});

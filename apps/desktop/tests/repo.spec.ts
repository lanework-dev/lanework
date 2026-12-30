// Repository › Changes and History against a real git repository (FE-22 V2).
// The first cases drive `worktree.ts` directly under Node; the rest boot the
// app on a project linked to a temporary repository and click through it.
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import * as worktree from "../electron/main/git/worktree";
import { writeFolders } from "../electron/main/projects/store";
import type { Project } from "../shared/projects";
import type { DesktopTerminalApi } from "../shared/terminal";
import { type SyncProgress, worktreeChannels } from "../shared/worktree";
import {
  agentStandIn,
  CLAUDE_EDITS_ID,
  seedClaudeEdits,
} from "./agent-fixtures";
import {
  chooseProject,
  launchEnv,
  removeProfile,
  type StubCard,
  seedCredential,
  startStubPlane,
  waitForApp,
} from "./auth-fixtures";
import { electron } from "./electron";

test.skip(process.platform === "win32", "These drive a POSIX git.");

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });

/** A repository with one commit, then a modified, a deleted and a new file. */
async function makeRepo(): Promise<string> {
  const repo = await realpath(await mkdtemp(join(tmpdir(), "lanew-git-")));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "tester@example.com");
  git(repo, "config", "user.name", "Tester");
  // ⚠️ The developer's global config may sign every commit (an SSH or GPG
  // key behind an agent). A test repository must not wait on that agent —
  // under a full run it timed out and failed the commit.
  git(repo, "config", "commit.gpgsign", "false");
  await mkdir(join(repo, "src"));
  await writeFile(join(repo, "src", "router.tsx"), "a\nb\nc\n");
  await writeFile(join(repo, "notes.md"), "keep\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init: first commit");
  await writeFile(join(repo, "src", "router.tsx"), "a\nB\nc\nd\n");
  await rm(join(repo, "notes.md"));
  await writeFile(join(repo, "scratch.txt"), "new\n");
  return repo;
}

test("status, stage, commit and restore on a real repository", async () => {
  const repo = await makeRepo();
  try {
    const state = await worktree.status(repo);
    if (state.kind !== "ready") throw new Error(state.kind);
    expect(state.branch.name).toBe("main");
    expect(
      state.files.map((file) => [
        file.path,
        file.status,
        file.additions,
        file.deletions,
      ]),
    ).toEqual([
      ["notes.md", "deleted", 0, 1],
      ["scratch.txt", "untracked", 1, 0],
      ["src/router.tsx", "modified", 2, 1],
    ]);

    // A path git did not just call changed is refused, never handed to git.
    await expect(worktree.stage(repo, ["../outside"])).rejects.toThrow(
      "has no change to act on",
    );

    await worktree.stage(repo, ["src/router.tsx"]);
    await worktree.commit(repo, "feat: router\n\nwhy it changed", "staged");
    const history = await worktree.log(repo, 0);
    expect(history.commits.map((commit) => commit.subject)).toEqual([
      "feat: router",
      "init: first commit",
    ]);
    expect(history.commits[0]?.body).toBe("why it changed");

    const shown = await worktree.show(repo, history.commits[0]?.sha ?? "");
    expect(shown.files).toMatchObject([
      { path: "src/router.tsx", additions: 2, deletions: 1 },
    ]);

    // Restore puts a tracked file back and DELETES an untracked one.
    await worktree.restore(repo, ["notes.md", "scratch.txt"]);
    const after = await worktree.status(repo);
    expect(after.kind === "ready" && after.files).toEqual([]);
    expect((await readdir(repo)).sort()).toEqual([".git", "notes.md", "src"]);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("lists branches and switches without forcing", async () => {
  const repo = await makeRepo();
  try {
    git(repo, "stash", "-u");
    git(repo, "branch", "feature/login");
    const list = await worktree.branches(repo);
    expect(list.current).toBe("main");
    expect(list.local.sort()).toEqual(["feature/login", "main"]);

    await worktree.switchBranch(repo, "feature/login");
    expect((await worktree.branches(repo)).current).toBe("feature/login");

    // Only a name the list just gave is accepted.
    await expect(worktree.switchBranch(repo, "--orphan")).rejects.toThrow(
      "is not a branch",
    );

    // Uncommitted work the other branch would overwrite: git refuses.
    await writeFile(join(repo, "notes.md"), "edited on login\n");
    git(repo, "commit", "-qam", "login notes");
    git(repo, "switch", "-q", "main");
    await writeFile(join(repo, "notes.md"), "edited on main\n");
    await expect(worktree.switchBranch(repo, "feature/login")).rejects.toThrow(
      /overwritten/,
    );
    expect((await worktree.branches(repo)).current).toBe("main");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a folder that is not a repository says so", async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "lanew-plain-")));
  try {
    expect(await worktree.locate(folder)).toEqual({
      kind: "not-repo",
      path: folder,
    });
    expect(await worktree.locate(null)).toEqual({ kind: "none" });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

/** `makeRepo` with a bare `origin` it has pushed `main` to and tracks. */
async function makeTrackedRepo(): Promise<{ repo: string; origin: string }> {
  const repo = await makeRepo();
  const origin = await realpath(await mkdtemp(join(tmpdir(), "lanew-origin-")));
  git(origin, "init", "-q", "--bare", "-b", "main");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "-u", "origin", "main");
  return { repo, origin };
}

test("sync publishes a new branch, pushes, pulls and refuses bad remotes", async () => {
  const { repo, origin } = await makeTrackedRepo();
  try {
    const state = await worktree.status(repo);
    if (state.kind !== "ready") throw new Error(state.kind);
    expect(state.remotes).toEqual(["origin"]);
    expect(state.branch).toMatchObject({ ahead: 0, behind: 0 });

    await expect(
      worktree.sync(repo, "fetch", "--upload-pack=x"),
    ).rejects.toThrow("is not a remote");

    // A branch with no upstream is published, and tracks what it was pushed to.
    git(repo, "switch", "-q", "-c", "feature");
    git(repo, "commit", "-qam", "feat: on a branch");
    await worktree.sync(repo, "push", null);
    expect(git(repo, "rev-parse", "--abbrev-ref", "@{u}").trim()).toBe(
      "origin/feature",
    );
    expect(git(origin, "log", "-1", "--format=%s", "feature").trim()).toBe(
      "feat: on a branch",
    );

    // Somebody else pushes; a fetch shows it behind, a pull brings it in.
    const other = await realpath(await mkdtemp(join(tmpdir(), "lanew-other-")));
    try {
      git(other, "clone", "-q", "-b", "feature", origin, ".");
      git(other, "config", "commit.gpgsign", "false");
      git(
        other,
        "-c",
        "user.email=o@example.com",
        "-c",
        "user.name=O",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "chore: theirs",
      );
      git(other, "push", "-q");
    } finally {
      await rm(other, { recursive: true, force: true });
    }
    await worktree.sync(repo, "fetch", "origin");
    const behind = await worktree.status(repo);
    expect(behind.kind === "ready" && behind.branch.behind).toBe(1);
    git(repo, "stash", "-q", "-u");
    await worktree.sync(repo, "pull-rebase", null);
    expect(git(repo, "log", "-1", "--format=%s").trim()).toBe("chore: theirs");
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(origin, { recursive: true, force: true });
  }
});

const projects: Project[] = [
  {
    id: "ws-alpha",
    slug: "alpha",
    name: "Alpha",
    path: null,
    baseBranch: null,
  },
];

const beta: Project = {
  id: "ws-beta",
  slug: "beta",
  name: "Beta",
  path: null,
  baseBranch: null,
};

/**
 * Boot on Alpha at `folder`; `betaFolder` also links a second project, and
 * `env` adds to the app's environment. `cards` are on Alpha's board.
 */
async function open(
  folder: string,
  betaFolder?: string,
  env: Record<string, string> = {},
  cards: StubCard[] = [],
) {
  const plane = await startStubPlane({
    projects: betaFolder ? [...projects, beta] : projects,
  });
  for (const id of betaFolder ? ["ws-alpha", "ws-beta"] : ["ws-alpha"])
    plane.setBoard(id, {
      columns: [{ key: "todo", name: "To-Do", role: "start" }],
      cards: id === "ws-alpha" ? cards : [],
    });
  const profile = await mkdtemp(join(tmpdir(), "lanew-repo-ui-"));
  const home = join(profile, "home");
  await mkdir(home, { recursive: true });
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
    [folder],
  );
  if (betaFolder)
    await writeFolders(
      {
        machineId: "test-machine",
        userId: "test-user",
        apiUrl: plane.origin,
        name: "test-machine",
        secret: "lw_mch_test-secret",
        owner: null,
      } satisfies MachineRecord,
      "beta",
      [betaFolder],
    );
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;

  const app = await electron.launch({
    args: [process.cwd()],
    env: { ...launchEnv({ profile, home, apiUrl: plane.origin }), ...env },
  });
  const page: Page = await app.firstWindow();
  await waitForApp(page);
  return {
    app,
    page,
    cleanup: async () => {
      await app.close();
      await plane.close();
      await removeProfile(profile);
    },
  };
}

test("Changes stages and commits, and History shows the commit", async () => {
  const repo = await makeRepo();
  const { page, cleanup } = await open(repo);
  try {
    await page.goto("app://lanework/w/alpha/changes");
    const list = page.getByRole("group", { name: "Changes", exact: true });
    await expect(list.getByText("router.tsx")).toBeVisible({ timeout: 15_000 });
    await expect(list.getByText("+2").first()).toBeVisible();
    // The diff is drawn by `@pierre/diffs` in an open shadow root.
    await expect(page.getByText("B", { exact: true }).first()).toBeVisible();

    // Nothing staged: the button commits every tracked change.
    await expect(
      page.getByRole("button", { name: /Commit Tracked/ }),
    ).toBeVisible();
    await list.getByRole("checkbox", { name: "Stage src/router.tsx" }).click();
    await expect(
      list.getByRole("checkbox", { name: "Unstage src/router.tsx" }),
    ).toBeChecked();
    await expect(page.getByRole("button", { name: /^Commit/ })).toHaveText(
      /^Commit⌘↩$/,
    );

    // The placeholder is the message when the box is left empty.
    await expect(page.getByLabel("Commit message")).toHaveAttribute(
      "placeholder",
      "Update router.tsx",
    );
    await page.getByLabel("Commit message").fill("feat: route B");
    await page.getByLabel("Commit message").press("Meta+Enter");
    await expect(list.getByText("router.tsx")).toHaveCount(0, {
      timeout: 15_000,
    });
    expect(git(repo, "log", "-1", "--format=%s").trim()).toBe("feat: route B");

    // Restoring a new file says it will be DELETED.
    await list
      .getByRole("button", { name: "Discard changes to scratch.txt" })
      .click();
    await expect(page.getByRole("alertdialog")).toContainText(
      "deleted from disk",
    );
    await page.getByRole("button", { name: "Keep" }).click();

    await page
      .getByRole("group", { name: "Commits" })
      .getByRole("button", { name: "History" })
      .click();
    await page.getByRole("link", { name: /feat: route B/ }).click();
    await expect(page.getByRole("button", { name: "Commit SHA" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("tester@example.com")).toBeVisible();
    await expect(page.getByText("src/").first()).toBeVisible();
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("History searches loaded commits by message, author and SHA, and loads more", async () => {
  const repo = await makeRepo();
  const other = await makeRepo();
  git(repo, "commit", "--amend", "--no-edit", "--date=2024-01-01T12:00:00Z");
  const firstSha = git(repo, "rev-parse", "HEAD").trim();
  for (let index = 0; index < 101; index++)
    git(
      repo,
      "commit",
      "--allow-empty",
      "-qm",
      `chore: padding ${index}`,
      "--date=2025-01-01T12:00:00Z",
    );
  git(
    repo,
    "-c",
    "user.name=Alice",
    "-c",
    "user.email=alice@example.com",
    "commit",
    "--allow-empty",
    "-qm",
    "feat: unique history search",
    "--date=2026-01-01T12:00:00Z",
  );
  const latestSha = git(repo, "rev-parse", "HEAD").trim();
  const { page, cleanup } = await open(repo, other);
  try {
    await page.goto("app://lanework/w/alpha/history");
    const search = page.getByRole("textbox", { name: "Search commits" });
    const list = page.getByRole("navigation", { name: "Commits" });
    await expect(search).toBeVisible({ timeout: 15_000 });
    await expect(list.getByRole("link")).toHaveCount(100);
    await expect(page.getByText(/Searches \d+ loaded commits/)).toHaveCount(0);

    for (const query of [
      " UNIQUE HISTORY ",
      "ALICE",
      "ALICE@EXAMPLE.COM",
      latestSha.slice(0, 12),
    ]) {
      await search.fill(query);
      await expect(list.getByRole("link")).toHaveCount(1);
      await expect(
        list.getByRole("link", { name: /unique history search/ }),
      ).toBeVisible();
      await expect(list.getByRole("heading")).toHaveCount(1);
    }
    await list.getByRole("link").click();
    await expect(
      page.getByRole("button", { name: "Commit SHA" }),
    ).toBeVisible();

    await search.fill(firstSha);
    await expect(list.getByRole("link")).toHaveCount(0);
    await expect(list.getByRole("status")).toContainText(
      "No matching commits in the loaded history.",
    );
    await list.getByRole("button", { name: "Load more commits" }).click();
    await expect(
      list.getByRole("link", { name: /init: first commit/ }),
    ).toBeVisible();
    await expect(list.getByRole("link")).toHaveCount(1);
    await expect(
      list.getByRole("button", { name: "Load more commits" }),
    ).toHaveCount(0);

    // The shared search field clears with Escape.
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(list.getByRole("link")).toHaveCount(103);
    await expect(list.getByRole("heading")).toHaveCount(3);

    await search.fill("unique history");
    await page.goto("app://lanework/w/beta/history");
    await expect(search).toHaveValue("");
    await expect(
      list.getByRole("link", { name: /init: first commit/ }),
    ).toBeVisible();
    await expect(
      list.getByRole("link", { name: /unique history search/ }),
    ).toHaveCount(0);
    await page.goto("app://lanework/w/alpha/history");
    await expect(search).toHaveValue("");
    await expect(
      list.getByRole("link", { name: /unique history search/ }),
    ).toBeVisible();
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
});

test("FE-282: View History lists one file's commits with their cards, and clears", async () => {
  const repo = await makeRepo();
  const other = await makeRepo();
  git(repo, "checkout", "-q", "--", ".");
  git(repo, "mv", "src/router.tsx", "src/routes.tsx");
  git(repo, "commit", "-qm", "refactor: rename the routes (FE-07)");
  await writeFile(join(repo, "src", "routes.tsx"), "a\nb\nc\nd\n");
  git(repo, "commit", "-qam", "feat: grow the routes (FE-08)");
  await writeFile(join(repo, "notes.md"), "kept\n");
  git(repo, "commit", "-qam", "docs: only the notes");
  const card = (taskId: string, title: string, createdAt: string) => ({
    id: `card-${taskId}`,
    revision: 1,
    title,
    body: "",
    columnKey: "todo",
    categoryKey: null,
    taskId,
    priority: null,
    tags: [],
    rank: taskId,
    createdAt,
    updatedAt: createdAt,
  });
  const { page, cleanup } = await open(repo, other, {}, [
    card("FE-07", "Tidy the routes", "2020-01-01T00:00:00.000Z"),
    // Made after the commit: this board's FE-08 is another card.
    card("FE-08", "Not that card", "2099-01-01T00:00:00.000Z"),
  ]);
  const list = page.getByRole("navigation", { name: "Commits" });
  const filter = page.getByRole("group", { name: "File shown" });
  try {
    await page.goto("app://lanework/w/alpha/files");
    await page.getByRole("treeitem", { name: "src" }).click();
    await page
      .getByRole("treeitem", { name: "routes.tsx" })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "View History" }).click();
    await expect(filter).toContainText("routes.tsx");
    const commits = list.locator('a[href*="/history/"]');
    await expect(commits).toHaveCount(3);
    await expect(commits.nth(2)).toContainText("init: first commit");

    // A sure card has its title; the other id stands alone and is no link.
    const pill = list.getByRole("link", { name: "FE-07 Tidy the routes" });
    await expect(pill).toBeVisible();
    await expect(list.getByText("FE-08", { exact: true })).toBeVisible();
    await expect(list.locator('a[href*="/issues/FE-08"]')).toHaveCount(0);
    await expect(page.getByText("Not that card")).toHaveCount(0);

    // The search works within the file's commits.
    const search = page.getByRole("textbox", { name: "Search commits" });
    await search.fill("tidy the");
    await expect(commits).toHaveCount(1);
    await search.press("Escape");
    await expect(commits).toHaveCount(3);

    // The first commit knew the file by its old name.
    await commits.nth(2).click();
    await expect(
      page.getByRole("button", { name: "Commit SHA" }),
    ).toBeVisible();
    await expect.poll(() => page.url()).toMatch(/history\/\w+\?file=src/);

    // Changes and back keeps the file.
    const tabs = page.getByRole("group", { name: "Commits" });
    await tabs.getByRole("button", { name: /^Changes/ }).click();
    await tabs.getByRole("button", { name: "History" }).click();
    await expect(commits).toHaveCount(3);

    await filter.getByRole("button", { name: "Show all commits" }).click();
    await expect(filter).toHaveCount(0);
    await expect(commits).toHaveCount(4);
    await page.goBack();
    await expect(commits).toHaveCount(3);

    await pill.click();
    await expect.poll(() => page.url()).toContain("/w/alpha/issues/FE-07");
    await page.goBack();
    await expect(filter).toBeVisible();

    // Another project, and back: the whole History again.
    await chooseProject(page, "Beta");
    await expect.poll(() => page.url()).toContain("/w/beta/");
    await chooseProject(page, "Alpha");
    await expect.poll(() => page.url()).toContain("/w/alpha/history");
    await expect(commits).toHaveCount(4);
    await expect(filter).toHaveCount(0);
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
});

test("FE-282: a file with no commit says so, and a folder has no View History", async () => {
  const repo = await makeRepo();
  const { page, cleanup } = await open(repo);
  try {
    await page.goto("app://lanework/w/alpha/files");
    await page
      .getByRole("treeitem", { name: "src" })
      .click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Copy Relative Path" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "View History" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page
      .getByRole("treeitem", { name: "scratch.txt" })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "View History" }).click();
    await expect(
      page.getByText("This file is not in a commit of this branch.", {
        exact: false,
      }),
    ).toBeVisible();
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("FE-283: the menu ignores an untracked file, and both trees follow", async () => {
  const repo = await makeRepo();
  await writeFile(join(repo, ".gitignore"), "node_modules/");
  const { page, cleanup } = await open(repo);
  const item = (name: string) =>
    page.getByRole("menuitem", { name, exact: true });
  try {
    await page.goto("app://lanework/w/alpha/files");
    // A folder with a tracked file in it counts as tracked.
    await page
      .getByRole("treeitem", { name: "src" })
      .click({ button: "right" });
    await expect(item("Add to .gitignore")).toBeDisabled();
    await expect(item("Add to .git/info/exclude")).toBeDisabled();
    // No GitHub remote: no permalink items.
    await expect(item("Open File Permalink")).toHaveCount(0);
    await expect(item("Copy File Permalink")).toHaveCount(0);
    await page.keyboard.press("Escape");

    const scratch = page.getByRole("treeitem", { name: "scratch.txt" });
    await scratch.click({ button: "right" });
    await item("Add to .gitignore").click();
    await expect
      .poll(() => readFile(join(repo, ".gitignore"), "utf8"))
      .toBe("node_modules/\n/scratch.txt\n");
    await expect(item("Add to .gitignore")).toHaveCount(0);
    // Ignored now, so there is no second rule to add.
    await scratch.click({ button: "right" });
    await expect(item("View History")).toBeEnabled();
    await expect(item("Add to .gitignore")).toBeDisabled();
    await expect(item("Add to .git/info/exclude")).toBeDisabled();
    await page.keyboard.press("Escape");

    await page.goto("app://lanework/w/alpha/changes");
    await expect(page.locator('[data-path="src/router.tsx"]')).toBeVisible();
    await expect(page.locator('[data-path="scratch.txt"]')).toHaveCount(0);
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("FE-302: under the expanded side panel Files takes no key, and ⌘W is the panel's", async () => {
  const repo = await makeRepo();
  const { app, page, cleanup } = await open(repo);
  const onDisk = () => readFile(join(repo, "scratch.txt"), "utf8");
  try {
    await page.goto("app://lanework/w/alpha/files");
    await page.getByRole("treeitem", { name: "scratch.txt" }).click();
    const revert = page.getByRole("button", { name: "Revert File" });
    // ⚠️ Until it is taken: the text is drawn before the editor is ready.
    const type = (line: Locator) =>
      expect(async () => {
        await line.click();
        await page.keyboard.type("+");
        await expect(revert).toBeVisible({ timeout: 500 });
      }).toPass({ timeout: 10_000 });
    await type(page.getByText("new", { exact: true }));

    const pane = page.getByRole("complementary", { name: /^Side panel/ });
    const expand = pane.getByRole("button", { name: "Expand panel" });
    const shrink = pane.getByRole("button", { name: "Shrink panel" });
    const project = page.getByRole("button", { name: /^Switch project/ });
    await page.locator("body").press("ControlOrMeta+t");
    await pane.getByTestId("side-pane-new-tab").click();
    await expect(pane.getByRole("tab")).toHaveCount(2);
    await expand.click();

    // The keys go to the rail: neither the page nor the panel has them.
    await project.focus();
    await page.keyboard.press("ControlOrMeta+s");
    await page.waitForTimeout(300);
    expect(await onDisk()).toBe("new\n");
    // ⌘W is the panel's tab's, with no word on the file's unsaved edits.
    await page.keyboard.press("ControlOrMeta+w");
    await expect(pane.getByRole("tab")).toHaveCount(1);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(shrink).toBeVisible();

    // The last tab takes the panel with it. Seen again, the page has its keys.
    await page.keyboard.press("ControlOrMeta+w");
    await expect(pane).toHaveCount(0);
    await expect(revert).toBeVisible();
    await page.keyboard.press("ControlOrMeta+s");
    await expect(revert).toHaveCount(0);
    expect(await onDisk()).not.toBe("new\n");
    const path = page.getByRole("navigation", { name: "File path" });
    await expect(path).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+w");
    await expect(path).toHaveCount(0);

    // The panel's own Files, the same component, keeps them while expanded.
    await page.goto("app://lanework/w/alpha/issues");
    await page.locator("body").press("ControlOrMeta+t");
    await page.getByTestId("side-pane-tile-files").click();
    await pane.getByRole("treeitem", { name: "src" }).click();
    await pane.getByRole("treeitem", { name: "router.tsx" }).click();
    await type(pane.getByText("d", { exact: true }));
    await expand.click();
    await project.focus();
    await page.keyboard.press("ControlOrMeta+s");
    await expect(revert).toHaveCount(0);
    expect(await readFile(join(repo, "src", "router.tsx"), "utf8")).toContain(
      "+",
    );
    // ⌘W closes its file, then its tab; with nothing left, not the window.
    await page.keyboard.press("ControlOrMeta+w");
    await expect(path).toHaveCount(0);
    await expect(pane.getByRole("tab")).toHaveText(["Files"]);
    await page.keyboard.press("ControlOrMeta+w");
    await expect(pane).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+w");
    await expect(project).toBeVisible();
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => window.isDestroyed()),
      ),
    ).toEqual([false]);
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("FE-306: one file on the Files page and in the side panel is one draft, whichever takes the keys", async () => {
  const repo = await makeRepo();
  await writeFile(join(repo, "scratch.txt"), "one\ntwo\nthree\n");
  await writeFile(join(repo, "page.html"), "drei\nvier\n");
  const { page, cleanup } = await open(repo);
  const onDisk = () => readFile(join(repo, "scratch.txt"), "utf8");
  try {
    await page.goto("app://lanework/w/alpha/files");
    const main = page.getByRole("main");
    const pane = page.getByRole("complementary", { name: /^Side panel/ });
    await page.getByRole("treeitem", { name: "scratch.txt" }).click();
    await expect(main.getByText("two", { exact: true })).toBeVisible();
    const revert = (view: Locator) =>
      view.getByRole("button", { name: "Revert File" });
    /** The text of each line, as `view`'s editor draws it. */
    const lines = (view: Locator) =>
      view.locator("[data-content] [data-line]").allInnerTexts();
    const both = async (text: string[]) => {
      for (const view of [main, pane])
        await expect
          .poll(async () =>
            (await lines(view)).map((line) => line.replace(/\n$/, "")),
          )
          .toEqual(text);
    };
    const click = async (view: Locator, line: string) => {
      await view.getByText(line, { exact: true }).click();
      // ⚠️ The editor takes the caret a moment after the press; a key as fast
      // as a test's goes to where it was, with one editor as with two.
      await page.waitForTimeout(200);
    };
    // ⚠️ Until it is taken: the text is drawn before the editor is ready.
    const type = (view: Locator, line: string, typed: string) =>
      expect(async () => {
        await click(view, line);
        await page.keyboard.press("End");
        await page.keyboard.type(typed);
        await expect(
          view.getByText(`${line}${typed}`, { exact: true }),
        ).toBeVisible({ timeout: 500 });
      }).toPass({ timeout: 10_000 });

    // The panel's Files shows the page's file: both stay.
    await page.locator("body").press("ControlOrMeta+t");
    await page.getByTestId("side-pane-tile-files").click();
    await expect(pane.getByText("two", { exact: true })).toBeVisible();
    await expect(main.getByText("two", { exact: true })).toBeVisible();

    // Typed in either, seen in both; what the other holds is kept.
    await type(main, "one", "A");
    await both(["oneA", "two", "three", ""]);
    await type(pane, "three", "B");
    await both(["oneA", "two", "threeB", ""]);
    await type(main, "two", "C");
    await both(["oneA", "twoC", "threeB", ""]);
    // An undo is the same edit to both, the other view's typing included.
    await page.keyboard.press("ControlOrMeta+z");
    await both(["oneA", "two", "threeB", ""]);
    expect(await onDisk()).toBe("one\ntwo\nthree\n");

    // Saved from the panel, it is saved for both.
    await pane.getByText("two", { exact: true }).click();
    await page.keyboard.press("ControlOrMeta+s");
    await expect(revert(main)).toHaveCount(0);
    await expect(revert(pane)).toHaveCount(0);
    expect(await onDisk()).toBe("oneA\ntwo\nthreeB\n");
    // And from the page, on top of what the panel typed.
    await type(pane, "two", "D");
    await main.getByText("oneA", { exact: true }).click();
    await page.keyboard.press("ControlOrMeta+s");
    await expect(revert(pane)).toHaveCount(0);
    expect(await onDisk()).toBe("oneA\ntwoD\nthreeB\n");
    // Reverted in one, both are back at the disk's.
    await type(main, "twoD", "E");
    await both(["oneA", "twoDE", "threeB", ""]);
    await revert(pane).click();
    await both(["oneA", "twoD", "threeB", ""]);

    // A key is one view's: ⌘⇧F searches where it was pressed.
    await pane.getByText("twoD", { exact: true }).click();
    await page.keyboard.press("ControlOrMeta+Shift+f");
    const back = { name: "Back to files" };
    await expect(pane.getByRole("button", back)).toBeVisible();
    await expect(main.getByRole("button", back)).toHaveCount(0);

    // Beside the panel the page shows one column: back to its tree (FE-313).
    await main.getByRole("button", { name: "Back to the files" }).click();
    await expect(
      main.getByRole("treeitem", { name: "scratch.txt" }),
    ).toBeFocused();

    // A file's own tab beside the page that shows it: one draft again.
    await main
      .getByRole("treeitem", { name: "page.html" })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open in Browser" }).click();
    const rail = page.getByRole("navigation").first();
    await rail.getByRole("link", { name: "Issues", exact: true }).click();
    await pane
      .getByRole("toolbar", { name: "Page" })
      .getByRole("button", { name: "More" })
      .click();
    await page.getByRole("menuitem", { name: "View code" }).click();
    await expect(pane.getByRole("tab", { name: "page.html" })).toHaveCount(2);
    await type(pane, "vier", "H");
    // ⚠️ Past `JUST_NOW_MS` (use-opened.ts): a narrow page starts at its tree
    // then, and at the file when that was opened less than a second before.
    await page.waitForTimeout(1_200);
    await rail.getByRole("link", { name: "Files", exact: true }).click();
    await main.getByRole("treeitem", { name: "page.html" }).click();
    await both(["drei", "vierH", ""]);
    await type(main, "drei", "I");
    await both(["dreiI", "vierH", ""]);
    await type(pane, "vierH", "J");
    await both(["dreiI", "vierHJ", ""]);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(revert(main)).toHaveCount(0);
    expect(await readFile(join(repo, "page.html"), "utf8")).toBe(
      "dreiI\nvierHJ\n",
    );
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("a Markdown file opens as its page in the side panel, as its source on the Files page", async () => {
  const repo = await makeRepo();
  await writeFile(join(repo, "guide.md"), "# Brewing\n\nPour it **slowly**.\n");
  const { page, cleanup } = await open(repo);
  try {
    await page.goto("app://lanework/w/alpha/files");
    const main = page.getByRole("main");
    const pane = page.getByRole("complementary", { name: /^Side panel/ });
    await page.getByRole("treeitem", { name: "guide.md" }).click();
    await expect(main.getByText("# Brewing")).toBeVisible();
    await page.locator("body").press("ControlOrMeta+t");
    await page.getByTestId("side-pane-tile-files").click();
    // The page draws a heading as a paragraph, without its "#".
    const heading = pane.getByText("Brewing", { exact: true });
    await expect(heading).toBeVisible();
    await expect(pane.getByText("# Brewing")).toHaveCount(0);
    await expect(main.getByText("# Brewing")).toBeVisible();

    const preview = pane.getByRole("button", { name: "Preview" });
    await expect(preview).toHaveAttribute("aria-pressed", "true");
    await preview.click();
    await expect(pane.getByText("# Brewing")).toBeVisible();
    await preview.click();
    await expect(heading).toBeVisible();
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("FE-283: a rule that cannot be written, or does not win, is said", async () => {
  const repo = await makeRepo();
  await writeFile(join(repo, "src", ".gitignore"), "!keep.log\n");
  await writeFile(join(repo, "src", "keep.log"), "x\n");
  await symlink(join(repo, "elsewhere"), join(repo, ".gitignore"));
  const { page, cleanup } = await open(repo);
  try {
    await page.goto("app://lanework/w/alpha/changes");
    const row = page.locator('[data-path="src/keep.log"]').first();
    await row.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Add to .gitignore", exact: true })
      .click();
    await expect(
      page.getByText("Could not add keep.log to .gitignore").first(),
    ).toBeVisible();
    await row.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Add to .git/info/exclude", exact: true })
      .click();
    await expect(
      page.getByText("git still does not ignore keep.log").first(),
    ).toBeVisible();
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("FE-283: a permalink names the pushed commit, and only what is in it", async () => {
  const { repo, origin } = await makeTrackedRepo();
  const pushed = git(repo, "rev-parse", "HEAD").trim();
  git(repo, "remote", "set-url", "origin", "https://me:tok@github.com/o/r.git");
  git(repo, "commit", "-qam", "feat: not pushed");
  const { app, page, cleanup } = await open(repo);
  const item = (name: string) =>
    page.getByRole("menuitem", { name, exact: true });
  try {
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as typeof globalThis & { opened: string[] }).opened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    await page.goto("app://lanework/w/alpha/files");
    await page
      .getByRole("treeitem", { name: "scratch.txt" })
      .click({ button: "right" });
    await expect(item("Add to .gitignore")).toBeEnabled();
    await expect(item("Open File Permalink")).toBeDisabled();
    await expect(item("Copy File Permalink")).toBeDisabled();
    await page.keyboard.press("Escape");

    await page
      .getByRole("treeitem", { name: "src" })
      .click({ button: "right" });
    await item("Open File Permalink").click();
    await expect
      .poll(() =>
        app.evaluate(
          () => (globalThis as typeof globalThis & { opened: string[] }).opened,
        ),
      )
      .toEqual([`https://github.com/o/r/tree/${pushed}/src`]);
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
    await rm(origin, { recursive: true, force: true });
  }
});

test("switching projects never shows the last one's history, and a return is instant", async () => {
  const alpha = await makeRepo();
  const other = await makeRepo();
  git(alpha, "commit", "-qam", "feat: only in alpha");
  git(other, "commit", "-qam", "feat: only in beta");
  const { page, cleanup } = await open(alpha, other);
  const switchTo = async (name: string) => {
    await chooseProject(page, name);
    await expect(
      page.getByRole("button", { name: `Switch project — currently ${name}` }),
    ).toBeVisible();
  };
  try {
    await page.goto("app://lanework/w/alpha/history");
    await expect(
      page.getByRole("link", { name: /feat: only in alpha/ }),
    ).toBeVisible({ timeout: 15_000 });

    // Every change to the page: which project the rail names, and what the
    // repository screen showed — each frame, not only where it settled.
    // ⚠️ The rail's project, not the URL: the location moves a tick before
    // the old screen unmounts, and that tick is the old project's own screen.
    await page.evaluate(() => {
      const seen: { project: string; text: string; loading: boolean }[] = [];
      (window as unknown as { seen: typeof seen }).seen = seen;
      new MutationObserver(() => {
        const main = document.querySelector("main");
        const inGit = /\/(history|changes)(\/|$)/.test(location.pathname);
        seen.push({
          project:
            document
              .querySelector('[aria-label^="Switch project"]')
              ?.getAttribute("aria-label") ?? "",
          text: inGit ? (main?.textContent ?? "") : "",
          loading:
            inGit &&
            !!main?.querySelector(
              '[aria-label="Reading the history"], [aria-label="Reading the repository"]',
            ),
        });
      }).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["aria-label"],
      });
    });

    await switchTo("Beta");
    // A project with no saved Git view opens on its board. The Commits
    // link opens Changes first, where History is available.
    await page.getByRole("link", { name: /^Commits/ }).click();
    await page
      .getByRole("group", { name: "Commits" })
      .getByRole("button", { name: "History" })
      .click();
    await expect(
      page.getByRole("link", { name: /feat: only in beta/ }),
    ).toBeVisible({ timeout: 15_000 });

    const mark = await page.evaluate(
      () => (window as unknown as { seen: unknown[] }).seen.length,
    );
    await switchTo("Alpha");
    await expect.poll(() => page.url()).toContain("/w/alpha/history");
    await expect(
      page.getByRole("link", { name: /feat: only in alpha/ }),
    ).toBeVisible();

    const seen = await page.evaluate(
      () =>
        (
          window as unknown as {
            seen: { project: string; text: string; loading: boolean }[];
          }
        ).seen,
    );
    expect(
      seen.filter(
        (frame) =>
          frame.project.endsWith("Beta") &&
          frame.text.includes("only in alpha"),
      ),
    ).toEqual([]);
    // Back on Alpha, its history was on screen from the first frame.
    expect(
      seen
        .slice(mark)
        .filter((frame) => frame.project.endsWith("Alpha") && frame.loading),
    ).toEqual([]);
  } finally {
    await cleanup();
    await rm(alpha, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
});

test("the sync button pushes local commits, then offers Fetch", async () => {
  const { repo, origin } = await makeTrackedRepo();
  git(repo, "commit", "-qm", "chore: first unpushed", "--allow-empty");
  git(repo, "commit", "-qam", "feat: unpushed");
  const { app, page, cleanup } = await open(repo);
  try {
    await page.goto("app://lanework/w/alpha/changes");
    // The rail's History row counts what the push will send.
    const badge = page.getByRole("img", { name: "2 commits not pushed yet" });
    await expect(badge).toBeVisible({ timeout: 15_000 });
    await expect(badge).toHaveText("2");
    const push = page.getByRole("button", { name: "↑2 Push" });
    await expect(push).toBeVisible();
    await push.click();
    await expect(page.getByRole("button", { name: "Fetch" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("img", { name: /not pushed yet/ })).toHaveCount(
      0,
    );
    expect(git(origin, "log", "-1", "--format=%s", "main").trim()).toBe(
      "feat: unpushed",
    );

    // The rest lives in the menu; Force Push asks before it does anything.
    const more = page.getByRole("button", { name: "More sync actions" });
    // Again when it did not show: the button is drawn anew as a sync ends, and
    // a pointer that came right then moved for the one before.
    const tip = page.locator('[data-slot="tooltip-content"]');
    const hint = (button: Locator, text: string) =>
      expect(async () => {
        await page.mouse.move(0, 0);
        await button.hover();
        await expect(tip.filter({ hasText: text })).toBeVisible({
          timeout: 1_000,
        });
      }).toPass({ timeout: 15_000 });
    await hint(more, "More sync actions");
    await more.click();
    for (const item of ["Pull", "Pull (Rebase)", "Push", "Force Push"])
      await expect(
        page.getByRole("menuitem", { name: item, exact: true }),
      ).toBeVisible();
    await page.getByRole("menuitem", { name: "Force Push" }).click();
    const ask = page.getByRole("alertdialog", { name: "Force push main?" });
    // Armed only once the branch's name is typed, letter for letter (FE-295).
    const force = ask.getByRole("button", { name: "Force Push" });
    const field = ask.getByLabel("Type main to confirm.");
    await expect(field).toBeFocused();
    await expect(force).toBeDisabled();
    await field.fill("Main");
    await expect(force).toBeDisabled();
    await field.fill("main");
    await expect(force).toBeEnabled();
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(ask).toHaveCount(0);

    // While it runs, the button says how far it is, and how fast on hover.
    await app.evaluate(({ ipcMain }, { sync, syncProgress }) => {
      ipcMain.removeHandler(sync);
      ipcMain.handle(sync, ({ sender }) => {
        sender.send(syncProgress, {
          slug: "alpha",
          action: "fetch",
          phase: "Receiving objects",
          percent: 62,
          rate: "850.00 KiB/s",
        } satisfies SyncProgress);
        // Kept: Electron answers with an error once nothing holds the promise.
        return new Promise((done) => Object.assign(globalThis, { done }));
      });
    }, worktreeChannels);
    await page.getByRole("button", { name: "Fetch", exact: true }).click();
    const running = page.getByRole("button", { name: /^Fetching ?62%$/ });
    await expect(running).toBeDisabled();
    await hint(running, "850.00 KiB/s");
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
    await rm(origin, { recursive: true, force: true });
  }
});

test("the rail switches branch, folders fold, and restore has a tooltip", async () => {
  const repo = await makeRepo();
  git(repo, "branch", "feature/login");
  const { page, cleanup } = await open(repo);
  try {
    await page.goto("app://lanework/w/alpha/changes");
    const list = page.getByRole("group", { name: "Changes", exact: true });
    await expect(list.getByText("router.tsx")).toBeVisible({ timeout: 15_000 });

    // A folder row folds its files away and says how many it is hiding.
    await list.getByRole("button", { name: "Collapse src" }).click();
    await expect(list.getByText("router.tsx")).toHaveCount(0);
    await list.getByRole("button", { name: "Expand src" }).click();
    await expect(list.getByText("router.tsx")).toBeVisible();

    // ⚠️ Retried as a pair: the button only appears under a hovered row, and
    // a pointer that lands on it mid-fade can miss the tooltip's enter event.
    const restore = list.getByRole("button", {
      name: "Discard changes to src/router.tsx",
    });
    const tip = page.locator('[data-slot="tooltip-content"]');
    await expect(async () => {
      await list.getByText("router.tsx").hover();
      await restore.hover();
      await expect(tip).toHaveText("Discard changes", { timeout: 1_500 });
    }).toPass({ timeout: 10_000 });

    const switcher = page.getByRole("button", {
      name: "Switch branch — currently main",
    });
    await expect(switcher).toBeVisible();
    await switcher.click();
    await page.getByPlaceholder("Switch branch…").fill("login");
    await page.getByRole("option", { name: "feature/login" }).click();
    await expect(
      page.getByRole("button", {
        name: "Switch branch — currently feature/login",
      }),
    ).toBeVisible({ timeout: 15_000 });
    expect(git(repo, "branch", "--show-current").trim()).toBe("feature/login");
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("the rail counts changes with the board, before Changes is opened", async () => {
  const repo = await makeRepo();
  const { page, cleanup } = await open(repo);
  try {
    await page.goto("app://lanework/w/alpha/issues");
    // router.tsx +2 −1, notes.md −1, scratch.txt +1.
    await expect(page.getByRole("link", { name: "Commits +3 −2" })).toBeVisible(
      {
        timeout: 15_000,
      },
    );
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("a long branch name truncates instead of scrolling the rail sideways", async () => {
  const repo = await makeRepo();
  git(
    repo,
    "switch",
    "-q",
    "-c",
    "feat/meta-reels-publishing-with-a-very-long-name",
  );
  const { page, cleanup } = await open(repo);
  try {
    await page.goto("app://lanework/w/alpha/issues");
    const nav = page.getByRole("navigation", { name: "Project" });
    await expect(
      nav.getByRole("button", {
        name: /^Switch branch — currently feat\/meta/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    const overflow = await nav.evaluate((el) => {
      const scroller = el.parentElement as HTMLElement;
      return scroller.scrollWidth - scroller.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
  }
});

test("a project whose folder is not a repository gets an empty state", async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "lanew-plain-")));
  const { page, cleanup } = await open(folder);
  try {
    await page.goto("app://lanework/w/alpha/changes");
    await expect(page.getByText("Not a git repository")).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByRole("link", { name: "Open Settings" }),
    ).toBeVisible();
  } finally {
    await cleanup();
    await rm(folder, { recursive: true, force: true });
  }
});

test("FE-39: Changes marks the one file a conversation edited since HEAD, and its Files list opens that diff", async () => {
  const repo = await realpath(await mkdtemp(join(tmpdir(), "lanew-git-")));
  // HEAD is committed at tick 4: after the conversation created `src/new.ts`
  // (tick 3), before its sub-agent edited `src/router.tsx` (tick 6).
  const committed = {
    ...process.env,
    GIT_AUTHOR_DATE: "2026-09-27T01:00:04Z",
    GIT_COMMITTER_DATE: "2026-09-27T01:00:04Z",
  };
  const at = (...args: string[]) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd: repo,
      env: committed,
      encoding: "utf8",
    });
  at("init", "-q", "-b", "main");
  at("config", "user.email", "tester@example.com");
  at("config", "user.name", "Tester");
  await mkdir(join(repo, "src"));
  await writeFile(join(repo, "src", "router.tsx"), "a\n");
  await writeFile(join(repo, "src", "new.ts"), "new\n");
  await writeFile(join(repo, "notes.md"), "keep\n");
  at("add", "-A");
  at("commit", "-qm", "init");
  // Two changed files; only the router is a conversation's.
  await writeFile(join(repo, "src", "router.tsx"), "a\nB\n");
  await writeFile(join(repo, "notes.md"), "keep\nmore\n");
  const scratch = await mkdtemp(join(tmpdir(), "lanew-agents-"));
  const agentHome = join(scratch, "home");
  await seedClaudeEdits(agentHome, repo);
  const { page, cleanup } = await open(repo, undefined, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_SHELL: "/bin/sh",
    LANEWORK_TERMINAL_AGENTS: "claude",
    LANEWORK_CLAUDE_BIN: await agentStandIn(scratch, "claude"),
  });
  try {
    // Lanework lists only the conversations it holds (FE-112): pull the
    // seeded one in before Changes looks for its edits.
    await page.evaluate(async () => {
      const { terminal } = (
        window as unknown as { desktop: { terminal: DesktopTerminalApi } }
      ).desktop;
      await terminal.pullAgentSessions("ws-alpha", ["claude"]);
    });
    await page.goto("app://lanework/w/alpha/changes");
    const list = page.getByRole("group", { name: "Changes", exact: true });
    await expect(list.getByText("notes.md")).toBeVisible({ timeout: 15_000 });
    const mark = list.getByRole("button", {
      name: "Edited by “Wire the router” in Claude",
    });
    await expect(mark).toBeVisible({ timeout: 15_000 });
    await expect(mark.locator("xpath=..")).toContainText("router.tsx");
    await expect(list.getByRole("button", { name: /^Edited by/ })).toHaveCount(
      1,
    );

    // Hover names the conversation. ⚠️ Retried as a pair, as the Changes
    // list's other tooltips are: a pointer landing mid-render can miss it.
    const tip = page.locator('[data-slot="tooltip-content"]');
    await expect(async () => {
      await list.getByText("notes.md").hover();
      await mark.hover();
      await expect(tip).toHaveText("Wire the router", { timeout: 1_500 });
    }).toPass({ timeout: 10_000 });

    // A click opens it, the way its row on the rail does.
    await mark.click();
    const agent = page.getByRole("region", {
      name: "Claude — Wire the router",
    });
    await expect(agent.locator(".xterm-rows")).toContainText(
      `ran-claude---resume-${CLAUDE_EDITS_ID}`,
    );

    // Its Changes: git's count of what it edited — the router's one line,
    // not notes.md's. The router opens its diff; `src/new.ts` (committed
    // since) and `src/helper.ts` (never on disk here) have nothing to show.
    // The Changes control is in the agent's page header.
    const changes = agent
      .locator('[data-slot="page-header"]')
      .getByTestId("agent-changes");
    await expect(changes).toHaveAccessibleName(
      "Changes: 3 files edited, +1 −0 in git",
    );
    await expect(changes).toContainText("+1");
    await changes.click();
    const files = page.locator('[data-slot="popover-content"]');
    await expect(files.getByText("via general-purpose")).toBeVisible();
    await expect(files.locator('[title^="3 edits, the last"]')).toBeVisible();
    await expect(files.locator('[aria-disabled="true"]')).toHaveCount(2);
    await expect(files).toContainText("through the shell");
    await files
      .getByRole("button", { name: "Open the diff of src/router.tsx" })
      .click();
    await expect(page).toHaveURL(/\/w\/alpha\/changes$/);
    await expect(list.locator("[data-active]")).toContainText("router.tsx");
  } finally {
    await cleanup();
    await rm(repo, { recursive: true, force: true });
    await rm(scratch, { recursive: true, force: true });
  }
});

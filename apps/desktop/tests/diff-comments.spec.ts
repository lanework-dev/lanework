// Comments on the lines of Changes (FE-259), end to end on a real repository:
// written by mouse and by keyboard, kept over a relaunch, followed as the code
// under them moves, and put in a conversation's composer without being sent.
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";
import { claudeProjectDir } from "../electron/main/terminal/agent-sessions";
import type { Project } from "../shared/projects";
import type { DesktopTerminalApi } from "../shared/terminal";
import {
  agentStandIn,
  CLAUDE_EDITS_ID,
  claudeRowName,
  seedClaudeEdits,
  showSessions,
} from "./agent-fixtures";
import {
  chooseProject,
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
  waitForApp,
} from "./auth-fixtures";
import { electron } from "./electron";

test.skip(process.platform === "win32", "These drive a POSIX git.");

const STORE = "lanework-diff-comments";
const CHANGES = "app://lanework/w/alpha/changes";

const projects: Project[] = [
  {
    id: "ws-alpha",
    slug: "alpha",
    name: "Alpha",
    path: null,
    baseBranch: null,
  },
];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });

const LINES = Array.from({ length: 12 }, (_, at) => `const v${at + 1} = 1;`);
const source = (lines: string[]) => `${lines.join("\n")}\n`;

/** A repository with one new file of twelve lines, `values.ts`. */
async function makeRepo(): Promise<string> {
  const repo = await realpath(await mkdtemp(join(tmpdir(), "lanew-notes-")));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "tester@example.com");
  git(repo, "config", "user.name", "Tester");
  git(repo, "config", "commit.gpgsign", "false");
  await writeFile(join(repo, "kept.md"), "keep\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  await writeFile(join(repo, "values.ts"), source(LINES));
  return repo;
}

/** Alpha linked to a new repository, with one Claude conversation on disk. */
async function setup() {
  const repo = await makeRepo();
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  });
  const profile = await mkdtemp(join(tmpdir(), "lanew-notes-ui-"));
  const home = join(profile, "home");
  const agentHome = join(profile, "agent-home");
  await mkdir(home, { recursive: true });
  await seedCredential(home, plane.origin);
  await seedClaudeEdits(agentHome, repo);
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
  const env = {
    ...launchEnv({ profile, home, apiUrl: plane.origin }),
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_TERMINAL_SHELL: "/bin/sh",
    LANEWORK_TERMINAL_AGENTS: "claude",
    LANEWORK_CLAUDE_BIN: await agentStandIn(profile, "claude"),
  };
  return {
    repo,
    transcript: join(
      agentHome,
      ".claude",
      "projects",
      claudeProjectDir(repo),
      `${CLAUDE_EDITS_ID}.jsonl`,
    ),
    /** The app on this profile; again for a relaunch. */
    launch: async () => {
      const app = await electron.launch({ args: [process.cwd()], env });
      const page = await app.firstWindow();
      await waitForApp(page);
      return { app, page };
    },
    cleanup: async () => {
      await plane.close();
      await removeProfile(profile);
      await rm(repo, { recursive: true, force: true });
    },
  };
}

const pane = (page: Page) => page.getByRole("group", { name: "Diff lines" });
const box = (page: Page) => page.getByRole("textbox", { name: /^Comment, / });
const note = (page: Page, lines: string) =>
  page.getByRole("article", { name: `Comment, ${lines}`, exact: true });
const bar = (page: Page) =>
  page.getByRole("region", { name: "Comments waiting" });
const line = (page: Page, text: string) =>
  pane(page).locator("[data-line]", { hasText: text });

async function openChanges(page: Page) {
  await page.goto(CHANGES);
  await expect(line(page, "const v1 = 1;")).toBeVisible({ timeout: 15_000 });
}

/** Writes a comment on one line, with the button a hover shows. */
async function comment(page: Page, code: string, text: string) {
  // The button is drawn on a pointer move over the line: retried as a pair.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await line(page, code).hover();
    await pane(page)
      .getByRole("button", { name: "Comment", exact: true })
      .click({ timeout: 1_500 });
  }).toPass({ timeout: 10_000 });
  await expect(box(page)).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(box(page)).toHaveCount(0);
}

test("a comment is plain text, outlives a relaunch, and follows its code", async () => {
  const at = await setup();
  try {
    const first = await at.launch();
    try {
      const { page } = first;
      await openChanges(page);
      await comment(page, "const v3 = 1;", "why <b>one</b>?");
      await expect(note(page, "Line 3")).toContainText("why <b>one</b>?");
      await expect(note(page, "Line 3").locator("b")).toHaveCount(0);
      await expect(bar(page)).toContainText("1 comment");
    } finally {
      await first.app.close();
    }

    const second = await at.launch();
    try {
      const { page } = second;
      const refresh = page.getByRole("button", { name: "Refresh changes" });
      await openChanges(page);
      await expect(note(page, "Line 3")).toBeVisible();

      // Two lines above it: the same code, further down.
      const moved = ["// a", "// b", ...LINES];
      await writeFile(join(at.repo, "values.ts"), source(moved));
      await refresh.click();
      await expect(note(page, "Line 5")).toBeVisible();
      await expect(note(page, "Line 5")).not.toContainText("Outdated");

      // Its own line changed: outdated, with the code it was written on.
      moved[4] = "const v3 = 3;";
      await writeFile(join(at.repo, "values.ts"), source(moved));
      await refresh.click();
      const outdated = page.getByRole("article", { name: /^Comment, / });
      await expect(outdated).toContainText("Outdated");
      await expect(outdated).toContainText("+const v3 = 1;");
    } finally {
      await second.app.close();
    }
  } finally {
    await at.cleanup();
  }
});

test("lines are picked, commented on, edited and removed by keyboard", async () => {
  const at = await setup();
  const { app, page } = await at.launch();
  try {
    await openChanges(page);
    await pane(page).focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Enter");
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveAccessibleName("Comment, Lines 2–3");
    await page.keyboard.type("both");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(note(page, "Lines 2–3")).toContainText("both");
    await expect(pane(page)).toBeFocused();

    // Escape leaves a changed box open, with its words.
    const edit = page.getByRole("button", { name: "Edit comment" });
    await edit.focus();
    await page.keyboard.press("Enter");
    await expect(box(page)).toBeFocused();
    await page.keyboard.type(" of them");
    await page.keyboard.press("Escape");
    await expect(pane(page)).toBeFocused();
    await expect(box(page)).toHaveValue("both of them");
    await box(page).focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(note(page, "Lines 2–3")).toContainText("both of them");

    // A click on a line number hands the keyboard to the lines too.
    // NOTE: Its left half: the comment button stands on the right one.
    await pane(page)
      .locator('[data-column-number="6"]')
      .click({ position: { x: 8, y: 10 } });
    await expect(pane(page)).toContainText("values.ts, line 6 added");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Enter");
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveAccessibleName("Comment, Lines 6–7");
    await page.keyboard.press("Escape");
    await expect(box(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Remove comment" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("article")).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
  } finally {
    await app.close();
    await at.cleanup();
  }
});

test("Send to chat fills the composer and sends nothing", async () => {
  const at = await setup();
  const { app, page } = await at.launch();
  try {
    await chooseProject(page, "Alpha");
    await page.evaluate(async () => {
      const { terminal } = (
        window as unknown as { desktop: { terminal: DesktopTerminalApi } }
      ).desktop;
      await terminal.pullAgentSessions("ws-alpha", ["claude"]);
      // The rail lists again when the window is back in front.
      window.dispatchEvent(new Event("focus"));
    });
    const before = await readFile(at.transcript, "utf8");
    const composer = page.getByRole("textbox", { name: "Message Claude" });

    // Words already in the composer stay.
    await showSessions(page);
    await page
      .getByRole("button", {
        name: claudeRowName("Wire the router"),
        exact: true,
      })
      .click();
    await composer.click();
    await page.keyboard.type("typed before");

    await openChanges(page);
    await comment(page, "const v9 = 1;", "about nine");
    await comment(page, "const v2 = 1;", "about two");
    await expect(bar(page)).toContainText("2 comments");
    await bar(page).getByRole("button", { name: "Send to chat" }).click();
    const rows = page.getByRole("menuitem");
    await expect(rows.first()).toContainText("Wire the router");
    await expect(rows.last()).toHaveText("New conversation");
    await rows.first().click();

    // In the file's order, not the one they were written in.
    await expect(composer).toContainText("about nine");
    const text = await composer.innerText();
    const parts = [
      "typed before",
      "values.ts:2",
      "+const v2 = 1;",
      "about two",
      "values.ts:9",
      "+const v9 = 1;",
      "about nine",
    ];
    const found = parts.map((part) => text.indexOf(part));
    expect(found).not.toContain(-1);
    expect(found).toEqual([...found].sort((a, b) => a - b));
    expect(await readFile(at.transcript, "utf8")).toBe(before);

    // They left Changes with it; a new conversation takes the next one.
    await openChanges(page);
    await expect(bar(page)).toHaveCount(0);
    await comment(page, "const v4 = 1;", "about four");
    await bar(page).getByRole("button", { name: "Send to chat" }).click();
    await page.getByRole("menuitem", { name: "New conversation" }).click();
    await expect(page).toHaveURL(/\/agents\/chat\/new/);
    await expect(composer).toContainText("about four");
  } finally {
    await app.close();
    await at.cleanup();
  }
});

test("bad stored comments are dropped, and Clear asks first", async () => {
  const at = await setup();
  const { app, page } = await at.launch();
  try {
    const good = {
      id: "good",
      path: "values.ts",
      rows: [{ kind: "+", line: 3, text: "const v3 = 1;" }],
      count: 1,
      end: { kind: "+", line: 3 },
      text: "kept",
    };
    const store = (value: string) =>
      page.evaluate(([key, value]) => localStorage.setItem(key, value), [
        STORE,
        value,
      ] as const);

    await store("{not json");
    await openChanges(page);
    await expect(bar(page)).toHaveCount(0);

    await store(
      JSON.stringify({
        version: 0,
        state: {
          bySlug: {
            alpha: [null, 4, { id: 1 }, { ...good, id: "x", rows: "no" }, good],
            other: "bad",
          },
        },
      }),
    );
    await openChanges(page);
    await expect(note(page, "Line 3")).toContainText("kept");
    await expect(bar(page)).toContainText("1 comment");

    const clear = bar(page).getByRole("button", { name: "Clear" });
    const dialog = page.getByRole("alertdialog");
    await clear.click();
    await dialog.getByRole("button", { name: "Keep" }).click();
    await expect(note(page, "Line 3")).toBeVisible();
    await clear.click();
    await dialog.getByRole("button", { name: "Clear" }).click();
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByRole("article")).toHaveCount(0);
  } finally {
    await app.close();
    await at.cleanup();
  }
});

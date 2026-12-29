// A conductor's run in a tab of the side pane (FE-310): one tab per run, live
// without its lead's chat, and everything the run's card in the chat does.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { conversationChannels } from "../shared/conversation";
import { orchestrationChannels } from "../shared/orchestration";
import { openConductor, type Planned } from "./orchestration-fixtures";

test.skip(process.platform === "win32", "These drive a POSIX process tree.");

const TITLE =
  "Split the settings page into sections and move each one to a file of its own";

/** One worker that asks for a permission, then works on; one that works. */
const WORKERS: Planned[] = [
  {
    id: "read",
    title: "Read the old page",
    prompt: "WORKER ask before you build",
    files: ["README.md"],
  },
  {
    id: "move",
    title: "Move the sections",
    prompt: "WORKER hold",
    files: ["src"],
  },
];

const parts = (page: Page) => {
  const pane = page.getByRole("complementary", { name: /^Side panel/ });
  const tabs = pane.getByRole("tablist", { name: "Side panel tabs" });
  const article = page.getByRole("article", {
    name: `Orchestration run: ${TITLE}`,
  });
  /** Runs, in the conductor's Sessions panel. */
  const runs = page.getByRole("region", { name: "Runs" });
  return {
    pane,
    tabs,
    runs,
    tab: tabs.getByRole("tab", { name: TITLE }),
    /** The run in the pane, the bar at its foot, and its card in the chat. */
    run: article.and(page.locator("[data-run-pane]")),
    foot: pane.getByTestId("run-meta"),
    card: article.and(page.locator(":not([data-run-pane])")),
    /** The button on its row there, on screen while the row is hovered. */
    openRun: async () => {
      const open = runs.getByRole("button", { name: /^Open the run “/ });
      await open.locator("..").hover();
      await open.click();
    },
    showRuns: async () => {
      await page
        .getByRole("button", { name: /^Sessions this conductor/ })
        .click();
      await page.getByRole("tab", { name: "Team" }).click();
    },
  };
};

const spinner = (tab: Locator) => tab.locator("[data-spinner]");

/** The texts in `root` that a box of theirs cuts off. */
const cut = (root: Locator) =>
  root.evaluate((node) =>
    [...node.querySelectorAll<HTMLElement>("*")]
      .filter((at) => {
        if (at.closest(".sr-only") || !at.getClientRects().length) return false;
        const { overflowX, overflowY } = getComputedStyle(at);
        return (
          at.textContent?.trim() &&
          ((overflowX === "hidden" && at.scrollWidth > at.clientWidth + 1) ||
            (overflowY === "hidden" && at.scrollHeight > at.clientHeight + 1))
        );
      })
      .map((at) => at.textContent),
  );

test("a run opens in one tab of the side pane, live without its lead's chat", async () => {
  test.setTimeout(90_000);
  const conductor = await openConductor();
  try {
    const { page } = conductor;
    await conductor.plan("p1", TITLE, WORKERS);
    await conductor.openChat();
    const { pane, tabs, tab, run, card, foot, openRun, showRuns } = parts(page);
    await page.getByRole("button", { name: /^Approve/ }).click();
    await expect(card).toBeVisible();
    await showRuns();

    // One tab, by the run's name; a second click brings that one to the front.
    await openRun();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(run).toBeVisible();
    await pane.getByRole("button", { name: "New tab" }).click();
    await expect(tab).toHaveAttribute("aria-selected", "false");
    await expect(spinner(tab)).toBeVisible();
    await openRun();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(tabs.getByRole("tab")).toHaveCount(2);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // The lead's chat is left: the tab still follows its workers.
    await page.getByRole("link", { name: "Issues", exact: true }).click();
    await expect(card).toHaveCount(0);
    await expect(run).toContainText("Waiting for the lead to allow Bash");
    await expect(foot).toContainText("Needs you");
    const time = async () =>
      (await foot.innerText()).match(/\d+s/)?.[0] ?? "none";
    const before = await time();
    await expect.poll(time).not.toBe(before);

    // A worker's chat opens beside it.
    await run
      .getByRole("button", { name: "Working: Read the old page" })
      .click();
    await expect(
      tabs.getByRole("tab", { name: "Read the old page" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(pane).toContainText("WORKER ask before you build");
    await tab.click();

    // Its workers end: the run goes on, for the lead to look at them.
    await conductor.go();
    await expect(foot).toContainText("In review");
    await expect(run.getByRole("button", { name: /^Review: / })).toHaveCount(2);
    await expect(spinner(tab)).toBeVisible();
  } finally {
    await conductor.close();
  }
});

test("a run's row unfolds into its workers, and each opens its own conversation", async () => {
  test.setTimeout(90_000);
  const conductor = await openConductor();
  try {
    const { page } = conductor;
    await conductor.plan("p1", TITLE, [
      ...WORKERS,
      {
        id: "check",
        title: "Check every section",
        prompt: "WORKER hold",
        files: [],
        dependsOn: ["read", "move"],
      },
    ]);
    await conductor.openChat();
    const { tabs, pane, runs, card, showRuns } = parts(page);
    await page.getByRole("button", { name: /^Approve/ }).click();
    await showRuns();

    // It runs, so its workers show at once, in the order of its steps.
    const row = runs.getByRole("button", { name: `${TITLE}, running` });
    const workers = runs.getByRole("list", { name: `Workers of “${TITLE}”` });
    await expect(row).toHaveAttribute("aria-expanded", "true");
    const asks = workers.getByRole("button", {
      name: "Read the old page, waiting for the conductor",
    });
    await expect(asks).toContainText("Waiting");
    const works = workers.getByRole("button", {
      name: "Move the sections, working",
    });
    await expect(works).toContainText(/\d+s$/);
    await expect(works.locator("[data-working]")).toBeVisible();
    await expect(workers.getByRole("listitem")).toContainText([
      "Read the old page",
      "Move the sections",
      "Check every section",
    ]);

    // Not started: the row says so, and pressing it opens nothing.
    const queued = workers.getByRole("button", {
      name: "Check every section, queued",
    });
    await expect(queued).toHaveAttribute("aria-disabled", "true");
    await queued.hover();
    await expect(
      page.getByText("This worker has not started yet"),
    ).toBeVisible();
    await queued.click({ force: true });
    await expect(pane).toHaveCount(0);

    // Folded and unfolded, by the mouse and by the keyboard; no tab opens.
    await row.click();
    await expect(row).toHaveAttribute("aria-expanded", "false");
    await expect(workers).toBeHidden();
    await row.press("Enter");
    await expect(row).toHaveAttribute("aria-expanded", "true");
    await expect(workers).toBeVisible();
    const open = runs.getByRole("button", { name: `Open the run “${TITLE}”` });
    await page.keyboard.press("Tab");
    await expect(open).toBeFocused();
    await expect(open).toHaveCSS("opacity", "1");
    await expect(pane).toHaveCount(0);

    // A worker's conversation, in a tab beside the chat.
    await works.click();
    await expect(
      tabs.getByRole("tab", { name: "Move the sections" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(pane).toContainText("WORKER hold");

    // It settles, and stays unfolded under the user's eyes.
    await card.getByRole("button", { name: "Stop run" }).click();
    const sure = page.getByRole("alertdialog");
    await sure.getByRole("button", { name: "Stop run" }).click();
    const stopped = runs.getByRole("button", { name: `${TITLE}, stopped` });
    await expect(stopped).toHaveAttribute("aria-expanded", "true");
    await expect(
      workers.getByRole("button", {
        name: "Move the sections, cancelled",
      }),
    ).toContainText("Cancelled");
  } finally {
    await conductor.close();
  }
});

test("a run that waits is unfolded at first and a settled one folded, until the user says", async () => {
  test.setTimeout(90_000);
  const conductor = await openConductor();
  const NOTES = "Write the release notes";
  try {
    await conductor.plan("p1", TITLE, WORKERS);
    await conductor.openChat();
    await conductor.page.getByRole("button", { name: /^Approve/ }).waitFor();
    await conductor.plan("p2", NOTES, WORKERS);
    await conductor.withRuns({
      p1: {
        title: TITLE,
        status: "paused",
        minutes: 12,
        tasks: [
          {
            id: "wide",
            title: "Share the helpers",
            scopeApproval: ["packages/shared"],
          },
        ],
      },
      p2: {
        title: NOTES,
        status: "finished",
        minutes: 42,
        tasks: [
          { id: "done", title: "Read", status: "completed", accepted: true },
          { id: "failed", title: "Take the pictures", status: "failed" },
        ],
      },
    });
    const { page } = conductor;
    await conductor.openChat();
    const { runs, showRuns } = parts(page);
    await showRuns();
    const waits = runs.getByRole("button", {
      name: `${TITLE}, paused, waiting for you`,
    });
    const settled = runs.getByRole("button", { name: `${NOTES}, finished` });
    await expect(waits).toHaveAttribute("aria-expanded", "true");
    await expect(waits).toContainText("Waiting for you");
    await expect(
      runs.getByRole("button", { name: "Share the helpers, waiting for you" }),
    ).toBeVisible();
    await expect(settled).toHaveAttribute("aria-expanded", "false");

    // The run's own button: there for the one that waits, on hover for the
    // other, whose title does not move for it.
    await expect(
      runs.getByRole("button", { name: `Open the run “${TITLE}”` }),
    ).toHaveCSS("opacity", "1");
    const open = runs.getByRole("button", { name: `Open the run “${NOTES}”` });
    await expect(open).toHaveCSS("opacity", "0");
    const place = settled.getByText(NOTES);
    const before = await place.boundingBox();
    await settled.hover();
    await expect(open).toHaveCSS("opacity", "1");
    expect(await place.boundingBox()).toEqual(before);
    await open.hover();
    await expect(page.getByText("Open the run", { exact: true })).toBeVisible();

    await runs.getByRole("button", { name: "Runs", exact: true }).hover();
    await expect(
      page.getByText("Work this conductor split between several workers"),
    ).toBeVisible();

    // Both turned by hand, and kept after the chat is left.
    await waits.click();
    await settled.click();
    await expect(
      runs.getByRole("button", { name: "Read, done" }).locator("[data-done]"),
    ).toBeVisible();
    await expect(
      runs.getByRole("button", { name: "Take the pictures, failed" }),
    ).toContainText("Failed");
    await page.getByRole("link", { name: "Issues", exact: true }).click();
    await expect(runs).toHaveCount(0);
    await page.goBack();
    await expect(waits).toHaveAttribute("aria-expanded", "false");
    await expect(settled).toHaveAttribute("aria-expanded", "true");
  } finally {
    await conductor.close();
  }
});

test("a hidden run's tab, the tab and the card in the chat all tell the same", async () => {
  test.setTimeout(90_000);
  const conductor = await openConductor();
  try {
    const { page } = conductor;
    await conductor.plan("p1", TITLE, WORKERS);
    await conductor.openChat();
    const { pane, tab, run, card, foot, openRun, showRuns } = parts(page);
    await page.getByRole("button", { name: /^Approve/ }).click();
    await showRuns();
    await openRun();
    await expect(run).toContainText("Waiting for the lead");

    // From the tab: one worker cancelled, on the card too.
    await run.getByRole("button", { name: "Cancel Read the old page" }).click();
    for (const place of [run, card])
      await expect(
        place.getByRole("button", { name: "Cancelled: Read the old page" }),
      ).toBeVisible();

    // From the card, while the tab is hidden: its mark goes, then it says so.
    await pane.getByRole("button", { name: "New tab" }).click();
    await expect(spinner(tab)).toBeVisible();
    await card.getByRole("button", { name: "Stop run" }).click();
    const sure = page.getByRole("alertdialog");
    await sure.getByRole("button", { name: "Stop run" }).click();
    await expect(sure).toHaveCount(0);
    await expect(spinner(tab)).toHaveCount(0);
    await tab.click();
    await expect(foot).toContainText("Stopped");
    await expect(foot.getByRole("button", { name: "Stop run" })).toHaveCount(0);
  } finally {
    await conductor.close();
  }
});

test("what waits on the user is answered from the tab, at the pane's narrowest too", async () => {
  test.setTimeout(90_000);
  const conductor = await openConductor();
  try {
    await conductor.plan("p1", TITLE, WORKERS);
    const { git } = conductor;
    const ref = "refs/lanework/rogue/p1/sort";
    git(
      "update-ref",
      ref,
      git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Sort them early"),
    );
    await conductor.withRuns({
      p1: {
        title: TITLE,
        status: "paused",
        reason: "Paused by the user.",
        minutes: 42,
        tasks: [
          {
            id: "wide",
            title: "Move the sections and the shared helpers they need",
            scopeApproval: ["packages/shared/src/settings"],
          },
          {
            id: "back",
            title: "Write the notes",
            files: ["README.md"],
            status: "completed",
            returns: 3,
            returnAsk: { text: "The second heading is wrong.", at: Date.now() },
          },
          {
            id: "sort",
            title: "Sort the sections",
            status: "completed",
            committedAgainstRules: { ref, commits: 1, at: Date.now() },
          },
        ],
        own: {
          back: {
            held: {
              text: "Fix the second heading.",
              said: "Fix the second heading.",
              files: null,
              choice: null,
            },
          },
        },
      },
    });
    const { page } = conductor;
    await conductor.openChat();
    await page.evaluate(() =>
      localStorage.setItem("lanework:side-pane-width", "20"),
    );
    await page.reload();
    const { pane, tab, run, card, foot, openRun, showRuns } = parts(page);
    await showRuns();
    await openRun();
    await expect(foot).toContainText("Paused");
    await expect(spinner(tab)).toHaveCount(0);
    // Past the glide the pane opens with.
    await expect
      .poll(async () => Math.round((await pane.boundingBox())?.width ?? 0))
      .toBe(280);
    const both = [run, card];

    await run
      .getByRole("button", { name: "Review: Sort the sections" })
      .click();
    expect(await cut(run)).toEqual([]);

    await run.getByRole("button", { name: /^Allow Move the sections/ }).click();
    for (const place of both)
      await expect(place).not.toContainText("beyond what you approved");

    await run
      .getByRole("button", { name: "Send Write the notes back again" })
      .click();
    for (const place of both)
      await expect(
        place.getByRole("button", { name: "Queued: Write the notes" }),
      ).toBeVisible();

    await run.getByRole("button", { name: "View commits" }).click();
    await expect(page.getByText("Sort them early")).toBeVisible();
    await page.keyboard.press("Escape");
    await run
      .getByRole("button", { name: "Discard the parked commits" })
      .click();
    const sure = page.getByRole("alertdialog");
    await sure.getByRole("button", { name: "Discard" }).click();
    await expect(run).toContainText("1 commit against the rules, discarded");
    expect(git("for-each-ref", ref)).toBe("");

    await foot.getByRole("button", { name: "Stop run" }).click();
    await sure.getByRole("button", { name: "Stop run" }).click();
    await expect(foot).toContainText("Stopped");
    await expect(card).toContainText("Stopped");
    await expect
      .poll(async () => (await conductor.saved("p1")).run.status)
      .toBe("stopped");
    expect(await cut(run)).toEqual([]);
  } finally {
    await conductor.close();
  }
});

test("a stopped worker is retried or marked done, and the run goes on, stops and is cleaned up, all from the tab", async () => {
  test.setTimeout(90_000);
  const conductor = await openConductor();
  try {
    await conductor.plan("p1", TITLE, WORKERS);
    const { git } = conductor;
    // Work it kept, so there is something to clean up.
    const kept = "refs/lanework/saved/p1/limit";
    git("update-ref", kept, "HEAD");
    await conductor.withRuns({
      p1: {
        title: TITLE,
        status: "paused",
        minutes: 42,
        choices: [
          { agent: "claude", model: "claude-haiku-4-5", label: "Haiku 4.5" },
        ],
        tasks: [
          {
            id: "retry",
            title: "Move the sections",
            prompt: "WORKER hold",
            status: "failed",
            error: "It ran out of memory.",
          },
          {
            id: "limit",
            title: "Write the notes",
            files: ["README.md"],
            status: "failed",
            limited: true,
            resumeAt: Date.now() + 3_600_000,
          },
          { id: "hand", title: "Sort the sections", status: "completed" },
        ],
      },
    });
    const { page } = conductor;
    await conductor.openChat();
    const { run, card, foot, openRun, showRuns } = parts(page);
    await showRuns();
    await openRun();
    await expect(foot).toContainText("Paused");
    const unfold = async (name: RegExp) => {
      const task = run.getByRole("button", { name });
      if ((await task.getAttribute("aria-expanded")) === "false")
        await task.click();
    };

    await unfold(/: Write the notes$/);
    const auto = run.getByRole("switch", {
      name: "Resume automatically at reset",
    });
    await auto.click();
    await expect(auto).toBeChecked();
    await expect
      .poll(async () => (await conductor.saved("p1")).run.autoResume)
      .toBe(true);

    await unfold(/: Sort the sections$/);
    await run
      .getByRole("button", { name: "Mark Sort the sections done" })
      .click();
    const sure = page.getByRole("alertdialog");
    await sure.getByLabel("Note, optional").fill("Merged on the train.");
    await sure.getByRole("button", { name: "Mark done" }).click();
    await expect(run).toContainText(
      "Marked done by hand: Merged on the train.",
    );

    await unfold(/: Move the sections$/);
    await run
      .getByRole("button", { name: "Retry Move the sections on another model" })
      .click();
    await page.getByRole("menuitem", { name: "Haiku 4.5" }).click();
    for (const place of [run, card])
      await expect(
        place.getByRole("button", { name: "Queued: Move the sections" }),
      ).toBeVisible();

    await foot.getByRole("button", { name: "Run", exact: true }).click();
    for (const place of [run, card])
      await expect(
        place.getByRole("button", { name: "Working: Move the sections" }),
      ).toBeVisible();
    // The notes' worker is still failed, and the run says that first.
    await expect(foot).toContainText("Failed");
    await expect(foot).toContainText("1 working");

    await foot.getByRole("button", { name: "Stop run" }).click();
    await sure.getByRole("button", { name: "Stop run" }).click();
    await expect(foot).toContainText("Stopped");
    await foot.getByRole("button", { name: "Clean up" }).click();
    await expect(sure).toContainText(kept);
    await sure.getByRole("button", { name: "Remove all" }).click();
    await expect(sure).toHaveCount(0);
    await expect(foot.getByRole("button", { name: "Clean up" })).toHaveCount(0);
    await expect(
      card.getByRole("button", { name: "Clean up leftovers" }),
    ).toHaveCount(0);
    expect(git("for-each-ref", "refs/lanework", "refs/heads/lanework")).toBe(
      "",
    );
  } finally {
    await conductor.close();
  }
});

test("a run opened before its proposal is read takes its title once it is", async () => {
  test.setTimeout(60_000);
  const conductor = await openConductor();
  try {
    await conductor.plan("p1", TITLE, WORKERS);
    await conductor.withRuns({
      p1: {
        title: TITLE,
        status: "finished",
        minutes: 12,
        tasks: [
          { id: "one", title: "One", status: "completed", accepted: true },
        ],
      },
    });
    const { app, page } = conductor;
    await conductor.openChat();
    const { pane, tab, run, openRun, showRuns } = parts(page);
    await expect(run.or(page.getByText(TITLE).first())).toBeVisible();
    // The proposals come with the lead's transcript: that comes late.
    await app.evaluate(
      ({ ipcMain }, channels) => {
        const { _invokeHandlers: handlers } = ipcMain as unknown as {
          _invokeHandlers: Map<string, (...args: unknown[]) => unknown>;
        };
        const held = globalThis as { release?: () => void };
        const released = new Promise<void>((resolve) => {
          held.release = resolve;
        });
        for (const channel of channels) {
          const answer = handlers.get(channel);
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, async (...args) => {
            await released;
            return answer?.(...args);
          });
        }
      },
      [conversationChannels.read, conversationChannels.summary],
    );
    await page.reload();
    await showRuns();
    await openRun();
    const untitled = pane.getByRole("tab", { name: "Run", exact: true });
    await expect(untitled).toBeVisible();
    await app.evaluate(() =>
      (globalThis as { release?: () => void }).release?.(),
    );
    await expect(tab).toBeVisible();
    await expect(run).toBeVisible();
    await expect(untitled).toHaveCount(0);
  } finally {
    await conductor.close();
  }
});

test("a run that is gone or cannot be read says so", async () => {
  test.setTimeout(60_000);
  const conductor = await openConductor();
  try {
    await conductor.plan("p1", TITLE, WORKERS);
    await conductor.withRuns({
      p1: {
        title: TITLE,
        status: "finished",
        minutes: 12,
        tasks: [
          { id: "one", title: "One", status: "completed", accepted: true },
        ],
      },
    });
    const { app, page } = conductor;
    await conductor.openChat();
    const { pane, tab, openRun, showRuns } = parts(page);
    await showRuns();
    const answer = (error: string | null) =>
      app.evaluate(
        ({ ipcMain }, { channel, message }) => {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, () => {
            if (message) throw new Error(message);
            return null;
          });
        },
        { channel: orchestrationChannels.run, message: error },
      );
    await answer(null);
    await openRun();
    await expect(pane).toContainText("This run is gone");
    await expect(spinner(tab)).toHaveCount(0);
    await pane.getByRole("button", { name: `Close ${TITLE}` }).click();
    await answer("The runs folder is not readable.");
    await openRun();
    await expect(pane).toContainText("Could not open this run");
    await expect(pane).toContainText("The runs folder is not readable.");
  } finally {
    await conductor.close();
  }
});

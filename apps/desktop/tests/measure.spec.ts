// Measure Layout (FE-297): the gaps and paddings of what is under the pointer,
// drawn over the window in dev and the Preview. Its arithmetic is in
// `electron/main/pick/measure.test.ts`.
//
// One case needs the release's renderer (`bun run build`) and the others the
// one with the tool (`node scripts/build.mjs --pick`); each skips on the other.
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { parsePickHints, pickBlock, splitPicks } from "../shared/pick";
import {
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
} from "./auth-fixtures";
import { electron } from "./electron";
import { stamped } from "./pick-build";

const LAYOUT = "240×36, padding 8 12 8 12, gap 8 8 12, radius 8";

test("the measurements are one capped hint, and survive a sent message", () => {
  const hints = parsePickHints({ slot: "button", layout: LAYOUT });
  expect(hints).toEqual({ slot: "button", layout: LAYOUT });
  expect(
    splitPicks(pickBlock({ slot: "button", layout: LAYOUT }, null)).picks,
  ).toEqual([{ hints, picture: null }]);
  expect(
    parsePickHints({ layout: `a\n${"b".repeat(500)}` })?.layout,
  ).toHaveLength(200);
});

/** Settings › Appearance of a signed-in app, and the app closed after. */
async function inSettings(
  run: (page: Page, app: ElectronApplication) => Promise<void>,
): Promise<void> {
  const plane = await startStubPlane({});
  const profile = await realpath(
    await mkdtemp(join(tmpdir(), "lanew-measure-")),
  );
  const home = join(profile, "home");
  await seedCredential(home, plane.origin);
  const app = await electron.launch({
    args: [process.cwd()],
    env: launchEnv({ profile, home, apiUrl: plane.origin }),
  });
  try {
    // Up first: main registers its own handler as it starts.
    const page = await app.firstWindow();
    // No project in this profile: the first-run screen stands for the shell.
    await page
      .getByRole("heading", { name: "No projects yet" })
      .waitFor({ timeout: 15_000 });
    // The clipboard is the user's: what a copy would write stays here.
    await app.evaluate(({ ipcMain }) => {
      const copied: unknown[] = [];
      Object.assign(globalThis, { copied });
      ipcMain.removeHandler("pick:copy");
      ipcMain.handle("pick:copy", (_event, rect, hints) => {
        copied.push({ rect, hints });
      });
    });
    await page.goto("app://lanework/settings/appearance");
    await expect(
      page.getByRole("heading", { name: "Appearance", exact: true }),
    ).toBeVisible();
    await run(page, app);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
}

const KEY = "ControlOrMeta+Shift+L";
const sheet = (page: Page) => page.locator("[data-measure=sheet]");
const panel = (page: Page) => page.locator("[data-measure=panel]");

/** Move the pointer onto the middle of `target`. */
async function point(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error("nothing to point at");
  await page.mouse.move(box.x + box.width / 2 - 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

test("a release has no Measure Layout", async () => {
  test.skip(await stamped(), "dist was built with Pick; run bun run build.");
  await inSettings(async (page) => {
    await page.keyboard.press(KEY);
    await page.mouse.move(400, 300);
    await expect(page.locator(".cursor-crosshair")).toHaveCount(0);
  });
});

test("the numbers drawn are those of the rectangles, and Esc leaves the page as it was", async () => {
  test.skip(!(await stamped()), "run node scripts/build.mjs --pick first.");
  await inSettings(async (page, app) => {
    const nav = page.getByRole("link", { name: "Browser", exact: true });
    const before = await page.evaluate(() => document.body.innerHTML);
    await page.keyboard.press(KEY);
    await expect(sheet(page)).toHaveCount(1);

    // The row itself: its icon, a gap, its words.
    const icon = nav.locator("svg");
    await point(page, icon);
    await page.keyboard.press("ArrowUp");
    const gap = page.locator("[data-measure=gap][data-axis=x]");
    await expect(gap).toHaveCount(1);
    const real = await nav.evaluate((row) => {
      const words = document.createRange();
      words.selectNodeContents(row.lastChild as Node);
      const mark = row.querySelector("svg") as Element;
      return (
        words.getBoundingClientRect().left - mark.getBoundingClientRect().right
      );
    });
    expect(Number(await gap.getAttribute("data-size"))).toBeCloseTo(real, 1);
    await expect(panel(page)).toContainText("Padding");
    await page.keyboard.press("ArrowDown");
    await expect(gap).toHaveCount(0);

    // Held, it stays; another element gives the distance to it.
    await point(page, icon);
    await page.keyboard.press("ArrowUp");
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator("[data-measure=held]")).toHaveCount(1);
    const title = page.getByRole("heading", {
      name: "Appearance",
      exact: true,
    });
    await point(page, title);
    const across = page.locator("[data-measure=distance][data-axis=x]");
    await expect(across).toHaveCount(1);
    const [row, head] = [await nav.boundingBox(), await title.boundingBox()];
    if (!row || !head) throw new Error("no boxes");
    expect(Number(await across.getAttribute("data-size"))).toBeCloseTo(
      head.x - row.x - row.width,
      1,
    );

    // C copies the held one, as Pick does, with its measurements.
    await page.keyboard.press("c");
    await expect(panel(page)).toContainText("copied");
    const copied = await app.evaluate(
      () => (globalThis as unknown as { copied: unknown[] }).copied,
    );
    expect(copied).toHaveLength(1);
    expect(copied[0]).toMatchObject({
      hints: {
        layout: expect.stringMatching(/^[\d.]+×[\d.]+, padding .*gap .*radius/),
      },
    });

    // Esc lets go first, and then ends.
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-measure=held]")).toHaveCount(0);
    await expect(sheet(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    await page.mouse.move(2, 2);
    expect(await page.evaluate(() => document.body.innerHTML)).toBe(before);
  });
});

test("the wheel moves the pane under it, and an open list stays open", async () => {
  test.skip(!(await stamped()), "run node scripts/build.mjs --pick first.");
  await inSettings(async (page) => {
    const title = page.getByRole("heading", {
      name: "Appearance",
      exact: true,
    });
    const top = async () => (await title.boundingBox())?.y ?? 0;
    const was = await top();
    await page.keyboard.press(KEY);
    await point(page, title);
    await page.mouse.wheel(0, 120);
    await expect.poll(top).toBe(was - 120);
    await page.mouse.wheel(0, -120);
    await expect.poll(top).toBe(was);
    await page.keyboard.press("Escape");

    await page.getByRole("combobox").first().click();
    const option = page.getByRole("option").first();
    await expect(option).toBeVisible();
    await page.keyboard.press(KEY);
    await point(page, option);
    await expect(panel(page)).toBeVisible();
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.press("Escape");
    await expect(option).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    await expect(option).toBeVisible();
  });
});

test("one tool at a time: Pick ends Measure Layout, and the other way", async () => {
  test.skip(!(await stamped()), "run node scripts/build.mjs --pick first.");
  await inSettings(async (page, app) => {
    const crosshair = page.locator(".cursor-crosshair");
    await page.keyboard.press(KEY);
    await expect(sheet(page)).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+Shift+C");
    await expect(sheet(page)).toHaveCount(0);
    await expect(crosshair).toHaveCount(1);
    // View › Measure Layout, as the menu's own item does it.
    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("measure-layout")?.click(),
    );
    await expect(sheet(page)).toHaveCount(1);
    await expect(crosshair).toHaveCount(1);
    await page.keyboard.press(KEY);
    await expect(crosshair).toHaveCount(0);
  });
});

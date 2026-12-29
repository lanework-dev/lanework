// Measure Layout (FE-297): the gaps and paddings of what is under the pointer,
// drawn over the window in dev and the Preview. Its arithmetic is in
// `electron/main/pick/measure.test.ts`.
//
// One case needs the release's renderer (`bun run build`) and the others the
// one with the tool (`node scripts/build.mjs --pick`); each skips on the other.
import { mkdtemp, readdir, readFile, realpath } from "node:fs/promises";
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

/** The page's HTML, but for the marks of links: a site's icon comes late. */
const htmlOf = (page: Page) =>
  page.evaluate(() => {
    const body = document.body.cloneNode(true) as HTMLElement;
    const marks = "[data-slot=tooltip-trigger] :is(svg, img)";
    for (const mark of body.querySelectorAll(marks)) mark.remove();
    return body.innerHTML;
  });

test("a release has no Measure Layout", async () => {
  test.skip(await stamped(), "dist was built with Pick; run bun run build.");
  await inSettings(async (page) => {
    await page.keyboard.press(KEY);
    await page.mouse.move(400, 300);
    await expect(page.locator(".cursor-crosshair")).toHaveCount(0);
  });
  // Nor is its code there, the overview's (FE-307) neither.
  const client = join(process.cwd(), "dist/client");
  for (const file of await readdir(client, { recursive: true })) {
    if (!/\.(js|html)$/.test(file)) continue;
    const code = await readFile(join(client, file), "utf8");
    expect(code, file).not.toMatch(
      /off scale|cursor-crosshair|dataset\.overview/,
    );
  }
});

test("the numbers drawn are those of the rectangles, and Esc leaves the page as it was", async () => {
  test.skip(!(await stamped()), "run node scripts/build.mjs --pick first.");
  await inSettings(async (page, app) => {
    const nav = page.getByRole("link", { name: "Browser", exact: true });
    const before = await htmlOf(page);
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
    expect(await htmlOf(page)).toBe(before);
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

/** The boxes a kind of the overview is drawn as, from its paths. */
const drawn = (page: Page, kind: string, state?: string) =>
  page
    .locator(`[data-overview=${kind}]${state ? `[data-state=${state}]` : ""}`)
    .evaluateAll((paths) =>
      paths.flatMap((path) =>
        [
          ...(path.getAttribute("d") ?? "").matchAll(
            /M([\d.-]+) ([\d.-]+)H([\d.-]+)V([\d.-]+)/g,
          ),
        ].map(([, left, top, right, bottom]) => ({
          left: Number(left),
          top: Number(top),
          right: Number(right),
          bottom: Number(bottom),
        })),
      ),
    );
type Drawn = Awaited<ReturnType<typeof drawn>>;

/** The boxes in `within`, as `x y wxh` from its top left corner. */
const inside = (boxes: Drawn, within: { left: number; top: number }) =>
  boxes
    .filter(
      ({ left, top, right, bottom }) =>
        left >= within.left &&
        right <= within.left + 300 &&
        top >= within.top &&
        bottom <= within.top + 240,
    )
    .map(
      ({ left, top, right, bottom }) =>
        `${left - within.left} ${top - within.top} ${right - left}x${bottom - top}`,
    )
    .sort();

const FIXTURE = { left: 420, top: 220 };

/**
 * A column whose numbers are known: 20 px of padding, a gap of 8, a margin of
 * 12, a wrapper as big as its child, and one thing hidden, one clipped away.
 */
async function addFixture(page: Page): Promise<void> {
  await page.evaluate(({ left, top }) => {
    const add = (parent: Element, id: string, style: string) => {
      const element = document.createElement("div");
      element.id = id;
      element.setAttribute("style", style);
      parent.append(element);
      return element;
    };
    const column = add(
      document.body,
      "fx",
      `position:fixed;left:${left}px;top:${top}px;width:300px;height:240px;box-sizing:border-box;padding:20px;background:rgb(255 255 255);display:flex;flex-direction:column;gap:8px;z-index:40`,
    );
    const block = "flex:none;height:40px;background:rgb(200 200 200);";
    add(add(column, "fx-wrap", "flex:none"), "fx-first", block);
    add(column, "fx-second", `${block}margin-top:12px`);
    add(column, "fx-hidden", `${block}visibility:hidden;position:absolute`);
    const pane = add(column, "fx-pane", `${block}overflow:hidden`);
    const odd = "height:30px;padding-top:5px;box-sizing:border-box";
    const inner = "width:120px;height:21px;background:rgb(120 120 120)";
    add(add(pane, "fx-odd", odd), "fx-inner", inner);
    add(pane, "fx-clipped", `${block}margin-top:20px`);
  }, FIXTURE);
}

test("FE-307: it opens on the spaces of all that is seen, each once", async () => {
  test.skip(!(await stamped()), "run node scripts/build.mjs --pick first.");
  await inSettings(async (page) => {
    await addFixture(page);
    await page.keyboard.press(KEY);
    // No pointer yet, and the whole window is measured.
    await expect(page.locator("[data-measure=pointed]")).toHaveCount(0);
    for (const kind of ["padding", "margin", "gap", "size"])
      await expect(
        page.locator(`[data-overview=${kind}]`).first(),
      ).toBeAttached();
    await expect(panel(page)).toContainText("Padding");
    await expect(panel(page)).toContainText("off scale");

    // The space over the second block is a gap of 8 and a margin of 12.
    expect(inside(await drawn(page, "gap"), FIXTURE)).toEqual([
      "20 120 260x8",
      "20 60 260x8",
    ]);
    expect(inside(await drawn(page, "margin"), FIXTURE)).toEqual([
      "20 68 260x12",
    ]);
    const padding = inside(await drawn(page, "padding"), FIXTURE);
    expect(padding).toContain("0 0 300x20");
    expect(padding).toContain("0 20 20x200");
    expect(padding).toContain("280 20 20x200");
    // Off the scale, and drawn as that.
    expect(inside(await drawn(page, "padding", "odd"), FIXTURE)).toContain(
      "20 128 260x5",
    );
    // The top edges of the outlines: a wrapper and its child have one, and
    // what is hidden or clipped away has none.
    const tops = inside(await drawn(page, "size"), FIXTURE).filter(
      (edge) => edge.endsWith("x1") && !edge.includes(" 239 "),
    );
    expect(tops.filter((edge) => edge === "20 20 260x1")).toHaveLength(1);
    expect(tops).toContain("20 80 260x1");
    expect(tops.some((edge) => / 1[789]\d /.test(edge))).toBe(false);
  });
});

test("FE-307: no number is over another, keys 1 to 4 turn the kinds off, off scale is amber", async () => {
  test.skip(!(await stamped()), "run node scripts/build.mjs --pick first.");
  await inSettings(async (page) => {
    await addFixture(page);
    await page.keyboard.press(KEY);
    const numbers = page.locator("[data-number]");
    await expect.poll(() => numbers.count()).toBeGreaterThan(20);
    const over = await page.evaluate(() => {
      const boxes = [
        ...document.querySelectorAll("[data-number], [data-measure=panel]"),
      ].map((element) => element.getBoundingClientRect());
      return boxes.filter((a, index) =>
        boxes
          .slice(index + 1)
          .some(
            (b) =>
              a.left < b.right &&
              a.right > b.left &&
              a.top < b.bottom &&
              a.bottom > b.top,
          ),
      ).length;
    });
    expect(over).toBe(0);
    // The words fit their chip, whatever the font.
    expect(
      await numbers.evaluateAll(
        (all) =>
          all.filter((each) => each.scrollWidth > each.clientWidth).length,
      ),
    ).toBe(0);

    const odd = page.locator("[data-number][data-odd]");
    await expect(odd.filter({ hasText: /^5$/ })).toHaveCount(1);
    const amber = await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.className = "bg-tone-amber";
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    await expect(odd.first()).toHaveCSS("background-color", amber);

    for (const [index, kind] of [
      "padding",
      "margin",
      "gap",
      "size",
    ].entries()) {
      const all = page.locator(
        `[data-overview=${kind}], [data-number=${kind}]`,
      );
      await expect(all.first()).toBeAttached();
      await page.keyboard.press(String(index + 1));
      await expect(all).toHaveCount(0);
      await expect(page.locator(`[data-kind=${kind}]`)).toHaveCount(0);
      await page.keyboard.press(String(index + 1));
      await expect(all.first()).toBeAttached();
      await expect(page.locator(`[data-kind=${kind}]`)).toHaveCount(1);
    }
  });
});

test("FE-307: pointing dims the overview, and leaving brings it back", async () => {
  test.skip(!(await stamped()), "run node scripts/build.mjs --pick first.");
  await inSettings(async (page) => {
    await addFixture(page);
    await page.keyboard.press(KEY);
    const number = page.locator("[data-number]").first();
    await expect(number).toBeVisible();
    await point(page, page.locator("#fx-second"));
    await expect(page.locator("[data-measure=pointed]")).toHaveCount(1);
    await expect(number).toBeHidden();
    await expect(
      page.locator("[data-overview=padding]").first(),
    ).toBeAttached();
    // Its own margin, which the panel says too.
    await expect(page.locator("[data-measure=margin]")).toHaveAttribute(
      "data-size",
      "12",
    );
    await expect(panel(page)).toContainText("Margin12 0 0 0");
    await sheet(page).dispatchEvent("pointerout", { relatedTarget: null });
    await expect(page.locator("[data-measure=pointed]")).toHaveCount(0);
    await expect(number).toBeVisible();
  });
});

test("FE-307: what is behind a dialog is left out, and a list is over the page", async () => {
  test.skip(!(await stamped()), "run node scripts/build.mjs --pick first.");
  await inSettings(async (page) => {
    await page.getByRole("combobox").first().click();
    const list = page.getByRole("listbox");
    await expect(page.getByRole("option").first()).toBeVisible();
    // It opens with a little motion: measured once it is still.
    await list.evaluate((element) =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter(
            (each) => each.effect?.getComputedTiming().endTime !== Infinity,
          )
          .map((each) => each.finished),
      ).then(() => element.isConnected),
    );
    await page.keyboard.press(KEY);
    const box = await list.boundingBox();
    if (!box) throw new Error("no list");
    // The outlines of the page stop at the list: none goes through it.
    const through = (await drawn(page, "size")).filter(
      ({ left, right, top, bottom }) =>
        left < box.x - 8 &&
        right > box.x + box.width + 8 &&
        top > box.y + 8 &&
        bottom < box.y + box.height - 8,
    );
    expect(through).toEqual([]);
    await expect(page.getByRole("option").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("option").first()).toBeVisible();
    await page.keyboard.press("Escape");

    await page.evaluate(() => {
      const backdrop = document.createElement("div");
      backdrop.setAttribute(
        "style",
        "position:fixed;inset:0;z-index:39;background:rgb(0 0 0 / 0.5)",
      );
      document.body.append(backdrop);
    });
    await addFixture(page);
    await page.keyboard.press(KEY);
    const boxes = [
      ...(await drawn(page, "padding")),
      ...(await drawn(page, "gap")),
      ...(await drawn(page, "size")),
    ];
    expect(boxes.length).toBeGreaterThan(5);
    expect(inside(boxes, FIXTURE)).toHaveLength(boxes.length);
  });
});

test("FE-307: a still page is not read again, a changed one is, and the wheel clears it", async () => {
  test.skip(!(await stamped()), "run node scripts/build.mjs --pick first.");
  await inSettings(async (page) => {
    await addFixture(page);
    await page.keyboard.press(KEY);
    await expect(page.locator("[data-number]").first()).toBeVisible();
    // What only showed under the pointer has faded by then.
    await page.waitForTimeout(1200);
    await page.evaluate(() => {
      const real = window.getComputedStyle;
      const counts = { asked: 0, written: 0 };
      Object.assign(window, { counts });
      window.getComputedStyle = (...args) => {
        counts.asked += 1;
        return real.apply(window, args);
      };
      const layer = document.querySelector("[data-measure=overview]");
      if (layer)
        new MutationObserver((records) => {
          counts.written += records.length;
        }).observe(layer, { childList: true, subtree: true, attributes: true });
    });
    const counts = () =>
      page.evaluate(
        () =>
          (window as unknown as { counts: { asked: number; written: number } })
            .counts,
      );
    await page.waitForTimeout(1500);
    expect(await counts()).toEqual({ asked: 0, written: 0 });

    await page
      .locator("#fx-second")
      .evaluate((element) =>
        element.setAttribute(
          "style",
          "height:40px;margin-top:16px;background:red;flex:none",
        ),
      );
    await expect
      .poll(async () => inside(await drawn(page, "margin"), FIXTURE))
      .toEqual(["20 68 260x16"]);

    const title = page.getByRole("heading", {
      name: "Appearance",
      exact: true,
    });
    await point(page, title);
    await page.mouse.wheel(0, 40);
    const layer = page.locator("[data-measure=overview]");
    await expect(layer).toHaveClass(/\binvisible\b/);
    await expect(layer).not.toHaveClass(/\binvisible\b/);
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

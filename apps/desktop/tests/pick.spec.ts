// Pick (FE-280): an element of the window copied in dev and the Preview, and
// pasted in any build. `dist` is the release's renderer (`bun run build`), so
// the app case proves both: no Pick, and a paste that shows the element.
import { mkdir, mkdtemp, readdir, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";
import { stampJsx } from "../scripts/jsx-source";
import {
  type PickHints,
  parsePickHints,
  pickBlock,
  pickHtml,
  pickLines,
  pickWords,
  readPickHtml,
  splitPicks,
} from "../shared/pick";
import type { Project } from "../shared/projects";
import {
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
  waitForApp,
} from "./auth-fixtures";
import { electron } from "./electron";

const HINTS: PickHints = {
  source: "apps/desktop/src/components/features/shell/app-shell.tsx:42",
  slot: "button",
  label: "Reports",
  classes: "@container size-6 bg-[url(x.png)]",
  route: "/w/alpha/issues",
};

test("the hints survive the clipboard, and only ours are read", () => {
  expect(readPickHtml(`<meta charset='utf-8'>${pickHtml(HINTS)}`)).toEqual(
    HINTS,
  );
  expect(readPickHtml("")).toBeNull();
  expect(readPickHtml('<img src="https://example.com/a.png">')).toBeNull();
  expect(readPickHtml('<pre data-lw-pick="bm90IGpzb24=">x</pre>')).toBeNull();
});

test("hints from outside are capped, one line each, and only the known ones", () => {
  const hints = parsePickHints({
    source: "/etc/passwd:1",
    label: "one\n```\ntwo\u202e",
    text: "z".repeat(5000),
    extra: "no",
    slot: 4,
  });
  expect(Object.keys(hints ?? {})).toEqual(["label", "text"]);
  expect(hints?.label).toBe("one ``` two");
  expect(hints?.text).toHaveLength(200);
  expect(parsePickHints({ source: "../../secret.tsx:1" })).toBeNull();
  expect(parsePickHints(null)).toBeNull();
  // A web page's own source may be of any kind, but never outside its folder.
  expect(parsePickHints({ source: "src/App.vue:12", tag: "div" })).toEqual({
    source: "src/App.vue:12",
    tag: "div",
  });
  for (const source of ["/Users/me/App.vue:1", "../x.vue:1", "https://a.b:1"])
    expect(parsePickHints({ source })).toBeNull();
});

test("a message carries the hints in a fence, with no file mention in them", () => {
  const block = pickBlock(HINTS, "element-1.png");
  expect(block.startsWith("```text\nPicked element, shown in element-1")).toBe(
    true,
  );
  expect(block).toContain("Classes: \\@container");
  expect(block).not.toMatch(/(^|\s)@/);
});

test("FE-288: a sent message gives its picked elements back, whatever is in them", () => {
  const tricky: PickHints = {
    source: "src/buy.tsx:4",
    text: "Page: https://a.test ``` <b>x</b> [a](http://b.test) @/etc/passwd",
    classes: "@container flex @md:p-2",
    page: "http://localhost:5173/",
  };
  const one = pickBlock(tricky, "element-1.png");
  const two = pickBlock({ text: "```" }, null);
  expect(splitPicks(`Fix this\n\n${one}\n\n${two}\n\n@/a/notes.txt`)).toEqual({
    text: "Fix this\n\n@/a/notes.txt",
    picks: [
      { hints: tricky, picture: "element-1.png" },
      { hints: { text: "```" }, picture: null },
    ],
  });
  expect(pickWords(`[element-1.png] Fix this\n\n${one}`)).toBe("Fix this");
  expect(pickWords(one)).toBe("Picked element");
  expect(pickWords("[WIP] fix `x`")).toBe("[WIP] fix `x`");
});

test("FE-288: a card's two lines are its name and where it is", () => {
  expect(pickLines(HINTS)).toEqual({
    name: "Reports",
    where: "app-shell.tsx:42",
  });
  const page = "http://localhost:5173/shop";
  expect(pickLines({ text: "Buy", label: "Offer", page })).toEqual({
    name: "Buy",
    where: "localhost:5173/shop",
  });
  expect(pickLines({ slot: "card", route: "/w/a" }).where).toBe("/w/a");
  expect(pickLines({ classes: "a b" })).toEqual({
    name: "Picked element",
    where: null,
  });
  // The same value is never said twice.
  expect(pickLines({ text: "/w/a", route: "/w/a" }).where).toBeNull();
});

test("FE-288: any other block, and one that only looks like ours, stays", () => {
  const ours = pickBlock(HINTS, "element-1.png");
  const lines = (...body: string[]) => ["```text", ...body, "```"].join("\n");
  for (const text of [
    "```ts\nconst a = 1;\n```",
    lines("Picked element"),
    lines("Picked element", "Text: @not-escaped"),
    lines("Picked element", "Text: two  spaces"),
    lines("Picked element", "Text: a", "and more"),
    lines("Picked element", "Text: a", "Text: b"),
    lines("Picked element", "Text: a", "Slot: b"),
    lines("Picked element", "Colour: red"),
    lines("Picked element", "Source: /etc/passwd:1"),
    lines("Picked element", `Text: ${"x".repeat(300)}`),
    "```text\nPicked element\nText: never closed",
    `\`\`\`\`md\n${ours}\n\`\`\`\``,
    `~~~\n${ours}\n~~~`,
    ours.replace(/^/gm, "> "),
  ])
    expect(splitPicks(text), text).toEqual({ text, picks: [] });
});

test("the stamp goes first, on the elements that reach the DOM", () => {
  const code = [
    'import { Button } from "#/components/ui/button";',
    "export const A = (p) => (",
    "  <Other>",
    "    <Button {...p}><i /></Button>",
    "  </Other>",
    ");",
  ].join("\n");
  const out = stampJsx(code, "src/a.tsx") ?? "";
  expect(out).toContain('<Button data-lw-src="src/a.tsx:4" {...p}>');
  expect(out).toContain('<i data-lw-src="src/a.tsx:4" />');
  expect(out).toContain("<Other>");
  expect(out.split("\n")).toHaveLength(6);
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

/** Whether any file of the built renderer carries the source stamp. */
async function stamped(): Promise<boolean> {
  const client = join(process.cwd(), "dist/client");
  for (const file of await readdir(client, { recursive: true }))
    if (
      /\.(js|html)$/.test(file) &&
      (await readFile(join(client, file), "utf8")).includes("data-lw-src")
    )
      return true;
  return false;
}

test("a release has no Pick, and a picked element pastes as a chip", async () => {
  // `node scripts/build.mjs --pick` makes the other renderer.
  test.skip(await stamped(), "dist was built with Pick; run bun run build.");
  const plane = await startStubPlane({ projects });
  const profile = await realpath(await mkdtemp(join(tmpdir(), "lanew-pick-")));
  const home = join(profile, "home");
  const repo = join(profile, "alpha");
  await mkdir(repo);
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
    env: launchEnv({ profile, home, apiUrl: plane.origin }),
  });
  /** One clipboard entry: a picture, and `html` when there is any. */
  const copy = (html: string | null) =>
    app.evaluate(async ({ BrowserWindow, clipboard, ClipboardItem }, html) => {
      const [window] = BrowserWindow.getAllWindows();
      const image = await window?.webContents.capturePage({
        x: 0,
        y: 0,
        width: 40,
        height: 30,
      });
      const png = new Uint8Array(image?.toPNG() ?? []);
      await clipboard.write([
        new ClipboardItem({
          "image/png": new Blob([png], { type: "image/png" }),
          ...(html ? { "text/html": html } : {}),
        }),
      ]);
    }, html);
  try {
    const page: Page = await app.firstWindow();
    await waitForApp(page);
    await page.goto("app://lanework/w/alpha/agents/chat/new");
    const composer = page.getByRole("textbox", { name: /^Message / });
    await composer.click();

    await page.keyboard.press("ControlOrMeta+Shift+C");
    await expect(page.locator(".cursor-crosshair")).toHaveCount(0);

    const picked = page.getByRole("group", { name: "Picked element" });
    await copy(null);
    await page.keyboard.press("ControlOrMeta+V");
    await expect(
      page.getByRole("button", { name: "Preview image.png" }),
    ).toBeVisible();
    await expect(picked).toHaveCount(0);

    await copy(pickHtml(HINTS));
    await page.keyboard.press("ControlOrMeta+V");
    // Two lines: its name and where it is. The rest is in the list.
    await expect(picked).toContainText("Reports");
    await expect(picked).toContainText("app-shell.tsx:42");
    await expect(picked).not.toContainText("@container");
    await expect(picked.locator("img")).toHaveCount(1);
    const card = picked.getByRole("button", { name: /app-shell\.tsx:42/ });
    await card.click();
    const list = page.getByRole("dialog", { name: "Picked element" });
    await expect(list).toContainText("@container");
    await list.getByRole("button", { name: "Remove classes" }).click();
    await expect(list).not.toContainText("@container");
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(card).toBeFocused();
    // The corner's × takes all of it: picture, hints and the chip in the text.
    await expect(composer).toContainText("element-");
    await picked.hover();
    await picked.getByRole("button", { name: "Remove picked element" }).click();
    await expect(picked).toHaveCount(0);
    await expect(composer).not.toContainText("element-");
    await expect(
      page.getByRole("button", { name: "Preview image.png" }),
    ).toBeVisible();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

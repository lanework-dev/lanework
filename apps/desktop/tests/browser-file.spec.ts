// A project's .html file as a page of the Browser tab (FE-290), in the app: how
// it opens, what it shows, what its scripts and a web page cannot reach. The
// rules alone are in `electron/main/browser/page-files.test.ts`.
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";
import {
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
  waitForApp,
} from "./auth-fixtures";
import { electron } from "./electron";

test.skip(process.platform === "win32", "It links files as POSIX does.");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const report = (heading: string) =>
  `<!doctype html><title>Report</title><h1>${heading}</h1><img id="p" src="p.png">
   <script src="own.js"></script><a id="two" href="sub/two.html">two</a>
   <div style="height:4000px"></div>`;

interface At {
  application: ElectronApplication;
  page: Page;
  repo: string;
}

async function withPage(run: (at: At) => Promise<void>): Promise<void> {
  const profile = await realpath(
    await mkdtemp(join(tmpdir(), "lanework-page-")),
  );
  const home = join(profile, "home");
  const repo = join(profile, "repo");
  await mkdir(join(repo, "docs", "sub"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  await writeFile(join(profile, "secret.js"), "window.out = 1");
  for (const [name, text] of Object.entries({
    "index.html": report("One"),
    "p.png": PNG,
    "own.js": "window.own = 1",
    "data.json": '{"secret":1}',
    ".env.js": "window.env = 1",
    "sub/two.html": "<!doctype html><title>Two</title>two",
  }))
    await writeFile(join(repo, "docs", name), text);
  await symlink(join(profile, "secret.js"), join(repo, "docs", "out.js"));
  const plane = await startStubPlane({
    projects: [
      {
        id: "019f0000-0000-7000-8000-00000000000a",
        slug: "alpha",
        name: "Alpha",
        path: null,
        baseBranch: null,
      },
    ],
  });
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
  const application = await electron.launch({
    args: [resolve(".")],
    env: launchEnv({ profile, home, apiUrl: plane.origin }),
  });
  try {
    const page = await application.firstWindow();
    await waitForApp(page);
    await page.goto("app://lanework/w/alpha/files");
    await page.getByRole("treeitem", { name: "docs" }).click();
    await page
      .getByRole("treeitem", { name: "index.html" })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open in Browser" }).click();
    await expect(tab(page, "Report")).toBeVisible();
    await run({ application, page, repo });
  } finally {
    await application.close();
    await plane.close();
    await removeProfile(profile);
  }
}

const tab = (page: Page, name: string) =>
  page.getByTestId("side-pane-tabs").getByRole("tab", { name });
const bar = (page: Page) => page.getByTestId("browser-address");

/** Run `code`, the body of an async function, in the first tab's page. */
const inPage = (
  application: ElectronApplication,
  code: string,
  pressed = false,
) =>
  application.evaluate(
    ({ webContents }, [body, gesture]) =>
      webContents
        .getAllWebContents()
        .find((contents) => contents.getType() === "webview")
        ?.executeJavaScript(
          `(async () => { try { ${body} } catch { return "refused" } })()`,
          gesture,
        ),
    [code, pressed] as const,
  );
const loads = (tag: string, attribute: string, value: string) =>
  `return await new Promise((done) => {
     const element = document.createElement("${tag}");
     element.onload = () => done("loaded");
     element.onerror = () => done("refused");
     element.${attribute} = ${JSON.stringify(value)};
     document.body.append(element);
   })`;

test("a page shows its own files, by its path in the project", async () => {
  await withPage(async ({ application, page }) => {
    await expect(bar(page)).toHaveValue("docs/index.html");
    expect(
      await inPage(
        application,
        "return [document.images[0].naturalWidth, window.own].join()",
      ),
    ).toBe("1,1");
    // As the user's own press: Back skips a page nobody touched.
    await inPage(application, "document.getElementById('two').click()", true);
    await expect(bar(page)).toHaveValue("docs/sub/two.html");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(bar(page)).toHaveValue("docs/index.html");

    // The code stays one press away, and leads back to the same tab.
    await page
      .getByRole("toolbar", { name: "Page" })
      .getByRole("button", { name: "More" })
      .click();
    await expect(page.getByRole("menuitem", { name: /^Open in/ })).toHaveCount(
      0,
    );
    await page.getByRole("menuitem", { name: "View code" }).click();
    await page.getByRole("button", { name: "Open in Browser" }).click();
    await expect(page.locator("webview")).toHaveCount(1);
  });
});

test("its scripts read no other file, and get none that is hidden or outside", async () => {
  await withPage(async ({ application }) => {
    for (const code of [
      "return await (await fetch('data.json')).text()",
      "const x = new XMLHttpRequest(); x.open('GET', 'data.json', false); x.send(); return x.responseText",
      "return Object.keys(await import('./own.js')).length",
      "const c = document.createElement('canvas').getContext('2d'); c.drawImage(document.images[0], 0, 0); return c.getImageData(0, 0, 1, 1).data.length",
      "return localStorage.length",
      "return document.cookie",
      loads("script", "src", ".env.js"),
      loads("script", "src", "out.js"),
      loads("script", "src", "data.json"),
      loads("script", "src", "..%2fdocs%2fown.js"),
    ])
      expect(await inPage(application, code), code).toBe("refused");
  });
});

test("it follows the file, keeps its place, and says when it is gone", async () => {
  await withPage(async ({ application, page, repo }) => {
    const heading = "return document.querySelector('h1')?.innerText";
    await inPage(application, "scrollTo(0, 1200)");
    for (const text of ["Two", "Three"])
      await writeFile(join(repo, "docs", "index.html"), report(text));
    await expect.poll(() => inPage(application, heading)).toBe("Three");
    await expect
      .poll(() => inPage(application, "return Math.round(scrollY)"))
      .toBe(1200);
    await rm(join(repo, "docs", "index.html"));
    await expect(page.getByText("The file is gone")).toBeVisible();
    await writeFile(join(repo, "docs", "index.html"), report("Four"));
    await expect.poll(() => inPage(application, heading)).toBe("Four");
  });
});

test("a web page that has the address can neither load nor open it", async () => {
  const site = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>Web</title>web");
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const web = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  try {
    await withPage(async ({ application, page }) => {
      const address = String(await inPage(application, "return location.href"));
      expect(address).toMatch(/^lanework-page:/);
      await bar(page).fill(web);
      await bar(page).evaluate((field: HTMLInputElement) =>
        field.form?.requestSubmit(),
      );
      await expect(tab(page, "Web")).toBeVisible();
      const picture = address.replace("index.html", "p.png");
      expect(await inPage(application, loads("img", "src", picture))).toBe(
        "refused",
      );
      await inPage(application, `location = ${JSON.stringify(address)}`);
      await page.waitForTimeout(500);
      await expect(bar(page)).toHaveValue(web);
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(bar(page)).toHaveValue("docs/index.html");
    });
  } finally {
    site.closeAllConnections();
    site.close();
  }
});

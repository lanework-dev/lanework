// The side panel's Browser tab (FE-286): what a page may never do, what the
// tab does with one, and Pick. Every page is a small local server's.
import { mkdtemp } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type { DesktopApi } from "../shared/desktop";
import type { Project } from "../shared/projects";
import {
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
  waitForApp,
} from "./auth-fixtures";
import { electron } from "./electron";

const projects: Project[] = [
  {
    id: "019f0000-0000-7000-8000-00000000000a",
    slug: "alpha",
    name: "Alpha",
    path: null,
    baseBranch: null,
  },
];

const PARTITION = "persist:lanework-browser";

let site: Server;
let base: string;

test.beforeAll(async () => {
  site = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://x");
    const page = (body: string, headers = {}, status = 200) => {
      response.writeHead(status, { "content-type": "text/html", ...headers });
      response.end(`<!doctype html><title>Local page</title>${body}`);
    };
    const signedIn = request.headers.cookie?.includes("sid=1");
    if (pathname === "/login")
      return page("in", { "set-cookie": "sid=1; Max-Age=9999; Path=/" });
    if (pathname === "/me") return page(signedIn ? "signed in" : "signed out");
    if (pathname === "/to-file")
      return page("", { location: "file:///etc/passwd" }, 302);
    page(
      `<div id="card" aria-label="Offer" data-tsd-source="/src/card.tsx:12:3" style="width:200px;height:80px;background:gold">Card</div>
       <input id="secret" type="password" value="hunter2">
       <a id="pop" target="_blank" href="/two">pop-up</a>`,
    );
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  base = `http://localhost:${(site.address() as AddressInfo).port}`;
});

test.afterAll(() => {
  site.closeAllConnections();
  site.close();
});

/** Run `code` in the page on screen. */
async function inPage<T>(
  application: ElectronApplication,
  page: Page,
  code: string,
): Promise<T> {
  const id = await page.evaluate(() => {
    const shown = [...document.querySelectorAll("webview")].find((element) =>
      element.checkVisibility(),
    );
    return (
      shown as unknown as { getWebContentsId(): number }
    ).getWebContentsId();
  });
  return application.evaluate(
    ({ webContents }, [at, script]) =>
      webContents.fromId(at as number)?.executeJavaScript(script as string),
    [id, code],
  );
}

const pages = (application: ElectronApplication) =>
  application.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .filter((contents) => contents.getType() === "webview")
      .map((contents) => contents.getURL()),
  );

/**
 * NOTE: ⌘T only while no page has the keys: Playwright sends a key straight
 * to the page, past the `before-input-event` where main takes the app's own.
 */
async function newTab(page: Page): Promise<void> {
  const button = page.getByTestId("side-pane-new-tab");
  if (await button.isVisible()) await button.click();
  else await page.locator("body").press("ControlOrMeta+t");
}

/** A key as the keyboard gives it to the page: main sees it first. */
const pressInPage = (application: ElectronApplication, keyCode: string) =>
  application.evaluate(({ webContents }, key) => {
    const command = process.platform === "darwin" ? "meta" : "control";
    webContents
      .getAllWebContents()
      .find((contents) => contents.getType() === "webview")
      ?.sendInputEvent({
        type: "keyDown",
        keyCode: key,
        modifiers: key === "Escape" ? [] : [command],
      });
  }, keyCode);

async function clearData(page: Page): Promise<void> {
  await page
    .getByRole("toolbar", { name: "Page" })
    .getByRole("button", { name: "More" })
    .click();
  await page.getByRole("menuitem", { name: "Clear browsing data" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Clear" })
    .click();
}

async function openTab(page: Page, address: string): Promise<void> {
  await newTab(page);
  await page.getByTestId("side-pane-tile-browser").click();
  await go(page, address);
}

async function go(page: Page, address: string): Promise<void> {
  const bar = page.getByTestId("browser-address");
  await bar.fill(address);
  // NOTE: Not a pressed Enter: the page takes the focus in the middle of it,
  // and Playwright then waits for the key's end for ever.
  await bar.evaluate((field: HTMLInputElement) => field.form?.requestSubmit());
}

async function withApp(
  run: (at: {
    application: ElectronApplication;
    page: Page;
    relaunch: () => Promise<{ application: ElectronApplication; page: Page }>;
  }) => Promise<void>,
): Promise<void> {
  const profile = await mkdtemp(join(tmpdir(), "lanework-browser-"));
  const home = join(profile, "home");
  const plane = await startStubPlane({ projects });
  await seedCredential(home, plane.origin);
  const start = async () => {
    const application = await electron.launch({
      args: [resolve(".")],
      env: launchEnv({ profile, home, apiUrl: plane.origin }),
    });
    const page = await application.firstWindow();
    await waitForApp(page);
    await page.goto("app://lanework/w/alpha/issues");
    await expect(
      page.getByRole("button", { name: /^Switch project/ }),
    ).toBeVisible();
    return { application, page };
  };
  let live = await start();
  try {
    await run({
      ...live,
      relaunch: async () => {
        await live.application.close();
        live = await start();
        return live;
      },
    });
  } finally {
    await live.application.close();
    await plane.close();
    await removeProfile(profile);
  }
}

test("main refuses a webview of any other profile, scheme or preload", async () => {
  await withApp(async ({ application, page }) => {
    const attach = (attributes: Record<string, string>) =>
      page.evaluate(async (wanted) => {
        const view = document.createElement("webview");
        for (const [name, value] of Object.entries(wanted))
          view.setAttribute(name, value);
        const attached = new Promise<boolean>((done) => {
          view.addEventListener("did-attach", () => done(true));
          setTimeout(() => done(false), 1000);
        });
        document.body.append(view);
        return attached;
      }, attributes);

    expect(await attach({ src: base })).toBe(false);
    expect(await attach({ src: base, partition: "persist:other" })).toBe(false);
    for (const src of [
      "file:///etc/passwd",
      "app://lanework/",
      "lanework-page://p0/index.html",
      "data:text/html,x",
      "https://user:pass@example.com/",
    ])
      expect(await attach({ src, partition: PARTITION }), src).toBe(false);

    expect(
      await attach({
        src: base,
        partition: PARTITION,
        preload: "file:///tmp/x.js",
        nodeintegration: "",
        nodeintegrationinsubframes: "",
        disablewebsecurity: "",
        webpreferences: "sandbox=no,contextIsolation=no,webviewTag=yes",
      }),
    ).toBe(true);
    const made = await application.evaluate(async ({ webContents }) => {
      const guest = webContents
        .getAllWebContents()
        .find((contents) => contents.getType() === "webview");
      const preferences = (
        guest as unknown as {
          getLastWebPreferences(): Record<string, unknown>;
        }
      ).getLastWebPreferences();
      return {
        sandbox: preferences.sandbox,
        contextIsolation: preferences.contextIsolation,
        nodeIntegration: preferences.nodeIntegration,
        nodeIntegrationInSubFrames: preferences.nodeIntegrationInSubFrames,
        webSecurity: preferences.webSecurity,
        webviewTag: preferences.webviewTag,
        preload: preferences.preload,
        reach: await guest?.executeJavaScript(
          "[typeof require, typeof process, typeof desktop].join()",
        ),
      };
    });
    expect(made).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      webviewTag: false,
      preload: undefined,
      reach: "undefined,undefined,undefined",
    });
  });
});

test("a page reaches no Lanework channel, file, app page or device", async () => {
  await withApp(async ({ application, page }) => {
    await openTab(page, base);
    await expect.poll(() => pages(application)).toEqual([`${base}/`]);

    // As if a page had found a way to send: the sender check still stands.
    const answered = await application.evaluate(
      async ({ ipcMain, webContents }) => {
        const guest = webContents
          .getAllWebContents()
          .find((contents) => contents.getType() === "webview");
        const handlers = (
          ipcMain as unknown as {
            _invokeHandlers: Map<string, (event: unknown) => unknown>;
          }
        )._invokeHandlers;
        const open: string[] = [];
        for (const [channel, handler] of handlers) {
          // Electron's own, which takes only a texture's id.
          if (channel.startsWith("IMPORT_SHARED_TEXTURE")) continue;
          try {
            await handler({ sender: guest, senderFrame: guest?.mainFrame });
            open.push(channel);
          } catch (error) {
            if (!/Untrusted IPC sender/.test(String(error))) open.push(channel);
          }
        }
        return { count: handlers.size, open };
      },
    );
    expect(answered.count).toBeGreaterThan(100);
    expect(answered.open).toEqual([]);

    for (const to of [
      "file:///etc/passwd",
      "app://lanework/",
      "lanework-page://p0/index.html",
      "data:text/html,x",
      "mailto:a@example.com",
    ]) {
      await inPage(application, page, `location.href=${JSON.stringify(to)};0`);
      await page.waitForTimeout(200);
      expect(await pages(application), to).toEqual([`${base}/`]);
    }
    expect(
      await inPage(
        application,
        page,
        `(async () => {
          const no = async (ask) => { try { await ask(); return "allowed"; } catch { return "refused"; } };
          return {
            camera: await no(() => navigator.mediaDevices.getUserMedia({ video: true })),
            microphone: await no(() => navigator.mediaDevices.getUserMedia({ audio: true })),
            location: await no(() => new Promise((ok, fail) => navigator.geolocation.getCurrentPosition(ok, fail))),
            notifications: await Notification.requestPermission(),
            clipboard: await no(() => navigator.clipboard.readText()),
            popup: String(open("/two")),
          };
        })()`,
      ),
    ).toEqual({
      camera: "refused",
      microphone: "refused",
      location: "refused",
      notifications: "denied",
      clipboard: "refused",
      popup: "null",
    });

    await go(page, `${base}/to-file`);
    await expect(page.getByText(/^Cannot open localhost/)).toBeVisible();
  });
});

test("the address bar takes addresses only, and shows the real host", async () => {
  await withApp(async ({ application, page }) => {
    await openTab(page, "two words");
    await expect(page.getByText(/^Not an address/)).toBeVisible();
    expect(await pages(application)).toEqual([]);

    // What was typed is gone the moment the address at rest is drawn over it.
    const bar = page.getByTestId("browser-address");
    await bar.fill(base.replace("http://", ""));
    const typed = await bar.evaluate(
      (field: HTMLInputElement) =>
        new Promise<string>((done) => {
          const look = () =>
            field.nextElementSibling
              ? done(getComputedStyle(field).color)
              : requestAnimationFrame(look);
          field.form?.requestSubmit();
          look();
        }),
    );
    expect(typed).toBe("rgba(0, 0, 0, 0)");
    await expect(page.getByTestId("browser-address-resting")).toHaveText(
      base.replace("http://", ""),
    );
    await expect(
      page.getByTestId("side-pane-tabs").getByRole("tab"),
    ).toHaveText("Local page");
  });
});

test("a page lives on through another tab, an expanded panel and Settings, and ends with its tab", async () => {
  await withApp(async ({ application, page }) => {
    await openTab(page, base);
    await expect.poll(() => pages(application)).toHaveLength(1);
    await inPage(application, page, "window.mark = 7");
    // FE-302: it fills the wider panel, at once and without a new load.
    const width = () => inPage<number>(application, page, "innerWidth");
    const narrow = await width();
    await page.getByRole("button", { name: "Expand panel" }).click();
    await expect.poll(width).toBeGreaterThan(narrow + 200);
    await page.getByRole("button", { name: "Shrink panel" }).click();
    await expect.poll(width).toBe(narrow);
    expect(await inPage(application, page, "window.mark")).toBe(7);
    await newTab(page);
    await expect(page.locator("webview")).toBeHidden();
    await page.getByRole("link", { name: "Settings" }).first().click();
    await page.getByRole("link", { name: "Back to app" }).click();
    const tabs = page.getByTestId("side-pane-tabs").getByRole("tab");
    await tabs.first().click();
    expect(await inPage(application, page, "window.mark")).toBe(7);

    await page.getByRole("button", { name: "Close Local page" }).click();
    await expect.poll(() => pages(application)).toEqual([]);
  });
});

test("the app's keys work in a page: reload it, its address, close it", async () => {
  await withApp(async ({ application, page }) => {
    await page.goto("app://lanework/w/alpha/agents/chat/new");
    const composer = page.getByRole("textbox", { name: /^Message/ });
    await expect(composer).toBeVisible();
    await page.evaluate(() => Object.assign(globalThis, { mark: 1 }));
    await openTab(page, base);
    await expect.poll(() => pages(application)).toEqual([`${base}/`]);
    await inPage(application, page, "window.mark = 7");

    await pressInPage(application, "R");
    await expect
      .poll(() => inPage(application, page, "String(window.mark)"))
      .toBe("undefined");
    expect(
      await page.evaluate(() => (globalThis as { mark?: number }).mark),
    ).toBe(1);

    await pressInPage(application, "L");
    await expect(page.getByTestId("browser-address")).toBeFocused();
    await page.keyboard.press("Escape");
    await pressInPage(application, "W");
    await expect.poll(() => pages(application)).toEqual([]);
    await expect(composer).toBeFocused();
  });
});

test("a crashed page says so, and Reload brings it back", async () => {
  await withApp(async ({ application, page }) => {
    await openTab(page, base);
    await expect.poll(() => pages(application)).toHaveLength(1);
    await application.evaluate(({ webContents }) => {
      webContents
        .getAllWebContents()
        .find((contents) => contents.getType() === "webview")
        ?.forcefullyCrashRenderer();
    });
    await expect(page.getByText("This page crashed")).toBeVisible();
    await page.getByRole("button", { name: "Reload" }).last().click();
    await expect(page.locator("webview")).toBeVisible();
    expect(await inPage(application, page, "document.title")).toBe(
      "Local page",
    );
  });
});

test("a sign-in outlives a restart, until the browsing data is cleared", async () => {
  // Only against a hang: on a busy Mac the clearing alone takes over 20 s.
  test.setTimeout(180_000);
  await withApp(async ({ application, page, relaunch }) => {
    await openTab(page, `${base}/login`);
    await expect.poll(() => pages(application)).toEqual([`${base}/login`]);
    const next = await relaunch();
    await openTab(next.page, `${base}/me`);
    await expect.poll(() => pages(next.application)).toEqual([`${base}/me`]);
    const says = () =>
      inPage<string>(next.application, next.page, "document.body.innerText");
    await expect.poll(says).toBe("signed in");

    await clearData(next.page);
    // Chromium takes its time to clear on a busy Mac, so not a time of our
    // own: the tab says when it is over. It has said so once the press is.
    await next.page
      .getByText("Clearing browsing data")
      .waitFor({ state: "detached", timeout: 0 });
    await expect.poll(says).toBe("signed out");
  });
});

test("FE-306: while the browsing data is cleared its tab says so, and its pages come back, also from a failure", async () => {
  await withApp(async ({ application, page }) => {
    await openTab(page, `${base}/me`);
    await expect.poll(() => pages(application)).toEqual([`${base}/me`]);
    // Elsewhere since it was opened: where it is now comes back.
    await go(page, `${base}/two`);
    await expect.poll(() => pages(application)).toEqual([`${base}/two`]);

    // Held until the test says how it ends, as on a busy Mac.
    await application.evaluate(({ session }, partition) => {
      const held = globalThis as unknown as { end?: (error?: string) => void };
      session.fromPartition(partition).clearStorageData = () =>
        new Promise((done, fail) => {
          held.end = (error) => (error ? fail(new Error(error)) : done());
        });
    }, PARTITION);
    const end = (error?: string) =>
      application.evaluate((_electron, said) => {
        (globalThis as unknown as { end: (error?: string) => void }).end(said);
      }, error);
    const pane = page.getByRole("complementary", { name: /^Side panel/ });
    const clearing = pane.getByText("Clearing browsing data");

    for (const error of [undefined, "disk is full"]) {
      await clearData(page);
      await expect(clearing).toBeVisible();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(page.locator("webview")).toHaveCount(0);
      expect(await pages(application)).toEqual([]);
      // So does a tab opened meanwhile; its page waits too.
      if (!error) {
        await openTab(page, base);
        await expect(clearing).toBeVisible();
        expect(await pages(application)).toEqual([]);
      }
      await end(error);
      await expect(clearing).toHaveCount(0);
      await expect
        .poll(async () => (await pages(application)).sort())
        .toEqual([`${base}/`, `${base}/two`]);
      await expect(
        error
          ? page
              .getByRole("alert")
              .filter({ hasText: "Could not clear the browsing data" })
          : page
              .getByRole("status")
              .filter({ hasText: "Browsing data cleared" }),
      ).toHaveCount(1);
    }
  });
});

test("Pick puts one element in the chat beside the page, and Esc cancels", async () => {
  await withApp(async ({ application, page }) => {
    await page.goto("app://lanework/w/alpha/agents/chat/new");
    await expect(page.getByRole("textbox", { name: /^Message/ })).toBeVisible();
    await openTab(page, `${base}/?token=secret`);
    await expect.poll(() => pages(application)).toHaveLength(1);

    const arm = page.getByRole("button", {
      name: "Pick an element for the chat",
    });
    const armed = page.getByRole("button", { name: "Stop picking" });
    await arm.click();
    await expect(armed).toBeVisible();
    await pressInPage(application, "Escape");
    await expect(armed).toBeHidden();
    const picked = page.getByRole("group", { name: "Picked element" });
    await expect(picked).toHaveCount(0);

    const press = async (selector: string) => {
      const frame = await page.locator("webview").boundingBox();
      const [x, y] = await inPage<[number, number]>(
        application,
        page,
        `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + 5, r.y + 5]; })()`,
      );
      await arm.click();
      await expect(armed).toBeVisible();
      await page.waitForTimeout(300);
      await page.mouse.click((frame?.x ?? 0) + x, (frame?.y ?? 0) + y);
      await expect(armed).toBeHidden();
    };
    await press("#card");
    await expect(picked).toHaveCount(1);
    await expect(picked).toContainText("card.tsx:12");
    await picked.getByRole("button", { name: /card\.tsx:12/ }).click();
    const list = page.getByRole("dialog", { name: "Picked element" });
    await expect(list).toContainText("#card");
    await expect(list).not.toContainText("token");
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);

    await press("#secret");
    await expect(picked).toHaveCount(2);
    await expect(picked.last()).toContainText("input");
    await expect(picked.last()).not.toContainText("hunter2");
  });
});

test("a link opens in the project's Browser tab when that is the choice", async () => {
  await withApp(async ({ application, page }) => {
    await application.evaluate(({ shell }) => {
      const opened: string[] = [];
      Object.assign(globalThis, { opened });
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    await page.evaluate(async (url) => {
      const { desktop } = globalThis as unknown as { desktop: DesktopApi };
      await desktop.links.set("lanework");
      await desktop.conversation.openLink(url);
      await desktop.conversation.openLink("https://github.com/login/device");
    }, `${base}/two`);
    await expect.poll(() => pages(application)).toEqual([`${base}/two`]);
    expect(
      await application.evaluate(
        () => (globalThis as unknown as { opened: string[] }).opened,
      ),
    ).toEqual(["https://github.com/login/device"]);
  });
});

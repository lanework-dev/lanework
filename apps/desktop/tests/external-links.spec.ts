import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { DesktopApi } from "../shared/desktop";
import {
  launchEnv,
  removeProfile,
  seedCredential,
  waitForApp,
} from "./auth-fixtures";
import { electron } from "./electron";

test("GitHub device login opens in the browser while other popups stay blocked", async () => {
  const profile = await mkdtemp(join(tmpdir(), "lanework-external-"));
  const home = join(profile, "home");
  await seedCredential(home);
  const application = await electron.launch({
    args: [resolve(".")],
    env: launchEnv({ profile, home }),
  });
  try {
    const page = await application.firstWindow();
    await waitForApp(page);
    await application.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as typeof globalThis & { opened: string[] }).opened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    for (const url of [
      "https://github.com/login/device",
      "https://github.com/acme/widgets/pull/7",
      "https://github.com/acme/widgets/pull/7/files",
      "https://cli.github.com",
      "https://cli.github.com.evil.example",
      "https://github.com.evil.example/acme/widgets/pull/7",
      "https://user:password@github.com/acme/widgets/pull/7",
      "https://github.com/login/device/other",
      "https://github.com.evil.example/login/device",
      "https://example.com/",
      "file:///tmp/example",
    ]) {
      await page.evaluate((href) => {
        const link = document.createElement("a");
        link.href = href;
        link.target = "_blank";
        link.rel = "noreferrer";
        link.textContent = "Open GitHub test";
        document.body.append(link);
      }, url);
      await page
        .getByRole("link", { name: "Open GitHub test", exact: true })
        .click();
      await page
        .getByRole("link", { name: "Open GitHub test", exact: true })
        .evaluate((link) => link.remove());
    }
    await expect
      .poll(() =>
        application.evaluate(
          () => (globalThis as typeof globalThis & { opened: string[] }).opened,
        ),
      )
      .toEqual([
        "https://github.com/login/device",
        "https://github.com/acme/widgets/pull/7",
        "https://github.com/acme/widgets/pull/7/files",
        "https://cli.github.com/",
        "https://github.com/login/device/other",
      ]);
    expect(application.windows()).toHaveLength(1);
    expect(page.url()).toMatch(/^app:\/\/lanework\//);
  } finally {
    await application.close();
    await removeProfile(profile);
  }
});

test("links follow the chosen browser, and its removal is said once", async () => {
  test.skip(process.platform !== "darwin", "A browser is chosen on a Mac only");
  const profile = await mkdtemp(join(tmpdir(), "lanework-links-"));
  const home = join(profile, "home");
  await seedCredential(home);
  const application = await electron.launch({
    args: [resolve(".")],
    env: launchEnv({ profile, home }),
  });
  try {
    const page = await application.firstWindow();
    await waitForApp(page);
    // NOTE: `open` is answered here, so no browser starts on the machine that
    // runs this. `osascript` answers with Safari alone, or nothing at all.
    // Its path is no real app's, so every link asks again.
    await application.evaluate(({ shell }) => {
      const seen = { launched: [] as string[][], byDefault: [] as string[] };
      const state = Object.assign(globalThis, { seen, gone: false });
      shell.openExternal = async (url: string) => {
        seen.byDefault.push(url);
      };
      const child = process.mainModule?.require("node:child_process");
      const real = child.execFile;
      child.execFile = (
        file: string,
        args: string[],
        options: unknown,
        done: (error: Error | null, stdout: string) => void,
      ) => {
        if (file === "/usr/bin/open") {
          seen.launched.push(args);
          return done(null, "");
        }
        if (file !== "/usr/bin/osascript")
          return real(file, args, options, done);
        const ids = args.filter((arg) => /^[\w-]+(\.[\w-]+)+$/.test(arg));
        done(
          null,
          JSON.stringify(
            ids.map((id) =>
              id === "com.apple.Safari" && !state.gone
                ? { path: "/Applications/No Such Safari.app", icon: null }
                : null,
            ),
          ),
        );
      };
    });
    const seen = () =>
      application.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              seen: { launched: string[][]; byDefault: string[] };
            }
          ).seen,
      );
    const openLink = (url: string) =>
      page.evaluate(
        (href) =>
          (
            globalThis as unknown as { desktop: DesktopApi }
          ).desktop.conversation.openLink(href),
        url,
      );

    await page.goto("app://lanework/settings/browser");
    const choice = page.getByRole("combobox", { name: "Open links with" });
    await expect(choice).toHaveText("System default");
    await openLink("https://example.com/first");
    // In Lanework, but Settings has no project on screen to open it in.
    await choice.click();
    await page.getByRole("option", { name: "In Lanework" }).click();
    await expect(choice).toHaveText("In Lanework");
    await openLink("https://example.com/no-project");
    await choice.click();
    await expect(page.getByRole("option")).toHaveText([
      "System default",
      "In Lanework",
      "Safari",
    ]);
    await page.getByRole("option", { name: "Safari" }).click();
    await expect(choice).toHaveText("Safari");

    for (const refused of ["arc", "com.apple.Safari", "/Applications/X.app"])
      await expect(
        page.evaluate(
          (id) =>
            (
              globalThis as unknown as { desktop: DesktopApi }
            ).desktop.links.set(id),
          refused,
        ),
      ).rejects.toThrow(/not on this Mac/);
    await expect(openLink("file:///etc/passwd")).rejects.toThrow(/http\(s\)/);

    await openLink("https://example.com/chat");
    await page.evaluate(() => {
      window.open("https://github.com/acme/widgets/pull/7", "_blank");
      window.open("http://localhost:3000", "_blank");
      window.open("https://github.com/login/device", "_blank");
    });
    await expect.poll(seen).toEqual({
      launched: [
        ["-b", "com.apple.Safari", "https://example.com/chat"],
        ["-b", "com.apple.Safari", "https://github.com/acme/widgets/pull/7"],
        ["-b", "com.apple.Safari", "http://localhost:3000/"],
      ],
      byDefault: [
        "https://example.com/first",
        "https://example.com/no-project",
        "https://github.com/login/device",
      ],
    });

    // Gone: the look is answered with nothing.
    await application.evaluate(() => {
      (globalThis as typeof globalThis & { gone: boolean }).gone = true;
    });
    await openLink("https://example.com/gone");
    await openLink("https://example.com/after");
    await expect
      .poll(async () => (await seen()).byDefault.slice(3))
      .toEqual(["https://example.com/gone", "https://example.com/after"]);
    expect((await seen()).launched).toHaveLength(3);
    await page.getByRole("link", { name: "Back to app" }).click();
    await expect(
      page.getByText("Safari is no longer on this Mac").first(),
    ).toBeVisible();
    await expect(page.getByText("×2")).toBeHidden();
  } finally {
    await application.close();
    await removeProfile(profile);
  }
});

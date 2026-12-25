// FE-281: a prompt from a paired phone asks on the island. The list is fed in
// from main, in place of a phone and the gateway; how a prompt is held and
// answered is `electron/main/mobile/rpc.test.ts`, its macOS notification
// `held-banners.test.ts`.
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import type { MobileHeldSend } from "../shared/mobile-settings";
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
    id: "ws-alpha",
    slug: "alpha",
    name: "Alpha",
    path: null,
    baseBranch: null,
  },
];

const send = (id: string, preview: string): MobileHeldSend => ({
  id,
  deviceId: "device-1",
  deviceName: "Test iPhone",
  project: "ws-alpha",
  projectName: "Alpha",
  conversation: "conversation-1",
  preview,
  expiresAt: Date.now() + 110_000,
});

/** Stand in for main's held prompts: answers take one off and are kept. */
async function standIn(app: ElectronApplication) {
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    const state = globalThis as unknown as {
      heldList: { id: string }[];
      heldAnswers: string[];
      heldPush: (list: { id: string }[]) => void;
    };
    state.heldList = [];
    state.heldAnswers = [];
    state.heldPush = (list) => {
      state.heldList = list;
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send("mobile:held-sends", list);
    };
    ipcMain.removeHandler("mobile:held-sends");
    ipcMain.handle("mobile:held-sends", () => state.heldList);
    ipcMain.removeHandler("mobile:held-send-answer");
    ipcMain.handle("mobile:held-send-answer", (_event, id, decision) => {
      state.heldAnswers.push(`${id}:${decision}`);
      state.heldPush(state.heldList.filter((entry) => entry.id !== id));
      return state.heldList;
    });
  });
  return {
    push: (list: MobileHeldSend[]) =>
      app.evaluate((_electron, next) => {
        (
          globalThis as unknown as { heldPush: (list: unknown[]) => void }
        ).heldPush(next);
      }, list),
    answers: () =>
      app.evaluate(
        () => (globalThis as unknown as { heldAnswers: string[] }).heldAnswers,
      ),
  };
}

test("a phone's prompt opens the island on any page and stays until it is answered", async () => {
  const plane = await startStubPlane({ projects });
  const profile = await realpath(await mkdtemp(join(tmpdir(), "lanew-held-")));
  const home = join(profile, "home");
  await mkdir(home, { recursive: true });
  await seedCredential(home, plane.origin);
  const app = await electron.launch({
    args: [process.cwd()],
    env: launchEnv({ profile, home, apiUrl: plane.origin }),
  });
  try {
    const page = await app.firstWindow();
    await waitForApp(page);
    await page.goto("app://lanework/w/alpha/issues");
    const main = await standIn(app);
    const island = page.getByTestId("held-sends-island");
    const panel = island.getByRole("region", {
      name: "Prompt from a paired phone",
    });
    const one = send("one", "Run the build");
    const two = send("two", "Fix the first failing test");
    const three = send("three", "Say what is left");

    // The next prompt fades in over the last one: both are there for a moment.
    const asks = async (text: string) => {
      await expect(panel.filter({ hasText: text })).toBeVisible();
      await expect(panel).toHaveCount(1);
    };

    // The oldest asks, the rest are counted.
    await main.push([one, two]);
    await expect(
      panel.getByRole("heading", {
        name: "Test iPhone wants to send a prompt",
      }),
    ).toBeVisible();
    await expect(panel).toContainText("To Alpha");
    await expect(panel).toContainText("Run the build");
    await expect(panel).toContainText("1 of 2");
    await expect(panel.getByRole("timer")).toHaveText(/^1:\d\d left$/);
    // Longer than an agent's permission stays open.
    await page.waitForTimeout(6_000);
    await expect(panel).toBeVisible();

    // Escape folds it, with the time left; the pill and a new prompt open it.
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    const pill = island.getByRole("button", { name: /^2 prompts waiting/ });
    await expect(pill).toContainText(/1:\d\d/);
    // By keyboard: a pointer over the pill opens it before it can press.
    await pill.press("Enter");
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await main.push([one, two, three]);
    await expect(panel).toContainText("1 of 3");

    await panel.getByRole("button", { name: "Allow" }).click();
    await asks("Fix the first failing test");
    await expect(panel).toContainText("1 of 2");
    await panel.getByRole("button", { name: "Deny" }).click();
    await asks("Say what is left");
    expect(await main.answers()).toEqual(["one:allow", "two:deny"]);

    // Settings is outside the app shell and asks too, beside its own list.
    await page.goto("app://lanework/settings/mobile");
    await expect(panel).toContainText("Say what is left");

    // Expired, revoked or the gateway off: main sends a list without it.
    await main.push([]);
    await expect(island).toHaveCount(0);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

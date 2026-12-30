// Settings → Usage lists every account's quota (FE-199): bars and a forecast,
// a failed read on its own row, an account without data, and Sign in on a
// signed-out one and an expired one, which the next focus reads again.
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { DesktopHarnessApi } from "../shared/harness";
import type {
  UsageForecastSettings,
  UsageSample,
} from "../shared/usage-forecast";
import { forecastLines } from "../src/components/features/settings/usage-accounts.utils";
import { formatTime } from "../src/lib/usage-forecast-text";
import { launchEnv, removeProfile } from "./auth-fixtures";
import { electron } from "./electron";

const HOUR = 3_600_000;

/** A Codex `auth.json` naming `email`, with no real token in it. */
async function codexLogin(dir: string, email: string): Promise<void> {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "auth.json"),
    JSON.stringify({
      tokens: { id_token: `${part({ alg: "none" })}.${part({ email })}.x` },
    }),
  );
}

const account = (page: Page, id: string) =>
  page.getByTestId(`usage-account-${id}`);

test("Settings → Usage lists every account with its quota", async () => {
  const profile = await mkdtemp(join(tmpdir(), "lanew-usage-accounts-"));
  const home = join(profile, "home");
  const agentHome = join(profile, "agent-home");
  const accounts = join(profile, "accounts");
  await mkdir(home, { recursive: true });
  await mkdir(accounts, { recursive: true });
  await writeFile(
    join(accounts, "profiles.json"),
    JSON.stringify({
      v: 2,
      harnesses: {
        codex: {
          lastPicked: "codex",
          defaultLabel: null,
          profiles: ["Work", "Home", "Spare", "Old"].map((label) => ({
            id: `acct-${label.toLowerCase()}`,
            label,
          })),
        },
      },
    }),
  );
  await codexLogin(join(profile, "codex"), "default@example.com");
  await codexLogin(join(agentHome, ".codex"), "default@example.com");
  await codexLogin(join(accounts, "codex", "acct-work"), "work@example.com");
  await codexLogin(join(accounts, "codex", "acct-spare"), "spare@example.com");
  await codexLogin(join(accounts, "codex", "acct-old"), "old@example.com");

  const now = Date.now();
  const resetsAt = now + 2 * HOUR;
  const usage = join(profile, "usage.json");
  const quotas = (old: unknown) =>
    JSON.stringify({
      "codex:codex": {
        "five-hour": { usedPercent: 78, resetsAt },
        weekly: { usedPercent: 40, resetsAt: now + 80 * HOUR },
      },
      "codex:acct-work": "failed",
      "codex:acct-home": { "five-hour": { usedPercent: 10, resetsAt } },
      "codex:acct-old": old,
    });
  await writeFile(usage, quotas("expired"));
  const history = join(profile, "history.json");
  await writeFile(
    history,
    JSON.stringify({
      "codex:five-hour": Array.from({ length: 13 }, (_, index) => ({
        at: now - (12 - index) * 5 * 60_000,
        usedPercent: 52 + Math.round((index * 26) / 12),
        resetsAt,
      })),
    }),
  );
  // Claude Code's sign-in check runs `claude` in the user's shell: this one
  // starts nothing, so it reads as signed out.
  const shell = join(profile, "zsh");
  await writeFile(shell, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const app = await electron.launch({
    args: [join(import.meta.dirname, "..")],
    env: {
      ...launchEnv({ profile, home }),
      SHELL: shell,
      LANEWORK_TEST_AGENT_HOME: agentHome,
      LANEWORK_TEST_ACCOUNTS_DIR: accounts,
      LANEWORK_TEST_ACCOUNT_USAGE: usage,
      LANEWORK_TEST_USAGE_HISTORY: history,
    },
  });
  try {
    const page = await app.firstWindow();
    await page.evaluate(() =>
      (
        window as unknown as {
          desktop: { auth: { enterLocalMode: () => Promise<unknown> } };
        }
      ).desktop.auth.enterLocalMode(),
    );
    // The gate moves on by itself first: a page opened before that is lost.
    await expect(
      page.getByRole("heading", { name: "No projects yet" }),
    ).toBeVisible();
    // The shell above finds no CLI, which turns off what was never chosen.
    await page.evaluate(() =>
      (
        window as unknown as {
          desktop: { harness: DesktopHarnessApi };
        }
      ).desktop.harness.enabled?.set("codex", true),
    );
    await page.goto("app://lanework/settings/usage");

    const own = account(page, "codex");
    await expect(
      own.getByRole("region", { name: "5-hour limit" }),
    ).toContainText("22% left");
    await expect(
      own.getByRole("region", { name: "Weekly limit" }),
    ).toContainText("60% left");
    await expect(own).toContainText(/May run out around /);
    await expect(account(page, "acct-work")).toContainText(
      "Could not read the usage.",
    );
    // Its sign-in is fine: nothing to sign in to again.
    await expect(account(page, "acct-work")).toContainText("Ready");
    await expect(
      account(page, "acct-work").getByRole("button", { name: "Sign in" }),
    ).toHaveCount(0);
    await expect(account(page, "acct-spare")).toContainText(
      "No usage data yet",
    );

    const signedOut = account(page, "acct-home");
    await expect(signedOut).toContainText("Not signed in");
    await signedOut.getByRole("button", { name: "Sign in" }).click();
    await expect(signedOut).toContainText("Finish signing in in Terminal.");
    // A test run writes the command file and opens nothing.
    expect(await readdir(join(profile, "harness"))).toContain(
      "sign-in-codex-acct-home.command",
    );

    await codexLogin(join(accounts, "codex", "acct-home"), "home@example.com");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(signedOut).toContainText("90% left");
    await expect(
      signedOut.getByRole("button", { name: "Sign in" }),
    ).toHaveCount(0);

    const old = account(page, "acct-old");
    await expect(old).toContainText("Sign-in expired");
    await expect(old).not.toContainText("Ready");
    await old.getByRole("button", { name: "Sign in" }).click();
    await expect(old).toContainText("Finish signing in in Terminal.");
    // Well within the time a reading is kept.
    await writeFile(usage, quotas({ weekly: { usedPercent: 30, resetsAt } }));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(old).toContainText("70% left");
    await expect(old).toContainText("Ready");
    await expect(old.getByRole("button", { name: "Sign in" })).toHaveCount(0);
  } finally {
    await app.close();
    await removeProfile(profile);
  }
});

const NOW = Date.parse("2026-12-28T10:00:00Z");
const SETTINGS: UsageForecastSettings = {
  enabled: true,
  fiveHour: true,
  weekly: true,
  marginMinutes: 30,
};

/** Three hours into a five-hour window: `used` percent, at a steady pace. */
const steady = (used: number): UsageSample[] =>
  Array.from({ length: 13 }, (_, index) => {
    const at = NOW - (12 - index) * 5 * 60_000;
    const into = (at - (NOW - 3 * HOUR)) / (3 * HOUR);
    return { at, usedPercent: used * into, resetsAt: NOW + 2 * HOUR };
  });

const claude = { id: "claude", harness: "claude" } as const;

test.describe("an account's forecast lines", () => {
  test("says when a window may run out, for the account it is of", () => {
    const work = { id: "acct-work", harness: "claude" } as const;
    const history = { "claude@acct-work:five-hour": steady(75) };
    expect(forecastLines(work, history, SETTINGS, NOW)).toEqual({
      "five-hour": `May run out around ${formatTime(NOW + HOUR, NOW)}`,
    });
    expect(forecastLines(claude, history, SETTINGS, NOW)).toEqual({});
  });

  test("keeps a time in one piece (FE-291)", () => {
    // Where the clock names AM or PM, the space before it does not break.
    const noon = new Date(2026, 0, 5, 11, 29).getTime();
    expect(formatTime(noon, noon)).toContain("11:29");
    expect(formatTime(noon, noon)).not.toMatch(/11:29 /);
  });

  test("says nothing for a window that lasts, or has run out", () => {
    for (const used of [40, 100])
      expect(
        forecastLines(
          claude,
          { "claude:five-hour": steady(used) },
          SETTINGS,
          NOW,
        ),
      ).toEqual({});
  });

  test("follows the island's switches", () => {
    const history = { "claude:five-hour": steady(75) };
    expect(
      forecastLines(claude, history, { ...SETTINGS, enabled: false }, NOW),
    ).toEqual({});
    expect(
      forecastLines(claude, history, { ...SETTINGS, fiveHour: false }, NOW),
    ).toEqual({});
  });

  test("names the Antigravity group that runs out first", () => {
    const agy = { id: "antigravity", harness: "antigravity" } as const;
    const history = {
      "antigravity.gemini:five-hour": steady(72),
      "antigravity.claude-gpt:five-hour": steady(80),
    };
    expect(forecastLines(agy, history, SETTINGS, NOW)["five-hour"]).toMatch(
      /^Claude and GPT may run out around /,
    );
  });
});

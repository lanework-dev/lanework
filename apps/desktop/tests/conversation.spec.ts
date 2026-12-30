// A Claude conversation as a chat (FE-62), end to end: read from the
// transcript Claude wrote, sent to through a headless stand-in CLI that
// speaks stream-json, handed to a terminal and back — and a long one that
// stays responsive while it grows.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";
import { claudeProjectDir } from "../electron/main/terminal/agent-sessions";
import {
  CONVERSATION_WINDOW_TURNS,
  conversationChannels,
  type DesktopConversationApi,
} from "../shared/conversation";
import { pickBlock } from "../shared/pick";
import type { Project } from "../shared/projects";
import type { DesktopTerminalApi } from "../shared/terminal";
import {
  claudeRowName,
  countSessionFiles,
  showSessions,
} from "./agent-fixtures";
import {
  chooseProject,
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
} from "./auth-fixtures";
import { electron } from "./electron";

test.skip(process.platform === "win32", "These drive a POSIX shell.");

/** Where the V4 screenshots go (gitignored). */
const SHOTS = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  ".agents",
  "artifacts",
  "fe62-v4",
);

const CHAT_ID = "88888888-2222-4333-8444-555555555555";
const LONG_ID = "99999999-2222-4333-8444-555555555555";
const TITLE = "Flaky login test on CI";
const LONG_TITLE = "Six hundred turns";

const projects: Project[] = [
  {
    id: "ws-alpha",
    slug: "alpha",
    name: "Alpha",
    path: null,
    baseBranch: null,
  },
];

const board = {
  columns: [{ key: "todo", name: "To-Do", role: "start" }],
  cards: [],
};

const jsonl = (lines: unknown[]) =>
  `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;

/** A second past 09:30 today, for line `n`. */
const at = (n: number) =>
  new Date(Date.parse("2026-10-16T09:30:00.000Z") + n * 1000).toISOString();

function transcriptOf(agentHome: string, repo: string, id: string): string {
  return join(
    agentHome,
    ".claude",
    "projects",
    claudeProjectDir(repo),
    `${id}.jsonl`,
  );
}

/** A profile whose Alpha project is linked to a real folder on disk. */
async function seedProfile(origin: string) {
  const profile = await mkdtemp(join(tmpdir(), "lanew-chat-"));
  const home = join(profile, "home");
  const repo = await realpath(await mkdtemp(join(tmpdir(), "lanew-repo-")));
  await mkdir(home, { recursive: true });
  await seedCredential(home, origin);
  const previous = process.env.LANEWORK_HOME;
  process.env.LANEWORK_HOME = home;
  await writeFolders(
    {
      machineId: "test-machine",
      userId: "test-user",
      apiUrl: origin,
      name: "test-machine",
      secret: "lw_mch_test-secret",
      owner: null,
    } satisfies MachineRecord,
    "alpha",
    [repo],
  );
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;
  return { profile, home, repo, agentHome: join(profile, "agent-home") };
}

/**
 * A stand-in `claude` for both of the app's ways to run it.
 *
 * - `-p --input-format stream-json …` (the composer's engine): an init line,
 *   then for each stdin user line the replayed user line, two text deltas,
 *   an assistant "pong" and a `result` — and the same user/assistant lines
 *   appended to the transcript, as the real CLI writes them, so a re-read
 *   shows the turn. `/compact` comes back as the real one does: a status,
 *   and nothing more until the compaction is done.
 * - anything else (a terminal's resume): prints `ran-claude-<args>` and waits
 *   for `/exit`, as the other specs' stand-ins do.
 *
 * Every launch's arguments go to `log`, one JSON array per line. Run by the
 * test runner's own node, by absolute path: a login shell's PATH may not
 * have one.
 */
async function claudeStandIn(dir: string, transcript: string, log: string) {
  const file = join(dir, "claude-stand-in.cjs");
  const script = `#!${process.execPath}
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const TRANSCRIPT = ${JSON.stringify(transcript)};
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (!args.includes("-p")) {
  process.stdout.write("ran-claude-" + args.join("-") + "\\r\\n");
  let typed = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    typed += chunk;
    if (/\\/exit[\\r\\n]/.test(typed)) process.exit(0);
  });
} else {
  const id = args[args.indexOf("--resume") + 1];
  const model = args[args.indexOf("--model") + 1];
  const cwd = process.cwd();
  const out = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
  const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  out({ type: "system", subtype: "init", session_id: id, model, cwd, permissionMode: "default", tools: [] });
  let queue = Promise.resolve();
  const turn = async (message) => {
    const content = message.message.content;
    if (JSON.stringify(content).includes("/compact")) {
      out({ type: "system", subtype: "status", status: "compacting", session_id: id });
      await later(2500);
      out({ type: "system", subtype: "status", status: null, compact_result: "success", session_id: id });
      const uuid = randomUUID();
      fs.appendFileSync(TRANSCRIPT, JSON.stringify({ type: "system", subtype: "compact_boundary", uuid, sessionId: id, cwd, timestamp: new Date().toISOString(), compactMetadata: { trigger: "manual", preTokens: 24000, postTokens: 1500 } }) + "\\n");
      out({ type: "system", subtype: "compact_boundary", uuid, session_id: id, compact_metadata: { trigger: "manual", pre_tokens: 24000, post_tokens: 1500 } });
      out({ type: "result", subtype: "success", is_error: false, result: "", duration_ms: 2500, num_turns: 0, session_id: id });
      return;
    }
    const userLine = { type: "user", uuid: randomUUID(), sessionId: id, cwd, timestamp: new Date().toISOString(), message: { role: "user", content } };
    out({ ...userLine, parent_tool_use_id: null, session_id: id, isReplay: true });
    await later(80);
    const messageId = "msg_" + randomUUID().slice(0, 8);
    const base = { id: messageId, type: "message", role: "assistant", model, stop_reason: null };
    out({ type: "stream_event", event: { type: "message_start", message: { ...base, content: [] } }, parent_tool_use_id: null, session_id: id });
    out({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, parent_tool_use_id: null, session_id: id });
    out({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "po" } }, parent_tool_use_id: null, session_id: id });
    await later(80);
    out({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ng" } }, parent_tool_use_id: null, session_id: id });
    await later(80);
    const assistantLine = {
      type: "assistant", uuid: randomUUID(), sessionId: id, cwd, timestamp: new Date().toISOString(),
      message: { ...base, stop_reason: "end_turn", content: [{ type: "text", text: "pong" }],
        usage: { input_tokens: 6, cache_creation_input_tokens: 180, cache_read_input_tokens: 24100, output_tokens: 3 } },
    };
    fs.appendFileSync(TRANSCRIPT, [userLine, assistantLine, { type: "system", subtype: "turn_duration", durationMs: 240, timestamp: new Date().toISOString() }].map((line) => JSON.stringify(line)).join("\\n") + "\\n");
    out({ ...assistantLine, parent_tool_use_id: null, session_id: id });
    await later(40);
    out({ type: "result", subtype: "success", is_error: false, result: "pong", duration_ms: 240, num_turns: 1, session_id: id });
  };
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\\n"); at >= 0; at = buffer.indexOf("\\n")) {
      const text = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (!text.trim()) continue;
      const message = JSON.parse(text);
      if (message.type === "control_request")
        out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
      else if (message.type === "user") queue = queue.then(() => turn(message));
    }
  });
  process.stdin.on("end", () => queue.then(() => process.exit(0)));
}
`;
  await writeFile(file, script, { mode: 0o755 });
  return file;
}

/**
 * A realistic conversation for `repo`: three prompts (so the TOC shows), a
 * folded tool group (a Read and a Bash, with results), a markdown table, a
 * link, an Edit — and per-message usage for the Usage tooltip.
 */
async function seedChat(agentHome: string, repo: string) {
  const file = transcriptOf(agentHome, repo, CHAT_ID);
  await mkdir(join(file, ".."), { recursive: true });
  const common = {
    sessionId: CHAT_ID,
    cwd: repo,
    gitBranch: "fix/login-flake",
  };
  const usage = (output: number) => ({
    input_tokens: 12,
    cache_creation_input_tokens: 2_380,
    cache_read_input_tokens: 25_310,
    output_tokens: output,
  });
  const assistant = (
    n: number,
    uuid: string,
    id: string,
    content: unknown[],
    output: number,
  ) => ({
    ...common,
    type: "assistant",
    uuid,
    timestamp: at(n),
    message: {
      id,
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content,
      stop_reason: "end_turn",
      usage: usage(output),
    },
  });
  const user = (n: number, uuid: string, content: unknown) => ({
    ...common,
    type: "user",
    uuid,
    timestamp: at(n),
    message: { role: "user", content },
  });
  const table = [
    "The flake is a race, not a slow CI box: the test reads the session cookie before the login response has set it.",
    "",
    "### What the 20 runs showed",
    "",
    "| Run | Result | Time | Cookie set before assert |",
    "| --- | --- | --- | --- |",
    "| 1–12 | pass | 1.2 s | yes |",
    "| 13 | **fail** | 5.0 s | no |",
    "| 14–20 | pass | 1.3 s | yes |",
    "",
    "The fix is to wait for the `/api/session` response instead of a fixed `sleep(500)`:",
    "",
    "```ts",
    'await page.waitForResponse((r) => r.url().endsWith("/api/session"));',
    "```",
  ].join("\n");
  await writeFile(
    file,
    jsonl([
      { type: "mode", mode: "normal", sessionId: CHAT_ID },
      user(0, "u-1", "Why does the login test flake on CI?"),
      assistant(
        2,
        "a-1",
        "msg_1",
        [
          {
            type: "text",
            text: "Let me read the test and run it a few times.",
          },
        ],
        40,
      ),
      assistant(
        3,
        "a-2",
        "msg_1",
        [
          {
            type: "tool_use",
            id: "toolu_read",
            name: "Read",
            input: { file_path: join(repo, "tests/login.spec.ts") },
          },
        ],
        80,
      ),
      assistant(
        4,
        "a-3",
        "msg_1",
        [
          {
            type: "tool_use",
            id: "toolu_bash",
            name: "Bash",
            input: {
              command: "bun run test -- login --repeat-each 20",
              description: "Run the login test 20 times",
            },
          },
        ],
        120,
      ),
      user(5, "u-r1", [
        {
          type: "tool_result",
          tool_use_id: "toolu_read",
          content: "1\timport { test } from '@playwright/test';\n2\t…",
        },
      ]),
      user(9, "u-r2", [
        {
          type: "tool_result",
          tool_use_id: "toolu_bash",
          content: "19 passed, 1 failed (run 13: expected cookie 'sid')",
        },
      ]),
      assistant(12, "a-4", "msg_2", [{ type: "text", text: table }], 412),
      {
        ...common,
        type: "system",
        subtype: "turn_duration",
        timestamp: at(12),
      },
      user(30, "u-2", "Where is the upstream fix discussed?"),
      assistant(
        34,
        "a-5",
        "msg_3",
        [
          {
            type: "text",
            text: "It is tracked upstream on https://github.com/ — the maintainers suggest waiting on the response, which is what I proposed.",
          },
        ],
        64,
      ),
      {
        ...common,
        type: "system",
        subtype: "turn_duration",
        timestamp: at(34),
      },
      user(60, "u-3", "Great, apply the fix"),
      assistant(
        62,
        "a-6",
        "msg_4",
        [
          {
            type: "tool_use",
            id: "toolu_edit",
            name: "Edit",
            input: {
              file_path: join(repo, "tests/login.spec.ts"),
              old_string: "await sleep(500);",
              new_string:
                'await page.waitForResponse((r) => r.url().endsWith("/api/session"));',
            },
          },
        ],
        90,
      ),
      user(63, "u-r3", [
        {
          type: "tool_result",
          tool_use_id: "toolu_edit",
          content: "The file tests/login.spec.ts has been updated.",
        },
      ]),
      assistant(
        66,
        "a-7",
        "msg_5",
        [
          {
            type: "text",
            text: "Done — `tests/login.spec.ts` now waits for the session response. 20 of 20 runs pass locally.",
          },
        ],
        58,
      ),
      {
        ...common,
        type: "system",
        subtype: "turn_duration",
        timestamp: at(66),
      },
      { type: "ai-title", aiTitle: TITLE, sessionId: CHAT_ID },
    ]),
  );
  return file;
}

/** `n` prompts, each answered — 2n turns — every tenth with a tool call. */
async function seedLong(agentHome: string, repo: string, n: number) {
  const file = transcriptOf(agentHome, repo, LONG_ID);
  await mkdir(join(file, ".."), { recursive: true });
  const common = { sessionId: LONG_ID, cwd: repo };
  const rows: unknown[] = [
    { type: "mode", mode: "normal", sessionId: LONG_ID },
  ];
  for (let i = 1; i <= n; i++) {
    rows.push({
      ...common,
      type: "user",
      uuid: `long-u-${i}`,
      timestamp: at(i * 10),
      message: { role: "user", content: `Question number ${i}` },
    });
    if (i % 10 === 0) {
      rows.push({
        ...common,
        type: "assistant",
        uuid: `long-t-${i}`,
        timestamp: at(i * 10 + 1),
        message: {
          id: `msg_t${i}`,
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: `toolu_${i}`,
              name: "Bash",
              input: { command: `echo ${i}` },
            },
          ],
        },
      });
      rows.push({
        ...common,
        type: "user",
        uuid: `long-r-${i}`,
        timestamp: at(i * 10 + 2),
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: `toolu_${i}`, content: `${i}` },
          ],
        },
      });
    }
    rows.push({
      ...common,
      type: "assistant",
      uuid: `long-a-${i}`,
      timestamp: at(i * 10 + 3),
      message: {
        id: `msg_${i}`,
        role: "assistant",
        model: "claude-opus-5-5",
        content: [
          {
            type: "text",
            text: `Answer number ${i}.\n\n- one point\n- another, with \`code\`\n\nA closing paragraph long enough to wrap onto a second line in the chat column so each turn has some height.`,
          },
        ],
        usage: { input_tokens: 10, output_tokens: 50 },
      },
    });
    rows.push({ ...common, type: "system", subtype: "turn_duration" });
  }
  rows.push({ type: "ai-title", aiTitle: LONG_TITLE, sessionId: LONG_ID });
  await writeFile(file, jsonl(rows));
  return file;
}

function boot(
  profile: string,
  home: string,
  origin: string,
  extra: Record<string, string> = {},
) {
  return electron.launch({
    args: [process.cwd()],
    env: {
      ...launchEnv({ profile, home, apiUrl: origin }),
      LANEWORK_TERMINAL_SHELL: "/bin/sh",
      LANEWORK_TERMINAL_AGENTS: "claude",
      ...extra,
    },
  });
}

async function switchTo(page: Page, name: string) {
  await chooseProject(page, name);
  await expect(
    page.getByRole("button", { name: `Switch project — currently ${name}` }),
  ).toBeVisible();
}

/**
 * Pull Alpha's Claude conversations into Lanework (FE-112): the rail lists
 * only its own record (`lw.db`), so the transcript seeded before launch shows
 * once a Pull reads it in.
 *
 * Through main's IPC, not the rail's … menu: this spec is about the chat. The
 * answer comes once the Pull ended; the focus event lists the rail again.
 */
async function pullClaude(page: Page) {
  await page.evaluate(async () => {
    const { terminal } = (
      window as unknown as { desktop: { terminal: DesktopTerminalApi } }
    ).desktop;
    await terminal.pullAgentSessions("ws-alpha", ["claude"]);
    window.dispatchEvent(new Event("focus"));
  });
}

/**
 * Open the rail's Sessions group, folded since f3b756e2, once it has rows:
 * empty, it reads as open whatever it will do when its first one arrives.
 */
async function openSessions(page: Page) {
  await expect(
    page
      .getByRole("navigation", { name: "Sessions" })
      .getByRole("button", { name: /^(Show|Hide) sessions/ }),
  ).toBeEnabled();
  await showSessions(page);
}

/**
 * Answer every link preview in main with a fixed title and a drawn icon —
 * no network in a test. Installed before any chat draws a link: the
 * renderer keeps what it was told for the session.
 */
async function stubLinkPreviews(app: ElectronApplication) {
  const icon = `data:image/svg+xml;base64,${Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="#24292f"/><circle cx="8" cy="7" r="3.2" fill="#fff"/></svg>',
  ).toString("base64")}`;
  await app.evaluate(
    ({ ipcMain }, { channel, icon }) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, url: string) => ({
        url,
        title: "GitHub · Build and ship software on a single platform",
        icon,
      }));
    },
    { channel: conversationChannels.linkPreview, icon },
  );
}

async function setTheme(
  app: ElectronApplication,
  page: Page,
  theme: "dark" | "light",
) {
  await app.evaluate(({ nativeTheme }, value) => {
    nativeTheme.themeSource = value;
  }, theme);
  const html = page.locator("html");
  if (theme === "dark") await expect(html).toHaveClass(/\bdark\b/);
  else await expect(html).not.toHaveClass(/\bdark\b/);
  // The swap suppresses transitions for two frames; let it paint.
  await page.waitForTimeout(150);
}

test("V5: a Claude conversation opens as a chat, sends a prompt and switches to the terminal and back", async () => {
  test.setTimeout(90_000);
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  const { profile, home, repo, agentHome } = await seedProfile(plane.origin);
  const transcript = await seedChat(agentHome, repo);
  const log = join(profile, "claude-args.log");
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_CLAUDE_BIN: await claudeStandIn(profile, transcript, log),
  });
  await mkdir(SHOTS, { recursive: true });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1320, 900);
    });
    await stubLinkPreviews(app);
    await switchTo(page, "Alpha");
    await pullClaude(page);
    await openSessions(page);

    // ─── The chat, read from the transcript ─────────────────────────────────
    await page
      .getByRole("button", { name: claudeRowName(TITLE), exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/agents/chat/${CHAT_ID}$`));
    const chat = page.getByRole("region", { name: `Claude — ${TITLE}` });
    // NOTE: The chat names itself in its own header, not the titlebar.
    await expect(chat.getByRole("heading", { level: 1 })).toHaveText(TITLE);
    for (const prompt of [
      "Why does the login test flake on CI?",
      "Where is the upstream fix discussed?",
      "Great, apply the fix",
    ])
      await expect(chat.getByText(prompt, { exact: true })).toBeVisible();
    await expect(
      chat.getByText("Let me read the test and run it a few times."),
    ).toBeVisible();
    // The markdown reply: its table drawn as one.
    const table = chat.getByRole("table");
    await expect(table).toBeVisible();
    await expect(
      table.getByRole("row").filter({ hasText: "fail" }),
    ).toContainText("5.0 s");
    // The link: its page title and favicon, from main (stubbed).
    const link = chat.getByRole("link", {
      name: "GitHub · Build and ship software on a single platform",
    });
    await expect(link).toBeVisible();
    await expect(link.locator("img")).toHaveAttribute("src", /^data:image/);

    // The folded group: one row, closed; a click opens its calls.
    const group = chat.getByRole("button", {
      name: "Read login.spec.ts, ran a command",
    });
    await expect(group).toHaveAttribute("aria-expanded", "false");
    // NOTE: A shell call is named by its program ("Ran bun"), as t3code's.
    const call = chat.getByRole("button", { name: /^Ran bun\b/ });
    await expect(call).toHaveCount(0);
    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "true");

    await expect(call).toBeVisible();
    // A call opens to its input and its output.
    await call.click();
    await expect(chat.getByText("19 passed, 1 failed")).toBeVisible();
    await call.click();
    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "false");

    // ─── V4 evidence: both themes, the menus, the TOC card, Usage ─────────
    // The link's reply in the middle of the view, the table above it.
    await link.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await setTheme(app, page, "dark");
    await page.screenshot({ path: join(SHOTS, "chat-dark.png") });
    await setTheme(app, page, "light");
    await page.screenshot({ path: join(SHOTS, "chat-light.png") });
    await setTheme(app, page, "dark");

    const modelPill = chat.getByRole("button", { name: /^Model: / });
    await modelPill.click();
    // Models and effort are columns of one popover since b8b5d950 (FE-256):
    // no slider and no submenu.
    const picker = page.getByRole("dialog");
    const effort = picker.getByRole("button", { name: "Medium", exact: true });
    await expect(effort).toHaveAttribute("aria-current", "true");
    await expect(picker.getByLabel("Search models")).toBeVisible();
    await page.screenshot({ path: join(SHOTS, "model-menu.png") });
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);

    const permissionPill = chat.getByRole("button", { name: /^Permissions: / });
    await permissionPill.click();
    await expect(page.getByRole("menuitem").first()).toBeVisible();
    await page.screenshot({ path: join(SHOTS, "permission-menu.png") });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem")).toHaveCount(0);

    const toc = chat.getByRole("navigation", {
      name: "Prompts in this conversation",
    });
    await toc
      .getByRole("button", { name: "Where is the upstream fix discussed?" })
      .hover();
    const card = toc.getByRole("tooltip");
    await expect(card).toContainText("Where is the upstream fix discussed?");
    await expect(card).not.toContainText("discussed?:");
    await expect(card).toContainText("It is tracked upstream");
    await page.screenshot({ path: join(SHOTS, "toc-hover.png") });
    await page.mouse.move(400, 300);

    // Usage: the reply with the table, hovered, then its Usage action.
    const tableTurn = page.locator('[data-turn="a-1"]');
    await tableTurn.hover();
    await tableTurn.getByRole("button", { name: "Usage" }).hover();
    const usageTip = page.locator('[data-slot="tooltip-content"]', {
      hasText: "Total",
    });
    await expect(usageTip).toContainText(
      /Total[\d,]+Input[\d,]+Output[\d,]+Cache read[\d,]+Cache write[\d,]+Cache hit\d+%/,
    );
    await page.screenshot({ path: join(SHOTS, "usage-tooltip.png") });
    await page.mouse.move(10, 10);
    await setTheme(app, page, "light");

    // ─── Send from the composer through the stand-in CLI ────────────────────
    const box = chat.getByRole("textbox", { name: "Message Claude" });
    await box.fill("ping from the composer");
    await chat.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      chat.getByText("ping from the composer", { exact: true }),
    ).toBeVisible();
    await expect(chat.getByText("pong", { exact: true })).toBeVisible();
    // In the transcript now, read back: the bubble is the transcript's, not
    // the optimistic one, and there is one of each.
    await expect(chat.getByText("Sending")).toHaveCount(0);
    await expect(
      chat.getByText("ping from the composer", { exact: true }),
    ).toHaveCount(1);
    await expect(chat.getByText("pong", { exact: true })).toHaveCount(1);
    expect(await readFile(transcript, "utf8")).toContain(
      "ping from the composer",
    );
    // ⚠️ The engine's run, not the first: the harness probe (FE-61) also
    // asks this stand-in for `--version`.
    const engineArgs = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[])
      .filter((args) => args.includes("-p"));
    expect(engineArgs[0]).toEqual(
      expect.arrayContaining([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--resume",
        CHAT_ID,
        "--permission-prompt-tool",
        "stdio",
      ]),
    );
    await page.screenshot({ path: join(SHOTS, "chat-after-send.png") });

    // ─── Terminal, and back to the chat ─────────────────────────────────────
    // The chat's Terminal button lives in the rail row's menu now.
    await page
      .getByRole("button", { name: claudeRowName(TITLE), exact: true })
      .click({ button: "right" });
    const terminal = page.getByRole("menuitem", { name: "Open in terminal" });
    await expect(terminal).not.toHaveAttribute("aria-disabled", "true");
    await terminal.click();
    await expect(page).toHaveURL(/\/agents\/(?!chat\/)[^/]+$/);
    const region = page.getByRole("region", { name: `Claude — ${TITLE}` });
    await expect(region.locator(".xterm-rows")).toContainText(
      `ran-claude---resume-${CHAT_ID}`,
    );
    await page.getByRole("button", { name: "Chat", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/agents/chat/${CHAT_ID}$`));
    await expect(chat.getByText("pong", { exact: true })).toBeVisible();
    // One writer at a time: Chat stopped the tab on the way (FE-62), so the
    // chat takes a message again rather than waiting behind a banner.
    await expect(box).toBeEditable();

    // ─── /compact says it compacts, not that it is still being sent ─────────
    await box.fill("/compact ");
    await chat.getByRole("button", { name: "Send", exact: true }).click();
    const compacting = chat.getByRole("status").getByText("Compacting");
    await expect(compacting).toBeVisible();
    await expect(chat.getByText("Sending")).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, "compacting.png") });
    await expect(chat.getByText("Context compacted")).toBeVisible();
    await expect(compacting).toHaveCount(0);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

/** One more prompt and its answer, appended as Claude would write them. */
function appendTurn(transcript: string, repo: string) {
  return appendFile(
    transcript,
    jsonl([
      {
        type: "user",
        uuid: "long-u-extra",
        sessionId: LONG_ID,
        cwd: repo,
        timestamp: new Date().toISOString(),
        message: { role: "user", content: "One more after all that" },
      },
      {
        type: "assistant",
        uuid: "long-a-extra",
        sessionId: LONG_ID,
        cwd: repo,
        timestamp: new Date().toISOString(),
        message: {
          id: "msg_extra",
          role: "assistant",
          content: [{ type: "text", text: "The appended reply." }],
        },
      },
      { type: "system", subtype: "turn_duration", sessionId: LONG_ID },
    ]),
  );
}

/** Boot on a profile holding a long conversation of `prompts` prompts. */
async function openLong(
  prompts: number,
  options: { installed?: boolean } = {},
) {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  const { profile, home, repo, agentHome } = await seedProfile(plane.origin);
  const transcript = await seedLong(agentHome, repo, prompts);
  // A Claude that is not installed is turned off, and a turned-off harness
  // shows "Claude is turned off" in place of the composer. Only the test that
  // needs the composer asks for one; the stand-in only has to exist.
  let claudeBin = join(profile, "no-such-claude");
  if (options.installed) {
    claudeBin = join(profile, "claude-stand-in.sh");
    await writeFile(claudeBin, '#!/bin/sh\necho "claude 2.1.400"\n', {
      mode: 0o755,
    });
  }
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_CLAUDE_BIN: claudeBin,
  });
  const page = await app.firstWindow();
  await switchTo(page, "Alpha");
  await pullClaude(page);
  await openSessions(page);
  const row = page.getByRole("button", {
    name: claudeRowName(LONG_TITLE),
    exact: true,
  });
  await expect(row).toBeVisible();
  const chat = page.getByRole("region", { name: `Claude — ${LONG_TITLE}` });
  return {
    page,
    row,
    chat,
    repo,
    transcript,
    close: async () => {
      await app.close();
      await plane.close();
      await removeProfile(profile);
    },
  };
}

/**
 * FE-288: a picked element of an earlier run, read back from the transcript:
 * the picture's bytes are there, its name is not.
 */
test("FE-288: a sent picked element is a card with its picture, its hints on a press", async () => {
  test.setTimeout(60_000);
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  const { profile, home, repo, agentHome } = await seedProfile(plane.origin);
  const transcript = await seedChat(agentHome, repo);
  const pixel =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const block = pickBlock(
    {
      source: "src/components/buy.tsx:42",
      text: "<b>Buy</b> [now](http://evil.test)",
      page: "http://localhost:5173/shop",
    },
    "element-1.png",
  );
  await appendFile(
    transcript,
    jsonl([
      {
        sessionId: CHAT_ID,
        cwd: repo,
        type: "user",
        uuid: "u-pick",
        timestamp: at(90),
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: `[element-1.png] Make this bigger\n\n${block}`,
            },
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: pixel },
            },
          ],
        },
      },
    ]),
  );
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
  });
  try {
    const page = await app.firstWindow();
    await stubLinkPreviews(app);
    await switchTo(page, "Alpha");
    await pullClaude(page);
    await openSessions(page);
    await page
      .getByRole("button", { name: claudeRowName(TITLE), exact: true })
      .click();
    const chat = page.getByRole("region", { name: `Claude — ${TITLE}` });
    const bubble = chat
      .locator("[data-bubble]")
      .filter({ hasText: "Make this bigger" });
    const pick = bubble.getByRole("group", { name: "Picked element" });
    await expect(pick).toContainText("buy.tsx:42");
    await expect(
      pick.getByRole("button", { name: "Preview element-1.png" }),
    ).toBeVisible();
    // Text only: nothing in a hint is markup or a link.
    await expect(pick).toContainText("<b>Buy</b> [now](http://evil.test)");
    await expect(pick.locator("a, b")).toHaveCount(0);
    await expect(pick.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
    await expect(bubble).not.toContainText("```");
    await expect(bubble).not.toContainText("[element-1.png]");
    const card = pick.getByRole("button", { name: /buy\.tsx:42/ });
    await card.click();
    const list = page.getByRole("dialog", { name: "Picked element" });
    await expect(list).toContainText("src/components/buy.tsx:42");
    await expect(list).toContainText("http://localhost:5173/shop");
    await expect(list.locator("a, b, button")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(card).toBeFocused();
    // Find counts what the bubble shows, not what the list holds.
    await page.keyboard.press("ControlOrMeta+f");
    const find = chat.getByRole("searchbox", { name: "Find in chat" });
    await find.fill("buy.tsx:42");
    await expect(chat.getByText("1/1", { exact: true })).toBeVisible();
    await find.fill("src/components/buy");
    await expect(chat.getByText("0/0", { exact: true })).toBeVisible();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

/**
 * FE-284: the files a finished turn edited, under its reply. The seeded chat's
 * last turn edits one file; the turns before it edit none.
 */
test("FE-284: a finished turn lists the files it edited and unfolds a diff", async () => {
  test.setTimeout(60_000);
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  const { profile, home, repo, agentHome } = await seedProfile(plane.origin);
  const transcript = await seedChat(agentHome, repo);
  const common = { sessionId: CHAT_ID, cwd: repo };
  // A turn of four new files, two of one name.
  const paths = ["src/index.ts", "src/a/index.ts", "src/b.ts", "src/c.ts"];
  await appendFile(
    transcript,
    jsonl([
      {
        ...common,
        type: "user",
        uuid: "u-4",
        timestamp: at(90),
        message: { role: "user", content: "Split the module" },
      },
      ...paths.flatMap((path, index) => {
        const file = join(repo, path);
        const id = `toolu_new_${index}`;
        const content = "export {};\n// new\n";
        return [
          {
            ...common,
            type: "assistant",
            uuid: `a-new-${index}`,
            timestamp: at(91 + index),
            message: {
              id: `msg_new_${index}`,
              role: "assistant",
              model: "claude-opus-5-5",
              stop_reason: "tool_use",
              content: [
                {
                  type: "tool_use",
                  id,
                  name: "Write",
                  input: { file_path: file, content },
                },
              ],
            },
          },
          {
            ...common,
            type: "user",
            uuid: `u-new-${index}`,
            timestamp: at(91 + index),
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: id,
                  content: `File created successfully at: ${file}`,
                },
              ],
            },
            toolUseResult: {
              type: "create",
              filePath: file,
              content,
              structuredPatch: [],
              originalFile: null,
            },
          },
        ];
      }),
      {
        ...common,
        type: "assistant",
        uuid: "a-split",
        timestamp: at(99),
        message: {
          id: "msg_split",
          role: "assistant",
          model: "claude-opus-5-5",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "The module is split." }],
        },
      },
      {
        ...common,
        type: "system",
        subtype: "turn_duration",
        timestamp: at(99),
      },
    ]),
  );
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
  });
  try {
    const page = await app.firstWindow();
    await stubLinkPreviews(app);
    await switchTo(page, "Alpha");
    await pullClaude(page);
    await openSessions(page);
    await page
      .getByRole("button", { name: claudeRowName(TITLE), exact: true })
      .click();
    const chat = page.getByRole("region", { name: `Claude — ${TITLE}` });
    await expect(chat.getByText("The module is split.")).toBeVisible();
    // Only the two turns that edited files have a card.
    await expect(chat.locator("[data-turn-edits]")).toHaveCount(2);

    // One file: no total beside the title, the row says it.
    const one = chat.getByRole("region", { name: "1 file edited" });
    await expect(one).toBeVisible();
    await expect(one.getByRole("button")).toHaveCount(1);
    const row = one.getByRole("button", {
      name: "What changed in tests/login.spec.ts, 1 line added, 1 line removed",
    });
    await expect(row).toHaveAttribute("aria-expanded", "false");
    await row.click();
    await expect(row).toHaveAttribute("aria-expanded", "true");
    const diff = one.getByRole("region", {
      name: "What changed in login.spec.ts",
    });
    await expect(diff).toContainText("await sleep(500);");
    await expect(diff).toContainText("page.waitForResponse");
    // The seeded repository never held the file.
    await expect(one.getByText("No longer in the project")).toBeVisible();

    // Four files: three rows, and the last behind one more press.
    const many = chat.getByRole("region", { name: "4 files edited" });
    await expect(many).toContainText("+8");
    const rows = many.getByRole("button", { name: /^What changed in / });
    await expect(rows).toHaveCount(3);
    await many.getByRole("button", { name: "Show 1 more" }).click();
    await expect(rows).toHaveCount(4);
    await expect(
      many.getByRole("button", {
        name: "What changed in src/a/index.ts, new file, 2 lines added",
      }),
    ).toBeVisible();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

/**
 * FE-309: over the chat, the files its session edited in all of its turns: in
 * the project (the seeded chat's one), a worktree of it and a clone elsewhere,
 * which main reads by the recorded edits alone. In the side panel only: a chat
 * on the page has its details panel for them (FE-311).
 */
test("FE-309: a line over a chat in the side panel lists the files its session edited, by folder, with their diffs", async () => {
  test.setTimeout(60_000);
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  const { profile, home, repo, agentHome } = await seedProfile(plane.origin);
  const transcript = await seedChat(agentHome, repo);
  // The other chat started this one: its card there opens it beside it.
  const starter = { sessionId: LONG_ID, cwd: repo };
  await appendFile(
    await seedLong(agentHome, repo, 3),
    jsonl([
      {
        ...starter,
        type: "assistant",
        uuid: "a-start",
        timestamp: at(40),
        message: {
          id: "msg_start",
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_start",
              name: "Bash",
              input: { command: "lanework sessions.start" },
            },
          ],
        },
      },
      {
        ...starter,
        type: "user",
        uuid: "r-start",
        timestamp: at(41),
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_start",
              content: JSON.stringify({
                ok: true,
                result: { sessionId: CHAT_ID, title: TITLE, agent: "claude" },
              }),
            },
          ],
        },
      },
      { ...starter, type: "system", subtype: "turn_duration" },
    ]),
  );
  const clone = join(profile, "clone-of-alpha");
  const worktree = join(profile, "alpha-fix");
  await mkdir(clone);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd, stdio: "ignore" },
    );
  git(repo, "init", "-q");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "commit", "-q", "--allow-empty", "-m", "Start");
  git(repo, "worktree", "add", "-q", worktree);
  git(clone, "init", "-q");
  // What a git run in the clone would do.
  const ran = join(profile, "git-ran-in-the-clone");
  const hook = join(profile, "fsmonitor.sh");
  await writeFile(hook, `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
  git(clone, "config", "core.fsmonitor", hook);
  await writeFile(join(clone, "ruler.ts"), "what the disk holds\n");

  const common = { sessionId: CHAT_ID, cwd: repo };
  const call = (n: number, name: string, input: object, result: object) => [
    {
      ...common,
      type: "assistant",
      uuid: `a-309-${n}`,
      timestamp: at(100 + n),
      message: {
        id: `msg_309_${n}`,
        role: "assistant",
        model: "claude-opus-5-5",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: `toolu_309_${n}`, name, input }],
      },
    },
    {
      ...common,
      type: "user",
      uuid: `r-309-${n}`,
      timestamp: at(100 + n),
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: `toolu_309_${n}`,
            content: "The file has been updated.",
          },
        ],
      },
      toolUseResult: result,
    },
  ];
  const ruler = join(clone, "ruler.ts");
  // Another repository inside the project's folder is the project's too.
  const vendored = join(repo, "vendor", "lib");
  await mkdir(vendored, { recursive: true });
  git(vendored, "init", "-q");
  await writeFile(join(vendored, "util.ts"), "export const util = 2;\n");
  await appendFile(
    transcript,
    jsonl([
      {
        ...common,
        type: "user",
        uuid: "u-309",
        timestamp: at(100),
        message: { role: "user", content: "Try it in a clone too" },
      },
      ...call(
        0,
        "Edit",
        {
          file_path: join(vendored, "util.ts"),
          old_string: "util = 1",
          new_string: "util = 2",
        },
        {},
      ),
      ...call(
        1,
        "Write",
        { file_path: join(worktree, "src/guide.ts"), content: "one\ntwo\n" },
        { type: "create", content: "one\ntwo\n", structuredPatch: [] },
      ),
      // An older CLI's, which kept nothing of the change.
      ...call(2, "NotebookEdit", { notebook_path: join(clone, "a.ipynb") }, {}),
      ...call(
        3,
        "Edit",
        { file_path: ruler, old_string: "const a", new_string: "const b" },
        {
          structuredPatch: [
            {
              oldStart: 4,
              oldLines: 1,
              newStart: 4,
              newLines: 2,
              lines: [
                "-const width = 1;",
                "+const width = 2;",
                "+const on = 1;",
              ],
            },
          ],
        },
      ),
      {
        ...common,
        type: "assistant",
        uuid: "a-309-end",
        timestamp: at(110),
        message: {
          id: "msg_309_end",
          role: "assistant",
          model: "claude-opus-5-5",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "Tried in the clone." }],
        },
      },
      {
        ...common,
        type: "system",
        subtype: "turn_duration",
        timestamp: at(110),
      },
    ]),
  );
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
  });
  try {
    const page = await app.firstWindow();
    await stubLinkPreviews(app);
    await switchTo(page, "Alpha");
    await pullClaude(page);
    await openSessions(page);
    const open = (title: string) =>
      page
        .getByRole("button", { name: claudeRowName(title), exact: true })
        .click();
    // On the page: no line, nor its room, and nothing is read for one.
    const asked = await countSessionFiles(app);
    await open(TITLE);
    const main = page.getByRole("main");
    await expect(main.getByText("Tried in the clone.")).toBeVisible();
    await page.waitForTimeout(1_000);
    await expect(page.locator("[data-session-files]")).toHaveCount(0);
    expect(await asked()).toBe(0);
    await main.getByRole("button", { name: "This session's details" }).click();
    await main.getByRole("tab", { name: "Activity" }).click();
    // Its details have the same five, each once: the project's first, as they
    // were, then every other folder's under its name, which unfold here.
    const changes = main
      .getByRole("complementary")
      .getByRole("region", { name: "Changes", exact: true });
    const summary = changes.locator("button[aria-controls]").first();
    await expect(summary.locator("..")).toHaveText(/^Changes\+\d+−\d+5$/);
    await expect(changes.getByText("util.ts")).toHaveCount(1);
    await expect(changes.getByText("login.spec.ts")).toHaveCount(1);
    await expect(changes.getByRole("heading")).toHaveText([
      /^clone-of-alpha/,
      /^alpha-fix/,
    ]);
    const own = changes.getByRole("button", { name: /^What changed in / });
    await expect(own).toHaveCount(3);
    const elsewhere = changes.getByRole("region", {
      name: "clone-of-alpha",
      exact: true,
    });
    await elsewhere
      .getByRole("button", { name: /^What changed in ruler\.ts/ })
      .click();
    await expect(
      elsewhere.getByRole("region", { name: "What changed in ruler.ts" }),
    ).toContainText("const width = 2;");
    // Folded with the group.
    await summary.click();
    await expect(own.first()).toBeHidden();
    await summary.click();
    await expect(own.first()).toBeVisible();

    // Closed, it reads nothing more, also when the chat edits again.
    await main.getByRole("button", { name: "This session's details" }).click();
    await expect(changes).toHaveCount(0);
    const before = await asked();
    expect(before).toBeGreaterThan(0);
    await page.waitForTimeout(1_500);
    expect(await asked()).toBe(before);

    // A chat that edited nothing has no such group.
    await open(LONG_TITLE);
    await main.getByRole("button", { name: "This session's details" }).click();
    await expect(
      main
        .getByRole("complementary")
        .getByRole("region", { name: "Repository", exact: true }),
    ).toBeVisible();
    await expect(changes).toHaveCount(0);
    await main.getByRole("button", { name: "This session's details" }).click();

    await main.getByRole("button", { name: `Open “${TITLE}”` }).click();
    const chat = page
      .getByRole("complementary", { name: /^Side panel/ })
      .getByRole("region", { name: `Claude — ${TITLE}` });
    // The folder edited last, and how many more there are.
    const line = chat.locator("[data-session-files]");
    await expect(line).toHaveAccessibleName(
      "5 files edited, 6 added, 3 removed, in clone-of-alpha and 2 more",
    );
    await expect(line).toHaveAttribute("aria-expanded", "false");
    await line.click();
    const list = page.getByRole("dialog", {
      name: "Files this session edited",
    });
    await expect(list.getByRole("heading")).toHaveText([
      /^clone-of-alpha/,
      /^alpha-fix/,
      new RegExp(`^${basename(repo)}`),
    ]);
    const rows = (folder: string) =>
      list
        .getByRole("region", { name: folder, exact: true })
        .getByRole("button", { name: /^What changed in / });
    await expect(rows("clone-of-alpha")).toHaveCount(2);
    await expect(rows("alpha-fix")).toHaveAccessibleName(
      "What changed in src/guide.ts, new file, 2 lines added",
    );
    await expect(rows(basename(repo))).toHaveCount(2);
    await expect(rows(basename(repo)).nth(1)).toHaveAccessibleName(
      "What changed in tests/login.spec.ts, 1 line added, 1 line removed",
    );
    await expect(list).toContainText(
      "Files changed through the shell are not listed. The lines of 1 file are not recorded.",
    );

    // The clone's: the recorded lines, never the file, and no way to it.
    await rows("clone-of-alpha").first().click();
    const diff = list.getByRole("region", { name: "What changed in ruler.ts" });
    await expect(diff).toContainText("const width = 2;");
    await expect(list.getByText("Outside this project")).toBeVisible();
    await expect(list).not.toContainText("what the disk holds");
    await expect(
      list.getByRole("button", { name: "Open in Files" }),
    ).toHaveCount(0);
    await rows(basename(repo)).first().click();
    // Not committed in the project's own repository.
    await expect(
      list.getByRole("button", { name: "Open in Changes" }),
    ).toBeVisible();
    // One nothing was recorded of says so.
    await rows("clone-of-alpha").nth(1).click();
    await expect(
      list.getByText(
        "This conversation did not keep what changed in the file.",
      ),
    ).toBeVisible();
    // The page asks by the ids it was given: no other path is answered.
    const refused = await page.evaluate(
      async ({ id, paths }) => {
        const { conversation } = (
          window as unknown as {
            desktop: { conversation: DesktopConversationApi };
          }
        ).desktop;
        return Promise.all(
          paths.map((path) =>
            conversation.sessionFileDiff("ws-alpha", id, null, path).then(
              () => "answered",
              (reason: Error) => reason.message,
            ),
          ),
        );
      },
      {
        id: CHAT_ID,
        paths: [hook, "/etc/hosts", "../clone-of-alpha/ruler.ts"],
      },
    );
    for (const reason of refused) expect(reason).toMatch(/did not edit/);
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    expect(existsSync(ran)).toBe(false);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

/**
 * FE-311: a chat's details list what it edited for every kind of chat. One
 * that worked in its project alone looks as it did; Antigravity, whose edits
 * only Lanework's own log has, gets the group too.
 */
test("FE-311: the details of a chat list the files it edited, an Antigravity one's too", async () => {
  test.setTimeout(60_000);
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  const { profile, home, repo, agentHome } = await seedProfile(plane.origin);
  await seedChat(agentHome, repo);
  const clone = join(profile, "clone-of-alpha");
  await mkdir(clone);
  for (const cwd of [repo, clone])
    execFileSync("git", ["init", "-q"], { cwd, stdio: "ignore" });
  const agy = "77777777-2222-4333-8444-555555555555";
  const logs = join(home, "antigravity", "conversations");
  await mkdir(logs, { recursive: true });
  const outside = join(clone, "ruler.ts");
  await writeFile(
    join(logs, `${agy}.jsonl`),
    jsonl([
      { v: 1, folder: repo, project: "ws-alpha", at: at(0) },
      {
        turn: {
          role: "user",
          id: "agy-u",
          text: "Measure it",
          attachments: [],
          at: at(1),
        },
      },
      {
        turn: {
          role: "assistant",
          id: "agy-a",
          blocks: [{ type: "text", text: "Measured in both." }],
          model: null,
          usage: null,
          at: at(2),
          endedAt: at(3),
          open: false,
          files: [
            { path: "src/size.ts", op: "added", added: 2, removed: 0 },
            { path: outside, op: "modified", added: 1, removed: 1 },
          ],
        },
        diffs: {
          "src/size.ts": {
            patch: "@@ -0,0 +1,2 @@\n+one\n+two\n",
            numbered: true,
            partial: false,
            cut: false,
            file: join(repo, "src/size.ts"),
          },
          [outside]: {
            patch: "@@ -4,1 +4,1 @@\n-const a = 1;\n+const a = 2;\n",
            numbered: true,
            partial: false,
            cut: false,
            file: outside,
          },
        },
      },
    ]),
  );
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
  });
  try {
    const page = await app.firstWindow();
    await stubLinkPreviews(app);
    await switchTo(page, "Alpha");
    await pullClaude(page);
    await openSessions(page);
    const main = page.getByRole("main");
    const changes = main
      .getByRole("complementary")
      .getByRole("region", { name: "Changes", exact: true });
    const show = async () => {
      await main
        .getByRole("button", { name: "This session's details" })
        .click();
      await main.getByRole("tab", { name: "Activity" }).click();
    };
    await page
      .getByRole("button", { name: claudeRowName(TITLE), exact: true })
      .click();
    await show();
    // One file, once, opened as before: no folder's name, nothing unfolds.
    await expect(changes.getByText("login.spec.ts")).toHaveCount(1);
    await page.waitForTimeout(1_000);
    await expect(changes.getByRole("listitem")).toHaveCount(1);
    await expect(changes.getByRole("heading")).toHaveCount(0);
    await expect(
      changes.getByRole("button", { name: /^What changed in / }),
    ).toHaveCount(0);

    await page.goto(`app://lanework/w/alpha/agents/chat/${agy}`);
    await expect(main.getByText("Measured in both.")).toBeVisible();
    await show();
    await expect(changes.getByRole("listitem")).toHaveCount(2);
    await expect(
      changes.getByRole("button", { name: /^What changed in / }).first(),
    ).toHaveAccessibleName(
      "What changed in src/size.ts, new file, 2 lines added",
    );
    await expect(changes.getByRole("heading")).toHaveText([/^clone-of-alpha/]);
    await changes
      .getByRole("button", { name: /^What changed in ruler\.ts/ })
      .click();
    await expect(
      changes.getByRole("region", { name: "What changed in ruler.ts" }),
    ).toContainText("const a = 2;");
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("git's line counts are read again when an agent ends its turn", async () => {
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", board);
  const { profile, home, repo, agentHome } = await seedProfile(plane.origin);
  execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
  const transcript = await seedChat(agentHome, repo);
  const app = await boot(profile, home, plane.origin, {
    LANEWORK_TEST_AGENT_HOME: agentHome,
    LANEWORK_CLAUDE_BIN: await claudeStandIn(
      profile,
      transcript,
      join(profile, "claude-args.log"),
    ),
  });
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await pullClaude(page);
    await openSessions(page);
    await page
      .getByRole("button", { name: claudeRowName(TITLE), exact: true })
      .click();
    const chat = page.getByRole("region", { name: `Claude — ${TITLE}` });
    const box = chat.getByRole("textbox", { name: "Message Claude" });
    await box.fill("ping");
    const commits = page.getByRole("link", { name: /^Commits/ });
    const before = await commits.innerText();

    // Nothing watches the folder: a file alone changes no count.
    await writeFile(join(repo, "made-by-the-turn.txt"), "one\ntwo\n");
    await page.waitForTimeout(1_000);
    expect(await commits.innerText()).toBe(before);
    await chat.getByRole("button", { name: "Send", exact: true }).click();
    await expect(chat.getByText("pong", { exact: true })).toBeVisible();
    await expect(commits).toContainText("+2");
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("V6: a long conversation stays responsive", async () => {
  test.setTimeout(90_000);
  const PROMPTS = 300;
  const { page, row, chat, repo, transcript, close } = await openLong(PROMPTS);
  try {
    const started = Date.now();
    await row.click();
    const lastReply = chat.getByText(`Answer number ${PROMPTS}.`, {
      exact: true,
    });
    await expect(lastReply).toBeInViewport({ timeout: 5_000 });
    const opened = Date.now() - started;
    console.log(`V6: ${PROMPTS * 2} turns, last reply in view in ${opened} ms`);
    expect(opened).toBeLessThan(5_000);
    // NOTE: Main sends only the newest window of turns; older ones page in
    // by "Load earlier turns", so the page never holds all 600 at once.
    const WINDOW = CONVERSATION_WINDOW_TURNS * 2;
    const turns = page.locator("[data-turn]");
    await expect(turns).toHaveCount(WINDOW);

    // An early turn of the window, marked — the same element after a re-read.
    const early = `long-a-${PROMPTS - CONVERSATION_WINDOW_TURNS + 2}`;
    await page.evaluate((id) => {
      const node = document.querySelector(`[data-turn="${id}"]`);
      if (!node) throw new Error(`no turn ${id}`);
      node.setAttribute("data-marked", "yes");
      (window as unknown as { __marked: Element }).__marked = node;
    }, early);

    // One more turn written: main's watcher re-reads, the turn appears.
    await appendTurn(transcript, repo);
    const appended = chat.getByText("The appended reply.", { exact: true });
    await expect(appended).toBeAttached({ timeout: 10_000 });
    const held = await turns.count();
    expect(held).toBeGreaterThanOrEqual(WINDOW);
    expect(held).toBeLessThanOrEqual(WINDOW + 2);
    expect(
      await page.evaluate((id) => {
        const node = document.querySelector(`[data-turn="${id}"]`);
        return {
          marked: node?.getAttribute("data-marked") ?? null,
          same: node === (window as unknown as { __marked: Element }).__marked,
        };
      }, early),
    ).toEqual({ marked: "yes", same: true });

    // To the top, then back to the end by ⌄.
    const down = chat.getByRole("button", { name: "Scroll to the end" });
    await chat
      .locator(".overflow-y-auto")
      .first()
      .evaluate((node) => {
        node.scrollTop = 0;
      });
    await expect(
      chat.getByText(
        `Question number ${PROMPTS - CONVERSATION_WINDOW_TURNS + 2}`,
        { exact: true },
      ),
    ).toBeInViewport();
    // Older turns page in on demand, and the reader keeps their place.
    const earlier = chat.getByRole("button", { name: "Load earlier turns" });
    await expect(earlier).toBeVisible();
    await earlier.click();
    await expect.poll(() => turns.count()).toBeGreaterThan(held);
    await expect(down).toBeVisible();
    await down.click();
    await expect(appended).toBeInViewport();
    await expect(down).toHaveCount(0);
  } finally {
    await close();
  }
});

/**
 * ⚠️ Fails on the FE-62 build this was written against: the composer mounts
 * after the first read (its settings load on their own), the scroller loses
 * its height, and the scroll event that follows finds the reader ~50–130 px
 * from the end — so the view opens with ⌄ showing and does not follow a new
 * turn. `conversation-view.tsx` observes only the content's size, not the
 * scroller's.
 */
test("V6: a long conversation opens at its end and follows a new turn", async () => {
  test.setTimeout(60_000);
  const { row, chat, repo, transcript, close } = await openLong(60, {
    installed: true,
  });
  try {
    await row.click();
    await expect(
      chat.getByText("Answer number 60.", { exact: true }),
    ).toBeInViewport();
    await expect(
      chat.getByRole("textbox", { name: "Message Claude" }),
    ).toBeVisible();
    // Settled at the end: nothing below to scroll to.
    const down = chat.getByRole("button", { name: "Scroll to the end" });
    await expect(down).toHaveCount(0);
    await appendTurn(transcript, repo);
    await expect(
      chat.getByText("The appended reply.", { exact: true }),
    ).toBeInViewport({ timeout: 10_000 });
    await expect(down).toHaveCount(0);
  } finally {
    await close();
  }
});

/**
 * FE-263: the first find in a long chat drew every undrawn turn in one go and
 * froze the window. Counted in turns per frame, not in milliseconds, so a slow
 * machine does not fail it.
 */
test("FE-263: find reaches an early turn without drawing the whole chat at once", async () => {
  test.setTimeout(60_000);
  const PROMPTS = 300;
  const { page, row, chat, close } = await openLong(PROMPTS);
  try {
    await row.click();
    await expect(
      chat.getByText(`Answer number ${PROMPTS}.`, { exact: true }),
    ).toBeInViewport();
    await page.keyboard.press("ControlOrMeta+f");
    const find = chat.getByRole("searchbox", { name: "Find in chat" });
    await expect(find).toBeFocused();

    // The most turns added between two frames, from here on.
    await page.evaluate(() => {
      const count = () => document.querySelectorAll("[data-turn]").length;
      const seen = window as unknown as { __mostDrawn: number };
      seen.__mostDrawn = 0;
      let last = count();
      const look = () => {
        const now = count();
        seen.__mostDrawn = Math.max(seen.__mostDrawn, now - last);
        last = now;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });

    await find.fill("Answer number 1.");
    await expect(
      chat.getByText("Answer number 1.", { exact: true }),
    ).toBeInViewport({ timeout: 10_000 });
    const most = await page.evaluate(
      () => (window as unknown as { __mostDrawn: number }).__mostDrawn,
    );
    // Something was drawn, and never more than a batch or so of it at once.
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(200);
  } finally {
    await close();
  }
});

// The agents running in every project, on the bottom bar (FE-277): the count
// follows a turn in another project, a row opens that chat there, and
// stopping idle agents ends their processes, not the conversations. A working
// row says what it does now, there and above its conductor's composer (FE-299).
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";

import type { DesktopConversationApi } from "../shared/conversation";
import type { DesktopApi } from "../shared/desktop";
import { dictationChannels } from "../shared/dictation";
import { notificationChannels } from "../shared/notifications";
import type { Project } from "../shared/projects";
import { countSessionFiles } from "./agent-fixtures";
import {
  chooseProject,
  launchEnv,
  removeProfile,
  type StubCard,
  seedCredential,
  startStubPlane,
} from "./auth-fixtures";
import { electron } from "./electron";

test.skip(process.platform === "win32", "These drive a POSIX process tree.");

const projects: Project[] = ["alpha", "beta"].map((slug) => ({
  id: `ws-${slug}`,
  slug,
  name: slug === "alpha" ? "Alpha" : "Beta",
  path: null,
  baseBranch: null,
}));

const board = {
  columns: [{ key: "todo", name: "To-Do", role: "start" }],
  cards: [
    {
      id: "card-1",
      revision: 1,
      title: "Layout ruler",
      body: "",
      columnKey: "todo",
      categoryKey: "frontend",
      taskId: "FE-01",
      priority: "medium",
      tags: [],
      rank: "V",
      createdAt: null,
      updatedAt: null,
      checklist: ["V1", "V2", "V3"].map((key, index) => ({
        key,
        section: "verify",
        text: `Check ${key}`,
        checked: index === 0,
        checkedAt: null,
        note: null,
      })),
    },
  ] satisfies StubCard[],
};

/**
 * A stand-in `claude` that answers every turn with "pong": at once, or after
 * `slow <ms>`; `ask` waits for a permission first; `follow the steps` makes the
 * tool calls the test writes to `steps.jsonl`, each until the next is written
 * (a sub-agent's names its `transcript`; one `late` is answered that many ms
 * before the transcript has it), and `delegate` starts such a session as a
 * conductor does. Each launch logs
 * its pid, its conversation and whether it resumed one; each Stop is a line of
 * `interrupts.log`.
 */
async function claudeStandIn(profile: string, log: string): Promise<string> {
  const file = join(profile, "claude-stand-in.cjs");
  const script = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (!args.includes("-p")) {
  process.stdout.write("9.9.9 (Claude Code)\\n");
  process.exit(0);
}
const valueOf = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const id = valueOf("--session-id") || valueOf("--resume");
const cwd = process.cwd();
const dir = join(${JSON.stringify(join(profile, "agent-home"))}, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
fs.mkdirSync(dir, { recursive: true });
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, id, resumed: args.includes("--resume") }) + "\\n");
const out = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const answers = new Map();
out({ type: "system", subtype: "init", session_id: id, cwd, permissionMode: "default", tools: [] });
const stepAt = async (at) => {
  for (;;) {
    let lines = [];
    try { lines = fs.readFileSync(${JSON.stringify(join(profile, "steps.jsonl"))}, "utf8").split("\\n"); } catch {}
    if (at < lines.length - 1) return JSON.parse(lines[at]);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
const delegate = async () => {
  const config = JSON.parse(valueOf("--mcp-config")).mcpServers.lanework_control;
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  for (const [name, value] of Object.entries(config.env))
    env[name] = value.replace(/\\$\\{(\\w+):-\\}/g, (_, key) => process.env[key] || "");
  const server = require("node:child_process").spawn(config.command, config.args, { env, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  let read = "";
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (chunk) => {
    read += chunk;
    for (let at = read.indexOf("\\n"); at >= 0; at = read.indexOf("\\n")) {
      const answer = JSON.parse(read.slice(0, at));
      read = read.slice(at + 1);
      waiting.get(answer.id)?.(answer);
    }
  });
  const ask = (rpc, method, params) => new Promise((resolve) => {
    waiting.set(rpc, resolve);
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: rpc, method, params }) + "\\n");
  });
  await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stand-in", version: "1" } });
  await ask(2, "tools/call", { name: "sessions_start", arguments: { title: "Layout ruler", prompt: "Please follow the steps", userAccess: true } });
  server.kill();
};
const turn = async (message) => {
  const content = message.message.content;
  const text = typeof content === "string" ? content : content.map((part) => part.text || "").join("");
  const line = (rest) => ({ uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: id, cwd, ...rest });
  const keep = (row) => fs.appendFileSync(join(dir, id + ".jsonl"), JSON.stringify(row) + "\\n");
  const user = line({ type: "user", message: { role: "user", content } });
  keep(user);
  out({ ...user, session_id: id, isReplay: true });
  const slow = /slow (\\d+)/.exec(text);
  await new Promise((resolve) => setTimeout(resolve, slow ? Number(slow[1]) : 50));
  if (/\\bdelegate\\b/.test(text)) await delegate();
  if (/follow the steps/.test(text)) {
    for (let at = 0; ; at++) {
      const step = await stepAt(at);
      if (step.done) break;
      const tool = "toolu_" + randomUUID();
      const { transcript, late, ...made } = step;
      const say = line({ type: "assistant", message: { id: "msg_" + randomUUID(), role: "assistant", content: [{ type: "tool_use", id: tool, ...made }] } });
      keep(say);
      out({ ...say, session_id: id });
      if (transcript) out({ type: "system", subtype: "task_started", task_id: transcript, tool_use_id: tool, session_id: id });
      await stepAt(at + 1);
      const result = line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content: "ok" }] } });
      if (late) setTimeout(keep, late, result);
      else keep(result);
      out({ ...result, session_id: id });
    }
  }
  if (/\\bask\\b/.test(text)) {
    const request = "ask-" + randomUUID();
    const answered = new Promise((resolve) => answers.set(request, resolve));
    out({ type: "control_request", request_id: request, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo hi" } } });
    await answered;
  }
  const reply = line({ type: "assistant", message: { id: "msg_" + randomUUID(), role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "pong to " + text }] } });
  keep(reply);
  keep(line({ type: "system", subtype: "turn_duration" }));
  out({ ...reply, session_id: id });
  out({ type: "result", subtype: "success", is_error: false, result: "pong", session_id: id });
};
let queue = Promise.resolve();
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let at = buffer.indexOf("\\n"); at >= 0; at = buffer.indexOf("\\n")) {
    const text = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (!text.trim()) continue;
    const message = JSON.parse(text);
    if (message.type === "control_request" && message.request.subtype === "interrupt")
      fs.appendFileSync(${JSON.stringify(join(profile, "interrupts.log"))}, id + "\\n");
    if (message.type === "control_request")
      out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    else if (message.type === "control_response") answers.get(message.response.request_id)?.();
    else if (message.type === "user") queue = queue.then(() => turn(message));
  }
});
process.stdin.on("end", () => process.exit(0));
`;
  await writeFile(file, script, { mode: 0o755 });
  return file;
}

const settings = {
  model: "claude-opus-5-5",
  effort: "medium",
  fast: false,
  permission: "manual",
} as const;

/** Start a chat in `project` as the new-conversation page does. */
const start = (page: Page, project: string, text: string) =>
  page.evaluate(
    async (request) => {
      const { desktop } = window as unknown as {
        desktop: { conversation: DesktopConversationApi };
      };
      return (await desktop.conversation.start(request)).conversation;
    },
    { project, text, attachments: [], settings: { ...settings } },
  );

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The app over two linked projects, with the stand-in as its `claude`. */
async function open() {
  const plane = await startStubPlane({ projects });
  for (const project of projects) plane.setBoard(project.id as string, board);
  const profile = await mkdtemp(join(tmpdir(), "lanew-agents-"));
  const home = join(profile, "home");
  const agentHome = join(profile, "agent-home");
  await mkdir(home, { recursive: true });
  await mkdir(join(agentHome, ".claude", "projects"), { recursive: true });
  await seedCredential(home, plane.origin);
  const previous = process.env.LANEWORK_HOME;
  process.env.LANEWORK_HOME = home;
  for (const { slug } of projects) {
    await mkdir(join(profile, slug));
    await writeFolders(
      {
        machineId: "test-machine",
        userId: "test-user",
        apiUrl: plane.origin,
        name: "test-machine",
        secret: "lw_mch_test-secret",
        owner: null,
      } satisfies MachineRecord,
      slug,
      [await realpath(join(profile, slug))],
    );
  }
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;

  const log = join(profile, "claude.log");
  const launches = async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { pid: number; id: string; resumed: boolean },
      );
  const app = await electron.launch({
    args: [join(import.meta.dirname, "..")],
    env: {
      ...launchEnv({ profile, home, apiUrl: plane.origin }),
      LANEWORK_TEST_AGENT_HOME: agentHome,
      LANEWORK_CLAUDE_BIN: await claudeStandIn(profile, log),
      LANEWORK_TERMINAL_AGENTS: "claude",
    },
  });
  return {
    app,
    profile,
    plane,
    launches,
    /** The conversations whose turn was told to stop, one entry for each Stop. */
    stops: async () =>
      (await readFile(join(profile, "interrupts.log"), "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean),
    /** The next call of the session that follows the steps. */
    step: (
      call:
        | { name: string; input: object; transcript?: string; late?: number }
        | { done: true },
    ) => appendFile(join(profile, "steps.jsonl"), `${JSON.stringify(call)}\n`),
    close: async () => {
      await app.close();
      await plane.close();
      await removeProfile(profile);
    },
  };
}

test("the bar counts the agents of every project, opens them and stops the idle ones", async () => {
  test.setTimeout(90_000);
  const { app, launches, close } = await open();
  try {
    const page = await app.firstWindow();
    await chooseProject(page, "Alpha");
    const strip = page.getByTestId("running-agents");
    const details = page.getByTestId("running-agents-details");
    const row = (title: string) =>
      page.getByTestId("running-agent").filter({ hasText: title });
    const says = (summary: string) =>
      expect(strip).toHaveAccessibleName(`Running agents: ${summary}`);
    await expect(page.getByRole("button", { name: "Reports" })).toBeVisible();
    await expect(strip).toHaveCount(0);

    // A turn in the project that is not on screen, from start to end.
    const other = await start(page, "ws-beta", "Fix the flake slow 1500");
    await says("1 working, 0 idle");
    await expect(strip).toHaveText("1");
    await says("0 working, 1 idle");
    await expect(strip).toHaveText("0");

    const plain = await start(page, "ws-alpha", "Write the notes");
    const kept = await start(page, "ws-alpha", "Keep this one");
    await says("0 working, 3 idle");
    await page.evaluate(async (id) => {
      const { desktop } = window as unknown as {
        desktop: { conversation: DesktopConversationApi };
      };
      await desktop.conversation.keep("ws-alpha", id, true);
    }, kept);
    const asks = await start(page, "ws-beta", "Please ask first");
    await says("0 working, 3 idle, 1 needs you");

    // Who waits comes first; only an idle agent has a stop button.
    await strip.click();
    const rows = page.getByTestId("running-agent");
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toContainText("Needs you");
    await expect(rows.first()).toContainText("Beta");
    await expect(
      rows.first().getByRole("button", { name: /^Stop/ }),
    ).toHaveCount(0);
    await expect(row("Write the notes")).toContainText(/\d+(\.\d)? MB/);

    // One, then every idle one but the chat set to Keep running.
    const pidOf = async (id: string) =>
      (await launches()).filter((entry) => entry.id === id).at(-1)?.pid ?? 0;
    const [otherPid, plainPid] = [await pidOf(other), await pidOf(plain)];
    await row("Fix the flake").getByRole("button", { name: /^Stop/ }).click();
    await expect.poll(() => alive(otherPid)).toBe(false);
    await says("0 working, 2 idle, 1 needs you");
    await details.getByRole("button", { name: "Stop 1 idle" }).click();
    await expect.poll(() => alive(plainPid)).toBe(false);
    await says("0 working, 1 idle, 1 needs you");
    expect(alive(await pidOf(kept))).toBe(true);
    expect(alive(await pidOf(asks))).toBe(true);

    // A stopped chat answers its next message, in a process that resumed it.
    await page.evaluate(
      async (request) => {
        const { desktop } = window as unknown as {
          desktop: { conversation: DesktopConversationApi };
        };
        await desktop.conversation.send(request);
      },
      {
        project: "ws-beta",
        conversation: other,
        text: "Are you back?",
        attachments: [],
        settings: { ...settings },
      },
    );
    await says("0 working, 2 idle, 1 needs you");
    const back = (await launches()).filter((entry) => entry.id === other);
    expect(back.map((entry) => entry.resumed)).toEqual([false, true]);

    // Its row opens it, in its own project.
    await row("Fix the flake").getByRole("button").first().click();
    await expect(page).toHaveURL(new RegExp(`/w/beta/agents/chat/${other}$`));
    await expect(details).toHaveCount(0);
    await expect(page.getByText("pong to Are you back?")).toBeVisible();
  } finally {
    await close();
  }
});

/**
 * A chat of the side panel's own, told to follow the steps: the one kind that
 * has the line of files (FE-311).
 */
async function followBeside(page: Page) {
  // ⚠️ ⌘T is heard once the project is open, which its sidebar shows.
  await expect(
    page.getByRole("button", { name: /^Switch project/ }),
  ).toBeVisible();
  await page.locator("body").press("ControlOrMeta+t");
  await page.getByTestId("side-pane-tile-side-chat").click();
  const pane = page.getByRole("complementary", { name: /^Side panel/ });
  const field = pane.getByRole("textbox", { name: /^Message/ });
  await field.fill("Please follow the steps");
  await field.press("Enter");
  return { pane, line: pane.locator("[data-session-files]") };
}

test("FE-309: a working session's chat in the side panel follows the files it edits, its sub-agent's too, and asks nothing when idle or unseen", async () => {
  test.setTimeout(60_000);
  const { app, step, profile, launches, close } = await open();
  try {
    const page = await app.firstWindow();
    await chooseProject(page, "Alpha");
    const asked = await countSessionFiles(app);
    /** Nothing is asked for as long as an ask could be held back, twice. */
    const quiet = async () => {
      // A turn's end asks twice: at once, and when its transcript is written,
      // which waits a second after the first. About 1.3 s in all.
      await page.waitForTimeout(2_000);
      const before = await asked();
      await page.waitForTimeout(2_200);
      expect(await asked()).toBe(before);
    };

    const { pane, line } = await followBeside(page);
    // Its own clone, outside of every project.
    const clone = join(profile, "clone");
    await mkdir(join(clone, ".git"), { recursive: true });
    const edit = (path: string, text: string) =>
      step({
        name: "Edit",
        input: {
          file_path: join(clone, path),
          old_string: "a",
          new_string: text,
        },
      });
    const look = () => step({ name: "Bash", input: { command: "ls" } });
    await look();
    await expect(line).toHaveCount(0);
    // Asked for once the chat is read, however long that took.
    await expect.poll(asked).toBeGreaterThan(0);
    await quiet();

    // Listed once the edit went through, within a few seconds.
    await edit("ruler.ts", "b\nc");
    await look();
    await expect(line).toHaveAccessibleName(
      "1 file edited, 2 added, 1 removed, in clone",
      { timeout: 3_000 },
    );
    // The one edited now is marked, until the agent does something else.
    await line.click();
    const list = page.getByRole("dialog", {
      name: "Files this session edited",
    });
    const row = list.getByRole("button", {
      name: /^What changed in ruler\.ts/,
    });
    await expect(row).not.toHaveAccessibleName(/being edited now/);
    await edit("ruler.ts", "d");
    await expect(row).toHaveAccessibleName(/being edited now$/);
    await look();
    await expect(row).not.toHaveAccessibleName(/being edited now/);
    await page.keyboard.press("Escape");
    await quiet();

    // Behind another tab nobody sees it, until its own is chosen again.
    await pane.getByTestId("side-pane-new-tab").click();
    await page.waitForTimeout(1_200);
    const covered = await asked();
    await edit("guide.ts", "b");
    await look();
    await page.waitForTimeout(2_000);
    expect(await asked()).toBe(covered);
    await pane.getByRole("tab").first().click();
    await expect(line).toHaveAccessibleName(/^2 files edited/);

    // Its sub-agent's edits, which the chat itself does not show.
    const chat = (await launches()).at(-1)?.id ?? "";
    const subagents = join(
      profile,
      "agent-home",
      ".claude",
      "projects",
      (await realpath(join(profile, "alpha"))).replace(/[^A-Za-z0-9]/g, "-"),
      chat,
      "subagents",
    );
    await mkdir(subagents, { recursive: true });
    await writeFile(
      join(subagents, "agent-abc123.meta.json"),
      JSON.stringify({ agentType: "worker", description: "Write the notes" }),
    );
    const sub = join(subagents, "agent-abc123.jsonl");
    const sidechain = { isSidechain: true, cwd: clone };
    const row1 = (message: object) =>
      `${JSON.stringify({
        ...sidechain,
        type: "content" in message && "role" in message ? message.role : "user",
        timestamp: new Date().toISOString(),
        message,
      })}\n`;
    await writeFile(sub, row1({ role: "user", content: "Write the notes" }));
    await step({
      name: "Agent",
      input: { description: "Write the notes", subagent_type: "worker" },
      transcript: "abc123",
    });
    const worker = pane
      .getByTestId("chat-foot")
      .getByRole("button", { name: /worker: Write the notes/ });
    await expect(worker).toBeVisible();
    await appendFile(
      sub,
      row1({
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "toolu_sub",
            name: "Write",
            input: { file_path: join(clone, "notes.md"), content: "one\ntwo" },
          },
        ],
      }) +
        row1({
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_sub",
              content: "File created successfully",
            },
          ],
        }),
    );
    await expect(line).toHaveAccessibleName(/^3 files edited/);
    // The sub-agent's own chat has its own alone.
    await worker.click();
    await expect(
      pane
        .getByRole("region", { name: /^Sub-agent — / })
        .locator("[data-session-files]"),
    ).toHaveAccessibleName("1 file edited, 2 added, in clone");

    await pane.getByRole("tab").first().click();
    await expect(line).toHaveAccessibleName(/^3 files edited/);
    // Its own ask, on coming back, holds the one for the turn's end no more.
    await quiet();
    await step({ done: true });
    await expect(
      page.getByText("pong to Please follow the steps"),
    ).toBeVisible();
    await quiet();

    // FE-311: on the page the same chat has no line, and nothing asks for one.
    await page.goto(`app://lanework/w/alpha/agents/chat/${chat}`);
    await expect(
      page.getByRole("main").getByText("pong to Please follow the steps"),
    ).toBeVisible();
    const before = await asked();
    await page.waitForTimeout(1_500);
    await expect(page.locator("[data-session-files]")).toHaveCount(0);
    expect(await asked()).toBe(before);
  } finally {
    await close();
  }
});

/** A chat that follows the steps, in the side panel, and what makes its steps. */
async function editing({
  app,
  step,
  profile,
}: Awaited<ReturnType<typeof open>>) {
  const page = await app.firstWindow();
  await chooseProject(page, "Alpha");
  const { line } = await followBeside(page);
  return {
    page,
    line,
    edit: (path: string, from: number, more: { late?: number } = {}) =>
      step({
        name: "Edit",
        input: {
          file_path: join(profile, "alpha", path),
          old_string: `width = ${from}`,
          new_string: `width = ${from + 1}`,
        },
        ...more,
      }),
    look: () => step({ name: "Bash", input: { command: "ls" } }),
  };
}

test("FE-309: an edit the transcript has only later is listed, with no other to follow", async () => {
  test.setTimeout(60_000);
  const opened = await open();
  try {
    const { page, line, edit, look } = await editing(opened);
    // Long enough open that nothing holds the next ask back.
    await look();
    await page.waitForTimeout(2_500);
    // Shown in the chat first, and written down while nothing else happens.
    await edit("guide.ts", 1, { late: 700 });
    await look();
    await expect(line).toHaveAccessibleName(/^1 file edited/);
    await opened.step({ done: true });
  } finally {
    await opened.close();
  }
});

test("FE-309: an open diff follows the file when its counts stay the same", async () => {
  test.setTimeout(60_000);
  const opened = await open();
  try {
    const { page, line, edit, look } = await editing(opened);
    await edit("ruler.ts", 1);
    await look();
    await expect(line).toHaveAccessibleName(/^1 file edited, 1 added, 1 rem/);
    await line.click();
    const list = page.getByRole("dialog", {
      name: "Files this session edited",
    });
    const row = list.getByRole("button", {
      name: "What changed in ruler.ts, 1 line added, 1 line removed",
    });
    await row.click();
    const diff = list.getByRole("region", { name: "What changed in ruler.ts" });
    await expect(diff).toContainText("width = 2");
    await edit("ruler.ts", 2);
    await look();
    await expect(diff).toContainText("width = 3");
    await expect(diff).not.toContainText("width = 2");
    await expect(row).toBeVisible();
    await opened.step({ done: true });
  } finally {
    await opened.close();
  }
});

test("FE-303: a running sub-agent in the list opens its chat, and its own tab beside it, in its own project", async () => {
  test.setTimeout(60_000);
  const { app, step, profile, close } = await open();
  try {
    const page = await app.firstWindow();
    await chooseProject(page, "Alpha");
    const chat = await start(page, "ws-beta", "Please follow the steps");
    const subagents = join(
      profile,
      "agent-home",
      ".claude",
      "projects",
      (await realpath(join(profile, "beta"))).replace(/[^A-Za-z0-9]/g, "-"),
      chat,
      "subagents",
    );
    await mkdir(subagents, { recursive: true });
    await writeFile(
      join(subagents, "agent-abc123.jsonl"),
      `${JSON.stringify({ type: "user", isSidechain: true, message: { content: "Read the notes" } })}\n`,
    );
    await writeFile(
      join(subagents, "agent-abc123.meta.json"),
      JSON.stringify({ agentType: "Explore", description: "Read the notes" }),
    );
    await step({
      name: "Agent",
      input: { description: "Read the notes", subagent_type: "Explore" },
      transcript: "abc123",
    });

    const strip = page.getByTestId("running-agents");
    await expect(strip).toHaveAccessibleName(/^Running agents: 1 working/);
    await strip.click();
    const details = page.getByTestId("running-agents-details");
    const sub = details
      .getByRole("list", { name: "Sub-agents" })
      .getByRole("button");
    await expect(sub).toContainText("Explore: Read the notes");
    await sub.click();
    await expect(page).toHaveURL(new RegExp(`/w/beta/agents/chat/${chat}$`));
    await expect(details).toHaveCount(0);
    const pane = page.getByRole("complementary", { name: /^Side panel/ });
    await expect(pane.getByRole("tab")).toHaveText(["Read the notes"]);
    await expect(
      pane.getByRole("region", { name: /^Sub-agent — / }),
    ).toContainText("Read the notes");
    // Its row above the composer shows the same tab, and the chat stays.
    await pane.getByRole("button", { name: "New tab" }).click();
    await page
      .getByRole("main")
      .getByTestId("chat-foot")
      .getByRole("button", { name: /Explore: Read the notes/ })
      .click();
    await expect(pane.getByRole("tab", { selected: true })).toHaveText(
      "Read the notes",
    );
    await expect(pane.getByRole("tab")).toHaveCount(2);
    await expect(page).toHaveURL(new RegExp(`/w/beta/agents/chat/${chat}$`));
    // From the list again, with the pane over that very chat: both are seen.
    await pane.getByRole("button", { name: "Expand panel" }).click();
    await strip.click();
    await sub.click();
    await expect(
      pane.getByRole("button", { name: "Expand panel" }),
    ).toBeVisible();
    await expect(pane.getByRole("tab")).toHaveCount(2);
    await step({ done: true });
  } finally {
    await close();
  }
});

test("FE-302: a chat under the expanded pane takes no key, and asks on the island", async () => {
  test.setTimeout(60_000);
  const { app, step, stops, close } = await open();
  try {
    const page = await app.firstWindow();
    await chooseProject(page, "Alpha");
    const chat = await start(
      page,
      "ws-alpha",
      "Please follow the steps, then ask",
    );
    await page.goto(`app://lanework/w/alpha/agents/chat/${chat}`);
    const main = page.getByRole("main");
    const stop = main.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();

    const pane = page.getByRole("complementary", { name: /^Side panel/ });
    const expand = pane.getByRole("button", { name: "Expand panel" });
    const shrink = pane.getByRole("button", { name: "Shrink panel" });
    await page.locator("body").press("ControlOrMeta+t");
    await pane.getByTestId("side-pane-new-tab").click();
    await expect(pane.getByRole("tab")).toHaveCount(2);
    await expand.click();
    // Its × goes with the tab, and the focus with it: on nothing in the pane.
    await pane.getByRole("button", { name: "Close New tab" }).last().click();
    await expect(pane.getByRole("tab")).toHaveCount(1);
    await expect(page.locator("body")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+f");
    await expect(page.getByLabel("Find in chat")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(expand).toBeVisible();
    expect(await stops()).toEqual([]);
    await expect(stop).toBeVisible();

    // It asks while covered: on the island, whose Open uncovers it.
    await expand.click();
    await step({ done: true });
    const island = page.getByTestId("awaiting-island");
    await expect(island).toContainText("Claude needs permission");
    await expect(shrink).toBeVisible();
    await island.getByText("Claude needs permission").click();
    await expect(expand).toBeVisible();
    await expect(island).toHaveCount(0);
    await expect(
      main.getByRole("button", { name: "Allow", exact: true }),
    ).toBeVisible();

    // A pressed notification of this very chat uncovers it too, at the address
    // it is at already.
    await expand.click();
    await app.evaluate(
      ({ BrowserWindow }, [channel, target]) =>
        BrowserWindow.getAllWindows()[0]?.webContents.send(channel, target),
      [
        notificationChannels.open,
        { kind: "session", slug: "alpha", conversation: chat },
      ] as const,
    );
    await expect(expand).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/agents/chat/${chat}$`));

    // Seen, Esc is its own again.
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("Escape");
    await expect.poll(stops).toEqual([chat]);
  } finally {
    await close();
  }
});

test("FE-306: a chat under the expanded pane ends as one not looked at; one in the pane is seen", async () => {
  test.setTimeout(90_000);
  const { app, close } = await open();
  try {
    const page = await app.firstWindow();
    // The windows of a test are hidden, and an unsigned app shows no banner.
    await app.evaluate(({ BrowserWindow, Notification }) => {
      const titles: string[] = [];
      (globalThis as { banners?: string[] }).banners = titles;
      BrowserWindow.getFocusedWindow = () => BrowserWindow.getAllWindows()[0];
      Notification.isSupported = () => true;
      Notification.prototype.show = function () {
        titles.push(this.title);
      };
    });
    const banners = () =>
      app.evaluate(() => (globalThis as { banners?: string[] }).banners ?? []);
    await page.evaluate(() =>
      (window as unknown as { desktop: DesktopApi }).desktop.notifications.set(
        "sessions",
        "push",
      ),
    );
    await chooseProject(page, "Alpha");
    const chat = await start(page, "ws-alpha", "Notes");
    await page.goto(`app://lanework/w/alpha/agents/chat/${chat}`);
    const main = page.getByRole("main");
    const pane = page.getByRole("complementary", { name: /^Side panel/ });
    const expand = pane.getByRole("button", { name: "Expand panel" });
    const shrink = pane.getByRole("button", { name: "Shrink panel" });
    const unread = page.getByRole("button", { name: /^Open “.*unread$/ });
    const island = page.getByTestId("awaiting-island");
    const say = async (view: typeof main, text: string) => {
      const field = view.getByRole("textbox", { name: /^Message/ }).first();
      await field.fill(text);
      await field.press("Enter");
    };
    /** Its answer is in, and all that its end sets off has had its time. */
    const ended = async (text: string) => {
      await expect(
        page.getByText(`pong to ${text}`, { exact: true }),
      ).toHaveCount(1);
      await page.waitForTimeout(1_500);
    };
    await ended("Notes");
    await page.getByRole("button", { name: /^Show sessions/ }).click();
    await expect(
      page.getByRole("button", { name: "Open “Notes”" }),
    ).toBeVisible();

    // On screen: no banner, no mark.
    await say(main, "slow 1500 seen");
    await ended("slow 1500 seen");
    expect(await banners()).toEqual([]);
    await expect(unread).toHaveCount(0);

    // Covered: both, until the pane shrinks and it is seen again.
    await page.locator("body").press("ControlOrMeta+t");
    await say(main, "slow 2500 covered");
    await expand.click();
    await expect.poll(banners).toEqual(["Claude finished"]);
    await expect(unread).toHaveCount(1);
    await shrink.click();
    await expect(unread).toHaveCount(0);
    await say(main, "slow 1500 back");
    await ended("slow 1500 back");
    expect(await banners()).toHaveLength(1);
    await expect(unread).toHaveCount(0);

    // A chat of the pane's own is seen, over the page or beside it.
    await page.getByTestId("side-pane-tile-side-chat").click();
    await say(pane, "Aside");
    await ended("Aside");
    const seen = (await banners()).length;
    await expect(unread).toHaveCount(0);
    for (const button of [expand, shrink]) {
      await button.click();
      const text = `slow 1500 ${button === expand ? "over" : "beside"}`;
      await say(pane, text);
      await ended(text);
      expect(await banners()).toHaveLength(seen);
      await expect(unread).toHaveCount(0);
    }
    // Its question is in front of the user; behind another tab it is not.
    await say(pane, "ask me");
    await expect(
      pane.getByRole("button", { name: "Allow", exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(500);
    await expect(island).toHaveCount(0);
    await pane.getByTestId("side-pane-new-tab").click();
    await expect(island).toContainText("Claude needs permission");
  } finally {
    await close();
  }
});

test("FE-302: dictation starts in no covered chat, and one that listens there is seen and stopped", async () => {
  test.setTimeout(60_000);
  const { app, close } = await open();
  try {
    const page = await app.firstWindow();
    await chooseProject(page, "Alpha");
    // Never the real microphone: each dictation hears the same words.
    await app.evaluate(({ BrowserWindow, ipcMain }, channels) => {
      const log: string[] = [];
      (globalThis as { dictations?: string[] }).dictations = log;
      const say = (event: object) =>
        BrowserWindow.getAllWindows()[0]?.webContents.send(
          channels.event,
          event,
        );
      let session = 0;
      for (const name of ["supported", "start", "stop", "cancel"] as const)
        ipcMain.removeHandler(channels[name]);
      ipcMain.handle(channels.supported, () => true);
      ipcMain.handle(channels.start, () => {
        session += 1;
        const own = session;
        log.push(`start ${own}`);
        setTimeout(() => say({ session: own, type: "listening" }), 50);
        return own;
      });
      ipcMain.handle(channels.stop, (_event, own: number) => {
        log.push(`stop ${own}`);
        say({ session: own, type: "done", text: `words ${own}` });
      });
      ipcMain.handle(channels.cancel, (_event, own: number) => {
        log.push(`cancel ${own}`);
      });
    }, dictationChannels);
    const log = () =>
      app.evaluate(
        () => (globalThis as { dictations?: string[] }).dictations ?? [],
      );
    const chat = await start(page, "ws-alpha", "Write the notes");
    // Loaded again: a window asks only once whether it can dictate.
    await page.goto(`app://lanework/w/alpha/agents/chat/${chat}`);
    const field = page
      .getByRole("main")
      .getByRole("textbox", { name: "Message Claude" })
      .first();
    await expect(page.getByRole("button", { name: "Dictate" })).toBeVisible();

    const pane = page.getByRole("complementary", { name: /^Side panel/ });
    const expand = pane.getByRole("button", { name: "Expand panel" });
    const shrink = pane.getByRole("button", { name: "Shrink panel" });
    const island = page.getByTestId("dictation-island");
    const listens = () =>
      expect(island).toHaveAttribute("data-status", "listening");
    const press = () => page.keyboard.press("Meta+Shift+m");
    const blur = () =>
      page.evaluate(() => (document.activeElement as HTMLElement).blur());

    // Nothing in the pane takes it, and the chat under it does not.
    await page.locator("body").press("ControlOrMeta+t");
    await expand.click();
    await blur();
    await press();
    await page.waitForTimeout(300);
    expect(await log()).toEqual([]);

    // A chat of the pane's own does, from its field or from nowhere.
    await page.getByTestId("side-pane-tile-side-chat").click();
    const side = pane.getByRole("textbox", { name: /^Message/ });
    await side.click();
    await press();
    await listens();
    await blur();
    await press();
    await expect(side).toContainText("words 1");
    await expect(island).toHaveCount(0);
    await blur();
    await press();
    await listens();
    await press();
    await expect(side).toContainText("words 2");
    expect(await log()).toEqual(["start 1", "stop 1", "start 2", "stop 2"]);

    // Covered while it listens: the island shows it, and its Stop ends it.
    await shrink.click();
    await field.click();
    await press();
    await listens();
    await expand.click();
    await expect(shrink).toBeVisible();
    await listens();
    await island.getByRole("button", { name: "Stop dictation" }).click();
    await expect(island).toHaveCount(0);
    await shrink.click();
    await expect(field).toContainText("words 3");

    // The key ends it as well, whichever chat has the caret, and starts no
    // second one over it; the next press is the pane's chat's.
    for (const session of [4, 5]) {
      await field.click();
      await press();
      await listens();
      await expand.click();
      if (session === 4) await blur();
      else await side.click();
      await press();
      await expect(island).toHaveCount(0);
      expect((await log()).slice(-2)).toEqual([
        `start ${session}`,
        `stop ${session}`,
      ]);
      await shrink.click();
      await expect(field).toContainText(`words ${session}`);
    }
    await expand.click();
    await side.click();
    await press();
    await listens();
    await press();
    await expect(side).toContainText("words 6");
  } finally {
    await close();
  }
});

test("a working session says what it does and how far its card is, in the bar and above its conductor", async () => {
  test.setTimeout(90_000);
  const { app, step, close } = await open();
  try {
    const page = await app.firstWindow();
    await chooseProject(page, "Alpha");
    await start(page, "ws-alpha", "Write the notes");
    const lead = await page.evaluate(async (own) => {
      const { desktop } = window as unknown as { desktop: DesktopApi };
      await desktop.leads.savePersonal("ws-alpha", {
        id: "release-lead",
        name: "Release lead",
        icon: "Target02Icon",
        workers: [],
        lead: { agent: "claude", model: own.model, effort: own.effort },
        instructions: "Plan each release.",
        contextFiles: [],
        maxWorkers: 2,
        checks: [],
        jev: null,
        permission: null,
      });
      const started = await desktop.conversation.start({
        project: "ws-alpha",
        text: "Please delegate",
        attachments: [],
        settings: { ...own },
        conductor: "release-lead",
      });
      return started.conversation;
    }, settings);

    const strip = page.getByTestId("running-agents");
    await expect(strip).toHaveAccessibleName(/^Running agents: 1 working/);
    await strip.click();
    const list = page.getByTestId("running-agents-details");
    const inBar = list
      .getByTestId("running-agent")
      .filter({ hasText: "Layout ruler" });
    const now = inBar.getByTestId("activity-step");
    await expect(now).toHaveText("Thinking");
    await expect(inBar.getByTestId("card-count")).toHaveCount(0);

    await step({
      name: "mcp__lanework__get_review",
      input: { board_id: "ws-alpha", card: "FE-01" },
    });
    await expect(inBar.getByTestId("card-count")).toContainText("1/3");
    await step({
      name: "Read",
      input: { file_path: "/shop/src/pick-overlay.ts" },
    });
    await expect(now).toHaveText("Reading pick-overlay.ts");
    await step({
      name: "Bash",
      input: { command: "npm test", description: "Run the ruler tests" },
    });
    await expect(now).toHaveText("Running the ruler tests");
    // One that waits for its next message has nothing to say under its title.
    const idle = list
      .getByTestId("running-agent")
      .filter({ hasText: "Write the notes" });
    await expect(idle).toBeVisible();
    await expect(idle.getByTestId("activity-step")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await page.goto(`app://lanework/w/alpha/agents/chat/${lead}`);
    const row = page
      .getByRole("region", { name: "Sessions", exact: true })
      .getByRole("listitem")
      .filter({ hasText: "Layout ruler" });
    const above = row.getByTestId("activity-step");
    await expect(above).toHaveText("Running the ruler tests");
    await expect(row.getByTestId("card-count")).toContainText("1/3");
    await step({ name: "Grep", input: { pattern: "displayCommand" } });
    await expect(above).toHaveText('Searching "displayCommand"');
    await step({ done: true });
    await expect(above).toHaveCount(0);
  } finally {
    await close();
  }
});

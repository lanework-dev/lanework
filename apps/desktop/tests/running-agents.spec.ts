// The agents running in every project, on the bottom bar (FE-277): the count
// follows a turn in another project, a row opens that chat there, and
// stopping idle agents ends their processes, not the conversations.
import {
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
import type { Project } from "../shared/projects";
import {
  chooseProject,
  launchEnv,
  removeProfile,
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
  cards: [],
};

/**
 * A stand-in `claude` that answers every turn with "pong": at once, or after
 * `slow <ms>`; `ask` waits for a permission first. Each launch logs its pid,
 * its conversation and whether it resumed one.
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

test("the bar counts the agents of every project, opens them and stops the idle ones", async () => {
  test.setTimeout(90_000);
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
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

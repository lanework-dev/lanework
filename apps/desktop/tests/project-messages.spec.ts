// Messages between two projects (FE-301), from a conductor's tool call to the
// chat: both directions fold into one line, what was not sent never reads as
// sent, find opens the line, and a project's switch refuses both ways.
//
// The CLI is a stand-in that takes the steps the spec wrote for a message, and
// reaches Lanework as a conductor does. The user's answer to the question is
// the spec's (`dialog.showMessageBox`).
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";
import type { DesktopApi } from "../shared/desktop";
import type { Project } from "../shared/projects";
import {
  chooseProject,
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
} from "./auth-fixtures";
import { electron } from "./electron";

test.skip(process.platform === "win32", "The stand-in is a POSIX script.");

const project = (slug: string, name: string): Project => ({
  id: `ws-${slug}`,
  slug,
  name,
  path: null,
  baseBranch: null,
});
const PROJECTS = [
  project("website", "Website"),
  project("billing", "Billing"),
  project("docs", "Docs"),
];

/** One thing the stand-in does in a turn. */
type Step =
  | { say: string }
  | { bash: string }
  /** `conversation_message`; `project` left out is its own. */
  | { send: { project?: string; to: string; text: string; summary?: string } }
  /** `conversations_list`; its answer is said, as JSON. */
  | { list: string }
  /** Claude's own SendMessage to a chat's process: what the host said of it. */
  | { direct: string }
  | { wait: number };

/** A stand-in `claude`: `plan.json` holds the steps for a text it is sent. */
async function claudeStandIn(profile: string): Promise<string> {
  const file = join(profile, "claude-stand-in.cjs");
  const script = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const args = process.argv.slice(2);
if (!args.includes("-p")) { process.stdout.write("9.9.9 (Claude Code)\\n"); process.exit(0); }
const valueOf = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const id = valueOf("--session-id") || valueOf("--resume");
const cwd = process.cwd();
const dir = join(${JSON.stringify(join(profile, "agent-home"))}, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
fs.mkdirSync(dir, { recursive: true });
const out = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const pidOf = (chat) => join(${JSON.stringify(profile)}, "pid-" + chat);
fs.writeFileSync(pidOf(id), String(process.pid));
/** The tools asked of the host, by request id. */
const hooks = new Map();
let hooked = false;
const mayRun = (tool_name, tool_input) => hooked ? new Promise((resolve) => {
  const request_id = randomUUID();
  hooks.set(request_id, resolve);
  out({ type: "control_request", request_id, request: { subtype: "hook_callback", callback_id: "lanework-tools", input: { hook_event_name: "PreToolUse", tool_name, tool_input } } });
}) : Promise.resolve({});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const line = (rest) => ({ uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: id, cwd, ...rest });
const tell = (row) => { fs.appendFileSync(join(dir, id + ".jsonl"), JSON.stringify(row) + "\\n"); out({ ...row, session_id: id }); };
const reply = (content, stop_reason) => tell(line({ type: "assistant", message: { id: "msg_" + randomUUID(), model: "claude-opus-5-5", role: "assistant", stop_reason, content, usage: { input_tokens: 10, output_tokens: 5 } } }));
const control = (action, input) => new Promise((resolve) => {
  const child = execFile(process.env.LANEWORK_CONTROL_CLI, [action, "--input", "-"], (_, stdout) => resolve(JSON.parse(stdout)));
  child.stdin.end(JSON.stringify(input));
});
const use = async (name, input, run) => {
  const tool = "toolu_" + randomUUID();
  reply([{ type: "tool_use", id: tool, name, input }], "tool_use");
  const { ok, content } = await run();
  tell(line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content, is_error: !ok }] } }));
};
const called = (answer) => ({ ok: answer.ok, content: JSON.stringify(answer.ok ? answer.result : { error: answer.error }) });
const turn = async (message) => {
  const content = message.message.content;
  const text = typeof content === "string" ? content : content.map((part) => part.text || "").join("");
  const user = line({ type: "user", message: { role: "user", content } });
  fs.appendFileSync(join(dir, id + ".jsonl"), JSON.stringify(user) + "\\n");
  out({ ...user, session_id: id, isReplay: true });
  let plan = {};
  try { plan = JSON.parse(fs.readFileSync(${JSON.stringify(join(profile, "plan.json"))}, "utf8")); } catch {}
  const key = Object.keys(plan).find((one) => text.includes(one));
  const steps = key ? plan[key] : [{ say: "Ready." }];
  for (const step of steps) {
    if (step.wait) await sleep(step.wait);
    if (step.say) reply([{ type: "text", text: step.say }], "end_turn");
    if (step.bash) await use("Bash", { command: step.bash }, async () => ({ ok: true, content: "done" }));
    if (step.send) await use("mcp__lanework_control__conversation_message", step.send, async () => called(await control("conversations.message", step.send)));
    if (step.direct) {
      const to = "uds:/tmp/cc-socks/" + fs.readFileSync(pidOf(step.direct), "utf8") + ".sock";
      const said = (await mayRun("SendMessage", { to, message: "Hi" })).hookSpecificOutput;
      reply([{ type: "text", text: "Direct: " + (said ? said.permissionDecisionReason : "allowed") }], "end_turn");
    }
    if (step.list) {
      const answer = await control("conversations.list", { project: step.list });
      reply([{ type: "text", text: "Listed: " + (answer.ok ? answer.result.projects.map((one) => one.name).join(", ") : answer.error) }], "end_turn");
    }
  }
  // A turn with no last words ends on a thought, then the CLI's closing line.
  if (!steps.at(-1).say) {
    reply([{ type: "thinking", thinking: "" }], "end_turn");
    fs.appendFileSync(join(dir, id + ".jsonl"), JSON.stringify(line({ type: "system", subtype: "turn_duration", durationMs: 1 })) + "\\n");
  }
  out({ type: "result", subtype: "success", is_error: false, result: "", session_id: id });
};
out({ type: "system", subtype: "init", session_id: id, cwd, permissionMode: "default", tools: [] });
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
    if (message.type === "control_request") {
      if (message.request.subtype === "initialize") hooked = Boolean(message.request.hooks);
      out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    } else if (message.type === "control_response") {
      const answer = hooks.get(message.response.request_id);
      if (answer) answer(message.response.response || {});
    }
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

/** The app over three linked projects, with the stand-in as its `claude`. */
async function open() {
  const plane = await startStubPlane({ projects: PROJECTS });
  for (const { id } of PROJECTS)
    plane.setBoard(id as string, {
      columns: [{ key: "todo", name: "Todo", role: "backlog" }],
      cards: [],
    });
  const profile = await realpath(
    await mkdtemp(join(tmpdir(), "lanew-project-messages-")),
  );
  const home = join(profile, "home");
  const agentHome = join(profile, "agent-home");
  await mkdir(home, { recursive: true });
  await mkdir(join(agentHome, ".claude", "projects"), { recursive: true });
  await seedCredential(home, plane.origin);
  const previous = process.env.LANEWORK_HOME;
  process.env.LANEWORK_HOME = home;
  for (const { slug } of PROJECTS) {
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
      [join(profile, slug)],
    );
  }
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;
  const app = await electron.launch({
    args: [join(import.meta.dirname, "..")],
    env: {
      ...launchEnv({ profile, home, apiUrl: plane.origin }),
      CLAUDE_CONFIG_DIR: join(agentHome, ".claude"),
      LANEWORK_TEST_AGENT_HOME: agentHome,
      LANEWORK_CLAUDE_BIN: await claudeStandIn(profile),
      LANEWORK_TERMINAL_AGENTS: "claude",
      LANEWORK_TERMINAL_SHELL: "/bin/sh",
    },
  });
  const page = await app.firstWindow();
  await chooseProject(page, "Website");
  await answerWith(app, "Always allow");
  return {
    app,
    page,
    /** Write Website's chat `id` as its CLI would have. */
    transcript: (id: string, lines: object[]) => {
      const cwd = join(profile, "website");
      const folder = join(
        agentHome,
        ".claude",
        "projects",
        cwd.replace(/[^A-Za-z0-9]/g, "-"),
      );
      const text = lines
        .map((line, at) =>
          JSON.stringify({
            uuid: `00000000-0000-4000-8000-00000000000${at}`,
            timestamp: new Date(Date.now() - 60_000 + at * 1_000).toISOString(),
            sessionId: id,
            cwd,
            ...line,
          }),
        )
        .join("\n");
      return mkdir(folder, { recursive: true }).then(() =>
        writeFile(join(folder, `${id}.jsonl`), `${text}\n`),
      );
    },
    plan: (steps: Record<string, Step[]>) =>
      writeFile(join(profile, "plan.json"), JSON.stringify(steps)),
    close: async () => {
      await app.close();
      await plane.close();
      await removeProfile(profile);
    },
  };
}

type Answer = "Allow once" | "Always allow" | "Don't allow";
interface Asked {
  asked: string[];
  answer: Answer | null;
  waiting: (() => void)[];
}

/** Answer each question to the user with `answer`; null leaves it open. */
const answerWith = (app: ElectronApplication, answer: Answer | null) =>
  app.evaluate(({ dialog }, next) => {
    const at = globalThis as unknown as { fe301?: Asked };
    if (!at.fe301) {
      const state: Asked = { asked: [], answer: next, waiting: [] };
      at.fe301 = state;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const options = args.at(-1) as { message: string; buttons: string[] };
        state.asked.push(options.message);
        if (state.answer === null)
          await new Promise<void>((resolve) => state.waiting.push(resolve));
        return {
          response: options.buttons.indexOf(state.answer ?? ""),
          checkboxChecked: false,
        };
      }) as typeof dialog.showMessageBox;
    }
    at.fe301.answer = next;
    if (next !== null) for (const go of at.fe301.waiting.splice(0)) go();
  }, answer);
/** Every question asked so far. */
const questions = (app: ElectronApplication) =>
  app.evaluate(
    () => (globalThis as unknown as { fe301: Asked }).fe301.asked.length,
  );

/** Save a conductor in `slug` and start its chat; the chat's id. */
const conductor = (page: Page, slug: string, name: string) =>
  page.evaluate(
    async (own) => {
      const { desktop } = window as unknown as { desktop: DesktopApi };
      const id = own.name.toLowerCase().replace(/ /g, "-");
      await desktop.leads.savePersonal(`ws-${own.slug}`, {
        id,
        name: own.name,
        icon: "Target02Icon",
        workers: [],
        lead: {
          agent: "claude",
          model: own.settings.model,
          effort: own.settings.effort,
        },
        instructions: `Look after ${own.slug}.`,
        contextFiles: [],
        maxWorkers: 2,
        checks: [],
        jev: null,
        permission: null,
      });
      const started = await desktop.conversation.start({
        project: `ws-${own.slug}`,
        text: "Hello",
        attachments: [],
        settings: { ...own.settings },
        conductor: id,
      });
      return started.conversation;
    },
    { settings, slug, name },
  );

const chatOf = async (page: Page, slug: string, id: string) => {
  await page.goto(`app://lanework/w/${slug}/agents/chat/${id}`);
  await expect(page.getByText("Ready.", { exact: true }).first()).toBeVisible();
};
const say = async (page: Page, text: string) => {
  const box = page.getByRole("textbox", { name: "Message Claude" });
  await box.fill(text);
  await box.press("Enter");
};
const line = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });
/**
 * The chat's words and folded lines, top to bottom.
 *
 * NOTE: Not `innerText`: it leaves out a turn whose `content-visibility` has
 * just been set, until the next frame.
 */
const order = (page: Page, words: string[]) =>
  page.evaluate((wanted) => {
    const all = document.querySelector("main")?.textContent ?? "";
    return wanted
      .map((word) => ({ word, at: all.indexOf(word) }))
      .filter((entry) => entry.at >= 0)
      .sort((a, b) => a.at - b.at)
      .map((entry) => entry.word);
  }, words);

const ASK = "Ask Billing whether the new prices are live";
const MORE = "Now tell them the page is up";

/** Website asks, Billing answers by itself, and Website thanks it. */
const exchange = (website: string, billing: string) => ({
  [ASK]: [
    { say: "Checking the page first." },
    { bash: "git status" },
    {
      send: {
        project: "ws-billing",
        to: billing,
        summary: "Are the new prices live?",
        text: "The pricing page is ready. **Are the new prices live** on your side?",
      },
    },
    { bash: "git diff" },
    { say: "Asked Billing. I will go on once it answers." },
  ],
  "The pricing page is ready": [
    {
      send: {
        project: "ws-website",
        to: website,
        text: "Yes, since this morning. The yearly plan is 96 dollars.",
      },
    },
    { say: "Answered Website." },
  ],
  "The yearly plan is 96 dollars": [
    { say: "The prices are live: 96 dollars a year." },
  ],
  [MORE]: [
    {
      send: { project: "ws-billing", to: billing, text: "The page is up." },
    },
    { say: "Told them." },
  ],
});

test("both directions fold into one line, and nothing else of the reply moves", async () => {
  test.setTimeout(90_000);
  const { page, plan, close } = await open();
  try {
    const website = await conductor(page, "website", "Web lead");
    const billing = await conductor(page, "billing", "Billing lead");
    await plan(exchange(website, billing));
    await chatOf(page, "website", website);
    await say(page, ASK);
    const folded = line(page, /^2 messages with Billing/);
    await expect(folded).toBeVisible({ timeout: 20_000 });
    await expect(folded).toHaveAttribute("aria-expanded", "false");
    await expect(
      page.getByText("The prices are live: 96 dollars a year."),
    ).toBeVisible();
    // Asked, waiting, the answer, and what the agent makes of it. The work
    // around the message closed up where it was.
    expect(
      await order(page, [
        "The prices are live",
        "Asked Billing.",
        "2 messages with Billing",
        "Ran 2 commands",
        "Checking the page first.",
      ]),
    ).toEqual([
      "Checking the page first.",
      "Ran 2 commands",
      "Asked Billing.",
      "2 messages with Billing",
      "The prices are live",
    ]);

    await folded.click();
    await expect(page.getByText("Sent to Billing lead")).toBeVisible();
    await expect(page.getByText("From Billing lead")).toBeVisible();
    expect(
      await order(page, ["From Billing lead", "Sent to Billing lead"]),
    ).toEqual(["Sent to Billing lead", "From Billing lead"]);
    await folded.click();
    await expect(page.getByText("From Billing lead")).toHaveCount(0);

    // The user's own message ends it.
    await say(page, MORE);
    await expect(line(page, /^1 message with Billing/)).toBeVisible({
      timeout: 20_000,
    });
    await expect(folded).toBeVisible();

    // The other side reads the same exchange, from its end.
    await chatOf(page, "billing", billing);
    await line(page, /^3 messages with Website/).click();
    expect(await order(page, ["Sent to Web lead", "From Web lead"])).toEqual([
      "From Web lead",
      "Sent to Web lead",
    ]);
  } finally {
    await close();
  }
});

test("find opens the folded line a match is in, on either side", async () => {
  test.setTimeout(90_000);
  const { page, plan, close } = await open();
  try {
    const website = await conductor(page, "website", "Web lead");
    const billing = await conductor(page, "billing", "Billing lead");
    await plan(exchange(website, billing));
    await chatOf(page, "website", website);
    await say(page, ASK);
    const folded = line(page, /^2 messages with Billing/);
    await expect(folded).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("The prices are live")).toBeVisible();

    const find = async (text: string) => {
      await page.keyboard.press("ControlOrMeta+f");
      const field = page.getByRole("searchbox", { name: "Find in chat" });
      await field.fill(text);
      await field.press("Enter");
      return field;
    };
    // Of the message that came in.
    const field = await find("since this morning");
    await expect(folded).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.getByRole("listitem").getByText("Yes, since this morning."),
    ).toBeVisible();
    await field.press("Escape");
    await folded.click();
    await expect(folded).toHaveAttribute("aria-expanded", "false");
    // Of the one that went out, a tool call inside a reply.
    await find("on your side");
    await expect(folded).toHaveAttribute("aria-expanded", "true");
  } finally {
    await close();
  }
});

test("an exchange across a compaction joins as its start is drawn, and stays open", async () => {
  test.setTimeout(90_000);
  const { page, transcript, close } = await open();
  try {
    const id = "11111111-1111-4111-8111-111111111111";
    const user = (content: string, extra: object = {}) => ({
      type: "user",
      message: { role: "user", content },
      ...extra,
    });
    const reply = (text: string) => ({
      type: "assistant",
      message: {
        id: `msg_${text.length}`,
        model: "claude-opus-5-5",
        role: "assistant",
        stop_reason: "end_turn",
        content: [{ type: "text", text }],
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
    const from = (project: string, name: string, text: string) =>
      user(
        `Another Lanework conversation sent a message:\n<cross-session-message from="lanework-project:${project}/head" from-name="Ada" from-project="${name}" from-mode="lanework">\n${text}\n</cross-session-message>\nLanework delivered this.`,
      );
    await transcript(id, [
      user("Look after the shop"),
      from("ws-billing", "Invoices", "The first invoice went out."),
      reply("Noted the invoice."),
      {
        type: "system",
        subtype: "compact_boundary",
        compactMetadata: { trigger: "auto", preTokens: 100, postTokens: 10 },
      },
      user("What came before, in short.", { isCompactSummary: true }),
      from("ws-billing", "Invoices", "The second one too."),
      from("ws-gone", "Old shop", "We are closing."),
      reply("Noted both."),
    ]);
    await page.goto(`app://lanework/w/website/agents/chat/${id}`);
    // A project by its name now; one that is gone by the name it had.
    const after = line(page, /^1 message with Billing/);
    await expect(after).toBeVisible();
    await expect(line(page, /^1 message with Old shop/)).toBeVisible();
    await after.click();
    await expect(page.locator("[data-exchange] li")).toContainText([
      "The second one too.",
    ]);

    await page.getByRole("button", { name: "Load earlier turns" }).click();
    const whole = line(page, /^2 messages with Billing/);
    await expect(whole).toHaveAttribute("aria-expanded", "true");
    await expect(after).toHaveCount(0);
    await expect(page.locator("[data-exchange] li")).toContainText([
      "The first invoice went out.",
      "The second one too.",
    ]);
    expect(
      await order(page, ["Noted both.", "Noted the invoice.", "2 messages"]),
    ).toEqual(["Noted the invoice.", "2 messages", "Noted both."]);

    // Folded away again: find draws back to it and unfolds it.
    await page.reload();
    await expect(after).toBeVisible();
    await page.keyboard.press("ControlOrMeta+f");
    const field = page.getByRole("searchbox", { name: "Find in chat" });
    await field.fill("first invoice");
    await field.press("Enter");
    await expect(whole).toHaveAttribute("aria-expanded", "true");
  } finally {
    await close();
  }
});

test("the line moves down as messages come, and the reader's place does not", async () => {
  test.setTimeout(120_000);
  const { page, plan, close } = await open();
  try {
    const website = await conductor(page, "website", "Web lead");
    const billing = await conductor(page, "billing", "Billing lead");
    const LONG = "Ask, then think it over";
    const lines = (of: string) =>
      Array.from({ length: 40 }, (_, at) => `${of} ${at + 1}.`).join("\n\n");
    const back = (text: string) => ({
      send: { project: "ws-website", to: website, text },
    });
    await plan({
      [LONG]: [
        {
          send: { project: "ws-billing", to: billing, text: "Slow question" },
        },
        { say: lines("Thought") },
      ],
      "Slow question": [{ wait: 6_000 }, back("Slow answer.")],
      "ping one": [back(lines("Item"))],
      "ping two": [back("The last word.")],
    });
    const ping = (text: string) =>
      page.evaluate(
        async (request) => {
          const { desktop } = window as unknown as { desktop: DesktopApi };
          await desktop.conversation.send(request);
        },
        {
          project: "ws-billing",
          conversation: billing,
          text,
          attachments: [],
          settings: { ...settings },
        },
      );
    /** How far down the window `text` is drawn. */
    const topOf = (text: string) =>
      page
        .getByText(text, { exact: true })
        .evaluate((node) => node.getBoundingClientRect().top);
    const toMiddle = async (text: string) => {
      await page
        .getByText(text, { exact: true })
        .evaluate((node) => node.scrollIntoView({ block: "center" }));
      // Two frames: turns off screen take their height once they are drawn.
      await page.waitForTimeout(300);
    };
    const fromEnd = () =>
      page.locator("[data-exchange]").evaluate((node) => {
        let box = node.parentElement;
        while (box && getComputedStyle(box).overflowY !== "auto")
          box = box.parentElement;
        return box ? box.scrollHeight - box.scrollTop - box.clientHeight : -1;
      });
    await chatOf(page, "website", website);
    await say(page, LONG);
    await expect(page.getByText("Thought 40.")).toBeVisible();

    // Unfolded, with the focus, and above what is being read.
    const first = line(page, /^1 message with Billing/);
    await first.click();
    await expect(first).toBeFocused();
    await toMiddle("Thought 25.");
    await expect(first).not.toBeInViewport();
    const read = await topOf("Thought 25.");
    const second = line(page, /^2 messages with Billing/);
    await expect(second).toHaveCount(1, { timeout: 20_000 });
    expect(Math.abs((await topOf("Thought 25.")) - read)).toBeLessThan(2);
    await expect(second).toHaveAttribute("aria-expanded", "true");
    await expect(second).toBeFocused();
    expect(
      await order(page, ["2 messages with Billing", "Thought 40."]),
    ).toEqual(["Thought 40.", "2 messages with Billing"]);

    // At the end, it stays at the end.
    await expect(page.getByText("Ready.", { exact: true })).toHaveCount(2);
    await page.getByRole("button", { name: "Scroll to the end" }).click();
    await expect.poll(fromEnd).toBeLessThan(2);
    await ping("ping one");
    await expect(line(page, /^3 messages with Billing/)).toHaveCount(1);
    await expect(page.getByText("Ready.", { exact: true })).toHaveCount(3);
    await expect.poll(fromEnd).toBeLessThan(2);

    // Reading a message in the line itself: it is what stays put.
    await toMiddle("Item 20.");
    const item = await topOf("Item 20.");
    await ping("ping two");
    await expect(line(page, /^4 messages with Billing/)).toHaveCount(1);
    await expect(page.getByText("Ready.", { exact: true })).toHaveCount(4);
    expect(Math.abs((await topOf("Item 20.")) - item)).toBeLessThan(2);
  } finally {
    await close();
  }
});

test("a reply that was only a message has nothing to copy, and no empty row", async () => {
  test.setTimeout(90_000);
  const { page, plan, close } = await open();
  try {
    const website = await conductor(page, "website", "Web lead");
    const billing = await conductor(page, "billing", "Billing lead");
    const ONLY = "Just pass it on";
    await plan({
      [ONLY]: [
        { send: { project: "ws-billing", to: billing, text: "Passed on." } },
      ],
      "Passed on": [
        { wait: 6_000 },
        { send: { project: "ws-website", to: website, text: "Got it." } },
      ],
    });
    await chatOf(page, "website", website);
    await say(page, ONLY);
    const sent = page.locator("[data-turn]:has([data-exchange])");
    await expect(sent).toHaveCount(1, { timeout: 20_000 });
    // The actions come once the reply is over, which draws nothing here.
    await page.waitForTimeout(2_000);
    await expect(page.getByText(/^Working/)).toHaveCount(0);
    await expect(sent.getByRole("button")).toHaveCount(1);

    await expect(line(page, /^2 messages with Billing/)).toHaveCount(1, {
      timeout: 20_000,
    });
    await expect(page.getByText("Ready.", { exact: true })).toHaveCount(2);
    const texts = await page
      .locator("main [data-turn]")
      .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim()));
    expect(texts).not.toContain("");
  } finally {
    await close();
  }
});

test("a message waiting for the user, or refused, never reads as sent", async () => {
  test.setTimeout(90_000);
  const { app, page, plan, close } = await open();
  try {
    const website = await conductor(page, "website", "Web lead");
    const billing = await conductor(page, "billing", "Billing lead");
    await plan(exchange(website, billing));
    await answerWith(app, null);
    await chatOf(page, "website", website);
    await say(page, MORE);
    await expect.poll(() => questions(app)).toBe(1);
    await expect(line(page, /with Billing/)).toHaveCount(0);
    await expect(page.getByText(/^Working/).first()).toBeVisible();

    await answerWith(app, "Don't allow");
    await expect(page.getByText("Told them.")).toBeVisible();
    await expect(line(page, /with Billing/)).toHaveCount(0);
    await expect(line(page, /Failed/)).toBeVisible();
  } finally {
    await close();
  }
});

test("turned off, a project neither sends nor receives, and is not listed", async () => {
  test.setTimeout(120_000);
  const { app, page, plan, close } = await open();
  try {
    const website = await conductor(page, "website", "Web lead");
    const billing = await conductor(page, "billing", "Billing lead");
    await conductor(page, "docs", "Docs lead");
    const LIST = "Which projects are there";
    const FROM_BILLING = "Write to the website";
    const DIRECT = "Message Billing's session yourself";
    await plan({
      [DIRECT]: [{ direct: billing }],
      [MORE]: exchange(website, billing)[MORE] ?? [],
      [LIST]: [{ list: "all" }],
      [FROM_BILLING]: [
        { send: { project: "ws-website", to: website, text: "Hi there." } },
        { say: "Tried." },
      ],
    });
    // Always allowed from here on.
    await chatOf(page, "website", website);
    await say(page, MORE);
    await expect(line(page, /^1 message with Billing/)).toBeVisible({
      timeout: 20_000,
    });
    await say(page, LIST);
    await expect(page.getByText("Listed: Billing, Docs")).toBeVisible();
    expect(await questions(app)).toBe(1);
    await say(page, DIRECT);
    await expect(page.getByText("Direct: allowed")).toBeVisible();

    const turn = async (on: boolean) => {
      await page.goto("app://lanework/settings/projects/billing");
      const toggle = page.getByRole("switch", {
        name: "Messages with other projects",
      });
      await expect(toggle).toBeEnabled();
      await expect(toggle).toBeChecked({ checked: !on });
      await toggle.click();
      await expect(toggle).toBeChecked({ checked: on });
    };
    await turn(false);
    // Kept: read back from main by a page that opens again.
    await page.goto("app://lanework/settings/projects/docs");
    await expect(
      page.getByRole("switch", { name: "Messages with other projects" }),
    ).toBeChecked();

    await chatOf(page, "website", website);
    await say(page, LIST);
    await expect(page.getByText("Listed: Docs")).toBeVisible();
    await say(page, MORE);
    const refused = line(page, /Failed/);
    await refused.click();
    await line(page, /^ConversationMessage/).click();
    await expect(
      page.getByText(/Messages with other projects are turned off for Billing/),
    ).toBeVisible();
    await expect(line(page, /^1 message with Billing/)).toHaveCount(1);
    // Nor by Claude's own way to another session.
    await say(page, DIRECT);
    await expect(
      page.getByText(
        /^Direct: Messages with other projects are turned off for Billing/,
      ),
    ).toBeVisible();

    await chatOf(page, "billing", billing);
    await say(page, FROM_BILLING);
    await expect(page.getByText("Tried.")).toBeVisible();
    await expect(line(page, /Failed/)).toBeVisible();
    // Nobody was asked for any of it.
    expect(await questions(app)).toBe(1);

    // On again, "always" is forgotten: the pair is asked about.
    await turn(true);
    await chatOf(page, "website", website);
    await say(page, MORE);
    await expect(line(page, /^1 message with Billing/)).toHaveCount(2, {
      timeout: 20_000,
    });
    expect(await questions(app)).toBe(2);
  } finally {
    await close();
  }
});

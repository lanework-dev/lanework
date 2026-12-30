// A conductor's chat goes on for good (BE-80): full and idle, it moves to a
// fresh Claude session by itself. One row, one thread; a message sent
// meanwhile is answered once; a start that fails changes nothing; search finds
// both sides; and a chat of twenty sessions still opens at its end.
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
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

const project: Project = {
  id: "ws-alpha",
  slug: "alpha",
  name: "Alpha",
  path: null,
  baseBranch: null,
};
const HANDOFF = "Goal: ship the ruler. Next: test it in the Preview.";
/** 80% of the 167k a 200k conductor compacts at. */
const FULL = 134_000;
/** How long the spec's conductor is idle before it is moved. */
const IDLE_MS = 1_000;

/** What the stand-in does, read again at each turn. */
interface Plan {
  /** Tokens each session holds, by its id; 20k for one not named. */
  used?: Record<string, number>;
  /** How long the handoff takes to write. */
  askMs?: number;
  /** How long any other turn takes. */
  turnMs?: number;
  /** A session started for a roll-over ends at once. */
  failStart?: boolean;
  /** How long a process takes to boot before it takes its first turn. */
  bootMs?: number;
  /** Another Claude session's message, run right after the handoff. */
  peer?: string;
  /** How long after the handoff's `result` its last line is written. */
  lateMs?: number;
  /** After a message's turn a background task ends: this long to its answer. */
  wakeMs?: number;
}

/**
 * A stand-in `claude`: it answers "pong to <the request>", writes the handoff
 * when Lanework asks for one, and counts its context as the plan says. Every
 * turn it takes is logged with the session it went to; each tries a tool, and
 * what its host said of it is logged too. In a tab it only waits.
 */
async function claudeStandIn(profile: string): Promise<string> {
  const file = join(profile, "claude-stand-in.cjs");
  const at = (name: string) => JSON.stringify(join(profile, name));
  const script = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
const note = (name, line) => fs.appendFileSync(join(${JSON.stringify(profile)}, name), JSON.stringify(line) + "\\n");
if (!args.includes("-p")) {
  if (args.includes("--resume")) {
    note("tabs.log", { id: args[args.indexOf("--resume") + 1] });
    process.stdin.resume();
    return;
  }
  process.stdout.write("9.9.9 (Claude Code)\\n");
  process.exit(0);
}
note("starts.log", { args });
const valueOf = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const id = valueOf("--session-id") || valueOf("--resume");
const plan = () => { try { return JSON.parse(fs.readFileSync(${at("plan.json")}, "utf8")); } catch { return {}; } };
const cwd = process.cwd();
const dir = join(${at("agent-home")}, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
fs.mkdirSync(dir, { recursive: true });
const out = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let interrupt = () => undefined;
/** The tools asked of the host, by request id. */
const hooks = new Map();
let hooked = false;
const mayRun = (tool) => hooked ? new Promise((resolve) => {
  const request_id = randomUUID();
  hooks.set(request_id, resolve);
  out({ type: "control_request", request_id, request: { subtype: "hook_callback", callback_id: "lanework-tools", input: { hook_event_name: "PreToolUse", tool_name: tool, tool_input: {} } } });
}) : Promise.resolve("allow");
const turn = async (message, peer = false) => {
  const content = message.message.content;
  const text = typeof content === "string" ? content : content.map((part) => part.text || "").join("");
  if (text.startsWith("/compact")) {
    const base = { uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: id, cwd };
    const write = (row) => fs.appendFileSync(join(dir, id + ".jsonl"), JSON.stringify(row) + "\\n");
    write({ ...base, type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "manual", preTokens: 24000, postTokens: 1500 } });
    write({ ...base, uuid: randomUUID(), type: "user", isCompactSummary: true, message: { role: "user", content: "What came before, in short." } });
    out({ type: "system", subtype: "compact_boundary", uuid: base.uuid, session_id: id, compact_metadata: { trigger: "manual", pre_tokens: 24000, post_tokens: 1500 } });
    out({ type: "result", subtype: "success", is_error: false, result: "", session_id: id });
    return;
  }
  const asked = text.startsWith("<lanework_roll>");
  const ready = !asked && text.includes("<user_request>\\n<lanework_roll>");
  if (ready && plan().failStart) process.exit(1);
  const kind = peer ? "peer" : asked ? "ask" : ready ? "ready" : "message";
  note("turns.log", { id, kind, text });
  const line = (rest) => ({ uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: id, cwd, ...rest });
  const keep = (row) => fs.appendFileSync(join(dir, id + ".jsonl"), JSON.stringify(row) + "\\n");
  const user = line({ type: "user", ...(peer ? { origin: { kind: "peer" } } : {}), message: { role: "user", content } });
  keep(user);
  out({ ...user, session_id: id, isReplay: true });
  note("tools.log", { kind, bash: await mayRun("Bash") });
  const stopped = await Promise.race([
    new Promise((resolve) => setTimeout(() => resolve(false), (asked ? plan().askMs : plan().turnMs) || 50)),
    new Promise((resolve) => { interrupt = () => resolve(true); }),
  ]);
  if (stopped) {
    keep(line({ type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } }));
    out({ type: "result", subtype: "error_during_execution", is_error: true, session_id: id });
    return;
  }
  const request = /<user_request>\\n([\\s\\S]*)\\n<\\/user_request>/.exec(text);
  const said = asked
    ? "<lanework_handoff>${HANDOFF}</lanework_handoff>"
    : ready ? "Ready." : peer ? "pong to a peer" : "pong to " + (request ? request[1] : text);
  const answer = (content, stop_reason = "end_turn") => line({ type: "assistant", message: { id: "msg_" + randomUUID(), model: "claude-opus-5-5", role: "assistant", stop_reason, content, usage: { input_tokens: 10, cache_read_input_tokens: (plan().used || {})[id] || 20000, output_tokens: 5 } } });
  const reply = answer([{ type: "text", text: said }]);
  const { lateMs, wakeMs } = plan();
  if (asked && lateMs) {
    // It keeps a note first, as the ask lets it.
    const tool = "toolu_" + randomUUID();
    keep(answer([{ type: "text", text: "First a note." }], "tool_use"));
    keep(answer([{ type: "tool_use", id: tool, name: "memory_append", input: {} }], "tool_use"));
    keep(line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content: "ok" }] } }));
  } else keep(reply);
  // No closing line: the real CLI writes one only when a Stop hook ran.
  out({ ...reply, session_id: id });
  out({ type: "result", subtype: "success", is_error: false, result: said, session_id: id });
  if (asked && lateMs) {
    await sleep(lateMs);
    keep(reply);
  }
  if (kind === "message" && wakeMs) {
    await sleep(500);
    keep(line({ type: "user", origin: { kind: "task-notification" }, message: { role: "user", content: "<task-notification>\\n<task-id>b1</task-id>\\n<status>completed</status>\\n</task-notification>" } }));
    note("wakes.log", { id });
    // The CLI says nothing of this turn before its first answer.
    await sleep(wakeMs);
    const woken = answer([{ type: "text", text: "The task is done." }]);
    keep(woken);
    out({ ...woken, session_id: id });
    out({ type: "result", subtype: "success", is_error: false, result: "", session_id: id });
  }
  if (asked && plan().peer)
    await turn({ message: { content: '<cross-session-message from="uds:/tmp/x" from-name="Other">\\n' + plan().peer + "\\n</cross-session-message>" } }, true);
};
let queue = sleep(plan().bootMs || 0).then(() =>
  out({ type: "system", subtype: "init", session_id: id, cwd, permissionMode: "default", tools: [] }));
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
      const { subtype } = message.request;
      const used = (plan().used || {})[id] || 20000;
      const response = subtype === "get_context_usage"
        ? { model: "claude-opus-5-5", totalTokens: used, maxTokens: 200000, categories: [{ id: "messages", name: "Messages", tokens: used }] }
        : {};
      out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
      if (subtype === "interrupt") interrupt();
      if (subtype === "initialize") hooked = Boolean(message.request.hooks);
    } else if (message.type === "control_response") {
      const said = message.response.response || {};
      const answer = hooks.get(message.response.request_id);
      if (answer) answer(said.hookSpecificOutput ? said.hookSpecificOutput.permissionDecision : "allow");
    } else if (message.type === "user") queue = queue.then(() => turn(message));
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

interface LoggedTurn {
  id: string;
  kind: "ask" | "ready" | "message" | "peer";
  text: string;
}

/** What the stand-in noted in `name`, oldest first; none before it did. */
const logged = async <T>(profile: string, name: string): Promise<T[]> =>
  (await readFile(join(profile, name), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

/** The app over one linked project, with the stand-in as its `claude`. */
async function open(
  seed?: (at: { profile: string; folder: string }) => Promise<void>,
) {
  const plane = await startStubPlane({ projects: [project] });
  const profile = await realpath(
    await mkdtemp(join(tmpdir(), "lanew-conductor-roll-")),
  );
  const home = join(profile, "home");
  const agentHome = join(profile, "agent-home");
  const folder = join(profile, "alpha");
  await mkdir(home, { recursive: true });
  await mkdir(folder);
  await mkdir(join(agentHome, ".claude", "projects"), { recursive: true });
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
    project.slug,
    [folder],
  );
  if (previous === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = previous;
  await seed?.({ profile, folder });
  const app = await electron.launch({
    args: [join(import.meta.dirname, "..")],
    env: {
      ...launchEnv({ profile, home, apiUrl: plane.origin }),
      // The transcripts' search reads the CLI's own folder.
      CLAUDE_CONFIG_DIR: join(agentHome, ".claude"),
      LANEWORK_TEST_AGENT_HOME: agentHome,
      LANEWORK_CLAUDE_BIN: await claudeStandIn(profile),
      LANEWORK_TERMINAL_AGENTS: "claude",
      LANEWORK_TERMINAL_SHELL: "/bin/sh",
      LANEWORK_TEST_ROLL_IDLE_MS: String(IDLE_MS),
    },
  });
  const page = await app.firstWindow();
  await chooseProject(page, "Alpha");
  return {
    page,
    profile,
    folder,
    plan: (next: Plan) =>
      writeFile(join(profile, "plan.json"), JSON.stringify(next)),
    turns: () => logged<LoggedTurn>(profile, "turns.log"),
    /** The arguments each `claude -p` was started with. */
    starts: () => logged<{ args: string[] }>(profile, "starts.log"),
    /** What the app said to each turn's Bash. */
    tools: () =>
      logged<{ kind: LoggedTurn["kind"]; bash: string }>(profile, "tools.log"),
    /** The session each tab resumed. */
    tabs: () => logged<{ id: string }>(profile, "tabs.log"),
    transcripts: async () =>
      (
        await readdir(
          join(
            agentHome,
            ".claude",
            "projects",
            folder.replace(/[^A-Za-z0-9]/g, "-"),
          ),
        )
      ).filter((name) => name.endsWith(".jsonl")),
    close: async () => {
      await app.close();
      await plane.close();
      await removeProfile(profile);
    },
  };
}

/** Save a conductor and send its first message; its conversation's id. */
const conductor = (page: Page, text: string) =>
  page.evaluate(
    async (own) => {
      const { desktop } = window as unknown as { desktop: DesktopApi };
      await desktop.leads.savePersonal("ws-alpha", {
        id: "release-lead",
        name: "Release lead",
        icon: "Target02Icon",
        workers: [],
        lead: {
          agent: "claude",
          model: own.settings.model,
          effort: own.settings.effort,
        },
        instructions: "Plan each release.",
        contextFiles: [],
        maxWorkers: 2,
        checks: [],
        jev: null,
        permission: null,
      });
      const started = await desktop.conversation.start({
        project: "ws-alpha",
        text: own.text,
        attachments: [],
        settings: { ...own.settings },
        conductor: "release-lead",
      });
      return started.conversation;
    },
    { settings, text },
  );

const chatOf = (page: Page, id: string) =>
  page.goto(`app://lanework/w/alpha/agents/chat/${id}`);
const box = (page: Page) =>
  page.getByRole("textbox", { name: "Message Claude" });
const divider = (page: Page) =>
  page.getByRole("button", { name: "Handoff to a fresh session" });
const say = async (page: Page, text: string) => {
  await box(page).fill(text);
  await box(page).press("Enter");
};
const count = (page: Page, text: string) =>
  page.getByText(text, { exact: true });
/** Send past the composer, whose draft alone would call a roll off. */
const sendPast = (page: Page, conversation: string, text: string) =>
  page.evaluate(
    async (request) => {
      const { desktop } = window as unknown as { desktop: DesktopApi };
      await desktop.conversation.send(request);
    },
    {
      project: "ws-alpha",
      conversation,
      text,
      attachments: [],
      settings: { ...settings },
    },
  );

test("a full conductor's chat goes on in a fresh session, as one chat", async () => {
  test.setTimeout(90_000);
  const { page, plan, turns, tools, starts, close } = await open();
  try {
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await plan({ used: { [head]: FULL } });
    await say(page, "two");
    await expect(count(page, "pong to two")).toBeVisible();

    // A draft holds it back, and is left as it was.
    await box(page).fill("not sent yet");
    await page.waitForTimeout(3 * IDLE_MS);
    await expect(divider(page)).toHaveCount(0);
    await expect(box(page)).toHaveText("not sent yet");
    expect((await turns()).map((turn) => turn.kind)).toEqual([
      "message",
      "message",
    ]);
    await box(page).fill("");

    await expect(divider(page)).toBeVisible({ timeout: 20_000 });
    // Nothing is at work any more, and the context is the new session's.
    await expect(page.getByText(/^(Working|Starting)/)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^Context 10% full/ }),
    ).toBeVisible();
    // The older turns are there; the hidden ones are not.
    await expect(count(page, "pong to one")).toBeVisible();
    await expect(count(page, "pong to two")).toBeVisible();
    await expect(page.getByText("Ready.", { exact: true })).toHaveCount(0);
    await expect(page.getByText("lanework_")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/chat/${head}$`));

    // Its first turn is a conductor's own, then the handoff and the last
    // messages, word for word.
    const ready = (await turns()).find((turn) => turn.kind === "ready");
    const fresh = ready?.id ?? "";
    expect(fresh).not.toBe(head);
    expect(ready?.text).toContain("<delegation_rules>");
    expect(ready?.text).toContain(HANDOFF);
    expect(ready?.text).toContain("User:\ntwo\n\nYou:\npong to two");

    // Pressed, the divider tells what the new session was told.
    await expect(page.getByText(HANDOFF)).toHaveCount(0);
    await divider(page).click();
    await expect(page.getByText(HANDOFF)).toBeVisible();
    await divider(page).click();

    // The next message is the new session's, with a reminder only.
    await say(page, "three");
    await expect(count(page, "pong to three")).toBeVisible();
    const last = (await turns()).at(-1);
    expect(last?.id).toBe(fresh);
    expect(last?.text).not.toContain("<delegation_rules>");

    const seen = await page.evaluate(async (id) => {
      const { desktop } = window as unknown as { desktop: DesktopApi };
      const listed = await desktop.terminal.agentSessions("ws-alpha");
      const search = async (words: string) =>
        (
          await desktop.fsSearch.searchSessions(words, { project: "alpha" })
        ).map((match) => match.sessionId);
      return {
        rows: listed.map((row) => row.id),
        // The ring reads the newest session, not the full one it left.
        used: (await desktop.conversation.contextUsage("ws-alpha", id, false))
          ?.used,
        before: await search("pong to one"),
        after: await search("pong to three"),
      };
    }, head);
    expect(seen).toEqual({
      rows: [head],
      used: 20_000,
      before: [head],
      after: [head],
    });

    // Not again: the new session has room.
    await page.waitForTimeout(3 * IDLE_MS);
    expect(
      (await turns()).filter((turn) => turn.kind === "ready"),
    ).toHaveLength(1);

    // The hidden turns ran no tool; the ones the user sees could.
    expect((await tools()).map(({ kind, bash }) => `${kind} ${bash}`)).toEqual([
      "message allow",
      "message allow",
      "ask deny",
      "ready deny",
      "message allow",
    ]);

    // Only a conductor's Bash results are capped (D7).
    const plain = await page.evaluate(async (own) => {
      const { desktop } = window as unknown as { desktop: DesktopApi };
      const started = await desktop.conversation.start({
        project: "ws-alpha",
        text: "no conductor",
        attachments: [],
        settings: { ...own },
      });
      return started.conversation;
    }, settings);
    const named = (arg: string) => /^--(session-id|resume)$/.test(arg);
    await expect
      .poll(async () =>
        (await starts()).map(({ args }) => ({
          session: args[args.findIndex(named) + 1],
          cap: args.some((arg) => arg.includes('"bashOutputMaxChars":8000')),
        })),
      )
      .toEqual([
        { session: head, cap: true },
        { session: fresh, cap: true },
        { session: plain, cap: false },
      ]);
  } finally {
    await close();
  }
});

test("a message sent while the handoff is written is answered once, by the old session", async () => {
  test.setTimeout(90_000);
  const { page, plan, turns, close } = await open();
  try {
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await plan({ used: { [head]: FULL }, askMs: 15_000 });
    await say(page, "two");
    await expect(count(page, "pong to two")).toBeVisible();
    await expect
      .poll(async () => (await turns()).at(-1)?.kind, { timeout: 20_000 })
      .toBe("ask");
    // Nothing tells the user of it.
    await expect(page.getByText("lanework_")).toHaveCount(0);

    await sendPast(page, head, "hurry");
    await expect(count(page, "pong to hurry")).toBeVisible();
    await expect(divider(page)).toHaveCount(0);
    await expect(page.getByText("lanework_")).toHaveCount(0);
    const hurried = (await turns()).filter((turn) => turn.text === "hurry");
    expect(hurried.map((turn) => turn.id)).toEqual([head]);

    // It is moved at the next quiet moment instead.
    await plan({ used: { [head]: FULL } });
    await expect(divider(page)).toBeVisible({ timeout: 20_000 });
  } finally {
    await close();
  }
});

test("a message sent while the ask's process still boots is answered once too", async () => {
  test.setTimeout(90_000);
  const { page, plan, turns, starts, close } = await open();
  try {
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await plan({ used: { [head]: FULL } });
    await say(page, "two");
    await expect(count(page, "pong to two")).toBeVisible();
    // Its process ends, as an idle one's does: the ask has to boot another.
    await plan({ used: { [head]: FULL }, bootMs: 3_000 });
    await page.evaluate(async (id) => {
      const { desktop } = window as unknown as { desktop: DesktopApi };
      await desktop.conversation.release("ws-alpha", id);
    }, head);
    const before = (await starts()).length;
    await expect
      .poll(async () => (await starts()).length, { timeout: 20_000 })
      .toBeGreaterThan(before);
    await plan({ used: { [head]: FULL } });
    await sendPast(page, head, "hurry");
    await expect(count(page, "pong to hurry")).toBeVisible({ timeout: 20_000 });
    const hurried = (await turns()).filter((turn) => turn.text === "hurry");
    expect(hurried.map((turn) => turn.id)).toEqual([head]);
    await expect(page.getByText("lanework_")).toHaveCount(0);
  } finally {
    await close();
  }
});

test("another session's message right after the handoff is answered in the open", async () => {
  test.setTimeout(90_000);
  const { page, plan, turns, tools, close } = await open();
  try {
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await plan({ used: { [head]: FULL }, peer: "are you there?" });
    await say(page, "two");
    await expect(count(page, "pong to two")).toBeVisible();
    await expect(count(page, "pong to a peer")).toBeVisible({
      timeout: 20_000,
    });
    // The old session's own, with its tools; nothing moved under it.
    expect((await turns()).find((turn) => turn.kind === "peer")?.id).toBe(head);
    expect((await tools()).find((tool) => tool.kind === "peer")?.bash).toBe(
      "allow",
    );
    await expect(divider(page)).toHaveCount(0);
    await plan({ used: { [head]: FULL } });
    await expect(divider(page)).toBeVisible({ timeout: 20_000 });
  } finally {
    await close();
  }
});

test("what is done to a moved chat's row is done to all of it", async () => {
  test.setTimeout(90_000);
  const { page, plan, turns, tabs, transcripts, close } = await open();
  try {
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await plan({ used: { [head]: FULL } });
    await say(page, "two");
    await expect(divider(page)).toBeVisible({ timeout: 20_000 });
    const fresh = (await turns()).find((turn) => turn.kind === "ready")?.id;
    expect(await transcripts()).toHaveLength(2);

    // A terminal goes on with the newest session, and is the chat's tab.
    const tab = await page.evaluate(async (id) => {
      const { desktop } = window as unknown as { desktop: DesktopApi };
      await desktop.conversation.release("ws-alpha", id);
      const open = () =>
        desktop.terminal.spawn("ws-alpha", 80, 24, "claude", id);
      const [first, again] = [await open(), await open()];
      const listed = await desktop.terminal.list("ws-alpha");
      // A tab's CLI is typed only once a view is attached.
      const nothing = () => {};
      desktop.terminal.attach(first.id, 80, 24, {
        onSnapshot: nothing,
        onData: nothing,
        onExit: nothing,
      });
      return {
        id: first.id,
        same: first.id === again.id,
        resume: first.resume,
        listed: listed.map((entry) => entry.resume),
      };
    }, head);
    expect(tab).toMatchObject({ same: true, resume: head, listed: [head] });
    await expect
      .poll(async () => (await tabs()).map((entry) => entry.id))
      .toEqual([fresh]);

    const act = (what: "archive" | "restore" | "delete" | "kill") =>
      page.evaluate(
        async ({ what, id, tab }) => {
          const { terminal } = (window as unknown as { desktop: DesktopApi })
            .desktop;
          try {
            if (what === "kill") await terminal.kill(tab);
            else if (what === "archive")
              await terminal.archiveAgentSession("ws-alpha", "claude", id);
            else if (what === "restore")
              await terminal.unarchiveAgentSession("ws-alpha", "claude", id);
            else await terminal.deleteAgentSession("ws-alpha", "claude", id);
          } catch (error) {
            return String(error);
          }
          return {
            rail: (await terminal.agentSessions("ws-alpha")).map(
              (row) => row.id,
            ),
            archive: (await terminal.archivedAgentSessions("ws-alpha")).map(
              (row) => row.id,
            ),
          };
        },
        { what, id: head, tab: tab.id },
      );
    // Refused while a tab runs any part of it.
    expect(await act("archive")).toContain("Stop this conversation");
    await act("kill");
    await expect
      .poll(() => act("archive"))
      .toEqual({ rail: [], archive: [head] });
    expect(await transcripts()).toHaveLength(0);
    expect(await act("restore")).toEqual({ rail: [head], archive: [] });
    expect(await transcripts()).toHaveLength(2);
    expect(await act("delete")).toEqual({ rail: [], archive: [] });
    expect(await transcripts()).toHaveLength(0);
  } finally {
    await close();
  }
});

test("a chat whose first session has no file is archived and comes back whole", async () => {
  test.setTimeout(90_000);
  const { page, folder, profile, plan, turns, tabs, transcripts, close } =
    await open();
  try {
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await plan({ used: { [head]: FULL } });
    await say(page, "two");
    await expect(divider(page)).toBeVisible({ timeout: 20_000 });
    const fresh = (await turns()).find((turn) => turn.kind === "ready")?.id;
    // As Claude Code's own cleanup leaves it after a month.
    await rm(
      join(
        profile,
        "agent-home",
        ".claude",
        "projects",
        folder.replace(/[^A-Za-z0-9]/g, "-"),
        `${head}.jsonl`,
      ),
    );
    /** Its rail rows' names after `what`, or why it was refused. */
    const act = (what: "name" | "archive" | "restore") =>
      page.evaluate(
        async ({ what, id, later }) => {
          const { terminal } = (window as unknown as { desktop: DesktopApi })
            .desktop;
          try {
            if (what === "name")
              await terminal.renameAgentSession(
                "ws-alpha",
                "claude",
                id,
                "My Assistant",
              );
            else if (what === "archive")
              await terminal.archiveAgentSession("ws-alpha", "claude", id);
            // The archive lists it by the first session it has.
            else
              await terminal.unarchiveAgentSession("ws-alpha", "claude", later);
          } catch (error) {
            return String(error);
          }
          const listed = await terminal.agentSessions("ws-alpha");
          return listed.map((row) => `${row.id} ${row.title}`);
        },
        { what, id: head, later: fresh ?? "" },
      );
    const named = [`${head} My Assistant`];
    expect(await act("name")).toEqual(named);

    // Never while it works, whoever asks; idle, its process ends first.
    await plan({ turnMs: 3_000 });
    await sendPast(page, head, "three");
    expect(await act("archive")).toContain("still working");
    await expect(count(page, "pong to three")).toBeVisible();
    await expect.poll(() => act("archive")).toEqual([]);
    expect(await transcripts()).toEqual([]);
    const running = await page.evaluate(() =>
      (
        window as unknown as { desktop: DesktopApi }
      ).desktop.conversation.runningChats(),
    );
    expect(running).toEqual([]);
    const kept = await page.evaluate(async () => {
      const { terminal } = (window as unknown as { desktop: DesktopApi })
        .desktop;
      const listed = await terminal.archivedAgentSessions("ws-alpha");
      return listed.map((row) => `${row.id} ${row.title}`);
    });
    expect(kept).toEqual([`${fresh} My Assistant`]);

    expect(await act("restore")).toEqual(named);
    expect(await transcripts()).toEqual([`${fresh}.jsonl`]);
    await page.evaluate(async (id) => {
      const { terminal } = (window as unknown as { desktop: DesktopApi })
        .desktop;
      const tab = await terminal.spawn("ws-alpha", 80, 24, "claude", id);
      const nothing = () => {};
      terminal.attach(tab.id, 80, 24, {
        onSnapshot: nothing,
        onData: nothing,
        onExit: nothing,
      });
    }, head);
    await expect
      .poll(async () => (await tabs()).map((entry) => entry.id))
      .toEqual([fresh]);
  } finally {
    await close();
  }
});

test("a handoff whose last line is written late is waited for", async () => {
  test.setTimeout(90_000);
  const { page, plan, turns, close } = await open();
  try {
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await plan({ used: { [head]: FULL }, lateMs: 1_000 });
    await say(page, "two");
    await expect(divider(page)).toBeVisible({ timeout: 20_000 });
    const log = await turns();
    expect(log.filter((turn) => turn.kind === "ask")).toHaveLength(1);
    expect(log.find((turn) => turn.kind === "ready")?.text).toContain(HANDOFF);
  } finally {
    await close();
  }
});

test("a turn a finished background task starts says Working at once", async () => {
  test.setTimeout(90_000);
  const { page, profile, plan, close } = await open();
  try {
    await plan({ wakeMs: 6_000 });
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await expect
      .poll(() => logged(profile, "wakes.log"), { timeout: 10_000 })
      .toHaveLength(1);
    // Its engine hears nothing yet: the transcript alone knows.
    const working = () =>
      page.evaluate(async (id) => {
        const { conversation } = (window as unknown as { desktop: DesktopApi })
          .desktop;
        return (await conversation.read("ws-alpha", id)).working;
      }, head);
    expect(await working()).toBe(true);
    // Beside the chat's title.
    const mark = page.getByRole("img", { name: "Working", exact: true });
    await expect(mark).toBeVisible();
    await page.waitForTimeout(1_000);
    await expect(mark).toBeVisible();
    expect(await working()).toBe(true);
    // Done again once it has answered.
    await expect(count(page, "The task is done.")).toBeVisible({
      timeout: 15_000,
    });
    await expect(mark).toHaveCount(0);
    await expect(page.getByText(/^(Working|Starting)/)).toHaveCount(0);
    expect(await working()).toBe(false);
  } finally {
    await close();
  }
});

test("nothing says Working after a /compact", async () => {
  test.setTimeout(90_000);
  const { page, close } = await open();
  try {
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await sendPast(page, head, "/compact");
    await expect(page.getByText("Context compacted")).toBeVisible();
    await expect(page.getByText(/^(Working|Starting)/)).toHaveCount(0);
    const working = () =>
      page.evaluate(async () => {
        const { terminal } = (window as unknown as { desktop: DesktopApi })
          .desktop;
        return (await terminal.agentSessions("ws-alpha")).map(
          (row) => row.working,
        );
      });
    await expect.poll(working).toEqual([false]);
    // Opened again, it is read from its transcript alone.
    await page.reload();
    await expect(page.getByText("Context compacted")).toBeVisible();
    await expect(page.getByText(/^(Working|Starting)/)).toHaveCount(0);
  } finally {
    await close();
  }
});

test("a new session that cannot start leaves the old one working", async () => {
  test.setTimeout(90_000);
  const { page, plan, turns, close } = await open();
  try {
    const head = await conductor(page, "one");
    await chatOf(page, head);
    await expect(count(page, "pong to one")).toBeVisible();
    await plan({ used: { [head]: FULL }, failStart: true });
    await say(page, "two");
    await expect(count(page, "pong to two")).toBeVisible();
    await expect
      .poll(async () => (await turns()).some((turn) => turn.kind === "ask"), {
        timeout: 20_000,
      })
      .toBe(true);
    // Long enough for its start to have failed: a message before that would
    // call the roll off instead, and it may then be tried again.
    await page.waitForTimeout(3 * IDLE_MS);
    await expect(page.getByText(/^(Working|Starting)/)).toHaveCount(0);
    await say(page, "three");
    await expect(count(page, "pong to three")).toBeVisible();
    await expect(divider(page)).toHaveCount(0);
    // Not asked again at every look: only once the context has grown (D8).
    await page.waitForTimeout(3 * IDLE_MS);
    const log = await turns();
    expect(log.filter((turn) => turn.kind === "ask")).toHaveLength(1);
    expect(log.at(-1)).toMatchObject({ id: head, kind: "message" });
  } finally {
    await close();
  }
});

test("a chat of twenty sessions opens at its end, and pages back to its start", async () => {
  test.setTimeout(90_000);
  const SESSIONS = 20;
  const TURNS = 24;
  const id = (at: number) =>
    `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`;
  const { page, close } = await open(async ({ profile, folder }) => {
    const dir = join(
      profile,
      "agent-home",
      ".claude",
      "projects",
      folder.replace(/[^A-Za-z0-9]/g, "-"),
    );
    await mkdir(dir, { recursive: true });
    let minute = 0;
    for (let session = 0; session < SESSIONS; session++) {
      const lines: object[] = [];
      for (let turn = 0; turn < TURNS; turn++) {
        const row = (kind: string, message: object) => ({
          uuid: `${id(session)}-${turn}-${kind}`,
          timestamp: new Date(
            Date.UTC(2026, 11, 1) + minute++ * 60_000,
          ).toISOString(),
          sessionId: id(session),
          cwd: folder,
          type: kind,
          message: { role: kind, ...message },
        });
        lines.push(
          row("user", { content: `question ${session}.${turn}` }),
          row("assistant", {
            id: `msg_${session}_${turn}`,
            model: "claude-opus-5-5",
            stop_reason: "end_turn",
            content: [
              { type: "text", text: `answer ${session}.${turn}` },
              // A session's tool output, which a read of it must parse.
              { type: "text", text: "word ".repeat(4_000) },
            ],
          }),
        );
      }
      await writeFile(
        join(dir, `${id(session)}.jsonl`),
        `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
      );
    }
    const side = (at: number) => ({
      conversation: id(at),
      agent: "claude",
      model: "claude-opus-5-5",
    });
    await writeFile(
      join(profile, "conversation-handoffs.json"),
      JSON.stringify({
        handoffs: Array.from({ length: SESSIONS - 1 }, (_, at) => ({
          project: "ws-alpha",
          from: side(at),
          to: side(at + 1),
          at: new Date(Date.UTC(2026, 11, 2 + at)).toISOString(),
          carried: { summary: true, turns: 6, omitted: 0, bytes: 100 },
          limit: null,
          thread: true,
          rolled: { handoff: `Handoff ${at}.`, proposals: [] },
        })),
      }),
    );
  });
  try {
    await chatOf(page, id(0));
    await expect(page.getByText(`answer ${SESSIONS - 1}.23`)).toBeVisible();
    const read = await page.evaluate(async (head) => {
      const { desktop } = window as unknown as { desktop: DesktopApi };
      const timed = async (options?: { full: true }) => {
        const from = performance.now();
        const got = await desktop.conversation.read("ws-alpha", head, options);
        return {
          ms: performance.now() - from,
          turns: got.turns.length,
          earlier: got.earlier ?? 0,
        };
      };
      const end = await timed();
      const whole = await timed({ full: true });
      // Page by page from the end to the very first turn, none twice.
      const first = await desktop.conversation.read("ws-alpha", head);
      const seen = first.turns.map((turn) => turn.id);
      let earlier = first.earlier ?? 0;
      let pages = 0;
      while (earlier > 0 && pages < 200) {
        const page = await desktop.conversation.readBefore(
          "ws-alpha",
          head,
          seen[0] as string,
        );
        seen.unshift(...page.turns.map((turn) => turn.id));
        earlier = page.earlier;
        pages++;
      }
      return { end, whole, pages, seen };
    }, id(0));
    console.log(
      `read of the end ${Math.round(read.end.ms)} ms, of all ${Math.round(read.whole.ms)} ms, ${read.pages} pages`,
    );
    // Every turn of every session, and a marker between each two.
    expect(read.seen).toHaveLength(SESSIONS * TURNS * 2 + SESSIONS - 1);
    expect(new Set(read.seen).size).toBe(read.seen.length);
    expect(read.seen[0]).toBe(`${id(0)}-0-user`);
    expect(read.end.turns).toBeLessThan(60);
    // Its place says from which session on it was read: one of the last two,
    // so none of the eighteen before was opened.
    expect(read.end.earlier).toBeGreaterThanOrEqual((SESSIONS - 2) * 1_000_000);
  } finally {
    await close();
  }
});

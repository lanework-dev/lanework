/**
 * A conductor's chat with runs of its own, over a stand-in `claude` that
 * plays the conductor and its workers (FE-310).
 */
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";
import type { DesktopConversationApi } from "../shared/conversation";
import type {
  DesktopLeadsApi,
  OrchestrationRun,
  OrchestrationTask,
  TeamLeadInput,
} from "../shared/orchestration";
import {
  chooseProject,
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
  waitForApp,
} from "./auth-fixtures";
import { electron } from "./electron";

/** A task as the conductor plans it. */
export interface Planned {
  id: string;
  title: string;
  prompt: string;
  files: string[];
  dependsOn?: string[];
}

/** What a saved run keeps beside the run: `RunRecord` in `runtime.ts`. */
export interface SavedRun {
  title: string;
  status: OrchestrationRun["status"];
  reason?: string;
  minutes: number;
  tasks: (Partial<OrchestrationTask> & { id: string; title: string })[];
  /** Each task's private side, by id. */
  own?: Record<string, object>;
  report?: OrchestrationRun["report"];
  /** The models its workers may use. */
  choices?: OrchestrationRun["choices"];
}

/**
 * The stand-in: `plan as <id>` is answered with the proposal in `<id>.plan`; a
 * worker whose prompt says `WORKER ask` asks for a permission, and it and one
 * that says `WORKER hold` work until the file `go` is there, or a Stop. The
 * rest is answered at once.
 */
async function claudeStandIn(profile: string): Promise<string> {
  const file = join(profile, "claude-stand-in.cjs");
  await writeFile(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (!args.includes("-p")) { process.stdout.write("9.9.9 (Claude Code)\\n"); process.exit(0); }
const id = args[Math.max(args.indexOf("--session-id"), args.indexOf("--resume")) + 1];
const cwd = process.cwd();
const dir = join(${JSON.stringify(join(profile, "agent-home", ".claude", "projects"))}, cwd.replace(/[^A-Za-z0-9]/g, "-"));
const out = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
out({ type: "system", subtype: "init", session_id: id, cwd, permissionMode: "default", tools: [] });
const keep = (role, message) => {
  fs.mkdirSync(dir, { recursive: true });
  const row = { type: role, uuid: randomUUID(), sessionId: id, cwd, timestamp: new Date().toISOString(), message: { role, ...message } };
  fs.appendFileSync(join(dir, id + ".jsonl"), JSON.stringify(row) + "\\n");
  return row;
};
let stopped = false;
const turn = async (message) => {
  const { content } = message.message;
  const said = typeof content === "string" ? content : content.map((part) => part.text ?? "").join("");
  out({ ...keep("user", { content }), session_id: id, isReplay: true });
  let text = "Done.\\n\\nSTATUS: done";
  const plan = /plan as (\\w+)/.exec(said);
  if (plan) text = "<lanework_proposal>" + fs.readFileSync(join(${JSON.stringify(profile)}, plan[1] + ".plan"), "utf8") + "</lanework_proposal>";
  // The conductor's own turns quote its workers' prompts.
  const worker = /\\/worktrees\\//.test(cwd);
  if (worker && /WORKER ask/.test(said)) {
    out({ type: "control_request", request_id: "ask-" + randomUUID(), request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "bun run build", description: "Build it" } } });
  }
  stopped = false;
  if (worker && /WORKER (ask|hold)/.test(said))
    while (!stopped && !fs.existsSync(${JSON.stringify(join(profile, "go"))})) await new Promise((resolve) => setTimeout(resolve, 50));
  if (stopped) return out({ type: "result", subtype: "error_during_execution", is_error: true, result: "", session_id: id });
  out({ ...keep("assistant", { id: "msg_" + randomUUID(), stop_reason: "end_turn", content: [{ type: "text", text }] }), session_id: id });
  out({ type: "result", subtype: "success", is_error: false, result: text, session_id: id });
};
let queue = Promise.resolve();
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf("\\n"); end >= 0; end = buffer.indexOf("\\n")) {
    const text = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (!text.trim()) continue;
    const message = JSON.parse(text);
    if (message.type === "control_request") {
      if (message.request.subtype === "interrupt") stopped = true;
      out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    } else if (message.type === "user") queue = queue.then(() => turn(message));
  }
});
process.stdin.on("end", () => process.exit(0));
`,
    { mode: 0o755 },
  );
  return file;
}

const planner: TeamLeadInput = {
  id: "planner",
  name: "Planner",
  icon: "Robot02Icon",
  lead: { agent: "claude", model: "claude-opus-5-5", effort: "medium" },
  instructions: "",
  contextFiles: [],
  workers: [],
  maxWorkers: 3,
  checks: [],
  jev: null,
  permission: null,
};

const MODEL = "claude-sonnet-5-5";

const proposal = (title: string, tasks: Planned[]) =>
  JSON.stringify({
    title,
    summary: `${title}.`,
    tasks: tasks.map((task) => ({
      agent: "claude",
      model: MODEL,
      effort: "medium",
      dependsOn: [],
      ...task,
    })),
  });

/** The conductor's chat open in project Alpha, its Sessions panel closed. */
export async function openConductor() {
  const plane = await startStubPlane({
    projects: [
      {
        id: "ws-alpha",
        slug: "alpha",
        name: "Alpha",
        path: null,
        baseBranch: null,
      },
    ],
  });
  plane.setBoard("ws-alpha", {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  });
  const profile = await mkdtemp(join(tmpdir(), "lanew-runs-"));
  const home = join(profile, "home");
  await mkdir(home, { recursive: true });
  await mkdir(join(profile, "agent-home", ".claude", "projects"), {
    recursive: true,
  });
  await seedCredential(home, plane.origin);
  await mkdir(join(profile, "alpha", "src"), { recursive: true });
  const repo = await realpath(join(profile, "alpha"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  await writeFile(join(repo, "README.md"), "# Alpha\n");
  await writeFile(join(repo, "src", "settings.ts"), "export {};\n");
  git("init", "-q", "-b", "main");
  git("config", "commit.gpgsign", "false");
  git("add", "-A");
  git("commit", "-q", "-m", "init");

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

  const claude = await claudeStandIn(profile);
  const launch = async () => {
    const app = await electron.launch({
      args: [join(import.meta.dirname, "..")],
      env: {
        ...launchEnv({ profile, home, apiUrl: plane.origin }),
        LANEWORK_TEST_AGENT_HOME: join(profile, "agent-home"),
        LANEWORK_CLAUDE_BIN: claude,
        LANEWORK_TERMINAL_AGENTS: "claude",
      },
    });
    return { app, page: await app.firstWindow() };
  };
  let live: { app: ElectronApplication; page: Page } = await launch();
  let chat: string | undefined;

  await chooseProject(live.page, "Alpha");
  await live.page.evaluate(async (lead) => {
    const { desktop } = window as unknown as {
      desktop: { leads: DesktopLeadsApi };
    };
    await desktop.leads.savePersonal("ws-alpha", lead);
  }, planner);

  const held = {
    get app() {
      return live.app;
    },
    get page() {
      return live.page;
    },
    repo,
    git,
    /** The conductor's conversation: there once it has planned. */
    get chat() {
      if (!chat) throw new Error("Plan something first");
      return chat;
    },
    /** One turn of the conductor that proposes `tasks`. */
    async plan(id: string, title: string, tasks: Planned[]) {
      await writeFile(join(profile, `${id}.plan`), proposal(title, tasks));
      chat = await live.page.evaluate(
        async ({ to, ...request }) => {
          const { desktop } = window as unknown as {
            desktop: { conversation: DesktopConversationApi };
          };
          if (!to)
            return (
              await desktop.conversation.start({
                ...request,
                conductor: "planner",
              })
            ).conversation;
          await desktop.conversation.send({ ...request, conversation: to });
          return to;
        },
        {
          to: chat,
          project: "ws-alpha",
          text: `<lanework_conductor id="${id}" lead="planner" context="abc">\n<user_request>\nSend me a plan as ${id}\n</user_request>\n</lanework_conductor>`,
          attachments: [],
          settings: {
            model: "claude-opus-5-5",
            effort: "medium" as const,
            fast: false,
            permission: "manual" as const,
          },
        },
      );
    },
    /** Quit, save `runs` as an earlier session left them, and start again. */
    async withRuns(runs: Record<string, SavedRun>) {
      // Its plan is whole: a quit in the middle of a turn waits for it.
      await held.openChat();
      await live.page.getByRole("button", { name: /^Approve/ }).waitFor();
      await live.app.close();
      const dir = join(profile, "orchestration", "runs");
      await mkdir(dir, { recursive: true });
      for (const [id, saved] of Object.entries(runs))
        await writeFile(
          join(dir, `${id}.json`),
          JSON.stringify(
            record(id, held.chat, repo, git("rev-parse", "HEAD"), saved),
          ),
        );
      live = await launch();
    },
    /** What main keeps of a run now. */
    saved: async (id: string) =>
      JSON.parse(
        await readFile(
          join(profile, "orchestration", "runs", `${id}.json`),
          "utf8",
        ),
      ) as { run: OrchestrationRun },
    /** The workers that hold go on, and end. */
    go: () => writeFile(join(profile, "go"), ""),
    openChat: async () => {
      await waitForApp(live.page);
      await live.page.goto(`app://lanework/w/alpha/agents/chat/${held.chat}`);
    },
    close: async () => {
      await live.app.close();
      await plane.close();
      await removeProfile(profile);
    },
  };
  return held;
}

/** A run as main saves it. */
function record(
  id: string,
  lead: string,
  folder: string,
  baseline: string,
  saved: SavedRun,
) {
  const now = Date.now();
  const createdAt = now - saved.minutes * 60_000;
  return {
    version: 1,
    folder,
    title: saved.title,
    receipts: {},
    teamLead: null,
    tasks: Object.fromEntries(
      saved.tasks.map((task) => [
        task.id,
        {
          worktree: null,
          transcriptFolder: null,
          gitDir: null,
          scratch: null,
          baseline,
          turn: null,
          seen: false,
          lastText: "",
          inputs: [],
          ...saved.own?.[task.id],
        },
      ]),
    ),
    run: {
      id,
      project: "ws-alpha",
      lead,
      leadAgent: "claude",
      teamLead: null,
      status: saved.status,
      reason: saved.reason ?? null,
      maxWorkers: 3,
      choices: saved.choices ?? [],
      jev: false,
      autoResume: false,
      report: saved.report ?? null,
      createdAt,
      updatedAt: now,
      tasks: saved.tasks.map((task) => ({
        agent: "claude",
        model: MODEL,
        effort: "medium",
        tier: null,
        prompt: task.title,
        files: ["src"],
        dependsOn: [],
        status: "queued",
        accepted: false,
        adoptedNote: null,
        limited: false,
        resumeAt: null,
        result: "",
        error: null,
        needsInput: null,
        scopeApproval: null,
        conversation: null,
        branch: null,
        createdAt,
        updatedAt: now,
        ...task,
      })),
    },
  };
}

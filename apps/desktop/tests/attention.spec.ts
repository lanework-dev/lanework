// What needs the person, on the Dock and in the menu bar (FE-194): a chat
// that waits for a permission counts on both, a card on the board is only in
// the menu, each opens its place, and each goes when it is dealt with. A
// conductor's plan that waits for approval counts on both too.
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
import type { DesktopConversationApi } from "../shared/conversation";
import type { DesktopLeadsApi, TeamLeadInput } from "../shared/orchestration";
import type { Project } from "../shared/projects";
import {
  chooseProject,
  launchEnv,
  removeProfile,
  type StubCard,
  seedCredential,
  startStubPlane,
} from "./auth-fixtures";
import { electron } from "./electron";

test.skip(
  process.platform !== "darwin",
  "The Dock and the menu bar are macOS's.",
);

const projects: Project[] = ["alpha", "beta"].map((slug) => ({
  id: `ws-${slug}`,
  slug,
  name: slug === "alpha" ? "Alpha" : "Beta",
  path: null,
  baseBranch: null,
}));

// Keys that say nothing of what the lanes are for: the role does.
const columns = [
  { key: "ideas", name: "Ideas", role: "intake" },
  { key: "next", name: "Next", role: "start" },
  { key: "doing", name: "Doing", role: "active" },
  { key: "check", name: "Check", role: "review" },
  { key: "shipped", name: "Shipped", role: "done" },
];

const card = (n: number, columnKey: string, title: string): StubCard => ({
  id: `card-${n}`,
  revision: 1,
  title,
  body: "",
  columnKey,
  categoryKey: null,
  taskId: `FE-${n}`,
  priority: null,
  tags: [],
  rank: `a${n}`,
  createdAt: null,
  updatedAt: null,
  checklist:
    columnKey === "check"
      ? []
      : [
          {
            key: "D1",
            section: "decisions",
            text: "Pick one",
            checked: false,
            checkedAt: null,
            note: null,
          },
        ],
});

/**
 * A stand-in `claude`: it asks for a permission, then answers "pong"; told
 * `PLAN: <title>`, it writes that plan as its answer, and nothing else.
 */
async function claudeStandIn(profile: string): Promise<string> {
  const file = join(profile, "claude-stand-in.cjs");
  await writeFile(
    file,
    `#!${process.execPath}
const { appendFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
if (!args.includes("-p")) { process.stdout.write("9.9.9 (Claude Code)\\n"); process.exit(0); }
const at = Math.max(args.indexOf("--session-id"), args.indexOf("--resume"));
const id = args[at + 1];
const out = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
out({ type: "system", subtype: "init", session_id: id, cwd: process.cwd(), permissionMode: "default", tools: [] });
const dir = join(${JSON.stringify(join(profile, "agent-home", ".claude", "projects"))}, process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
const write = (role, content, more) => {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, id + ".jsonl"), JSON.stringify({ type: role, uuid: String(Math.random()), sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role, content, ...more } }) + "\\n");
};
const planned = (said, title) => {
  const task = { id: "one", title: "One", prompt: "Do it", agent: "claude", model: null, effort: null, files: ["README.md"], dependsOn: [] };
  const text = "<lanework_proposal>" + JSON.stringify({ title, summary: "One step.", tasks: [task] }) + "</lanework_proposal>";
  write("user", said);
  write("assistant", [{ type: "text", text }], { id: "m" + Date.now(), stop_reason: "end_turn" });
  out({ type: "result", subtype: "success", is_error: false, result: text, session_id: id });
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf("\\n"); end >= 0; end = buffer.indexOf("\\n")) {
    const text = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (!text.trim()) continue;
    const message = JSON.parse(text);
    if (message.type === "control_request")
      out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    else if (message.type === "user") {
      const { content } = message.message;
      const said = typeof content === "string" ? content : content.map((part) => part.text ?? "").join("");
      const plan = /PLAN: (.*)/.exec(said);
      if (plan) planned(said, plan[1]);
      else out({ type: "control_request", request_id: "ask-" + Date.now(), request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo hi" } } });
    }
    else if (message.type === "control_response")
      out({ type: "result", subtype: "success", is_error: false, result: "pong", session_id: id });
  }
});
process.stdin.on("end", () => process.exit(0));
`,
    { mode: 0o755 },
  );
  return file;
}

/** Keep the menu main builds for the tray, which Electron does not hand out. */
const watchMenu = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    const held = globalThis as { trayMenu?: Electron.Menu };
    const build = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (template) => {
      const menu = build(template);
      if (menu.items.some((item) => item.label === "Quit Lanework"))
        if (menu.items.some((item) => item.label === "Open Lanework"))
          held.trayMenu = menu;
      return menu;
    };
  });
/** The rows above "Open Lanework". */
const menu = (app: ElectronApplication) =>
  app.evaluate(() => {
    const held = globalThis as { trayMenu?: Electron.Menu };
    const rows = (held.trayMenu?.items ?? []).map((item) =>
      item.type === "separator" ? "-" : item.label,
    );
    return rows.slice(0, rows.indexOf("Open Lanework"));
  });
const press = (app: ElectronApplication, label: string) =>
  app.evaluate((_electron, name) => {
    const held = globalThis as { trayMenu?: Electron.Menu };
    held.trayMenu?.items.find((item) => item.label === name)?.click();
  }, label);
const badge = (app: ElectronApplication) =>
  app.evaluate((electron) => electron.app.dock?.getBadge() ?? "");

/** A signed-in profile whose two projects have a folder here. */
async function prepare(origin: string) {
  const profile = await mkdtemp(join(tmpdir(), "lanew-attention-"));
  const home = join(profile, "home");
  await mkdir(home, { recursive: true });
  await mkdir(join(profile, "agent-home", ".claude", "projects"), {
    recursive: true,
  });
  await seedCredential(home, origin);
  const previous = process.env.LANEWORK_HOME;
  process.env.LANEWORK_HOME = home;
  for (const { slug } of projects) {
    await mkdir(join(profile, slug));
    await writeFolders(
      {
        machineId: "test-machine",
        userId: "test-user",
        apiUrl: origin,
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
  const claude = await claudeStandIn(profile);
  const launch = () =>
    electron.launch({
      args: [join(import.meta.dirname, "..")],
      env: {
        ...launchEnv({ profile, home, apiUrl: origin }),
        LANEWORK_TEST_AGENT_HOME: join(profile, "agent-home"),
        LANEWORK_CLAUDE_BIN: claude,
      },
    });
  return { profile, launch };
}

const settings = {
  model: "claude-opus-5-5",
  effort: "medium" as const,
  fast: false,
  permission: "manual" as const,
};

/** The page's own API: what its buttons call. */
interface Surface {
  desktop: {
    attention: { setCancelledPlans: (ids: string[]) => Promise<void> };
    conversation: DesktopConversationApi;
    leads: DesktopLeadsApi;
    terminal: {
      releaseAgentSessionConductor: (
        project: string,
        agent: "claude",
        id: string,
      ) => Promise<unknown>;
    };
  };
}

const ask = (page: Page, project: string, text: string) =>
  page.evaluate(
    async (request) => {
      const { desktop } = window as unknown as {
        desktop: { conversation: DesktopConversationApi };
      };
      return (await desktop.conversation.start(request)).conversation;
    },
    {
      project,
      text,
      attachments: [],
      settings,
    },
  );

test("a waiting chat is on the Dock and in the menu, a card only in the menu", async () => {
  test.setTimeout(90_000);
  const plane = await startStubPlane({ projects });
  plane.setBoard("ws-alpha", {
    columns,
    cards: [
      card(1, "ideas", "Someday"),
      card(2, "doing", "Pick the store"),
      card(3, "check", "Look at the list"),
    ],
  });
  plane.setBoard("ws-beta", { columns, cards: [] });
  const { profile, launch } = await prepare(plane.origin);
  const app = await launch();
  try {
    await watchMenu(app);
    const page = await app.firstWindow();
    await chooseProject(page, "Alpha");
    await page.goto("app://lanework/w/alpha/issues");
    await expect(page.getByText("Look at the list")).toBeVisible();

    // The board's rows do not say which boxes are open: FE-2 is not claimed.
    await expect
      .poll(() => menu(app))
      .toEqual(["Issues", "Review FE-3 Look at the list", "-"]);
    expect(await badge(app)).toBe("");

    // Read whole once it is opened.
    await page.goto("app://lanework/w/alpha/issues/FE-2");
    await expect
      .poll(() => menu(app))
      .toEqual([
        "Issues",
        "Review FE-3 Look at the list",
        "Decide FE-2 Pick the store",
        "-",
      ]);

    // A chat of another project: both, and now the projects are named.
    const chat = await ask(page, "ws-beta", "Run the build");
    await expect.poll(() => badge(app)).toBe("1");
    const rows = await menu(app);
    expect(rows[0]).toBe("Waiting for you");
    expect(rows[1]).toMatch(/ needs permission \(Beta\)$/);
    expect(rows).toContain("Review FE-3 Look at the list (Alpha)");

    // Opening hides neither: an answer and a move do.
    await press(app, rows[1] as string);
    await expect(page).toHaveURL(new RegExp(`/w/beta/agents/chat/${chat}$`));
    expect(await badge(app)).toBe("1");
    // On the card in the chat: the island offers the same answer. A press
    // right after a card shows is not taken for one meant for it.
    await page.waitForTimeout(500);
    await page
      .getByRole("main")
      .getByRole("button", { name: "Allow", exact: true })
      .click();
    await expect.poll(() => badge(app)).toBe("");
    await press(app, "Review FE-3 Look at the list");
    await expect(page).toHaveURL(/\/w\/alpha\/issues\/FE-3$/);
    expect(await menu(app)).toContain("Review FE-3 Look at the list");
    await page.evaluate(() =>
      (
        window as unknown as {
          desktop: {
            projects: {
              board: { move: (...args: unknown[]) => Promise<unknown> };
            };
          };
        }
      ).desktop.projects.board.move("ws-alpha", "card-3", "shipped"),
    );
    await expect
      .poll(() => menu(app))
      .toEqual(["Issues", "Decide FE-2 Pick the store", "-"]);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("a conductor's plan waits on both until it is dealt with", async () => {
  test.setTimeout(90_000);
  const plane = await startStubPlane({ projects });
  for (const id of ["ws-alpha", "ws-beta"])
    plane.setBoard(id, { columns, cards: [] });
  const { profile, launch } = await prepare(plane.origin);
  let app = await launch();
  try {
    await watchMenu(app);
    let page = await app.firstWindow();
    // Beta's conductor works while Alpha is on screen.
    await chooseProject(page, "Alpha");
    await page.goto("app://lanework/w/alpha/issues");
    const lead: TeamLeadInput = {
      id: "planner",
      name: "Planner",
      icon: "Robot02Icon",
      lead: { agent: "claude", model: "claude-opus-5-5", effort: "medium" },
      instructions: "",
      contextFiles: [],
      workers: [],
      maxWorkers: 2,
      checks: [],
      jev: null,
      permission: null,
    };
    await page.evaluate(
      (input) =>
        (window as unknown as Surface).desktop.leads.savePersonal(
          "ws-beta",
          input,
        ),
      lead,
    );
    /** One turn of the conductor: its first starts the chat. */
    const plan = (id: string, title: string, conversation?: string) =>
      page.evaluate(
        async ({ conversation: to, ...request }) => {
          const api = (window as unknown as Surface).desktop.conversation;
          if (!to)
            return (await api.start({ ...request, conductor: "planner" }))
              .conversation;
          await api.send({ ...request, conversation: to });
          return to;
        },
        {
          conversation,
          project: "ws-beta",
          text: `<lanework_conductor id="${id}" lead="planner" context="abc">\n<user_request>\nPLAN: ${title}\n</user_request>\n</lanework_conductor>`,
          attachments: [],
          settings,
        },
      );
    const waits = (...titles: string[]) =>
      expect
        .poll(() => menu(app))
        .toEqual(
          titles.length
            ? [
                "Plans to approve",
                ...titles.map((title) => `Approve ${title}`),
                "-",
              ]
            : [],
        );

    const chat = await plan("p1", "Split the page");
    await waits("Split the page");
    expect(await badge(app)).toBe("1");
    await plan("p2", "Split it in two", chat);
    await waits("Split it in two");

    // Opening it hides nothing.
    await press(app, "Approve Split it in two");
    await expect(page).toHaveURL(new RegExp(`/w/beta/agents/chat/${chat}$`));
    expect(await badge(app)).toBe("1");

    const cancelled = (ids: string[]) =>
      page.evaluate(
        (list) =>
          (window as unknown as Surface).desktop.attention.setCancelledPlans(
            list,
          ),
        ids,
      );
    await cancelled(["p2"]);
    await waits();
    expect(await badge(app)).toBe("");
    await cancelled([]);
    await waits("Split it in two");

    // Still waiting at the next start, before its project is opened.
    await app.close();
    app = await launch();
    await watchMenu(app);
    page = await app.firstWindow();
    await waits("Split it in two");
    await page.evaluate(
      (id) =>
        (
          window as unknown as Surface
        ).desktop.terminal.releaseAgentSessionConductor(
          "ws-beta",
          "claude",
          id,
        ),
      chat,
    );
    await waits();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

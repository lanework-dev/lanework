// The Allow / Deny card in a chat (FE-289): what it says of a call, what sits
// under its ⋯ menu, and that a double click never answers the next request.
// A stand-in `claude` asks for the tool calls its message lists.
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
import {
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import type { MachineRecord } from "../electron/main/auth/store";
import { writeFolders } from "../electron/main/projects/store";
import type { DesktopApi } from "../shared/desktop";
import { USER_DENIED } from "../shared/permission-words";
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

const project: Project = {
  id: "ws-alpha",
  slug: "alpha",
  name: "Alpha",
  path: null,
  baseBranch: null,
};

const card = (taskId: string, title: string): StubCard => ({
  id: `item-${taskId}`,
  revision: 1,
  title,
  body: "",
  columnKey: "todo",
  categoryKey: null,
  taskId,
  priority: null,
  tags: [],
  rank: taskId,
  createdAt: null,
  updatedAt: null,
});

type Call = [tool: string, input: Record<string, unknown>];

/** A card of either kind, by its region's name. */
const CARD = /^Permission for | asks: /;

/** Asks for every call of `ASK [...]` at once; each answer goes to `log`. */
const standIn = (log: string, agentHome: string) => `#!${process.execPath}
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
const dir = join(${JSON.stringify(agentHome)}, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
fs.mkdirSync(dir, { recursive: true });
const out = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
out({ type: "system", subtype: "init", session_id: id, cwd, permissionMode: "default", tools: [] });
const waiting = new Map();
const turn = async (message) => {
  const content = message.message.content;
  const text = typeof content === "string" ? content : content.map((part) => part.text || "").join("");
  const line = (rest) => ({ uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: id, cwd, ...rest });
  const keep = (row) => fs.appendFileSync(join(dir, id + ".jsonl"), JSON.stringify(row) + "\\n");
  const user = line({ type: "user", message: { role: "user", content } });
  keep(user);
  out({ ...user, session_id: id, isReplay: true });
  const calls = JSON.parse(/ASK (\\[.*\\])/s.exec(text)[1]);
  if (text.startsWith("LATER")) await new Promise((resolve) => setTimeout(resolve, 6000));
  await Promise.all(calls.map(([tool, input], index) => new Promise((resolve) => {
    const request = "ask-" + index + "-" + randomUUID();
    waiting.set(request, (answer) => {
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ index, behavior: answer.behavior, message: answer.message, answers: answer.updatedInput?.answers }) + "\\n");
      resolve();
    });
    out({ type: "control_request", request_id: request, request: {
      subtype: "can_use_tool", tool_name: tool, input,
      // As Claude does for a file: allow, and accept the session's next edits.
      ...(tool === "Write" && { permission_suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] }),
    } });
  })));
  const said = line({ type: "assistant", message: { id: "msg_" + randomUUID(), role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "done" }] } });
  keep(said);
  out({ ...said, session_id: id });
  keep(line({ type: "system", subtype: "turn_duration" }));
  out({ type: "result", subtype: "success", is_error: false, result: "done", session_id: id });
};
let queue = Promise.resolve();
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let at; (at = buffer.indexOf("\\n")) >= 0; ) {
    const row = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (!row.trim()) continue;
    const message = JSON.parse(row);
    if (message.type === "control_request")
      out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    else if (message.type === "control_response")
      waiting.get(message.response.request_id)?.(message.response.response);
    else if (message.type === "user") queue = queue.then(() => turn(message));
  }
});
process.stdin.on("end", () => process.exit(0));
`;

interface Setup {
  app: ElectronApplication;
  page: Page;
  /** The card in front, once the calls are asked for. */
  front: Locator;
  /** The project's folder. */
  folder: string;
  /** What was answered so far, in order. */
  answers: () => Promise<
    {
      index: number;
      behavior: string;
      message?: string;
      /** What a question was answered with, by its text. */
      answers?: Record<string, string>;
    }[]
  >;
}

/** A chat whose agent waits on `calls`; the last one stands in front. */
async function asking(
  asked: Call[] | ((folder: string) => Promise<Call[]>),
  run: (setup: Setup) => Promise<void>,
  /** The project's files, by name. */
  files: Record<string, string> = {},
  /** Asks some seconds later, and does not wait for the card. */
  later = false,
) {
  const plane = await startStubPlane({ projects: [project] });
  plane.setBoard(project.id as string, {
    columns: [
      { key: "todo", name: "To-Do", role: "start" },
      { key: "done", name: "Shipped", role: "done" },
    ],
    cards: [
      card("FE-288", "Draw a picked element as a tile"),
      card("FE-290", "Second card"),
    ],
  });
  const profile = await realpath(
    await mkdtemp(join(tmpdir(), "lanework-permission-card-")),
  );
  const home = join(profile, "home");
  const agentHome = join(profile, "agent-home");
  const folder = join(profile, "alpha");
  const log = join(profile, "answers.jsonl");
  for (const path of [home, folder]) await mkdir(path);
  for (const [name, text] of Object.entries(files))
    await writeFile(join(folder, name), text);
  const calls = typeof asked === "function" ? await asked(folder) : asked;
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
  const claude = join(profile, "claude-stand-in.cjs");
  await writeFile(claude, standIn(log, agentHome), { mode: 0o755 });

  const app = await electron.launch({
    args: [join(import.meta.dirname, "..")],
    env: {
      ...launchEnv({ profile, home, apiUrl: plane.origin }),
      LANEWORK_TEST_AGENT_HOME: agentHome,
      LANEWORK_CLAUDE_BIN: claude,
      LANEWORK_TERMINAL_AGENTS: "claude",
    },
  });
  try {
    const page = await app.firstWindow();
    await chooseProject(page, "Alpha");
    await page.goto("app://lanework/w/alpha/issues");
    await expect(page.getByText("FE-290").first()).toBeVisible();
    const conversation = await page.evaluate(
      async ({ project, text }) => {
        const { desktop } = globalThis as unknown as { desktop: DesktopApi };
        const started = await desktop.conversation.start({
          project,
          text,
          attachments: [],
          settings: {
            model: "claude-opus-5-5",
            effort: "medium",
            fast: false,
            permission: "manual",
          },
        } as never);
        return started.conversation;
      },
      {
        project: project.id as string,
        text: `${later ? "LATER " : ""}ASK ${JSON.stringify(calls)}`,
      },
    );
    await page.goto(`app://lanework/w/alpha/agents/chat/${conversation}`);
    const front = page.getByRole("region", { name: CARD }).last();
    if (!later) {
      await expect(front).toBeVisible();
      // A card just come forward ignores presses for a moment.
      await page.waitForTimeout(500);
    }
    await run({
      app,
      page,
      front,
      folder,
      answers: async () =>
        (await readFile(log, "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
    });
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
}

const move = (
  taskId: string,
  more: Record<string, unknown> = {},
  board = project.id as string,
): Call => [
  "mcp__lanework__set_status",
  { board_id: board, card: taskId, status: "done", ...more },
];

const button = (front: Locator, name: string) =>
  front.getByRole("button", { name, exact: true });

test("a card's move names the card and its lane, the answers beside them", async () => {
  test.setTimeout(60_000);
  await asking([move("FE-288")], async ({ page, front, answers }) => {
    await expect(front.getByRole("heading")).toHaveText(
      "Move FE-288 to Shipped",
    );
    await expect(
      front.getByText("Draw a picked element as a tile"),
    ).toBeVisible();
    await expect(front).not.toContainText("board_id");
    // One block: the title and Allow stand on the same row.
    const title = await front.getByRole("heading").boundingBox();
    const allow = await button(front, "Allow").boundingBox();
    expect(title && allow && allow.y < title.y + title.height).toBe(true);
    // No answer takes the focus by itself.
    await expect(button(front, "Allow")).not.toBeFocused();
    await expect(button(front, "Deny")).not.toBeFocused();
    // One shape: the arrow starts where Allow ends, as tall as it is.
    const arrow = await button(front, "More ways to allow").boundingBox();
    expect(arrow && allow && Math.round(arrow.x)).toBe(
      allow && Math.round(allow.x + allow.width),
    );
    expect(arrow?.height).toBe(allow?.height);
    await button(front, "More ways to allow").hover();
    await expect(
      page.locator('[data-slot="tooltip-content"]').filter({
        hasText: "More ways to allow",
      }),
    ).toBeVisible();

    await button(front, "More options").click();
    await expect(page.getByRole("menuitem")).toHaveText([
      "Show input",
      "Copy input",
    ]);
    await page.getByRole("menuitem", { name: "Show input" }).click();
    await expect(front).toContainText('"board_id"');
    await button(front, "More ways to allow").click();
    await expect(page.getByRole("menuitem")).toHaveText(["Always allow…"]);
    await page.getByRole("menuitem", { name: "Always allow…" }).click();
    await expect(
      front.getByRole("form", { name: "Always allow" }),
    ).toBeVisible();
    await button(front, "Cancel").click();
    await button(front, "Deny").click();
    await expect
      .poll(answers)
      .toEqual([{ index: 0, behavior: "deny", message: USER_DENIED }]);
  });
});

test("a board that is not loaded lends no name", async () => {
  test.setTimeout(60_000);
  await asking([move("FE-288", {}, "ws-other")], async ({ front }) => {
    await expect(front.getByRole("heading")).toHaveText("Move FE-288 to done");
    await expect(front).not.toContainText("Draw a picked element");
  });
});

test("a reason, a warning and an emptied note stay in plain sight", async () => {
  test.setTimeout(60_000);
  const board_id = project.id as string;
  await asking(
    [
      move("FE-288", { reason: "The note is cut." }),
      ["mcp__lanework__delete_review", { board_id, card: "FE-288" }],
      [
        "mcp__lanework__toggle_item",
        { board_id, card: "FE-288", key: "V2", note: "" },
      ],
    ],
    async ({ page, front }) => {
      await page.getByRole("button", { name: "Show all" }).click();
      const cards = page.getByRole("region", { name: /^Permission for / });
      await expect(cards).toHaveCount(3);
      await expect(cards.nth(0)).toContainText("The note is cut.");
      await expect(cards.nth(1)).toContainText("deletes card");
      await expect(front.getByRole("heading")).toHaveText(
        "Update V2 on FE-288",
      );
      await expect(front).toContainText("empty");
    },
  );
});

test("a tool with no readable form shows its raw input at once, alone or spread out", async () => {
  test.setTimeout(60_000);
  await asking(
    [
      ["mcp__github__create_issue", { title: "Checkout fails" }],
      ["mcp__github__close_issue", { number: 42 }],
    ],
    async ({ page, front }) => {
      await expect(front).toContainText('"number"');
      await page.getByRole("button", { name: "Show all" }).click();
      const cards = page.getByRole("region", { name: /^Permission for / });
      await expect(cards.nth(0)).toContainText("Checkout fails");
      await expect(cards.nth(1)).toContainText('"number"');
    },
  );
});

test("BE-81: an act too long for a card to list is refused, and no card shows", async () => {
  test.setTimeout(60_000);
  const act = "mcp__lanework_control__browser_act";
  const type = (text: string) => ({ do: "type", ref: "e1", text });
  await asking(
    [
      [act, { steps: Array(4).fill(type("Long text. ".repeat(180))) }],
      // Past the most a card is given, whatever makes it so.
      [act, { steps: Array(8).fill(type('"'.repeat(2_000))) }],
      [act, { note: "x".repeat(20_000), do: "press", ref: "e4" }],
    ],
    async ({ page, front, answers }) => {
      await expect(front.getByRole("heading")).toHaveText(
        "Take 4 steps on the page",
      );
      await expect(front).not.toContainText("pending");
      // A long text is folded, and its step stays.
      await expect(front.getByRole("listitem")).toHaveCount(4);
      await expect(button(front, "Show more")).toHaveCount(4);
      const shots = process.env.BE81_SHOTS;
      if (shots) await page.screenshot({ path: `${shots}/steps-long.png` });
      const given = await answers();
      expect(given.map(({ index }) => index).sort()).toEqual([1, 2]);
      for (const { behavior, message } of given) {
        expect(behavior).toBe("deny");
        expect(message).toContain("too long for a permission card");
      }
    },
  );
});

test("BE-81: one card lists every step an agent takes on a page, and what it types", async () => {
  test.setTimeout(60_000);
  const act = "mcp__lanework_control__browser_act";
  const note =
    "Please leave it with the neighbour at number 12 when nobody is in.";
  await asking(
    [
      [act, { do: "press", ref: "e4" }],
      [
        act,
        {
          steps: [
            { do: "type", ref: "e1", text: "Ada Lovelace" },
            { do: "choose", ref: "e2", text: "Large" },
            { do: "type", ref: "e3", text: note },
            { do: "key", text: "Tab" },
            { do: "scroll", text: "down" },
            { do: "press", ref: "e4" },
          ],
        },
      ],
    ],
    async ({ app, page, front, answers }) => {
      await expect(front.getByRole("heading")).toHaveText(
        "Take 6 steps on the page",
      );
      const steps = front.getByRole("listitem");
      await expect(steps).toHaveCount(6);
      for (const [at, text] of [
        "Ada Lovelace",
        "Large",
        note,
        "Tab",
        "down",
      ].entries())
        await expect(steps.nth(at)).toContainText(text);
      await expect(front).not.toContainText('"do"');

      const shots = process.env.BE81_SHOTS;
      const size = (width: number, height: number) =>
        app.evaluate(
          ({ BrowserWindow }, [width, height]) => {
            const [window] = BrowserWindow.getAllWindows();
            window?.setContentSize(width ?? 0, height ?? 0);
          },
          [width, height],
        );
      for (const theme of ["light", "dark"] as const) {
        await app.evaluate(({ nativeTheme }, theme) => {
          nativeTheme.themeSource = theme;
        }, theme);
        await page.waitForTimeout(300);
        if (shots)
          await page.screenshot({ path: `${shots}/steps-${theme}.png` });
      }
      // The smallest window, with the Browser tab beside the chat.
      await size(900, 560);
      await page.getByRole("button", { name: "Toggle side panel" }).click();
      await page.waitForTimeout(500);
      if (shots) await page.screenshot({ path: `${shots}/steps-narrow.png` });
      // Nothing runs off its side, and the answers stay in reach.
      expect(
        await front.evaluate((card) => card.scrollWidth - card.clientWidth),
      ).toBeLessThanOrEqual(0);
      await expect(button(front, "Allow")).toBeInViewport({ ratio: 1 });
      await size(1280, 800);
      await page.waitForTimeout(500);

      // The same standing answer as a single act has, and one No for all.
      const always = async () => {
        await button(front, "More ways to allow").click();
        const items = page.getByRole("menuitem");
        await expect(items.first()).toBeVisible();
        const words = await items.allInnerTexts();
        await page.keyboard.press("Escape");
        await expect(items).toHaveCount(0);
        return words;
      };
      const many = await always();
      expect(many).toContain("Always allow…");
      await button(front, "Deny").click();
      await expect(front.getByRole("heading")).toHaveText("Press on the page");
      await page.waitForTimeout(500);
      expect(await always()).toEqual(many);
      expect(await answers()).toMatchObject([
        { index: 1, behavior: "deny", message: USER_DENIED },
      ]);
    },
  );
});

test("a built-in rule's reason stands where Always allow would", async () => {
  test.setTimeout(60_000);
  await asking(
    [["Bash", { command: "git push origin main" }]],
    async ({ page, front }) => {
      await button(front, "More ways to allow").click();
      await expect(
        page.getByRole("menuitem", { name: "Always allow…" }),
      ).toHaveCount(0);
      await expect(
        page.getByText(/^Always allow is unavailable here\./),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await button(front, "More options").click();
      await expect(
        page.getByRole("menuitem", { name: "Copy command" }),
      ).toBeVisible();
    },
  );
});

test("a double click answers one request, never the one behind it", async () => {
  test.setTimeout(60_000);
  await asking(
    [move("FE-290"), move("FE-288")],
    async ({ page, front, answers }) => {
      await button(front, "Allow").dblclick();
      await expect(front.getByRole("heading")).toHaveText(
        "Move FE-290 to Shipped",
      );
      await page.waitForTimeout(500);
      expect(await answers()).toEqual([{ index: 1, behavior: "allow" }]);
      await button(front, "Allow").click();
      await expect.poll(async () => (await answers()).length).toBe(2);
    },
  );
});

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join("");
const changes = (front: Locator) =>
  front.getByRole("region", { name: "What this changes" });

test("a file's change reads as a diff, its raw input in the menu", async () => {
  test.setTimeout(60_000);
  await asking(
    [
      ["Write", { file_path: "new.ts", content: lines(400) }],
      ["Write", { file_path: "there.ts", content: "one\n2\n" }],
      [
        "Edit",
        {
          file_path: "long.ts",
          old_string: "line 731\n",
          new_string: "changed\n",
        },
      ],
    ],
    async ({ page, front, folder, answers }) => {
      await expect(front.getByRole("heading")).toHaveText(
        "Claude wants to edit long.ts",
      );
      await expect(front).not.toContainText("file_path");
      const box = changes(front);
      await expect(box).toContainText("changed");
      await expect(
        box.locator('[data-column-number="731"]').first(),
      ).toBeVisible();

      // The file changed while the card waits: read again with the window.
      await writeFile(join(folder, "long.ts"), `new\n${lines(900)}`);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(
        box.locator('[data-column-number="732"][data-line-type^="change"]'),
      ).not.toHaveCount(0);

      await button(front, "More options").click();
      await page.getByRole("menuitem", { name: "Show input" }).click();
      await expect(front).toContainText('"file_path"');
      await button(front, "Allow").click();

      await expect(front.getByRole("heading")).toHaveText(
        "Claude wants to overwrite there.ts",
      );
      await expect(front).toContainText("+1 −1");
      await page.waitForTimeout(500);
      await button(front, "Allow").click();

      await expect(front.getByRole("heading")).toHaveText(
        "Claude wants to create new.ts",
      );
      await expect(front).toContainText("+400");
      // The lines scroll, never the answers.
      const { inner, outer } = await changes(front).evaluate((element) => ({
        inner: element.scrollHeight,
        outer: element.clientHeight,
      }));
      expect(inner).toBeGreaterThan(outer);
      await expect(button(front, "Allow")).toBeInViewport({ ratio: 1 });

      // The wider ways to allow are behind the arrow, never in the row.
      await expect(front).not.toContainText("Auto-accept edits");
      await page.waitForTimeout(500);
      await button(front, "More ways to allow").click();
      await expect(page.getByRole("menuitem")).toHaveText([
        "Allow and switch to Auto-accept edits",
        "Always allow…",
      ]);
      await page.getByRole("menuitem", { name: /^Allow and switch/ }).click();
      await expect(front).toHaveCount(0);
      await expect
        .poll(async () => (await answers()).map((entry) => entry.behavior))
        .toEqual(["allow", "allow", "allow"]);
    },
    { "there.ts": "one\ntwo\n", "long.ts": lines(900) },
  );
});

test("what a diff cannot show is said, and no diff leaves the raw input", async () => {
  test.setTimeout(60_000);
  await asking(
    [
      ["Edit", { file_path: "a.ts" }],
      ["Write", { file_path: "/nowhere/b.ts", content: lines(4_200) }],
      [
        "Edit",
        { file_path: "a.ts", old_string: "missing", new_string: "text" },
      ],
    ],
    async ({ page, front }) => {
      await expect(front).toContainText(
        "The text to replace is not in the file as written here",
      );
      await button(front, "Deny").click();

      await expect(front).toContainText("in /nowhere/");
      await expect(front).toContainText(
        "Outside the folder this chat works in.",
      );
      await expect(front).toContainText(
        "1,200 more changed lines are not shown.",
      );
      await page.waitForTimeout(500);
      await button(front, "Deny").click();

      await expect(front.getByRole("heading")).toHaveText(
        "Claude wants to use Edit",
      );
      await expect(front).toContainText('"file_path"');
      await expect(changes(front)).toHaveCount(0);
    },
    { "a.ts": "one\n" },
  );
});

/** A repository of `lines.txt`, changed since its commit, and a new file. */
async function repository(folder: string, ...config: string[]) {
  await mkdir(folder, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-C",
      folder,
      ...["-c", "user.name=T", "-c", "user.email=t@example.invalid"],
      ...["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"],
      ...args,
    ]);
  git("init", "-q");
  await writeFile(join(folder, "lines.txt"), "one\ntwo\n");
  git("add", ".");
  git("commit", "-qm", "first");
  await writeFile(join(folder, "lines.txt"), "one\n2\nthree\n");
  await writeFile(join(folder, "new.txt"), "new\n");
  if (config.length) git("config", ...config);
}

test("a git command reads as what it does, in the folder it moves to", async () => {
  test.setTimeout(90_000);
  const said = "feat: add 16 sounds\n\nBell | glass, in `library/`.";
  const command = (folder: string, commit: string) =>
    [
      `cd ${folder}; set -e`,
      "git add lines.txt new.txt",
      commit,
      "git push -q origin main; git status -sb; bun run deploy 2>&1 | tail -12",
      "bun run sounds push 2>&1 | tail -22",
    ].join("\n");
  const byCat = `git commit -q -m "$(cat <<'EOF'\n${said}\nEOF\n)"`;
  const byFile = `git commit -q -F - <<'EOF'\n${said}\nEOF`;
  await asking(
    async (folder) => {
      const outside = join(folder, "..", "outside");
      await repository(join(folder, "web"));
      await repository(join(folder, "risky"), "filter.x.clean", "cat");
      await repository(outside);
      return [
        'bun test || git add a.ts && git commit -m "x',
        'bun test && git add a.ts && git commit -m "fix: x" || git push',
        command(outside, byFile),
        command(join(folder, "risky"), byFile),
        command(join(folder, "web"), byCat),
        command(join(folder, "web"), byFile),
      ].map((command): Call => ["Bash", { command }]);
    },
    async ({ page, front, folder }) => {
      const files = front.getByText("lines.txt", { exact: true });
      const next = async () => {
        await button(front, "Deny").click();
        await page.waitForTimeout(500);
      };
      for (const _ of [byFile, byCat]) {
        await expect(front.getByRole("heading").first()).toHaveText(
          "Commit, push and deploy, plus 1 other step",
        );
        await expect(front.getByText("in web", { exact: true })).toBeVisible();
        await expect(files).toBeVisible();
        await expect(front).toContainText("+2 −1");
        await expect(front).toContainText("Bell | glass, in `library/`.");
        await expect(front).toContainText("Then runs");
        await expect(front).not.toContainText("First runs");
        await expect(front).not.toContainText("EOF");
        await expect(front).not.toContainText("set -e");
        await expect(front).toContainText("git status -sb");
        await expect(front.getByText("push", { exact: true })).toBeVisible();
        await expect(front.getByText("deploy", { exact: true })).toBeVisible();
        await expect(button(front, "Allow")).toBeInViewport({ ratio: 1 });
        await next();
      }
      await front.getByText("risky", { exact: true }).hover();
      await expect(
        page.getByText(join(folder, "risky"), { exact: true }),
      ).toBeVisible();
      // Git settings that could run a program, then a folder nobody linked:
      // the paths alone.
      for (const _ of ["risky", "outside"]) {
        await expect(files).toBeVisible();
        await page.waitForTimeout(1_000);
        await expect(front).not.toContainText("+2");
        await next();
      }
      await expect(front).toContainText("First runs");
      await expect(front).toContainText("|| git push");
      await next();
      // An open quote: not read, so shown as it is.
      await expect(front.getByRole("heading")).toHaveText(
        "Claude wants to use Bash",
      );
      await expect(front).toContainText('git commit -m "x');
    },
  );
});

test("FE-311: a commit to a new branch names it, its files and its whole message", async () => {
  test.setTimeout(60_000);
  const commit = (options: string) =>
    `cd web && git switch -c docs/readme && git commit ${options} -- lines.txt`;
  await asking(
    async (folder) => {
      await repository(join(folder, "web"));
      return [
        // An option this app does not know: said, and no file is counted.
        commit('--fixup=HEAD -m "docs: x"'),
        commit('--amend --no-verify -m "docs: x"'),
        commit(
          '-m "docs: update readme" -m "Co-Authored-By: Claude <noreply@anthropic.com>"',
        ),
      ].map((command): Call => ["Bash", { command }]);
    },
    async ({ page, front }) => {
      const title = front.getByRole("heading").first();
      const next = async () => {
        await button(front, "Deny").click();
        await page.waitForTimeout(500);
      };
      await expect(title).toHaveText("Commit to new branch docs/readme");
      await expect(front).toContainText("Commit message");
      await expect(front).toContainText("docs: update readme");
      await expect(front).toContainText(
        "Co-Authored-By: Claude <noreply@anthropic.com>",
      );
      // The files it names, as they are on disk: the staged ones are not asked.
      await expect(front.getByText("lines.txt", { exact: true })).toBeVisible();
      await expect(front).toContainText("+2 −1");
      await expect(front).toContainText("Only these, staged or not");
      await expect(front).not.toContainText("git commit");
      await expect(front).not.toContainText('-m "');
      await next();

      await expect(title).toHaveText("Amend on new branch docs/readme");
      await expect(front).toContainText("amend");
      await expect(front).toContainText("no-verify");
      await next();

      await expect(
        front.getByText("--fixup=HEAD", { exact: true }),
      ).toBeVisible();
      await expect(front.getByText("lines.txt", { exact: true })).toBeVisible();
      await expect(front).not.toContainText("Only these");
    },
  );
});

test("a command that changes a file says so, and every step stands in its body", async () => {
  test.setTimeout(60_000);
  const commands: [command: string, title: string, last: string][] = [
    [
      String.raw`perl -0pi -e 's/\A# fnvoice\n\n/# fnvoice\n\nWebsite: https:\/\/youtube.com\n\n/' README.md && head -4 README.md && git diff --stat`,
      "Edit README.md with perl, plus 2 other steps",
      "git diff --stat",
    ],
    [
      "rm a.html && git status --short",
      "Delete a.html, plus 1 other step",
      "git status --short",
    ],
    [
      "cat > README.md <<'EOF'\n# fnvoice\nEOF\ngit diff --stat",
      "Write README.md, plus 1 other step",
      "git diff --stat",
    ],
    ["make && git status --short", "Claude wants to use Bash", "git status"],
  ];
  await asking(
    commands.map(([command]): Call => ["Bash", { command }]).reverse(),
    async ({ page, front, answers }) => {
      for (const [, title, last] of commands) {
        await expect(front.getByRole("heading")).toHaveText(title);
        await expect(front).toContainText(last);
        await button(front, "Deny").click();
        await page.waitForTimeout(500);
      }
      const given = await answers();
      expect(given.map((answer) => answer.message)).toEqual(
        commands.map(() => USER_DENIED),
      );
    },
  );
});

const CARRIER = "Which carrier should checkout quote by default?";
const NOTIFY = "How do we tell the customer?";
const carrier = {
  question: CARRIER,
  header: "Carrier",
  options: [
    { label: "Postal service (Recommended)", description: "3 to 5 days" },
    { label: "Courier", description: "Next day, twice the price" },
    { label: "Let the customer choose", description: "One more step" },
  ],
  multiSelect: false,
};
const notify = {
  question: NOTIFY,
  header: "Notice",
  options: [
    { label: "(recommended) Email", description: "" },
    { label: "Text message", description: "" },
  ],
  multiSelect: true,
};
const questions = (...asked: object[]): Call => [
  "AskUserQuestion",
  { questions: asked },
];
const radio = (scope: Locator, name: string) =>
  scope.getByRole("radio", { name, exact: true });
const box = (scope: Locator, name: string) =>
  scope.getByRole("checkbox", { name, exact: true });
const other = (scope: Locator) =>
  scope.getByRole("textbox", { name: "Something else" });

test("FE-304: options by letter, the count by ×, and the agent's own label sent back", async () => {
  test.setTimeout(60_000);
  await asking([questions(carrier, notify)], async ({ front, answers }) => {
    const title = front.getByRole("heading");
    await expect(title).toHaveText(CARRIER);
    // On the question's line, right before ×.
    const count = front.getByText("1 of 2", { exact: true });
    const at = async (node: Locator) => {
      const all = await node.boundingBox();
      if (!all) throw new Error("Not drawn");
      return { ...all, middle: all.y + all.height / 2 };
    };
    const dismiss = button(front, "Dismiss the questions");
    expect((await at(count)).x).toBeGreaterThan((await at(title)).x);
    expect((await at(count)).x).toBeLessThan((await at(dismiss)).x);
    for (const node of [count, dismiss])
      expect(
        Math.abs((await at(node)).middle - (await at(title)).middle),
      ).toBeLessThan(2);
    await expect(button(front, "Previous question")).toBeDisabled();

    // Named by their labels, with no letter; the mark is a badge.
    await expect(front.getByRole("radio")).toHaveCount(4);
    await expect(front.getByRole("radio")).toHaveText([
      /^APostal service\s*Recommended/,
      /^BCourier/,
      /^CLet the customer choose/,
      /^DSomething else$/,
    ]);
    await expect(front).not.toContainText("(Recommended)");
    const postal = radio(front, "Postal service Recommended");
    await expect(postal).toHaveAccessibleDescription("3 to 5 days");
    await expect(front.getByText("Choose one or more")).toHaveCount(0);
    await expect(button(front, "Continue")).toBeDisabled();
    await radio(front, "Courier").click();
    await postal.click();
    await expect(postal).toBeChecked();
    await expect(radio(front, "Courier")).not.toBeChecked();
    await button(front, "Continue").click();

    // The next question takes the focus, so it is read out.
    await expect(title).toHaveText(NOTIFY);
    await expect(title).toBeFocused();
    await expect(front.getByText("2 of 2", { exact: true })).toBeVisible();
    await expect(front.getByText("Choose one or more")).toBeVisible();
    await button(front, "Previous question").click();
    await expect(title).toBeFocused();
    await expect(postal).toBeChecked();
    await button(front, "Next question").click();

    // Several answers: a tick stands where the letter was.
    const email = box(front, "Email Recommended");
    await email.click();
    await box(front, "Text message").click();
    await expect(email).toBeChecked();
    await expect(email).toHaveText(/^Email/);
    await box(front, "Something else").click();
    await other(front).fill("A letter");
    await button(front, "Continue").click();
    await expect.poll(answers).toEqual([
      {
        index: 0,
        behavior: "allow",
        answers: {
          [CARRIER]: "Postal service (Recommended)",
          [NOTIFY]: "(recommended) Email, Text message, A letter",
        },
      },
    ]);
  });
});

test("FE-304: Something else is the last option, and its row takes the text", async () => {
  test.setTimeout(60_000);
  await asking([questions(carrier)], async ({ page, front, answers }) => {
    await expect(front.getByText(/\d of \d/)).toHaveCount(0);
    const row = radio(front, "Something else");
    const words = front.getByText("Something else", { exact: true });
    const before = await words.boundingBox();
    const height = (await front.boundingBox())?.height;
    await radio(front, "Courier").click();
    await row.click();
    await expect(other(front)).toBeFocused();
    await expect(row).toBeChecked();
    await expect(radio(front, "Courier")).not.toBeChecked();
    // In the same place: nothing moves.
    const after = await other(front).boundingBox();
    expect(before && after && Math.abs(before.x - after.x)).toBeLessThan(1);
    expect((await front.boundingBox())?.height).toBe(height);
    // An empty text is no answer.
    await page.keyboard.type("   ");
    await page.keyboard.press("Enter");
    await expect(button(front, "Continue")).toBeDisabled();
    // Choosing an option clears it.
    await page.keyboard.type("Drone");
    await radio(front, "Courier").click();
    await expect(other(front)).toHaveCount(0);
    await row.click();
    await expect(other(front)).toHaveValue("");
    await page.keyboard.type("By bike");
    expect(await answers()).toEqual([]);
    await page.keyboard.press("Enter");
    await expect
      .poll(answers)
      .toEqual([
        { index: 0, behavior: "allow", answers: { [CARRIER]: "By bike" } },
      ]);
  });
});

test("FE-304: letters and Enter answer, and nothing with a modifier or under a dialog", async () => {
  test.setTimeout(60_000);
  await asking(
    [questions(carrier, notify)],
    async ({ page, front, answers }) => {
      // By its attribute: no role is found on a page under a dialog.
      const checked = page.locator('[data-option][aria-checked="true"]');
      for (const key of ["Meta+b", "Control+b", "Alt+b", "Shift+B", "z"])
        await page.keyboard.press(key);
      await page.keyboard.press("Enter");
      await expect(checked).toHaveCount(0);
      await expect(front.getByRole("heading")).toHaveText(CARRIER);
      // Held down since before, or part of a word an input method composes.
      await page.evaluate(() => {
        for (const how of [{ repeat: true }, { isComposing: true }])
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", { key: "b", bubbles: true, ...how }),
          );
      });
      await expect(checked).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+k");
      const palette = page.getByRole("dialog");
      await expect(palette).toBeVisible();
      await palette.evaluate(() =>
        (document.activeElement as HTMLElement).blur(),
      );
      await page.keyboard.press("b");
      await expect(checked).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(palette).toHaveCount(0);

      await page.keyboard.press("a");
      await expect(radio(front, "Postal service Recommended")).toBeChecked();
      await page.keyboard.press("b");
      await expect(radio(front, "Courier")).toBeChecked();
      await expect(checked).toHaveCount(1);
      await page.keyboard.press("Enter");
      await expect(front.getByRole("heading")).toHaveText(NOTIFY);
      // Several: on, on and off again, and Enter goes on from there.
      await page.keyboard.press("a");
      await page.keyboard.press("b");
      await expect(checked).toHaveCount(2);
      await page.keyboard.press("b");
      await expect(checked).toHaveCount(1);
      // The letter itself is not typed in the field it opens.
      await page.keyboard.press("c");
      await expect(other(front)).toBeFocused();
      await expect(other(front)).toHaveValue("");
      await page.keyboard.type("ab");
      await expect(other(front)).toHaveValue("ab");
      await expect(checked).toHaveCount(2);
      await box(front, "Text message").focus();
      await page.keyboard.press("b");
      await page.keyboard.press("b");
      await page.keyboard.press("Enter");
      await expect.poll(answers).toEqual([
        {
          index: 0,
          behavior: "allow",
          answers: {
            [CARRIER]: "Courier",
            [NOTIFY]: "(recommended) Email, ab",
          },
        },
      ]);
    },
  );
});

test("FE-304: by keyboard alone, Tab and the arrows reach every option", async () => {
  test.setTimeout(60_000);
  await asking([questions(carrier)], async ({ page, front, answers }) => {
    await button(front, "Dismiss the questions").focus();
    await page.keyboard.press("Tab");
    const first = radio(front, "Postal service Recommended");
    await expect(first).toBeFocused();
    await expect(first).not.toBeChecked();
    await page.keyboard.press("ArrowDown");
    await expect(radio(front, "Courier")).toBeFocused();
    await expect(radio(front, "Courier")).toBeChecked();
    // Reached without a choice made: the answer stands until it is pressed.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(radio(front, "Something else")).toBeFocused();
    await expect(radio(front, "Let the customer choose")).toBeChecked();
    await page.keyboard.press("Space");
    await expect(other(front)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(radio(front, "Let the customer choose")).toBeFocused();
    // Enter on a button is that button's, once.
    await page.keyboard.press("Tab");
    await expect(button(front, "Skip")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(answers).toEqual([
      {
        index: 0,
        behavior: "deny",
        message: "The user skipped the questions.",
      },
    ]);
  });
});

test("FE-304: only the front card of a stack takes the keys", async () => {
  test.setTimeout(60_000);
  await asking(
    [questions(notify), questions(carrier), move("FE-288")],
    async ({ page, front, answers }) => {
      await expect(front).toContainText("3 pending");
      await expect(front.getByRole("heading")).toHaveText(
        "Move FE-288 to Shipped",
      );
      // The questions behind it are asked nothing.
      await page.keyboard.press("b");
      await page.keyboard.press("Enter");
      await expect(page.locator('[aria-checked="true"]')).toHaveCount(0);
      // Pressed in the page, the very moment the card comes forward: too soon.
      await page.evaluate((title) => {
        const timer = window.setInterval(() => {
          const shown = document.querySelector("[data-front] h3");
          if (shown?.textContent !== title) return;
          window.clearInterval(timer);
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", { key: "b", bubbles: true }),
          );
          document.body.dataset.tooSoon = "pressed";
        }, 5);
      }, CARRIER);
      await button(front, "Allow").click();
      await expect(front.getByRole("heading")).toHaveText(CARRIER);
      // The stack's count is not the question's.
      await expect(front).toContainText("2 pending");
      await expect(front.getByText(/\d of \d/)).toHaveCount(0);
      await expect(page.locator('body[data-too-soon="pressed"]')).toBeVisible();
      await expect(radio(front, "Courier")).not.toBeChecked();
      await page.waitForTimeout(500);
      await page.keyboard.press("b");
      await expect(radio(front, "Courier")).toBeChecked();
      await expect(page.locator('[aria-checked="true"]')).toHaveCount(1);
      await page.keyboard.press("Enter");
      await expect(front.getByRole("heading")).toHaveText(NOTIFY);
      expect(await answers()).toEqual([
        { index: 2, behavior: "allow" },
        { index: 1, behavior: "allow", answers: { [CARRIER]: "Courier" } },
      ]);
    },
  );
});

test("FE-304: a card that comes while a message is typed takes none of it", async () => {
  test.setTimeout(60_000);
  await asking(
    [questions(carrier)],
    async ({ page, front }) => {
      const composer = page.getByRole("textbox", { name: "Message Claude" });
      await composer.click();
      const until = Date.now() + 15_000;
      while (!(await front.isVisible()) && Date.now() < until)
        await page.keyboard.type("ab", { delay: 40 });
      await page.keyboard.type("abcabcabcabc", { delay: 60 });
      await expect(front.locator('[aria-checked="true"]')).toHaveCount(0);
      await page.waitForTimeout(1_200);
      await page.keyboard.press("b");
      await expect(radio(front, "Courier")).toBeChecked();
    },
    {},
    true,
  );
});

test("FE-304: with a chat in the page and one beside it, a key answers one", async () => {
  test.setTimeout(90_000);
  await asking([questions(carrier)], async ({ page, front, answers }) => {
    const pane = page.getByRole("complementary", { name: /^Side panel/ });
    const main = page.getByRole("main").getByRole("region", { name: CARD });
    await expect(front).toBeVisible();
    await page.locator("body").press("ControlOrMeta+t");
    await pane.getByTestId("side-pane-tile-side-chat").click();
    const composer = pane.getByRole("textbox").first();
    await composer.click();
    // A letter typed in the composer beside it is a letter.
    await page.keyboard.type("abc");
    await expect(composer).toHaveText("abc");
    await expect(main.locator('[aria-checked="true"]')).toHaveCount(0);
    await composer.fill(`ASK ${JSON.stringify([questions(carrier)])}`);
    await page.keyboard.press("Enter");
    const side = pane.getByRole("region", { name: CARD });
    await expect(side).toBeVisible();
    // The side last pressed has the keys.
    await page.waitForTimeout(1_200);
    await page.keyboard.press("b");
    await expect(radio(side, "Courier")).toBeChecked();
    await expect(main.locator('[aria-checked="true"]')).toHaveCount(0);
    await main.getByRole("heading").click();
    await page.keyboard.press("c");
    await expect(radio(main, "Let the customer choose")).toBeChecked();
    await expect(radio(side, "Courier")).toBeChecked();

    // Expanded, the panel covers the page: its card alone is seen.
    await pane.getByRole("button", { name: "Expand panel" }).click();
    await pane
      .getByRole("button", { name: "Shrink panel" })
      .evaluate((node) => (node as HTMLElement).blur());
    await page.keyboard.press("a");
    await expect(radio(side, "Postal service Recommended")).toBeChecked();
    await page.keyboard.press("Enter");
    await expect(side).toHaveCount(0);
    await page.keyboard.press("a");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    expect(await answers()).toEqual([
      {
        index: 0,
        behavior: "allow",
        answers: { [CARRIER]: "Postal service (Recommended)" },
      },
    ]);
    await pane.getByRole("button", { name: "Shrink panel" }).click();
    await expect(radio(main, "Let the customer choose")).toBeChecked();
  });
});

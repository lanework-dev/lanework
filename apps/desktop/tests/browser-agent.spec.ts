// Agents on the project's localhost pages (BE-77): where they may be, what
// they may read, and who has control. A stand-in `claude` runs the calls its
// message lists through the MCP server the app attached to it.
import { type ChildProcess, spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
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

test.skip(process.platform === "win32", "Whose a port is needs lsof.");

const project: Project = {
  id: "ws-alpha",
  slug: "alpha",
  name: "Alpha",
  path: null,
  baseBranch: null,
};

type Call = [tool: string, input: Record<string, unknown>];
interface Answer {
  text: string;
  error: boolean;
  picture: boolean;
}

const standIn = (out: string, agentHome: string) => `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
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
const config = JSON.parse(valueOf("--mcp-config") || "{}").mcpServers.lanework_control;
const env = { PATH: process.env.PATH, HOME: process.env.HOME };
for (const [key, value] of Object.entries(config.env))
  env[key] = value.replace(/\\$\\{(\\w+):-\\}/g, (_, name) => process.env[name] || "");
const server = spawn(config.command, config.args, { env, stdio: ["pipe", "pipe", "ignore"] });
const waiting = new Map();
let count = 0;
let read = "";
server.stdout.setEncoding("utf8");
server.stdout.on("data", (chunk) => {
  read += chunk;
  for (let at; (at = read.indexOf("\\n")) >= 0; read = read.slice(at + 1)) {
    const answer = JSON.parse(read.slice(0, at));
    waiting.get(answer.id)?.(answer);
  }
});
const rpc = (method, params) =>
  new Promise((resolve) => {
    waiting.set(++count, resolve);
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: count, method, params }) + "\\n");
  });
const turn = async (message) => {
  const content = message.message.content;
  const text = typeof content === "string" ? content : content.map((part) => part.text || "").join("");
  const line = (rest) => ({ uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: id, cwd, ...rest });
  const keep = (row) => fs.appendFileSync(join(dir, id + ".jsonl"), JSON.stringify(row) + "\\n");
  const user = line({ type: "user", message: { role: "user", content } });
  keep(user);
  out({ ...user, session_id: id, isReplay: true });
  const [, name, calls] = /RUN (\\S+) (\\[.*\\])/s.exec(text);
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stand-in", version: "1" } });
  const answers = [];
  for (const [tool, input] of JSON.parse(calls)) {
    if (tool === "tools") {
      const list = await rpc("tools/list", {});
      answers.push({ text: list.result.tools.map((one) => one.name).join(" "), error: false, picture: false });
      continue;
    }
    const { result, error } = await rpc("tools/call", { name: tool, arguments: input });
    answers.push({ text: result ? result.content[0].text : error.message, error: !result || result.isError === true, picture: result?.content[1]?.type === "image" });
  }
  fs.writeFileSync(join(${JSON.stringify(out)}, name + ".json"), JSON.stringify(answers));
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
    else if (message.type === "user") queue = queue.then(() => turn(message));
  }
});
process.stdin.on("end", () => { server.kill(); process.exit(0); });
`;

/** A site; `other` is one of another folder, which counts what it is asked. */
const SITE = `
const http = require("node:http");
const [port, other] = process.argv.slice(2);
const seen = [];
http.createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://x");
  if (pathname === "/seen") return response.end(JSON.stringify(seen));
  seen.push(pathname);
  if (pathname === "/away") { response.writeHead(302, { location: other + "/landed" }); return response.end(); }
  response.writeHead(200, { "content-type": "text/html" });
  if (pathname === "/login")
    return response.end('<title>In</title><label>Password <input id="pw" type="password" value="hunter2-x"></label><button id="show" onclick="pw.type=\\'text\\'">Show</button><p id="echo">Hello</p><script>echo.textContent="You typed "+pw.value</script>');
  response.end('<title>Shop</title><h1>Shop</h1><button id="buy" onclick="this.textContent=\\'Bought\\'">Buy</button><a href="' + other + '/landed">Other</a><iframe src="' + other + '/frame"></iframe>');
}).listen(Number(port), "127.0.0.1");
`;

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const at = probe.address();
      probe.close(() => done(typeof at === "object" && at ? at.port : 0));
    });
  });

interface Setup {
  app: ElectronApplication;
  page: Page;
  base: string;
  other: string;
  /** Have the chat run `calls`; its answers once the turn is over. */
  run: (...calls: Call[]) => Promise<Answer[]>;
  /** The same, not waited for. */
  begin: (...calls: Call[]) => Promise<() => Promise<Answer[]>>;
}

async function withAgent(test_: (setup: Setup) => Promise<void>) {
  const plane = await startStubPlane({ projects: [project] });
  plane.setBoard(project.id as string, {
    columns: [{ key: "todo", name: "To-Do", role: "start" }],
    cards: [],
  });
  const profile = await realpath(
    await mkdtemp(join(tmpdir(), "lanework-agent-page-")),
  );
  const [home, agentHome, out, folder, elsewhere] = [
    "home",
    "agent-home",
    "out",
    "alpha",
    "elsewhere",
  ].map((name) => join(profile, name)) as [
    string,
    string,
    string,
    string,
    string,
  ];
  for (const path of [home, out, folder, elsewhere]) await mkdir(path);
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

  const script = join(profile, "site.cjs");
  const claude = join(profile, "claude-stand-in.cjs");
  await writeFile(script, SITE);
  await writeFile(claude, standIn(out, agentHome), { mode: 0o755 });
  const [own, others] = [await freePort(), await freePort()];
  const other = `http://localhost:${others}`;
  const sites: ChildProcess[] = [
    spawn(process.execPath, [script, String(own), other], {
      cwd: folder,
      stdio: "ignore",
    }),
    spawn(process.execPath, [script, String(others), other], {
      cwd: elsewhere,
      stdio: "ignore",
    }),
  ];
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
    let conversation: string | null = null;
    let turns = 0;
    const begin: Setup["begin"] = async (...calls) => {
      turns += 1;
      const name = `t${turns}`;
      const request = {
        project: project.id as string,
        text: `RUN ${name} ${JSON.stringify(calls)}`,
        attachments: [],
        settings: {
          model: "claude-opus-5-5",
          effort: "medium",
          fast: false,
          permission: "bypassPermissions",
        },
      };
      conversation = await page.evaluate(
        async ({ request, conversation }) => {
          const { desktop } = globalThis as unknown as { desktop: DesktopApi };
          if (!conversation)
            return (await desktop.conversation.start(request as never))
              .conversation;
          await desktop.conversation.send({
            ...request,
            conversation,
          } as never);
          return conversation;
        },
        { request, conversation },
      );
      return async () => {
        const file = join(out, `${name}.json`);
        await expect
          .poll(() => readFile(file, "utf8").catch(() => ""), {
            timeout: 40_000,
          })
          .not.toBe("");
        return JSON.parse(await readFile(file, "utf8")) as Answer[];
      };
    };
    await test_({
      app,
      page,
      base: `http://localhost:${own}`,
      other,
      begin,
      run: async (...calls) => (await begin(...calls))(),
    });
  } finally {
    for (const site of sites) site.kill();
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
}

/** The user's own press, as main hears it: never through the page's script. */
const userPress = (app: ElectronApplication) =>
  app.evaluate(({ webContents }) => {
    const guest = webContents
      .getAllWebContents()
      .find((contents) => contents.getType() === "webview");
    for (const type of ["mouseDown", "mouseUp"] as const)
      guest?.sendInputEvent({
        type,
        x: 5,
        y: 5,
        button: "left",
        clickCount: 1,
      });
  });

const refOf = (answer: Answer | undefined, name: string) =>
  new RegExp(`"${name}" \\[(e\\d+)\\]`).exec(answer?.text ?? "")?.[1] ?? "";

test("an agent opens the project's page, presses a button and reads what changed", async () => {
  test.setTimeout(90_000);
  await withAgent(async ({ page, base, run }) => {
    const [opened] = await run(["browser_open", { url: base }]);
    expect(opened?.text).toContain('button "Buy"');
    expect(opened?.text).toContain("frame, not readable");
    const [pressed] = await run([
      "browser_act",
      { do: "press", ref: refOf(opened, "Buy") },
    ]);
    expect(pressed?.text).toContain('button "Bought"');
    // Its tab was made without opening the panel.
    await expect(page.getByTestId("browser-agent")).toBeHidden();
  });
});

test("a page whose id is not known yet as it attaches still opens", async () => {
  test.setTimeout(90_000);
  await withAgent(async ({ page, base, run }) => {
    // Seen under load: Electron says "did-attach" before the element has it.
    await page.evaluate(() => {
      const kind = Object.getPrototypeOf(document.createElement("webview")) as {
        getWebContentsId: () => number;
      };
      const real = kind.getWebContentsId;
      let early = 2;
      kind.getWebContentsId = function (this: unknown) {
        if (early-- > 0) throw new Error("must be attached to the DOM");
        return real.call(this);
      };
    });
    const [opened] = await run(["browser_open", { url: base }]);
    expect(opened?.text).toContain('button "Buy"');
  });
});

test("main refuses another site, another project's port, a redirect and a link there", async () => {
  test.setTimeout(90_000);
  await withAgent(async ({ base, other, run }) => {
    const refused = await run(
      ["browser_open", { url: "https://example.com/" }],
      ["browser_open", { url: other }],
      ["browser_open", { url: `${base}/away` }],
      ["browser_look", { picture: true }],
    );
    expect(refused.map(({ error }) => error)).toEqual([true, true, true, true]);
    for (const { text, picture } of refused) {
      expect(text).not.toContain("landed");
      expect(picture).toBe(false);
    }
    const [opened] = await run(["browser_open", { url: base }]);
    const [left] = await run([
      "browser_act",
      { do: "press", ref: refOf(opened, "Other") },
    ]);
    expect(left?.error).toBe(true);
    const seen = (await (await fetch(`${other}/seen`)).json()) as string[];
    expect(seen).not.toContain("/landed");
  });
});

test("a password is in no answer, shown in clear or not, and has no picture", async () => {
  test.setTimeout(90_000);
  await withAgent(async ({ base, run }) => {
    const [opened] = await run(["browser_open", { url: `${base}/login` }]);
    const field = refOf(opened, "Password");
    const answers = await run(
      ["browser_act", { do: "type", ref: field, text: "guess" }],
      ["browser_act", { do: "press", ref: refOf(opened, "Show") }],
      ["browser_look", { picture: true }],
    );
    expect(answers[0]?.error).toBe(true);
    expect(answers[2]?.picture).toBe(false);
    expect(answers[2]?.text).toContain("= hidden");
    expect(JSON.stringify([opened, answers])).not.toContain("hunter2-x");
  });
});

test("the user's press takes the page from a waiting call, and a button hands it back", async () => {
  test.setTimeout(90_000);
  await withAgent(async ({ app, page, base, run, begin }) => {
    await run(["browser_open", { url: base }]);
    // A new tab opens the panel; the agent's stands beside it.
    await page.locator("body").press("ControlOrMeta+t");
    await page
      .getByTestId("side-pane-tabs")
      .getByRole("tab", { name: /Shop/ })
      .click();
    const waiting = await begin(["browser_look", { waitFor: "never" }]);
    await expect(page.getByTestId("browser-agent")).toContainText("Used by");
    // By its name, though it had none when it opened the page.
    await expect(page.getByTestId("browser-agent")).not.toContainText("A chat");
    await page.waitForTimeout(1_000);
    await userPress(app);
    const [stopped] = await waiting();
    expect(stopped?.text).toContain("The user took over this page");
    expect((await run(["browser_look", {}]))[0]?.error).toBe(true);
    await page.getByRole("button", { name: "Hand back" }).click();
    expect((await run(["browser_look", {}]))[0]?.error).toBe(false);
  });
});

test("FE-287: the agent's cursor stands on what it pressed, over the page alone, and leaves with it", async () => {
  test.setTimeout(90_000);
  await withAgent(async ({ app, page, base, run, begin }) => {
    const [opened] = await run(["browser_open", { url: base }]);
    const cursor = page.getByTestId("agent-cursor");
    const press: Call = [
      "browser_act",
      { do: "press", ref: refOf(opened, "Buy") },
    ];
    // Its tab is not on screen: there is nothing to draw it over.
    await run(press);
    await expect(cursor).toHaveCount(0);
    await page.locator("body").press("ControlOrMeta+t");
    await page
      .getByTestId("side-pane-tabs")
      .getByRole("tab", { name: /Shop/ })
      .click();
    await expect(cursor).toHaveCount(0);
    const waiting = await begin(press, ["browser_look", { waitFor: "never" }]);
    await expect(cursor).toHaveText("Claude");
    // In the window, not in the page, and nothing to a press.
    const inPage = await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((contents) => contents.getType() === "webview")
        ?.executeJavaScript(
          "document.documentElement.outerHTML.includes('agent-cursor')",
        ),
    );
    expect(inPage).toBe(false);
    await expect(cursor.locator("..")).toHaveCSS("pointer-events", "none");
    await page.waitForTimeout(1_000);
    await userPress(app);
    await waiting();
    await expect(cursor).toHaveCount(0);
    // Handed back, it returns with the next act and not before.
    await page.getByRole("button", { name: "Hand back" }).click();
    await expect(cursor).toHaveCount(0);
  });
});

test("the switch in Settings stops a waiting call and takes the tools away", async () => {
  test.setTimeout(90_000);
  await withAgent(async ({ page, base, run, begin }) => {
    const [tools] = await run(["tools", {}]);
    expect(tools?.text).toContain("browser_open browser_look browser_act");
    await run(["browser_open", { url: base }]);
    const waiting = await begin(["browser_look", { waitFor: "never" }]);
    await page.waitForTimeout(1_000);
    await page.evaluate(() =>
      (
        globalThis as unknown as { desktop: DesktopApi }
      ).desktop.browser.allowAgents(false),
    );
    expect((await waiting())[0]?.text).toContain("turned that off");
    expect((await run(["tools", {}]))[0]?.text).not.toContain("browser_");
  });
});

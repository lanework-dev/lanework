// Run with `bun test ./electron/main/conversation/engine-hidden.test.ts`.
//
// What a roll-over asks of Claude's engine (BE-80), over a process that is
// not there: a message right after a stopped ask is delivered, a hidden turn
// runs no tool, and only a conductor's process has its Bash results capped.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, afterEach, describe, test } from "node:test";
import { SESSIONS_ENV } from "../../../shared/conductor-sessions";
import { DEFAULT_SETTINGS } from "../../../shared/conversation";
import type { createEngines as Create } from "./engine";
import type { Outgoing } from "./queue";

type EngineDeps = Parameters<typeof Create>[0];

// The engine reaches main modules that import Electron at load; none of it
// runs here. `bun:test` has no types in this repo, hence the cast.
const { mock } = (await import("bun:test" as string)) as {
  mock: { module: (name: string, load: () => unknown) => void };
};
const inert: object = new Proxy(function inert() {}, {
  get: (_target, key) => (key === "then" ? undefined : inert),
  apply: () => inert,
  construct: () => inert,
});
/** Where the engines look which account a conversation runs on. */
const data = mkdtempSync(join(tmpdir(), "engine-hidden-test-"));
after(() => rmSync(data, { recursive: true, force: true }));
mock.module("electron", () => ({
  app: { getPath: () => data, isPackaged: false, on: () => undefined },
  BrowserWindow: inert,
  dialog: inert,
  ipcMain: inert,
  Menu: inert,
  nativeImage: inert,
  net: inert,
  Notification: inert,
  powerMonitor: inert,
  protocol: inert,
  safeStorage: inert,
  session: inert,
  shell: inert,
  Tray: inert,
  default: inert,
}));
const { createEngines } = await import("./engine");
const { setEngineTap, setSessionsEnv } = await import(
  "../orchestration/engine-tap"
);

const ID = "00000000-0000-4000-8000-000000000001";
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Line = Record<string, unknown>;

/** One `claude` process: what it was given, and what it says back. */
class Cli extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 1;
  readonly heard: Line[] = [];
  constructor(
    readonly args: string[],
    /** How long after it is told to end it is gone. */
    private readonly endMs: number,
    private readonly answer: (line: Line, cli: Cli) => void,
  ) {
    super();
    let buffer = "";
    this.stdin.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = JSON.parse(buffer.slice(0, at)) as Line;
        buffer = buffer.slice(at + 1);
        this.heard.push(line);
        this.answer(line, this);
      }
    });
  }
  say(line: Line) {
    this.stdout.write(`${JSON.stringify(line)}\n`);
  }
  accept(line: Line, response: Line = {}) {
    this.say({
      type: "control_response",
      response: { subtype: "success", request_id: line.request_id, response },
    });
  }
  kill() {
    setTimeout(() => this.emit("exit", 0, null), this.endMs);
    return true;
  }
  /** The texts of the turns it was sent. */
  get turns(): string[] {
    return this.heard
      .filter((line) => line.type === "user")
      .map(
        (line) =>
          (line as { message: { content: { text: string }[] } }).message
            .content[0]?.text ?? "",
      );
  }
}

const subtypeOf = (line: Line): unknown =>
  (line.request as { subtype?: unknown } | undefined)?.subtype;

/** The engines over {@link Cli}s that answer every control request. */
function setup({
  endMs = 60,
  answer = (line, cli) => {
    if (line.type === "control_request") cli.accept(line);
  },
  ...deps
}: Partial<EngineDeps> & {
  endMs?: number;
  answer?: (line: Line, cli: Cli) => void;
} = {}) {
  const started: Cli[] = [];
  const engines = createEngines({
    cli: async () => ({ file: "claude", env: {} }),
    spawn: ((_file: string, args: string[]) => {
      const cli = new Cli(args, endMs, answer);
      started.push(cli);
      return cli;
    }) as unknown as EngineDeps["spawn"],
    trusted: async () => true,
    emit: () => undefined,
    terminalOn: async () => null,
    killTerminal: async () => undefined,
    remember: () => undefined,
    ownConductor: async () => "lead",
    toolDeny: () => null,
    ...deps,
  });
  return { engines, started };
}

const turn = (text: string, over: Partial<Outgoing> = {}): Outgoing => ({
  id: `id-${text}`,
  text,
  attachments: [],
  content: [{ type: "text", text }],
  settings: DEFAULT_SETTINGS,
  ...over,
});
const ask = (live = () => true) => turn("ask", { hidden: { live } });

/** Every process gets the sessions token: a conductor's role needs it. */
const withToken = () =>
  setSessionsEnv(() => ({ [SESSIONS_ENV.token]: "not-a-token" }));
afterEach(() => {
  setSessionsEnv(undefined);
  setEngineTap({});
});

describe("a message right after a stopped ask", () => {
  /** It takes the interrupt before it took the ask in, as Stop in a boot. */
  const interrupted = (line: Line, cli: Cli) => {
    if (line.type !== "control_request") return;
    cli.accept(line);
    if (subtypeOf(line) === "interrupt")
      cli.say({ type: "result", subtype: "error_during_execution" });
  };

  for (const [name, warm] of [
    ["on a process that ran", true],
    ["on one that boots", false],
  ] as const)
    test(`${name}: waits for it to end, then is delivered once`, async () => {
      withToken();
      const { engines, started } = setup({ answer: interrupted });
      if (warm) {
        await engines.sendNow("p", ID, "/tmp", turn("first"));
        started[0]?.say({ type: "user", isReplay: true, message: {} });
        started[0]?.say({ type: "result", subtype: "success" });
        await wait(10);
      }
      await engines.sendNow("p", ID, "/tmp", ask());
      await engines.stop("p", ID, true);
      while (engines.pending("p", ID)?.working) await wait(5);
      // Still on its way out: a write to it would fail.
      assert.equal(started.length, 1);
      engines.takeQueued("p", ID, "id-ask");
      const sent = engines.sendNow("p", ID, "/tmp", turn("hello"));
      await sent;
      assert.equal(started.length, 2);
      assert.deepEqual(started[1]?.turns, ["hello"]);
      assert.equal((await engines.state("p", ID)).state, "starting");
      engines.killAll();
    });

  test("the ask is forgotten, and the process it was in is gone", async () => {
    withToken();
    const { engines, started } = setup({ answer: interrupted });
    await engines.sendNow("p", ID, "/tmp", ask());
    await engines.stop("p", ID, true);
    while (engines.pending("p", ID)?.working) await wait(5);
    let gone = false;
    started[0]?.once("exit", () => {
      gone = true;
    });
    await engines.endHidden("p", ID, "id-ask");
    assert.equal(gone, true);
    assert.deepEqual(await engines.state("p", ID), { state: "idle" });
    engines.killAll();
  });

  test("a process let go while it boots never comes up", async () => {
    let boot = (): void => undefined;
    const { engines, started } = setup({
      cli: () =>
        new Promise((done) => {
          boot = () => done({ file: "claude", env: {} });
        }),
    });
    const sent = engines.sendNow("p", ID, "/tmp", ask());
    await wait(5);
    await engines.close("p", ID, true);
    boot();
    await assert.rejects(sent, /closed/);
    assert.equal(started.length, 0);
    engines.killAll();
  });
});

/** Takes the running turn's message in, and ends it. */
const over = (cli: Cli, line: Line = {}) => {
  cli.say({ type: "user", isReplay: true, message: {} });
  cli.say({ type: "result", subtype: "success", is_error: false, ...line });
};

describe("a message while the process is let go", () => {
  test("goes once, to one Stop can reach", async () => {
    const { engines, started } = setup();
    await engines.sendNow("p", ID, "/tmp", turn("one"));
    over(started[0] as Cli);
    await wait(5);
    const released = engines.release("p", ID);
    await wait(5);
    const sent = Promise.all([
      engines.sendNow("p", ID, "/tmp", turn("two")),
      engines.sendNow("p", ID, "/tmp", turn("three")),
    ]);
    await Promise.all([released, sent]);
    assert.equal(started.length, 2);
    assert.deepEqual(started[1]?.turns, ["two", "three"]);
    assert.equal(engines.pending("p", ID)?.working, true);
    const stopped = engines.stop("p", ID, true);
    await wait(5);
    assert.equal(
      started[1]?.heard.some((line) => subtypeOf(line) === "interrupt"),
      true,
    );
    await stopped;
    engines.killAll();
  });
});

describe("a chat whose files are about to move", () => {
  test("its idle process ends first; one that works is left alone", async () => {
    const { engines, started } = setup();
    assert.equal(await engines.rest(ID), true);
    await engines.sendNow("p", ID, "/tmp", turn("one"));
    let gone = false;
    started[0]?.once("exit", () => {
      gone = true;
    });
    assert.equal(await engines.rest(ID), false);
    assert.equal(gone, false);
    over(started[0] as Cli);
    await wait(5);
    assert.equal(await engines.rest(ID), true);
    assert.equal(gone, true);
    assert.equal(engines.pending("p", ID), null);
    engines.killAll();
  });

  test("messages left in a stopped queue go only when told to", async () => {
    const { engines, started } = setup();
    await engines.sendNow("p", ID, "/tmp", turn("one"));
    await engines.sendNow("p", ID, "/tmp", turn("two", { delivery: "queue" }));
    const stopped = engines.stop("p", ID, true);
    await wait(5);
    over(started[0] as Cli);
    await stopped;
    while (engines.pending("p", ID)?.working) await wait(5);
    assert.equal(await engines.rest(ID), false);
    assert.equal(await engines.rest(ID, true), true);
    assert.deepEqual(
      started.flatMap((cli) => cli.turns).includes("two"),
      false,
    );
    engines.killAll();
  });
});

describe("the turn after an ask stopped before it was sent", () => {
  test("tells its limit, and is not ended by the old Stop", {
    timeout: 15_000,
  }, async () => {
    withToken();
    const told: unknown[] = [];
    let ready = (): void => undefined;
    let live = true;
    const { engines, started } = setup({
      // It boots until `ready`; the interrupt is answered right away.
      answer: (line, cli) => {
        if (subtypeOf(line) === "initialize") ready = () => cli.accept(line);
        else if (line.type === "control_request") cli.accept(line);
      },
      outcome: (outcome) => {
        told.push(outcome.failure);
      },
    });
    const asked = engines.sendNow(
      "p",
      ID,
      "/tmp",
      ask(() => live),
    );
    asked.catch(() => undefined);
    await wait(5);
    live = false;
    await engines.stop("p", ID, true);
    ready();
    await assert.rejects(asked, /called off/);
    await engines.endHidden("p", ID, "id-ask");
    await engines.sendNow("p", ID, "/tmp", turn("hello"));
    // Past the time a Stop gives its turn to end (`STOP_SETTLE_MS`).
    await wait(5_200);
    assert.equal(engines.pending("p", ID)?.working, true);
    over(started[0] as Cli, { is_error: true, result: "Something broke" });
    await wait(5);
    assert.equal(told.length, 1);
    assert.notEqual(told[0], null);
    engines.killAll();
  });
});

describe("a hidden turn's tools", () => {
  test("a conductor's process is told to ask before each", async () => {
    withToken();
    const asked: string[] = [];
    const { engines, started } = setup({
      toolDeny: (conversation, tool, input, project) => {
        asked.push(`${conversation} ${tool}`);
        // FE-301: with where it goes, and answered later.
        if (tool === "SendMessage")
          return Promise.resolve(`${project} ${JSON.stringify(input)}`);
        return tool === "Read" ? null : "Not now.";
      },
    });
    await engines.sendNow("p", ID, "/tmp", ask());
    const cli = started[0] as Cli;
    const init = cli.heard[0] as { request: Line };
    assert.equal(init.request.subtype, "initialize");
    assert.deepEqual(init.request.hooks, {
      PreToolUse: [{ hookCallbackIds: ["lanework-tools"] }],
    });
    for (const [id, input] of [
      ["1", { tool_name: "Bash" }],
      ["2", { tool_name: "Read" }],
      ["3", {}],
      ["4", { tool_name: "SendMessage", tool_input: { to: "x" } }],
    ] as const)
      cli.say({
        type: "control_request",
        request_id: id,
        request: { subtype: "hook_callback", input },
      });
    await wait(10);
    const said = cli.heard
      .filter((line) => line.type === "control_response")
      .map(
        (line) =>
          (
            line.response as {
              response: {
                hookSpecificOutput?: {
                  permissionDecision: string;
                  permissionDecisionReason: string;
                };
              };
            }
          ).response.hookSpecificOutput,
      );
    assert.deepEqual(
      said.map((output) => output?.permissionDecision),
      ["deny", undefined, "deny", "deny"],
    );
    assert.equal(said[3]?.permissionDecisionReason, 'p {"to":"x"}');
    assert.deepEqual(asked, [
      `${ID} Bash`,
      `${ID} Read`,
      `${ID} `,
      `${ID} SendMessage`,
    ]);
    engines.killAll();
  });

  test("it is not sent to a process that will not ask", async () => {
    withToken();
    const { engines, started } = setup({
      answer: (line, cli) => {
        if (subtypeOf(line) === "initialize")
          cli.say({
            type: "control_response",
            response: { subtype: "error", request_id: line.request_id },
          });
      },
    });
    await assert.rejects(
      engines.sendNow("p", ID, "/tmp", ask()),
      /does not ask/,
    );
    assert.deepEqual(started[0]?.turns, []);
    // The user's own turns never depend on it.
    await engines.sendNow("p", ID, "/tmp", turn("hello"));
    assert.deepEqual(started.at(-1)?.turns, ["hello"]);
    engines.killAll();
  });

  test("called off while the process boots, it is never written", async () => {
    withToken();
    const { engines, started } = setup();
    await assert.rejects(
      engines.sendNow(
        "p",
        ID,
        "/tmp",
        ask(() => false),
      ),
      /called off/,
    );
    assert.deepEqual(started[0]?.turns, []);
    engines.killAll();
  });
});

describe("whose Bash results are capped", () => {
  const capOf = async (over: Partial<Outgoing>, deps: Partial<EngineDeps>) => {
    const { engines, started } = setup({
      bashOutputCap: async () => 8_000,
      ...deps,
    });
    await engines.sendNow("p", ID, "/tmp", turn("go", over));
    const args = started[0]?.args ?? [];
    engines.killAll();
    const at = args.indexOf("--settings");
    return at < 0
      ? undefined
      : (JSON.parse(args[at + 1] ?? "{}") as Line).bashOutputMaxChars;
  };

  test("a conductor's", async () => {
    withToken();
    assert.equal(await capOf({}, {}), 8_000);
  });

  test("not a session's, a routine's or a worker's", async () => {
    withToken();
    const nobody = { ownConductor: async () => null };
    assert.equal(await capOf({}, nobody), undefined);
    assert.equal(await capOf({ routine: true }, nobody), undefined);
    setEngineTap({ worker: () => true });
    assert.equal(await capOf({}, {}), undefined);
  });
});

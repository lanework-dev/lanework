// Run with `bun test ./electron/main/conversation/conductor-roll.test.ts`.
//
// A conductor's chat moves to a fresh session only when it is idle, and
// whatever goes wrong leaves the old session as it was (BE-80).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ConversationEvent } from "../../../shared/conversation";
import {
  type ConductorRollDeps,
  ConductorRolls,
  ROLL_IDLE_MS,
  type RollBusy,
  type RollState,
  rollBusy,
} from "./conductor-roll";
import { ThreadGate } from "./thread-gate";

const IDLE: RollState = {
  engine: { state: "idle" },
  working: false,
  sending: false,
  asked: 0,
  plan: false,
  paidStart: false,
  background: 0,
  session: false,
  chain: false,
  run: false,
  limit: false,
  changing: false,
  typing: false,
};

const message = { id: "m", text: "later", attachments: [], error: null };

/** Every state that holds a roll back, each alone. */
const BUSY: [string, Partial<RollState>, RollBusy][] = [
  ["a turn runs", { engine: { state: "running" } }, "turn"],
  ["a turn starts", { engine: { state: "starting" } }, "turn"],
  ["a turn the engine has not told", { working: true }, "turn"],
  [
    "a terminal runs it",
    { engine: { state: "terminal", terminalId: "t" } },
    "terminal",
  ],
  [
    "a message is queued",
    { engine: { state: "idle", queue: [message] } },
    "queue",
  ],
  [
    "a queue is paused by a Stop",
    { engine: { state: "idle", queue: [message], paused: true } },
    "queue",
  ],
  [
    "a message is held after an error",
    { engine: { state: "error", message: "x", queue: [message] } },
    "queue",
  ],
  ["a message is on its way", { sending: true }, "sending"],
  ["a permission or question waits", { asked: 1 }, "question"],
  ["a plan waits for approval", { plan: true }, "plan"],
  ["a paid start waits for Allow", { paidStart: true }, "paid-start"],
  ["a background task or sub-agent runs", { background: 1 }, "background"],
  ["a child session runs or owes a report", { session: true }, "session"],
  ["a chain runs or waits", { chain: true }, "chain"],
  ["a run is active or paused", { run: true }, "run"],
  ["a limit stopped it", { limit: true }, "limit"],
  ["it is being reset or switched", { changing: true }, "changing"],
  ["something is typed", { typing: true }, "typing"],
];

const HANDOFF = "<lanework_handoff>Goal: ship. Next: test.</lanework_handoff>";
const POINT = 100_000;

/** A conductor's chat with engines that do as they are told. */
function chat(over: Partial<ConductorRollDeps> = {}) {
  const chain = ["old"];
  const clock = { now: 1_000_000 };
  const fill = new Map([["old", 80_000]]);
  const state = { ...IDLE };
  const log: string[] = [];
  /** What each session was asked, in order: hidden turns and messages. */
  const heard: [string, string][] = [];
  const gate = new ThreadGate({
    headOf: (id) => (chain.includes(id) ? (chain[0] as string) : id),
    newestOf: (id) => (chain.includes(id) ? (chain.at(-1) as string) : id),
  });
  let made = 0;
  const running = new Set<string>();
  const deps: ConductorRollDeps = {
    enabled: () => true,
    gate,
    conductorOf: async () => "lead",
    fillOf: async (_project, native) => {
      const used = fill.get(native);
      return used === undefined ? null : { used, compactAt: POINT };
    },
    look: async () => ({ ...state }),
    working: (_project, native) => running.has(native),
    ask: async (_project, native, live) => {
      if (live()) heard.push([native, "handoff"]);
    },
    answer: async (_project, native) =>
      native === chain.at(-1) ? HANDOFF : "Ready",
    halt: async (_project, native) => {
      log.push(`halt ${native}`);
    },
    freshId: () => `new${++made}`,
    start: async ({ fresh, handoff }, live) => {
      if (live()) heard.push([fresh, handoff]);
    },
    move: async ({ fresh }) => {
      chain.push(fresh);
      fill.set(fresh, 20_000);
      log.push(`move ${fresh}`);
    },
    drop: async (_project, fresh) => {
      log.push(`drop ${fresh}`);
    },
    refuse: (_project, native) => {
      log.push(`refuse ${native}`);
    },
    settled: (_project, native) => {
      log.push(`settled ${native}`);
    },
    now: () => clock.now,
    ...over,
  };
  const rolls = new ConductorRolls(deps);
  const tell = (conversation: string, to: "running" | "idle") =>
    rolls.onEvent({
      type: "state",
      project: "p",
      conversation,
      engine: { state: to },
    } as ConversationEvent);
  /** The newest session answers a turn, then nothing for `ms`. */
  const talk = (ms = ROLL_IDLE_MS) => {
    const newest = chain.at(-1) as string;
    tell(newest, "running");
    tell(newest, "idle");
    clock.now += ms;
  };
  /** The user's message, through the gate as every send. */
  const say = (text: string) =>
    gate.send("old", async (native) => {
      heard.push([native, text]);
      return native;
    });
  return {
    deps,
    rolls,
    gate,
    chain,
    clock,
    fill,
    state,
    log,
    heard,
    running,
    tell,
    talk,
    say,
  };
}

/** A step that waits until it is let go. */
function held<T>(value: T) {
  let letGo = (): void => undefined;
  let reach = (): void => undefined;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  return {
    reached,
    letGo: () => letGo(),
    step: async () => {
      reach();
      await wait;
      return value;
    },
  };
}

describe("what idle is", () => {
  test("nothing going on is idle", () => {
    assert.equal(rollBusy(IDLE), null);
  });
  test("a failed last turn with nothing waiting is idle", () => {
    assert.equal(
      rollBusy({ ...IDLE, engine: { state: "error", message: "x" } }),
      null,
    );
  });
  for (const [name, over, why] of BUSY)
    test(`not while ${name}`, () => {
      assert.equal(rollBusy({ ...IDLE, ...over }), why);
    });
});

describe("when a chat is moved", () => {
  test("full and idle for three minutes: once", async () => {
    const one = chat();
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old", "new1"]);
    assert.deepEqual(one.log, ["move new1", "settled new1"]);
    assert.deepEqual(one.heard, [
      ["old", "handoff"],
      ["new1", "Goal: ship. Next: test."],
    ]);
  });

  for (const [name, over] of BUSY)
    test(`held back while ${name}`, async () => {
      const one = chat();
      one.talk();
      Object.assign(one.state, over);
      await one.rolls.sweep();
      assert.deepEqual(one.chain, ["old"]);
      assert.deepEqual(one.heard, []);
      // It goes once that is over.
      Object.assign(one.state, IDLE);
      await one.rolls.sweep();
      assert.deepEqual(one.chain, ["old", "new1"]);
    });

  test("not before three minutes, nor while a turn runs", async () => {
    const one = chat();
    one.talk(ROLL_IDLE_MS - 1);
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old"]);
    one.tell("old", "running");
    one.clock.now += ROLL_IDLE_MS;
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old"]);
  });

  test("not below 70% of where it compacts", async () => {
    const one = chat();
    one.fill.set("old", 0.7 * POINT - 1);
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old"]);
  });

  test("not when it was not used since the app started", async () => {
    const one = chat();
    one.clock.now += ROLL_IDLE_MS;
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old"]);
  });

  test("not when switched off, nor a chat that is no Claude conductor's", async () => {
    for (const over of [
      { enabled: () => false },
      { conductorOf: async () => null },
    ]) {
      const one = chat(over);
      one.talk();
      await one.rolls.sweep();
      assert.deepEqual(one.chain, ["old"]);
    }
  });

  test("fullness is the newest session's: no second one right after", async () => {
    const one = chat();
    one.talk();
    await one.rolls.sweep();
    // The old session's own count is still 80%.
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old", "new1"]);
    one.fill.set("new1", 75_000);
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old", "new1", "new2"]);
  });

  test("a new session that is full from the start is not moved again", async () => {
    const one = chat({
      move: async ({ fresh }) => {
        one.chain.push(fresh);
        one.fill.set(fresh, 72_000);
      },
    });
    one.talk();
    await one.rolls.sweep();
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old", "new1"]);
  });
});

describe("a message comes first", () => {
  test("while the handoff is written: it stops, and the old session answers", async () => {
    const step = held(HANDOFF);
    const one = chat({ answer: step.step });
    one.talk();
    const sweep = one.rolls.sweep();
    await step.reached;
    assert.equal(await one.say("hello"), "old");
    await sweep;
    assert.deepEqual(one.heard, [
      ["old", "handoff"],
      ["old", "hello"],
    ]);
    assert.deepEqual(one.log, ["halt old", "settled old"]);
    assert.deepEqual(one.chain, ["old"]);
  });

  test("it never goes before the handoff's turn was stopped", async () => {
    const step = held(HANDOFF);
    const stop = held(undefined);
    const one = chat({ answer: step.step, halt: stop.step });
    one.talk();
    const sweep = one.rolls.sweep();
    await step.reached;
    const sent = one.say("hello");
    await stop.reached;
    assert.deepEqual(one.heard, [["old", "handoff"]]);
    stop.letGo();
    assert.equal(await sent, "old");
    await sweep;
  });

  test("an ask not sent yet is never sent after it", async () => {
    let send = (): void => undefined;
    const ready = new Promise<void>((resolve) => {
      send = resolve;
    });
    const one = chat({
      ask: async (_project, native, live) => {
        await ready;
        if (live()) one.heard.push([native, "handoff"]);
      },
    });
    one.talk();
    const sweep = one.rolls.sweep();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const sent = one.say("hello");
    send();
    assert.equal(await sent, "old");
    await sweep;
    assert.deepEqual(one.heard, [["old", "hello"]]);
  });

  test("while the new session starts: that one is dropped", async () => {
    const step = held<string | null>("Ready");
    const one = chat({
      answer: async (_project, native) =>
        native === "old" ? HANDOFF : step.step(),
    });
    one.talk();
    const sweep = one.rolls.sweep();
    await step.reached;
    assert.equal(await one.say("hello"), "old");
    await sweep;
    assert.deepEqual(one.chain, ["old"]);
    // Nothing to stop: the old session was idle again.
    assert.deepEqual(one.log, ["settled old", "drop new1"]);
  });

  test("while the thread moves: the new session answers it, once", async () => {
    const step = held(undefined);
    const one = chat({
      move: async ({ fresh }) => {
        await step.step();
        one.chain.push(fresh);
      },
    });
    one.talk();
    const sweep = one.rolls.sweep();
    await step.reached;
    const sent = one.say("hello");
    step.letGo();
    assert.equal(await sent, "new1");
    await sweep;
    assert.deepEqual(
      one.heard.filter(([, text]) => text === "hello"),
      [["new1", "hello"]],
    );
  });

  test("a Stop, a close or a Reset calls it off and waits", async () => {
    const step = held(HANDOFF);
    const one = chat({ answer: step.step });
    one.talk();
    const sweep = one.rolls.sweep();
    await step.reached;
    await one.rolls.taking("old");
    assert.equal(one.rolls.rolling("old"), false);
    assert.equal(one.rolls.taking("old"), undefined);
    await sweep;
    assert.deepEqual(one.chain, ["old"]);
  });
});

describe("a failure leaves the old session as it was", () => {
  const failures: [string, Partial<ConductorRollDeps>][] = [
    ["the ask cannot be sent", { ask: () => Promise.reject(new Error("x")) }],
    ["no handoff comes back", { answer: async () => "Sorry, no." }],
    ["nothing comes back", { answer: async () => null }],
    [
      "the new session cannot start",
      { start: () => Promise.reject(new Error("no login")) },
    ],
    [
      "the new session answers nothing",
      {
        answer: async (_project, native) => (native === "old" ? HANDOFF : null),
      },
    ],
    [
      "the link cannot be written",
      { move: () => Promise.reject(new Error("disk full")) },
    ],
  ];
  for (const [name, over] of failures)
    test(name, async () => {
      const one = chat(over);
      one.talk();
      await one.rolls.sweep();
      assert.deepEqual(one.chain, ["old"]);
      assert.equal(one.rolls.hides("old"), false);
      assert.equal(await one.say("hello"), "old");
      // Not tried again until the context has grown further (D8).
      const tries = one.heard.length;
      one.talk();
      await one.rolls.sweep();
      assert.equal(one.heard.length, tries);
    });

  test("it is tried again once the context has grown", async () => {
    let broken = true;
    const one = chat({
      start: async () => {
        if (broken) throw new Error("no login");
      },
    });
    one.talk();
    await one.rolls.sweep();
    broken = false;
    one.fill.set("old", 86_000);
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old", "new2"]);
  });

  test("a hidden turn that hit a limit moves nothing, and shows none", async () => {
    const one = chat({
      ask: async (_project, native) => {
        const mine = one.rolls.onOutcome({
          agent: "claude",
          project: "p",
          conversation: native,
          failure: { message: "limit" },
        } as unknown as Parameters<ConductorRolls["onOutcome"]>[0]);
        assert.equal(mine, true);
      },
    });
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old"]);
  });

  test("busy again right before the swap: it stays", async () => {
    const one = chat({
      start: async () => {
        one.state.session = true;
      },
    });
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old"]);
    assert.ok(one.log.includes("drop new1"));
  });
});

describe("its own turns are shown to no one", () => {
  test("its events are kept back, its questions refused", async () => {
    const step = held(HANDOFF);
    const one = chat({ answer: step.step });
    one.talk();
    const sweep = one.rolls.sweep();
    await step.reached;
    assert.equal(one.rolls.hides("old"), true);
    assert.equal(one.tell("old", "running"), true);
    assert.equal(
      one.rolls.onEvent({
        type: "permission",
        project: "p",
        conversation: "old",
        request: { id: "r" },
      } as ConversationEvent),
      true,
    );
    assert.deepEqual(one.log, ["refuse old"]);
    await one.rolls.yield("old");
    await sweep;
    assert.equal(one.tell("old", "idle"), false);
    // A late write of the hidden turn is still no news.
    assert.equal(one.rolls.hushes("old"), true);
    one.tell("old", "running");
    assert.equal(one.rolls.hushes("old"), false);
  });

  test("neither runs a tool, but for a note the ask keeps", async () => {
    const asking = held(HANDOFF);
    const starting = held<string | null>("Ready");
    const one = chat({
      answer: async (_project, native) =>
        native === "old" ? asking.step() : starting.step(),
    });
    const note = "mcp__lanework_control__memory_append";
    one.talk();
    assert.equal(one.rolls.denies("old", "Bash"), null);
    const sweep = one.rolls.sweep();
    await asking.reached;
    for (const tool of ["Bash", "Edit", "mcp__lanework_control__x", ""])
      assert.notEqual(one.rolls.denies("old", tool), null, tool);
    assert.equal(one.rolls.denies("old", note), null);
    asking.letGo();
    await starting.reached;
    for (const tool of ["Bash", note, "ToolSearch"])
      assert.notEqual(one.rolls.denies("new1", tool), null, tool);
    starting.letGo();
    await sweep;
    assert.deepEqual(one.chain, ["old", "new1"]);
    assert.equal(one.rolls.denies("new1", "Bash"), null);
  });
});

describe("another Claude session's message, past the gate", () => {
  for (const phase of ["asking", "starting"] as const)
    test(`${phase}: the old session answers it in the open`, async () => {
      const step = held<string | null>(phase === "asking" ? HANDOFF : "Ready");
      const one = chat({
        answer: async (_project, native) =>
          (native === "old") === (phase === "asking") ? step.step() : HANDOFF,
      });
      one.talk();
      const sweep = one.rolls.sweep();
      await step.reached;
      one.running.add("old");
      one.rolls.reached("old");
      // From this very moment: the turn's first event comes right after.
      assert.equal(one.tell("old", "running"), false);
      assert.equal(one.rolls.denies("old", "Bash"), null);
      assert.equal(
        one.rolls.onEvent({
          type: "permission",
          project: "p",
          conversation: "old",
          request: { id: "r" },
        } as ConversationEvent),
        false,
      );
      await sweep;
      assert.deepEqual(one.chain, ["old"]);
      // Its turn was not stopped, and its end is news.
      assert.equal(one.log.includes("halt old"), false);
      assert.equal(one.log.includes("refuse old"), false);
      assert.equal(one.rolls.hushes("old"), false);
      // The idle minutes start at its end.
      one.clock.now += ROLL_IDLE_MS;
      one.running.delete("old");
      one.tell("old", "idle");
      const heard = one.heard.length;
      await one.rolls.sweep();
      assert.equal(one.heard.length, heard);
    });

  test("one to a chat that is not moving changes nothing", async () => {
    const one = chat();
    one.rolls.reached("old");
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old", "new1"]);
  });
});

describe("never two rolls without a real turn between them", () => {
  /** A chat whose new session is over the limit from its first turn. */
  const heavy = (known: boolean) => {
    const one = chat({
      move: async ({ fresh }) => {
        one.chain.push(fresh);
        if (known) one.fill.set(fresh, 90_000);
      },
    });
    return one;
  };
  /** What main tells once the thread is open: idle, with no turn. */
  const settle = (one: ReturnType<typeof chat>) => {
    one.tell(one.chain.at(-1) as string, "idle");
    one.clock.now += ROLL_IDLE_MS;
  };

  for (const known of [true, false])
    test(`its fill ${known ? "known" : "not known"} yet`, async () => {
      const one = heavy(known);
      one.talk();
      await one.rolls.sweep();
      for (let look = 0; look < 3; look++) {
        settle(one);
        one.fill.set("new1", 90_000);
        await one.rolls.sweep();
      }
      assert.deepEqual(one.chain, ["old", "new1"]);
    });

  test("a real turn, and it must have grown since", async () => {
    const one = heavy(false);
    one.talk();
    await one.rolls.sweep();
    one.fill.set("new1", 72_000);
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old", "new1"]);
    one.fill.set("new1", 98_000);
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old", "new1", "new2"]);
  });
});

describe("a step that hangs", () => {
  const never = () => new Promise<never>(() => undefined);
  const limits = { ask: 20, ready: 20, stop: 20 };
  const steps: [string, Partial<ConductorRollDeps>][] = [
    ["the ask is never sent", { ask: never }],
    ["the handoff never ends", { answer: never }],
    ["its turn cannot be stopped", { answer: never, halt: never }],
    ["the new session never starts", { start: never }],
    ["nor can it be dropped", { start: never, drop: never }],
  ];
  for (const [name, over] of steps)
    test(`${name}: the old session goes on, and so do the looks`, async () => {
      const one = chat({ ...over, limits });
      one.talk();
      await one.rolls.sweep();
      assert.deepEqual(one.chain, ["old"]);
      assert.equal(one.rolls.hides("old"), false);
      assert.equal(await one.say("hello"), "old");
      // The next look is taken.
      let looked = false;
      one.deps.conductorOf = async () => {
        looked = true;
        return null;
      };
      one.talk();
      await one.rolls.sweep();
      assert.equal(looked, true);
    });

  test("a move that ends too late leaves one newest session", async () => {
    const step = held(undefined);
    const one = chat({
      move: async ({ fresh }, signal) => {
        await step.step();
        // As the links' store does.
        signal.throwIfAborted();
        one.chain.push(fresh);
      },
      limits: { ...limits, move: 20 },
    });
    one.talk();
    const sweep = one.rolls.sweep();
    await step.reached;
    // The user's message does not wait for ever, and goes to the old one.
    assert.equal(await one.say("hello"), "old");
    await sweep;
    step.letGo();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(one.chain, ["old"]);
    assert.deepEqual(one.log, ["settled old", "drop new1"]);
    assert.equal(await one.say("again"), "old");
  });

  test("one that moved, but never tidied up, has moved", async () => {
    const one = chat({
      move: async ({ fresh }) => {
        one.chain.push(fresh);
        await never();
      },
      limits: { ...limits, move: 20 },
    });
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.log, ["settled new1"]);
    assert.equal(one.rolls.hides("new1"), false);
    assert.equal(await one.say("hello"), "new1");
  });

  test("a message does not wait for an ask that hangs", async () => {
    const one = chat({ ask: never, limits: { ...limits, ask: 60_000 } });
    one.talk();
    const sweep = one.rolls.sweep();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(await one.say("hello"), "old");
    await sweep;
  });

  test("the next try counts what the ask added", async () => {
    let broken = true;
    const one = chat({
      answer: async (_project, native) => {
        if (native !== "old") return "Ready";
        if (!broken) return HANDOFF;
        one.fill.set("old", 84_000);
        return null;
      },
    });
    one.talk();
    await one.rolls.sweep();
    broken = false;
    // 5% over the 80,000 from before the ask, not over what it is now.
    one.fill.set("old", 86_000);
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old"]);
    one.fill.set("old", 89_000);
    one.talk();
    await one.rolls.sweep();
    assert.deepEqual(one.chain, ["old", "new1"]);
  });
});

// Run with `bun test ./electron/main/conversation/thread-gate.test.ts`.
//
// Every send reaches the newest session of its thread, exactly once, also
// when the thread moves to another session while it is on its way (BE-80).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import {
  ConductorSessions,
  type ConductorSessionsDeps,
  type SessionEngines,
} from "./conductor-sessions";
import { ThreadGate } from "./thread-gate";

const dir = mkdtempSync(join(tmpdir(), "thread-gate-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** A thread that grows: its sessions, head first. */
function threadOf(...sessions: string[]) {
  const chain = [...sessions];
  const gate = new ThreadGate({
    headOf: (at) => (chain.includes(at) ? (chain[0] as string) : at),
    newestOf: (at) => (chain.includes(at) ? (chain.at(-1) as string) : at),
  });
  return { chain, gate };
}

describe("the gate every send passes", () => {
  test("an older session's id reaches the newest one", async () => {
    const { gate } = threadOf("a", "b", "c");
    const went: string[] = [];
    for (const to of ["a", "b", "c", "alone"])
      await gate.send(to, async (newest) => {
        went.push(newest);
      });
    assert.deepEqual(went, ["c", "c", "c", "alone"]);
  });

  test("a send during a swap waits, then reaches the new session once", async () => {
    const { chain, gate } = threadOf("a");
    const went: string[] = [];
    const open = gate.close("a");
    const sent = gate.send("a", async (newest) => {
      went.push(newest);
    });
    await settle();
    assert.deepEqual(went, []);
    assert.equal(gate.busy("a"), false);
    chain.push("b");
    open();
    await sent;
    assert.deepEqual(went, ["b"]);
  });

  test("a swap that failed lets the send through to the old session", async () => {
    const { gate } = threadOf("a");
    const open = gate.close("a");
    const sent = gate.send("a", async (newest) => newest);
    open();
    assert.equal(await sent, "a");
  });

  test("a send on its way is seen, whichever session it named", async () => {
    const { gate } = threadOf("a", "b");
    let arrive = (): void => undefined;
    const sent = gate.send(
      "a",
      () =>
        new Promise<void>((resolve) => {
          arrive = resolve;
        }),
    );
    assert.equal(gate.busy("b"), true);
    arrive();
    await sent;
    assert.equal(gate.busy("a"), false);
  });

  test("a send that fails is not counted for ever", async () => {
    const { gate } = threadOf("a");
    await assert.rejects(
      gate.send("a", () => Promise.reject(new Error("no"))),
      /no/,
    );
    assert.equal(gate.busy("a"), false);
  });

  test("one swap at a time", () => {
    const { gate } = threadOf("a", "b");
    const open = gate.close("a");
    assert.throws(() => gate.close("b"), /already being moved/);
    open();
    gate.close("b")();
  });
});

describe("a chat held still while its files move (BE-80)", () => {
  test("no send passes until it is let go", async () => {
    const { gate } = threadOf("a", "b");
    const rested: string[] = [];
    const letGo = await gate.hold("a", ["b", "a"], async (session) => {
      rested.push(session);
      return true;
    });
    assert.deepEqual(rested, ["b", "a"]);
    let went = "";
    const sent = gate.send("a", async (newest) => {
      went = newest;
    });
    await settle();
    assert.equal(went, "");
    letGo();
    await sent;
    assert.equal(went, "b");
  });

  test("refused while a session of it works, and sends pass again", async () => {
    const { gate } = threadOf("a", "b");
    const rested: string[] = [];
    const hold = gate.hold("a", ["b", "a"], async (session) => {
      rested.push(session);
      return session !== "b";
    });
    await assert.rejects(hold, /still working/);
    assert.deepEqual(rested, ["b"]);
    assert.equal(await gate.send("a", async (newest) => newest), "b");
  });

  test("refused while it moves, or a send is on its way", async () => {
    const { gate } = threadOf("a", "b");
    const hold = () => gate.hold("b", ["b", "a"], async () => true);
    const open = gate.close("a");
    await assert.rejects(hold(), /already being moved/);
    open();
    let arrive = (): void => undefined;
    const sent = gate.send(
      "a",
      () =>
        new Promise<void>((resolve) => {
          arrive = resolve;
        }),
    );
    await assert.rejects(hold(), /still working/);
    arrive();
    await sent;
    (await hold())();
  });
});

describe("a child session's report around a swap (BE-80, V2)", () => {
  // Conductor lead-a's conversation 1 started sessions 11, 12 and 13; then
  // its thread moves to session 2.
  const file = join(dir, "conductor-sessions.json");
  writeFileSync(
    file,
    JSON.stringify({
      v: 1,
      launches: [11, 12, 13].map((session) => ({
        project: "p",
        conductor: id(1),
        conductorAgent: "claude",
        conductorId: "lead-a",
        session: id(session),
        agent: "claude",
        title: `Session ${session}`,
        model: "claude-sonnet-4-5",
        createdAt: 1,
        notify: { started: true, since: Date.now() },
      })),
    }),
  );
  const { chain, gate } = threadOf(id(1));
  const states = new Map<string, string>([
    [id(1), "idle"],
    [id(2), "idle"],
    [id(11), "running"],
    [id(12), "running"],
    [id(13), "running"],
  ]);
  const sent: { conversation: string; text: string }[] = [];
  const engines = {
    pending: () => null,
    settingsOf: () => null,
    state: async (_project: string, conversation: string) => ({
      state: states.get(conversation) ?? "idle",
    }),
    permissions: () => [],
    // As the app's engines send: through the gate.
    send: (
      _project: string,
      conversation: string,
      _folder: string,
      out: { content: { text: string }[] },
    ) =>
      gate.send(conversation, async (newest) => {
        sent.push({ conversation: newest, text: out.content[0]?.text ?? "" });
        return { state: "running" };
      }),
  } as unknown as SessionEngines;
  const sessions = new ConductorSessions({
    engines: () => engines,
    folderOf: async () => dir,
    agentOf: async () => "claude",
    read: async () => {
      throw new Error("no transcript");
    },
    storedSettings: async () => null,
    conductorOf: async (_project: string, _agent: string, at: string) =>
      chain.includes(at) ? "lead-a" : null,
    memory: { record: async () => {} } as never,
    userMayAct: async () => false,
    headOf: (at: string) => gate.headOf(at),
    newestOf: (at: string) => gate.newestOf(at),
    file,
  } as unknown as ConductorSessionsDeps);
  const ends = (session: number) => {
    states.set(id(session), "idle");
    sessions.onEvent({
      type: "state",
      project: "p",
      conversation: id(session),
      engine: { state: "idle" },
    } as never);
  };
  const told = (session: number) =>
    sent.filter((entry) => entry.text.includes(`"Session ${session}"`));

  test("a conductor is engaged while a session runs, however it is named", async () => {
    await sessions.restore();
    assert.equal(await sessions.engaged("p", id(1), "lead-a"), true);
    assert.equal(await sessions.engaged("p", id(9), "lead-b"), false);
  });

  test("just before: the old session, still the newest, hears it once", async () => {
    ends(11);
    await settle();
    assert.deepEqual(
      told(11).map((entry) => entry.conversation),
      [id(1)],
    );
  });

  test("during: held, then the new session hears it once", async () => {
    const open = gate.close(id(1));
    ends(12);
    await settle();
    assert.equal(told(12).length, 0);
    chain.push(id(2));
    open();
    await settle();
    assert.deepEqual(
      told(12).map((entry) => entry.conversation),
      [id(2)],
    );
  });

  test("after: the new session hears it once, the old one never", async () => {
    // Busy when it ends: the report waits for the NEW session's idle.
    states.set(id(2), "running");
    ends(13);
    await settle();
    assert.equal(told(13).length, 0);
    // The old session's engine closing says idle too: nothing goes to it.
    sessions.onEvent({
      type: "state",
      project: "p",
      conversation: id(1),
      engine: { state: "idle" },
    } as never);
    await settle();
    assert.equal(told(13).length, 0);
    states.set(id(2), "idle");
    sessions.onEvent({
      type: "state",
      project: "p",
      conversation: id(2),
      engine: { state: "idle" },
    } as never);
    await settle();
    assert.deepEqual(
      told(13).map((entry) => entry.conversation),
      [id(2)],
    );
  });
});

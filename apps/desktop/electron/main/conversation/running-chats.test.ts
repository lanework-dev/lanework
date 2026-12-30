// Run with `bun test apps/desktop/electron/main/conversation/running-chats.test.ts`.
//
// FE-277: what an agent's process tree holds, which agents "Stop idle"
// leaves alone, and that a renderer's word is never taken for "idle".
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { LiveEngine } from "./engine";
import {
  createRunningChats,
  memoryRows,
  type RunningChatsDeps,
  treeBytes,
} from "./running-chats";

const engine = (id: string, patch: Partial<LiveEngine> = {}): LiveEngine => ({
  project: "alpha",
  conversation: id,
  agent: "claude",
  folder: "/tmp/alpha",
  busy: false,
  since: 1,
  kept: false,
  conductor: false,
  idle: true,
  ...patch,
});

function chatsOf(live: LiveEngine[], patch: Partial<RunningChatsDeps> = {}) {
  const closed: string[] = [];
  const chats = createRunningChats({
    engines: {
      live: () => live,
      pidOf: (_project, id) =>
        live.find((entry) => entry.conversation === id)?.agent === "opencode"
          ? null
          : 100 + live.findIndex((entry) => entry.conversation === id),
      closeIdle: async (_project, id) => {
        const found = live.find((entry) => entry.conversation === id);
        if (!found?.idle) return false;
        closed.push(id);
        return true;
      },
    },
    waiting: () => [],
    headOf: (id) => id,
    isWorker: () => false,
    titleOf: async () => null,
    backgroundSeen: () => false,
    cardOf: () => null,
    backgroundRunning: async () => 0,
    platform: "darwin",
    ...patch,
  });
  return { chats, closed };
}

describe("memory", () => {
  test("a tree is its root and everything under it, once", () => {
    const rows = memoryRows(
      "  10     1  1000\n  11    10   200\n  12    11    30\n  20     1  5000\nnoise\n",
    );
    const bytes = treeBytes(rows, [10, 20, 99]);
    assert.equal(bytes.get(10), 1230 * 1024);
    assert.equal(bytes.get(20), 5000 * 1024);
    assert.equal(bytes.has(99), false);
  });

  test("an OpenCode chat has no figure, and Windows no column", async () => {
    const live = [engine("a"), engine("b", { agent: "opencode" })];
    const processes = async () => [{ pid: 100, ppid: 1, rss: 2 }];
    const { chats } = chatsOf(live, { processes });
    assert.deepEqual(await chats.memory(), [
      { project: "alpha", conversation: "a", bytes: 2048 },
    ]);
    const windows = chatsOf(live, { processes, platform: "win32" });
    assert.equal(await windows.chats.memory(), null);
  });
});

describe("list", () => {
  test("waiting, working and idle are told apart; a worker is not stoppable", async () => {
    const { chats } = chatsOf(
      [
        engine("asks", { busy: true, idle: false }),
        engine("works", { busy: true, idle: false }),
        engine("idle"),
        engine("worker"),
      ],
      {
        waiting: () => [{ project: "alpha", conversation: "asks" }],
        isWorker: (_project, id) => id === "worker",
      },
    );
    assert.deepEqual(
      (await chats.list()).map((row) => [
        row.conversation,
        row.state,
        row.stoppable,
      ]),
      [
        ["asks", "needs-you", false],
        ["works", "working", false],
        ["idle", "idle", true],
        ["worker", "idle", false],
      ],
    );
  });
});

describe("stop", () => {
  test("Stop idle ends idle chats and conductors, and spares the rest", async () => {
    const { chats, closed } = chatsOf(
      [
        engine("idle"),
        engine("conductor", { conductor: true }),
        engine("works", { busy: true, idle: false }),
        engine("kept", { kept: true }),
        engine("background"),
        engine("unreadable"),
        engine("unwritten"),
        engine("worker"),
      ],
      {
        isWorker: (_project, id) => id === "worker",
        backgroundRunning: async (_folder, id) => {
          if (id === "background") return 1;
          if (id === "unreadable") throw new Error("cannot read");
          if (id === "unwritten")
            throw Object.assign(new Error("none"), { code: "ENOENT" });
          return 0;
        },
      },
    );
    assert.equal(await chats.stopAll(), 3);
    assert.deepEqual(closed.sort(), ["conductor", "idle", "unwritten"]);
  });

  test("one that is no longer idle, or a worker, is left alone", async () => {
    const { chats, closed } = chatsOf(
      [engine("works", { busy: true, idle: false }), engine("worker")],
      { isWorker: (_project, id) => id === "worker" },
    );
    assert.equal(await chats.stop("alpha", "works"), false);
    assert.equal(await chats.stop("alpha", "worker"), false);
    assert.deepEqual(closed, []);
  });
});

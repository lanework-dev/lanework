// Run with `bun test ./electron/main/terminal/engine-turns.test.ts` from
// apps/desktop.
//
// BE-78: a conversation Lanework runs shows Working as its engine says; the
// transcript, which may be late or never heard, decides for the others.
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import {
  createEngineTurns,
  type EngineDoing,
  type EngineTurns,
} from "./engine-turns";

const ID = "9259aa42-5236-4831-bd36-ba2cb5f50dc1";
const iso = (ms: number) => new Date(ms).toISOString();

let clock = 0;
let doing: EngineDoing | null = null;
/** What the windows were told, in order, and each relisting of the rail. */
let news: (boolean | "relist")[] = [];
let listed = true;
/** The transcript reads asked for, each held until it is let go. */
let reads: { done: () => void; fail: () => void }[] = [];
let turns: EngineTurns;

const settled = () => new Promise((done) => setImmediate(done));
const make = () =>
  createEngineTurns({
    doing: () => doing,
    read: () =>
      new Promise((resolve, reject) => {
        reads.push({ done: resolve, fail: () => reject(new Error("gone")) });
      }),
    tell: (_id, working) => {
      if (listed) news.push(working);
      return listed;
    },
    relist: () => news.push("relist"),
    now: () => clock,
  });

const start = () => {
  doing = "turn";
  turns.heard(ID, true);
};
const stop = (left: EngineDoing | null = "idle") => {
  doing = left;
  turns.heard(ID, false);
};

beforeEach(() => {
  clock = 1_000_000;
  doing = null;
  news = [];
  listed = true;
  reads = [];
  turns = make();
});

describe("an engine runs the conversation", () => {
  test("its turn shows though the row says at rest and is old", () => {
    start();
    assert.equal(turns.working(ID, false, iso(0)), true);
    assert.deepEqual(news, [true]);
  });

  test("a turn is told once, however often its state is said", () => {
    start();
    turns.heard(ID, true);
    turns.heard(ID, true);
    assert.deepEqual(news, [true]);
  });

  test("a turn started before its row is told once there is one", () => {
    listed = false;
    start();
    assert.deepEqual(news, []);
    listed = true;
    turns.heard(ID, true);
    assert.deepEqual(news, [true]);
  });

  test("a restart of its process for the turn is still the turn", () => {
    start();
    doing = "asleep";
    assert.equal(turns.working(ID, false, iso(0)), true);
    doing = "idle";
    assert.equal(turns.working(ID, false, iso(0)), true);
  });

  test("a turn's end is told once its transcript is read", async () => {
    start();
    stop();
    // The lists hear of it only with its date: until then it runs.
    assert.equal(turns.working(ID, false, iso(0)), true);
    assert.deepEqual(news, [true]);
    reads[0]?.done();
    await settled();
    assert.deepEqual(news, [true, false, "relist"]);
    assert.equal(turns.working(ID, false, iso(0)), false);
  });

  test("a transcript that cannot be read ends the turn all the same", async () => {
    start();
    stop();
    reads[0]?.fail();
    await settled();
    assert.deepEqual(news, [true, false, "relist"]);
  });

  test("a late transcript event does not bring Working back", async () => {
    start();
    stop();
    reads[0]?.done();
    await settled();
    assert.equal(turns.working(ID, true, iso(clock + 400)), false);
  });

  test("an idle engine's queue moving is no end", async () => {
    doing = "idle";
    turns.heard(ID, false);
    await settled();
    assert.equal(reads.length, 0);
    assert.deepEqual(news, []);
  });

  test("a queued message starting the next turn at once is no end", async () => {
    start();
    stop();
    start();
    reads[0]?.done();
    await settled();
    assert.deepEqual(news, [true]);
    stop();
    reads[1]?.done();
    await settled();
    assert.deepEqual(news, [true, false, "relist"]);
  });

  test("two ends close together are told once, and both are listed", async () => {
    start();
    stop();
    start();
    stop();
    reads[0]?.done();
    await settled();
    reads[1]?.done();
    await settled();
    assert.deepEqual(news, [true, false, "relist", "relist"]);
  });

  test("a second engine's turn keeps it working until that one ends", async () => {
    start();
    // One of the two ended.
    turns.heard(ID, false);
    reads[0]?.done();
    await settled();
    assert.deepEqual(news, [true]);
    assert.equal(turns.working(ID, false, iso(0)), true);
    stop();
    reads[1]?.done();
    await settled();
    assert.deepEqual(news, [true, false, "relist"]);
  });
});

describe("no engine is left", () => {
  test("the transcript decides for one no engine ever ran", () => {
    assert.equal(turns.working(ID, true, iso(0)), true);
    assert.equal(turns.working(ID, false, iso(clock)), false);
  });

  test("the transcript decides while a dead engine has started no turn", () => {
    doing = "asleep";
    assert.equal(turns.working(ID, true, iso(clock)), true);
    assert.equal(turns.working(ID, false, iso(clock)), false);
  });

  test("a turn its process died in stays ended, though left open", async () => {
    start();
    stop("asleep");
    reads[0]?.done();
    await settled();
    assert.equal(turns.working(ID, true, iso(clock - 1)), false);
    // Let go since.
    doing = null;
    assert.equal(turns.working(ID, true, iso(clock - 1)), false);
  });

  test("a terminal that writes it later is believed", async () => {
    start();
    stop(null);
    reads[0]?.done();
    await settled();
    assert.equal(turns.working(ID, true, iso(clock + 5_000)), true);
  });

  test("a turn whose end was never said goes with its engine", () => {
    start();
    doing = null;
    assert.equal(turns.working(ID, false, iso(clock)), false);
  });

  test("after a restart in the middle of a turn the transcript decides", () => {
    start();
    // The app starts again: nothing was kept, and no engine runs yet.
    doing = null;
    turns = make();
    assert.equal(turns.working(ID, false, iso(clock)), false);
    assert.equal(turns.working(ID, true, iso(clock)), true);
  });
});

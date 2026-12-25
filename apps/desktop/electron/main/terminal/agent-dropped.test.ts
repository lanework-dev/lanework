// Run with `bun test ./electron/main/terminal/agent-dropped.test.ts` from
// apps/desktop.
//
// BE-76: the system drops file events under a storm of writes, and
// @parcel/watcher says so as an error on a subscription that goes on. The
// watch must stay up, and what was written meanwhile must be found.
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";

type Told = (
  error: Error | null,
  events: { type: string; path: string }[],
) => void;

// `bun:test` has no types in this repo, hence the cast.
const { mock } = (await import("bun:test" as string)) as {
  mock: { module: (name: string, load: () => unknown) => void };
};
let live: Told[] = [];
mock.module("../native", () => ({
  loadWatcher: () => ({
    subscribe: async (_dir: string, told: Told) => {
      live.push(told);
      return {
        unsubscribe: async () => {
          live = live.filter((entry) => entry !== told);
        },
      };
    },
  }),
}));
mock.module("../startup-trace", () => ({ trace() {}, tracing: false }));
const { watchPath } = await import("../watch");
const { watchAgentActivity } = await import("./agent-activity");
const { claudeProjectDir } = await import("./agent-sessions");

const DROPPED = new Error(
  "Events were dropped by the kernel. File system must be re-scanned.",
);
const home = realpathSync(mkdtempSync(join(tmpdir(), "lanework-dropped-")));
after(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => {
  live = [];
});
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const tell: Told = (error, events) => {
  for (const told of [...live]) told(error, events);
};

test("dropped events keep the watch; any other error ends it", async () => {
  const names: (string | null)[] = [];
  let failed = 0;
  watchPath(home, { onError: () => failed++ }, (events) => {
    for (const event of events) names.push(event.name);
  });
  await wait(20);
  tell(DROPPED, [{ type: "update", path: join(home, "a") }]);
  tell(null, [{ type: "update", path: join(home, "b") }]);
  assert.deepEqual(names, [null, "a", "b"]);
  assert.equal(failed, 0);
  assert.equal(live.length, 1);

  tell(new Error("Unknown error"), []);
  await wait(20);
  assert.equal(failed, 1);
  assert.equal(live.length, 0);
});

test("a write whose event was dropped is found, and later ones are heard", async () => {
  const folder = "/Users/someone/project";
  const dir = join(home, ".claude", "projects", claudeProjectDir(folder));
  mkdirSync(dir, { recursive: true });
  const id = "00000000-0000-4000-8000-000000000001";
  const file = join(dir, `${id}.jsonl`);
  const old = join(dir, "00000000-0000-4000-8000-000000000002.jsonl");
  const before = new Date(Date.now() - 60 * 60_000);
  for (const path of [file, old]) {
    writeFileSync(path, "{}\n");
    utimesSync(path, before, before);
  }
  const written: string[] = [];
  const stop = watchAgentActivity(
    home,
    folder,
    () => {},
    (_agent, wrote) => written.push(wrote),
  );
  await wait(20);

  appendFileSync(file, "{}\n");
  tell(DROPPED, []);
  await wait(1700);
  // Not the one that sat still.
  assert.deepEqual(written, [id]);

  appendFileSync(file, "{}\n");
  tell(null, [{ type: "update", path: file }]);
  await wait(700);
  assert.deepEqual(written, [id, id]);
  stop();
});

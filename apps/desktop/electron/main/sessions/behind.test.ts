// Run with `bun test ./electron/main/sessions/behind.test.ts` from
// apps/desktop.
//
// BE-76: a row that still counts a background task though its transcript
// grew since it was read (the write was never heard) is read on; a row at
// rest is left alone, however far behind.
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openSessionStore } from "../../session-store";
import { readBehind } from "./behind";
import { claudeFolderDir } from "./ingest";
import { ingestOne } from "./pull";

const home = mkdtempSync(join(tmpdir(), "lanework-behind-"));
after(() => rmSync(home, { recursive: true, force: true }));

const folder = "/Users/someone/project";
const project = "p";
const task = "bn5b68i0e";
const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const at = () => new Date().toISOString();

const prompt = () =>
  line({
    type: "user",
    timestamp: at(),
    cwd: folder,
    message: { role: "user", content: "run it" },
  });
const shell = () =>
  line({
    type: "assistant",
    timestamp: at(),
    message: {
      content: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "Bash",
          input: { command: "sleep 999", run_in_background: true },
        },
      ],
    },
  }) +
  line({
    type: "user",
    timestamp: at(),
    message: {
      content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }],
    },
    toolUseResult: { backgroundTaskId: task },
  });
/** A turn's answer, and the system line that closes the turn. */
const said = (text: string) =>
  line({
    type: "assistant",
    timestamp: at(),
    message: { stop_reason: "end_turn", content: [{ type: "text", text }] },
  }) + line({ type: "system", subtype: "turn_duration", timestamp: at() });
const killed = () =>
  line({
    type: "queue-operation",
    operation: "enqueue",
    timestamp: at(),
    content: `<task-notification><task-id>${task}</task-id><status>killed</status><summary>stopped</summary></task-notification>`,
  });

test("only a row that says something runs is read on", async () => {
  const dir = claudeFolderDir(home, folder);
  mkdirSync(dir, { recursive: true });
  const store = openSessionStore({ path: ":memory:" });
  const seed = async (id: string, body: string) => {
    const file = join(dir, `${id}.jsonl`);
    writeFileSync(file, body);
    store.upsertSession({
      agent: "claude",
      id,
      project,
      folder,
      cliTitle: "run it",
      updatedAt: at(),
      working: false,
      sourcePath: file,
    });
    await ingestOne(
      store,
      { agent: "claude", file },
      { project, folder, home },
    );
    return { key: `claude:${id}`, file };
  };
  const running = await seed(
    "00000000-0000-4000-8000-000000000001",
    prompt() + shell() + said("Started."),
  );
  const rest = await seed(
    "00000000-0000-4000-8000-000000000002",
    prompt() + said("Done."),
  );
  assert.equal(store.getSession(running.key)?.background.running, 1);
  assert.deepEqual(
    store.claimingWork(project).map((row) => row.key),
    [running.key],
  );

  // Not grown: nothing to read.
  assert.equal(await readBehind(store, project, home), false);

  const restSize = store.getIngestState(rest.key)?.size;
  appendFileSync(running.file, killed());
  appendFileSync(rest.file, said("More."));
  assert.equal(await readBehind(store, "another project", home), false);
  assert.equal(await readBehind(store, project, home), true);
  assert.equal(store.getSession(running.key)?.background.running, 0);
  assert.equal(store.getIngestState(rest.key)?.size, restSize);
  assert.equal(store.claimingWork(project).length, 0);
});

test("a transcript that is gone is passed over", async () => {
  const store = openSessionStore({ path: ":memory:" });
  store.upsertSession({
    agent: "claude",
    id: "00000000-0000-4000-8000-000000000003",
    project,
    folder,
    cliTitle: "run it",
    updatedAt: at(),
    working: false,
    background: { running: 1, total: 1 },
    sourcePath: join(home, "gone.jsonl"),
  });
  assert.equal(await readBehind(store, project, home), false);
});

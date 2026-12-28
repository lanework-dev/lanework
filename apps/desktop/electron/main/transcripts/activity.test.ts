// Run with `bun test ./electron/main/transcripts/activity.test.ts`.
//
// When a turn whose closing line Claude Code never wrote is over (BE-80): the
// process is there and says it is idle, so an answered turn is; one that has
// just begun, or whose last line is still to come, is not.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { markTurnCut, transcriptWorking } from "./activity";

const dir = mkdtempSync(join(tmpdir(), "activity-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Line = Record<string, unknown>;
const user = (content: unknown, more: Line = {}): Line => ({
  type: "user",
  ...more,
  message: { role: "user", content },
});
const assistant = (type: string, stop_reason: string): Line => ({
  type: "assistant",
  message: { role: "assistant", stop_reason, content: [{ type }] },
});
const text = (of: readonly Line[]) =>
  of.map((line) => `${JSON.stringify(line)}\n`).join("");

let made = 0;
function transcript(...of: Line[]) {
  const file = join(dir, `${++made}.jsonl`);
  writeFileSync(file, text(of));
  return {
    add: (...more: Line[]) => appendFileSync(file, text(more)),
    working: () => transcriptWorking(file, "claude"),
    /** Closed as an idle process's; whether it was. */
    idle: () => markTurnCut(file, "claude", true),
    ended: () => markTurnCut(file, "claude"),
  };
}

const ANSWERED = [
  user("hi"),
  assistant("thinking", "end_turn"),
  assistant("text", "end_turn"),
];
const NOTIFIED = user(
  "<task-notification>\n<task-id>b1</task-id>\n</task-notification>",
  { origin: { kind: "task-notification" } },
);

describe("a turn an idle process left without its closing line", () => {
  test("is over once it is answered, until the next one", async () => {
    const at = transcript(...ANSWERED);
    assert.equal(await at.working(), true);
    assert.equal(await at.idle(), true);
    assert.equal(await at.working(), false);
    at.add(user("again"));
    assert.equal(await at.working(), true);
  });

  test("is over after a /compact, however much bookkeeping follows", async () => {
    const at = transcript(
      ...ANSWERED,
      user("<command-name>/compact</command-name>"),
      { type: "system", subtype: "compact_boundary" },
      user("In short.", { isCompactSummary: true }),
      { type: "api-request-blob", blob: "x".repeat(200_000) },
    );
    assert.equal(await at.working(), true);
    assert.equal(await at.idle(), true);
    assert.equal(await at.working(), false);
  });

  test("is not when the CLI began one itself", async () => {
    const at = transcript(...ANSWERED);
    await at.idle();
    at.add({ type: "queue-operation", operation: "enqueue" });
    assert.equal(await at.idle(), false);
    at.add(NOTIFIED);
    assert.equal(await at.idle(), false);
    assert.equal(await at.working(), true);
  });

  test("is not while its last line is still to come", async () => {
    const at = transcript(
      user("hand over"),
      assistant("text", "tool_use"),
      assistant("tool_use", "tool_use"),
    );
    assert.equal(await at.idle(), false);
    at.add(user([{ type: "tool_result", content: "ok" }]));
    assert.equal(await at.idle(), false);
    at.add(assistant("thinking", "end_turn"));
    assert.equal(await at.idle(), false);
    assert.equal(await at.working(), true);
    at.add(assistant("text", "end_turn"));
    assert.equal(await at.idle(), true);
  });

  test("is over wherever it stood once its process is gone", async () => {
    const at = transcript(user("hi"), assistant("tool_use", "tool_use"));
    assert.equal(await at.ended(), true);
    assert.equal(await at.working(), false);
  });
});

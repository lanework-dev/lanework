// Run with `bun test ./electron/main/conversation/awaiting.test.ts`.
//
// The ledger tells its follower (FE-194: the Dock and the menu bar) of a
// request that came or went, and of nothing else.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationEvent } from "../../../shared/conversation";
import { createAwaitingLedger } from "./awaiting";

const event = (body: object) =>
  ({ project: "p", conversation: "c", ...body }) as ConversationEvent;
const ask = (id: string) =>
  event({
    type: "permission",
    request: { id, tool: "Bash", summary: "ls", input: "{}" },
  });
const state = (engine: string) =>
  event({ type: "state", engine: { state: engine } });

test("a change is told once, and an event that changes nothing is not", () => {
  let told = 0;
  const ledger = createAwaitingLedger(
    () => 0,
    () => {
      told += 1;
    },
  );
  const apply = (entry: ConversationEvent) =>
    ledger.apply(entry, () => "claude");

  apply(state("running"));
  apply(event({ type: "permission-done", id: "r0" }));
  apply(state("idle"));
  ledger.clear("p", "c");
  assert.equal(told, 0);

  apply(ask("r1"));
  apply(ask("r1"));
  assert.equal(told, 1);
  apply(ask("r2"));
  assert.equal(told, 2);
  apply(event({ type: "permission-done", id: "r1" }));
  assert.equal(told, 3);
  assert.deepEqual(
    ledger.list().flatMap((entry) => entry.requests.map((item) => item.id)),
    ["r2"],
  );
  apply(state("idle"));
  assert.equal(told, 4);
  assert.deepEqual(ledger.list(), []);
});

// Run with `bun test ./electron/main/mobile/send-states.test.ts` from
// apps/desktop. BE-74: what is kept of the held prompts that ended.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SendStateEvent } from "@lanework/contracts";
import {
  createSendStates,
  SEND_STATES_MS,
  SEND_STATES_PER_DEVICE,
} from "./send-states";

const event = (sendId: string): SendStateEvent => ({
  sendId,
  project: "proj",
  conversation: "conv",
  state: "denied",
});
const ids = (events: SendStateEvent[]) => events.map((entry) => entry.sendId);

test("ended prompts are listed per device, oldest first", () => {
  const states = createSendStates();
  states.add("a", event("1"));
  states.add("b", event("2"));
  states.add("a", event("3"));
  assert.deepEqual(ids(states.list("a")), ["1", "3"]);
  assert.deepEqual(ids(states.list("b")), ["2"]);
  assert.deepEqual(states.list("c"), []);
});

test("an ended prompt is forgotten after 24 hours", () => {
  let at = 1_000;
  const states = createSendStates(() => at);
  states.add("a", event("1"));
  at += SEND_STATES_MS - 1;
  states.add("a", event("2"));
  assert.deepEqual(ids(states.list("a")), ["1", "2"]);
  at += 1;
  assert.deepEqual(ids(states.list("a")), ["2"]);
});

test("a device over its cap loses its oldest, and no other device's", () => {
  const states = createSendStates();
  states.add("b", event("other"));
  for (let n = 0; n <= SEND_STATES_PER_DEVICE; n++)
    states.add("a", event(String(n)));
  const kept = ids(states.list("a"));
  assert.equal(kept.length, SEND_STATES_PER_DEVICE);
  assert.equal(kept[0], "1");
  assert.equal(kept.at(-1), String(SEND_STATES_PER_DEVICE));
  assert.deepEqual(ids(states.list("b")), ["other"]);
});

test("forget takes one device, or every device", () => {
  const states = createSendStates();
  for (const id of ["a", "b", "c"]) states.add(id, event(id));
  states.forget("a");
  assert.deepEqual(states.list("a"), []);
  assert.deepEqual(ids(states.list("b")), ["b"]);
  states.forget(null);
  assert.deepEqual(states.list("b"), []);
  assert.deepEqual(states.list("c"), []);
});

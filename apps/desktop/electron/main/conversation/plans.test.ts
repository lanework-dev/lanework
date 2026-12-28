// Run with `bun test ./electron/main/conversation/plans.test.ts`.
//
// When a conductor's conversation is looked at for a waiting plan (FE-194):
// once as its turn ends, and never for a chat that is no conductor's own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import type { ConversationEvent } from "../../../shared/conversation";
import type { ReadyPlan } from "../../../shared/orchestration-proposals";
import { createWaitingPlans, NO_PLANS } from "../notifications/waiting-plans";
import { followPlans } from "./plans";

const state = (conversation: string, engine: string) =>
  ({
    type: "state",
    project: "p",
    conversation,
    engine: { state: engine },
  }) as ConversationEvent;

function setup() {
  const box = {
    /** Each conductor's own conversation, by its head. */
    own: new Map([["chat", "planner"]]),
    kept: true,
    answer: { id: "a", title: "A" } as ReadyPlan | null | undefined,
    reads: [] as string[],
  };
  const plans = createWaitingPlans({
    read: () => NO_PLANS,
    save: () => undefined,
    changed: () => undefined,
  });
  const follow = followPlans({
    plans,
    headOf: (id) => (id === "chat-2" ? "chat" : id),
    conductorOf: async (_project, head) => box.own.get(head) ?? null,
    kept: async () => box.kept,
    leads: async () => [],
    read: async (_project, conversation) => {
      box.reads.push(conversation);
      return box.answer;
    },
  });
  const turn = async (conversation: string) => {
    follow.onEvent(state(conversation, "running"));
    follow.onEvent(state(conversation, "idle"));
    await settled();
  };
  return { box, follow, turn, ids: () => plans.list().map(({ id }) => id) };
}

test("a conductor's turn is looked at once, as it ends", async () => {
  const { box, follow, turn, ids } = setup();
  follow.onEvent(state("chat", "idle"));
  await settled();
  assert.deepEqual(box.reads, []);
  await turn("chat");
  follow.onEvent(state("chat", "idle"));
  await settled();
  assert.deepEqual(box.reads, ["chat"]);
  assert.deepEqual(ids(), ["a"]);
});

test("any other chat is not read", async () => {
  const { box, turn, ids } = setup();
  await turn("other");
  assert.deepEqual(box.reads, []);
  assert.deepEqual(ids(), []);
});

test("a thread's later session speaks for its conductor", async () => {
  const { box, turn, ids } = setup();
  await turn("chat");
  box.answer = { id: "b", title: "B" };
  await turn("chat-2");
  assert.deepEqual(box.reads, ["chat", "chat-2"]);
  assert.deepEqual(ids(), ["b"]);
});

test("no proposal in what was read changes nothing", async () => {
  const { box, turn, ids } = setup();
  await turn("chat");
  box.answer = undefined;
  await turn("chat");
  assert.deepEqual(ids(), ["a"]);
});

test("a Reset or deleted conductor has no plan waiting", async () => {
  const reset = setup();
  await reset.turn("chat");
  reset.box.own.clear();
  await reset.follow.recheck("q", false);
  assert.deepEqual(reset.ids(), ["a"]);
  await reset.follow.recheck("p", false);
  assert.deepEqual(reset.ids(), []);

  const deleted = setup();
  await deleted.turn("chat");
  deleted.box.kept = false;
  await deleted.follow.recheck("p", true);
  assert.deepEqual(deleted.ids(), []);
  await deleted.follow.answered("p", "chat", { id: "a", title: "A" });
  assert.deepEqual(deleted.ids(), []);
});

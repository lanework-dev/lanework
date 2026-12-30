// Run with `bun test ./electron/main/notifications/waiting-plans.test.ts`.
//
// Which plans the menu bar and the Dock name (FE-194): the latest of each
// conductor, until it is approved, cancelled, replaced or let go.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createWaitingPlans,
  NO_PLANS,
  type SavedPlans,
  savedPlans,
} from "./waiting-plans";

const plan = (id: string) => ({ id, title: `Plan ${id}` });

function setup(saved: SavedPlans = NO_PLANS) {
  const box = { saved, told: 0 };
  const plans = createWaitingPlans({
    read: () => box.saved,
    save: (value) => {
      box.saved = value;
    },
    changed: () => {
      box.told += 1;
    },
  });
  return { box, plans, ids: () => plans.list().map((entry) => entry.id) };
}

test("a newer plan takes the last one's place, and none ready drops it", () => {
  const { box, plans, ids } = setup();
  plans.heard("p", "chat", plan("a"));
  plans.heard("p", "chat", plan("a"));
  assert.equal(box.told, 1);
  plans.heard("p", "chat", plan("b"));
  assert.deepEqual(ids(), ["b"]);
  plans.heard("p", "chat", null);
  assert.deepEqual(ids(), []);
  assert.equal(box.told, 3);
});

test("a run under its id is its approval, whichever is heard first", () => {
  const { plans, ids } = setup();
  plans.heard("p", "chat", plan("a"));
  plans.ran("a");
  assert.deepEqual(ids(), []);
  plans.ran("b");
  plans.heard("p", "chat", plan("b"));
  assert.deepEqual(ids(), []);
});

test("a cancelled plan is out until its cancel is undone", () => {
  const { box, plans, ids } = setup();
  plans.heard("p", "chat", plan("a"));
  assert.deepEqual(plans.setCancelled(["a"]), []);
  assert.deepEqual(ids(), []);
  assert.deepEqual(
    plans.known().map((entry) => entry.id),
    ["a"],
  );
  const { told } = box;
  assert.deepEqual(plans.setCancelled(["a"]), []);
  assert.equal(box.told, told);
  assert.deepEqual(plans.setCancelled([]), ["a"]);
  assert.deepEqual(ids(), ["a"]);
});

test("a conversation let go leaves nothing waiting", () => {
  const { plans, ids } = setup();
  plans.heard("p", "one", plan("a"));
  plans.heard("q", "two", plan("b"));
  plans.gone("one");
  assert.deepEqual(ids(), ["b"]);
});

test("what waited is there at the next start, and bad rows are not", () => {
  const first = setup();
  first.plans.heard("p", "one", plan("a"));
  first.plans.heard("p", "two", plan("b"));
  first.plans.setCancelled(["b"]);
  const next = setup(savedPlans(JSON.parse(JSON.stringify(first.box.saved))));
  assert.deepEqual(next.ids(), ["a"]);

  assert.deepEqual(savedPlans(null), NO_PLANS);
  assert.deepEqual(
    savedPlans({ plans: [null, { id: "a" }], cancelled: [1, "b"] }),
    { plans: [], cancelled: ["b"] },
  );
});

// Run with `bun test ./electron/main/mobile/held-banners.test.ts` from
// apps/desktop. One notification per waiting prompt, closed when it stops
// waiting (FE-281).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { HeldView } from "./held";
import { createHeldBanners } from "./held-banners";

const send = (id: string): HeldView => ({
  id,
  deviceId: "device",
  deviceName: "iPhone",
  project: "alpha",
  projectName: "Alpha",
  conversation: "conversation",
  preview: "Run the build",
  expiresAt: 120_000,
});

function setup(fail = false) {
  const shown: { id: string; signal: AbortSignal }[] = [];
  const banners = createHeldBanners(async ({ id }, signal) => {
    shown.push({ id, signal });
    if (fail) throw new Error("no project list");
  });
  const open = () =>
    shown.filter(({ signal }) => !signal.aborted).map(({ id }) => id);
  return { banners, shown, open };
}

test("each prompt is notified of once, however often the list changes", () => {
  const { banners, shown, open } = setup();
  banners.changed([send("a")]);
  banners.changed([send("a"), send("b")]);
  banners.changed([send("a"), send("b")]);
  assert.deepEqual(
    shown.map(({ id }) => id),
    ["a", "b"],
  );
  assert.deepEqual(open(), ["a", "b"]);
});

test("a prompt that stops waiting closes its own notification only", () => {
  const { banners, open } = setup();
  banners.changed([send("a"), send("b"), send("c")]);
  banners.changed([send("a"), send("c")]);
  assert.deepEqual(open(), ["a", "c"]);
  banners.changed([]);
  assert.deepEqual(open(), []);
});

test("a notification that cannot be shown breaks nothing", async () => {
  const { banners, shown, open } = setup(true);
  banners.changed([send("a")]);
  await new Promise((resolve) => setImmediate(resolve));
  banners.changed([send("a")]);
  assert.equal(shown.length, 1);
  banners.changed([]);
  assert.deepEqual(open(), []);
});

// Run with `bun test ./electron/main/notifications/attention-menu.test.ts`.
//
// The menu bar's list of what needs the person (FE-194), and the Dock's
// count, from the same items.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type AttentionItem,
  type AttentionKind,
  attentionSections,
  dockCount,
  nameAnd,
} from "./attention-menu";

const item = (
  kind: AttentionKind,
  n: number,
  project = "alpha",
): AttentionItem => ({
  key: `${kind}:${n}`,
  kind,
  project,
  label: `${kind} ${n}`,
  target: { kind: "session", slug: project, conversation: `c${n}` },
});

const NAMES: Record<string, string> = { alpha: "Alpha", beta: "Beta" };
const nameOf = (project: string) => NAMES[project] ?? null;

describe("the menu bar's list", () => {
  test("nothing waiting is no section", () => {
    assert.deepEqual(attentionSections([], nameOf), []);
    assert.equal(dockCount([]), 0);
  });

  test("kinds go from the most urgent to the least; cards miss the Dock", () => {
    const items = [
      item("card", 1),
      item("report", 1),
      item("plan", 1),
      item("blocked", 1),
    ];
    assert.deepEqual(
      attentionSections(items, nameOf).map((section) => section.header),
      ["Waiting for you", "Plans to approve", "Finished runs", "Issues"],
    );
    assert.equal(dockCount(items), 3);
  });

  test("the project is named only when more than one has items", () => {
    const labels = (items: AttentionItem[]) =>
      attentionSections(items, nameOf).flatMap((section) =>
        section.rows.map((row) => row.label),
      );
    assert.deepEqual(labels([item("plan", 1), item("card", 1)]), [
      "plan 1",
      "card 1",
    ]);
    assert.deepEqual(
      labels([item("plan", 1), item("card", 1, "beta"), item("card", 2, "x")]),
      ["plan 1 (Alpha)", "card 1 (Beta)", "card 2"],
    );
  });

  test("a long kind is cut, and says how many more and where", () => {
    const six = Array.from({ length: 6 }, (_, n) => item("card", n));
    assert.equal(attentionSections(six, nameOf)[0]?.rows.length, 6);
    const rows = attentionSections([...six, item("card", 6)], nameOf)[0]?.rows;
    assert.equal(rows?.length, 6);
    assert.deepEqual(rows?.at(-1), {
      key: null,
      label: "2 more",
      target: { kind: "screen", slug: "alpha", screen: "issues" },
    });
  });

  test("a long name is cut, never what it needs", () => {
    const label = nameAnd("word ".repeat(30), "needs permission");
    assert.ok(label.endsWith("… needs permission"), label);
    assert.ok(label.length <= 60, String(label.length));
  });
});

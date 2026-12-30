// Run with `bun test ./electron/main/projects/waiting-cards.test.ts`.
//
// Which cards the menu bar lists (FE-194), from what main reads of a board
// anyway: a list row says how many boxes are ticked, never which.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type {
  BoardCard,
  BoardChecklistItem,
  BoardView,
} from "../../../shared/projects";
import { DEFAULT_BOARD_QUERY } from "../../../shared/projects";
import { createWaitingCards, hasOpenDecisions } from "./waiting-cards";

const box = (
  key: string,
  checked: boolean,
  group: string | null = null,
  section: BoardChecklistItem["section"] = "decisions",
): BoardChecklistItem => ({
  key,
  section,
  text: key,
  checked,
  checkedAt: null,
  note: null,
  group,
});

const card = (
  id: string,
  columnKey: string,
  extra: Partial<BoardCard> = {},
): BoardCard =>
  ({
    id,
    taskId: id.toUpperCase(),
    title: `Card ${id}`,
    columnKey,
    rank: id,
    revision: 1,
    checklist: null,
    checklistProgress: { done: 0, total: 0 },
    ...extra,
  }) as BoardCard;

// The lanes' keys say nothing: only their roles do.
const LANES = [
  { key: "ideas", role: "intake" },
  { key: "next", role: "start" },
  { key: "doing", role: "active" },
  { key: "check", role: "review" },
  { key: "shipped", role: "done" },
] as const;

const view = (cards: BoardCard[], extra: Partial<BoardView> = {}): BoardView =>
  ({
    projectId: "p1",
    columns: LANES,
    cards,
    stale: false,
    groups: Object.fromEntries(
      LANES.map((lane) => [lane.key, { cursor: null, limit: 20 }]),
    ),
    ...extra,
  }) as unknown as BoardView;

const keys = (cards: ReturnType<typeof createWaitingCards>) =>
  cards.list().map((entry) => `${entry.why} ${entry.id}`);

describe("hasOpenDecisions", () => {
  test("a pick-one group is settled by one tick, verify boxes never count", () => {
    assert.equal(hasOpenDecisions([]), false);
    assert.equal(hasOpenDecisions([box("D1", false)]), true);
    assert.equal(
      hasOpenDecisions([box("D1", true, "a"), box("D2", false, "a")]),
      false,
    );
    assert.equal(
      hasOpenDecisions([box("D1", false, "a"), box("D2", false, "a")]),
      true,
    );
    assert.equal(hasOpenDecisions([box("V1", false, null, "verify")]), false);
  });
});

describe("waiting cards", () => {
  test("lanes are found by role, and only review and active ones wait", () => {
    const cards = createWaitingCards();
    const open = { checklist: [box("D1", false)] };
    cards.board(
      view([
        card("a", "ideas", open),
        card("b", "next", open),
        card("c", "doing", open),
        card("d", "check"),
        card("e", "shipped", open),
      ]),
      DEFAULT_BOARD_QUERY,
    );
    assert.deepEqual(keys(cards), ["review d", "decisions c"]);
  });

  test("a list row alone never claims open decisions", () => {
    const cards = createWaitingCards();
    const row = card("c", "doing", {
      checklistProgress: { done: 0, total: 2 },
    });
    cards.board(view([row]), DEFAULT_BOARD_QUERY);
    assert.deepEqual(keys(cards), []);

    // Read whole, it is known; the same count later keeps it.
    cards.cards("p1", [
      card("c", "doing", {
        checklist: [box("D1", false), box("V1", false, null, "verify")],
        checklistProgress: { done: 0, total: 2 },
      }),
    ]);
    assert.deepEqual(keys(cards), ["decisions c"]);
    cards.changes("p1", { cards: [{ ...row, revision: 2 }] });
    assert.deepEqual(keys(cards), ["decisions c"]);

    // One more tick: a decision or a check, the row does not say.
    cards.changes("p1", {
      cards: [
        { ...row, revision: 3, checklistProgress: { done: 1, total: 2 } },
      ],
    });
    assert.deepEqual(keys(cards), []);
  });

  test("a move, a tombstone and an older read", () => {
    const cards = createWaitingCards();
    cards.board(view([card("d", "check")]), DEFAULT_BOARD_QUERY);
    cards.write("p1", {
      kind: "ok",
      card: card("d", "shipped", { revision: 3 }),
      droppedTags: [],
    });
    assert.deepEqual(keys(cards), []);
    cards.cards("p1", [card("d", "check", { revision: 2 })]);
    assert.deepEqual(keys(cards), []);
    cards.cards("p1", [card("d", "check", { revision: 4 })]);
    assert.deepEqual(keys(cards), ["review d"]);
    cards.changes("p1", {
      cards: [
        card("d", "check", {
          revision: 5,
          archivedAt: "2026-12-28T00:00:00Z",
        }),
      ],
    });
    assert.deepEqual(keys(cards), []);
  });

  test("a card absent from a read is gone only when its lane was read whole", () => {
    const cards = createWaitingCards();
    cards.board(view([card("d", "check")]), DEFAULT_BOARD_QUERY);
    const paged = view([card("x", "check")]);
    if (paged.groups) paged.groups.check = { cursor: "more", limit: 20 };
    cards.board(paged, DEFAULT_BOARD_QUERY);
    assert.deepEqual(keys(cards), ["review d", "review x"]);
    cards.board(view([]), {
      ...DEFAULT_BOARD_QUERY,
      filters: { tag: "ui" },
    });
    assert.deepEqual(keys(cards), ["review d", "review x"]);
    cards.board(view([card("x", "check")]), DEFAULT_BOARD_QUERY);
    assert.deepEqual(keys(cards), ["review x"]);
  });

  test("a saved copy served offline says nothing, and a forgotten board goes", () => {
    let changes = 0;
    const cards = createWaitingCards(() => {
      changes += 1;
    });
    cards.board(
      view([card("d", "check")], { stale: true }),
      DEFAULT_BOARD_QUERY,
    );
    assert.deepEqual(keys(cards), []);
    assert.equal(changes, 0);
    cards.board(view([card("d", "check")]), DEFAULT_BOARD_QUERY);
    cards.forget(["p1"]);
    assert.deepEqual(keys(cards), []);
    assert.equal(changes, 2);
  });
});

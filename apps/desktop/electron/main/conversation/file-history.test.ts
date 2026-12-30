// Run with `bun test ./electron/main/conversation/file-history.test.ts`.
//
// BE-66: which cards and decisions a commit names, when an id may carry its
// card's title, and the size of the answer.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FileCommit } from "../git/file-history";
import {
  cardBorn,
  cardsNamed,
  cardTitles,
  decisionsNamed,
  fileHistory,
  type HistoryBoard,
  type HistoryCard,
  historyReply,
  titleFor,
} from "./file-history";

const AT = Date.parse("2026-05-10T00:00:00Z");
const V4 = "00000000-0000-4000-8000-000000000001";

const commit = (subject: string, body = "", at = AT): FileCommit => ({
  sha: "abcdef12",
  day: new Date(at).toISOString().slice(0, 10),
  at,
  subject,
  body,
});
const card = (
  taskId: string,
  title: string,
  createdAt: string | null = "2026-05-01T00:00:00Z",
  id = V4,
): HistoryCard => ({ id, taskId, title, createdAt });
const board = (cards: HistoryCard[]): HistoryBoard => ({
  lookup: async (id) => cards.find((c) => c.taskId === id) ?? null,
});
const found = (commits: FileCommit[], more = false, exists = true) => ({
  commits,
  more,
  exists,
});
const ask = (commits: FileCommit[], on: HistoryBoard) =>
  fileHistory({
    commits: async () => found(commits),
    board: async () => on,
  });

const ids = (subject: string, body = "") =>
  cardsNamed({ subject, body }).map((c) => (c.sure ? c.id : `?${c.id}`));

describe("cardsNamed", () => {
  test("the subject's brackets, and the Card: line", () => {
    assert.deepEqual(ids("feat(x): a (BE-10, FE-201)"), ["BE-10", "FE-201"]);
    assert.deepEqual(ids("feat: a", "Why.\n\nCard: BE-75\n"), ["BE-75"]);
    assert.deepEqual(ids("feat: a (FE-52 W3)"), ["FE-52"]);
    assert.deepEqual(ids("FE-12: a"), ["FE-12"]);
    assert.deepEqual(ids("fix: holes from the FE-87 review (FE-89)"), [
      "FE-89",
    ]);
  });

  test("the body's list of cards, never what its prose mentions", () => {
    assert.deepEqual(
      ids("feat: a", "- FE-260: x\n- FE-261: y\nkeeps it (BE-64)."),
      ["BE-64", "FE-260", "FE-261"],
    );
    assert.deepEqual(ids("feat: a", "replaces FE-117's rule"), []);
    assert.deepEqual(ids("fix: a", "gone (cloud FE-61)"), []);
  });

  test("another board's id is unsure; a standard's name is no card", () => {
    assert.deepEqual(ids("fix: a (cloud BE-37)"), ["?BE-37"]);
    assert.deepEqual(ids("fix: read UTF-8 and SHA-256"), []);
  });
});

test("decisionsNamed: with its card, in brackets or a list, not in prose", () => {
  assert.deepEqual(
    decisionsNamed(
      {
        subject: "feat: a (FE-227 D8)",
        body: "BE-52/D10 too (decisions D1, D4).\n- D7a: x\nCloudflare D3 is slow",
      },
      ["FE-227"],
    ),
    ["D8", "BE-52/D10", "D1", "D4", "D7a"],
  );
});

describe("a title only for the card the commit meant", () => {
  const named = { id: "FE-20", sure: true };

  test("a card older than the commit gives its title", () => {
    assert.equal(titleFor(named, AT, card("FE-20", "Now")), "Now");
  });

  test("none for a card made later, of no date, of another id, or unsure", () => {
    const later = card("FE-20", "Now", "2026-06-01T00:00:00Z");
    assert.equal(titleFor(named, AT, later), null);
    assert.equal(titleFor(named, AT, card("FE-20", "Now", null)), null);
    assert.equal(titleFor(named, AT, card("FE-19", "Now")), null);
    assert.equal(titleFor(named, AT, null), null);
    const unsure = { id: "FE-20", sure: false };
    assert.equal(titleFor(unsure, AT, card("FE-20", "Now")), null);
  });

  test("a card carried here with its old date counts from its own id's time", () => {
    const made = Date.parse("2026-06-01T00:00:00Z");
    const hex = made.toString(16).padStart(12, "0");
    const v7 = `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
    const carried = card("FE-20", "Now", "2026-04-01T00:00:00Z", v7);
    assert.equal(cardBorn(carried), made);
    assert.equal(titleFor(named, AT, carried), null);
  });
});

describe("cardTitles, for View History (FE-282)", () => {
  test("the title for the commit it is right for, null for the other", async () => {
    const before = Date.parse("2026-04-01T00:00:00Z");
    const asks = [
      { taskId: "FE-1", at: AT },
      { taskId: "FE-1", at: before },
      { taskId: "FE-9", at: AT },
    ];
    assert.deepEqual(await cardTitles(asks, board([card("FE-1", "Now")])), [
      { taskId: "FE-1", at: AT, title: "Now" },
      { taskId: "FE-1", at: before, title: null },
      { taskId: "FE-9", at: AT, title: null },
    ]);
  });

  test("a card is looked up once; one the board failed on is left out", async () => {
    const looked: string[] = [];
    const answers = await cardTitles(
      [
        { taskId: "FE-1", at: AT },
        { taskId: "FE-1", at: AT + 1 },
        { taskId: "FE-2", at: AT },
      ],
      {
        lookup: async (id) => {
          looked.push(id);
          if (id === "FE-2") throw new Error("offline");
          return card(id, "Now");
        },
      },
    );
    assert.deepEqual(looked.sort(), ["FE-1", "FE-2"]);
    assert.deepEqual(
      answers.map((answer) => answer.taskId),
      ["FE-1", "FE-1"],
    );
    assert.deepEqual(await cardTitles([{ taskId: "FE-1", at: AT }], null), []);
  });
});

describe("the answer", () => {
  test("title, old id, and no card, one line each", async () => {
    const reply = await ask(
      [
        commit("feat: a (FE-1 D2)"),
        commit("feat: b (FE-2)"),
        commit("chore: c"),
      ],
      board([
        card("FE-1", "Card\none"),
        card("FE-2", "Wrong card", "2026-06-01T00:00:00Z"),
      ]),
    );
    assert.deepEqual(reply.commits, [
      "2026-05-10 abcdef12 FE-1: Card one [D2]",
      "2026-05-10 abcdef12 FE-2 (old) | feat: b (FE-2)",
      "2026-05-10 abcdef12 | chore: c",
    ]);
    assert.match(reply.note ?? "", /\(old\)/);
    assert.equal(JSON.stringify(reply).includes("Wrong card"), false);
  });

  test("no board, or one that cannot be read: ids alone, never marked old", async () => {
    const commits = [commit("feat: a (FE-1)")];
    const none = await ask(commits, null);
    const offline = await fileHistory({
      commits: async () => found(commits),
      board: async () => {
        throw new Error("offline");
      },
    });
    for (const reply of [none, offline]) {
      assert.deepEqual(reply.commits, [
        "2026-05-10 abcdef12 FE-1 | feat: a (FE-1)",
      ]);
      assert.match(reply.note ?? "", /without titles/);
    }
  });

  test("a board that never answers does not hold the answer", async () => {
    const started = Date.now();
    const reply = await ask([commit("feat: a (FE-1)")], {
      lookup: () => new Promise(() => {}),
    });
    assert.ok(Date.now() - started < 1000);
    assert.match(reply.note ?? "", /did not answer/);
  });

  test("15 long lines stay under 2,000 characters and one line each", () => {
    const long = `feat: ${'say "it" \u202e\n'.repeat(80)}`;
    const commits = Array.from({ length: 15 }, () =>
      commit(`${long} (FE-1, FE-2, FE-3, FE-4)`, "(D1, D2, D3, D4, D5, D6)"),
    );
    const cards = new Map([1, 2, 3, 4].map((n) => [`FE-${n}`, null]));
    const reply = historyReply(found(commits, true, false), cards, null);
    assert.ok(JSON.stringify({ ok: true, result: reply }).length < 2000);
    assert.equal(reply.commits.length, 15);
    for (const line of reply.commits)
      assert.equal(/[\n\u202e]/.test(line), false);
  });

  test("no commits: untracked and missing are said apart", () => {
    const none = new Map();
    assert.match(historyReply(found([]), none, null).note ?? "", /untracked/);
    assert.match(
      historyReply(found([], false, false), none, null).note ?? "",
      /no such path/,
    );
  });
});

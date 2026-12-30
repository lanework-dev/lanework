// What an allowed act is for (BE-81): the page and the names its own card had,
// not those of the moment the act comes.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PermissionRequest } from "../../../shared/conversation";
import { ActCards, type Known, toldOf } from "./agent-cards";

const asks = (
  id: string,
  input: object,
  more: Partial<PermissionRequest> = {},
): PermissionRequest => ({
  id,
  tool: "mcp__lanework_control__browser_act",
  summary: "",
  input: JSON.stringify(input, null, 2),
  suggestMode: null,
  questions: null,
  ...more,
});
const page = (document: string, names: Record<string, string> = {}): Known => ({
  at: { document, address: "/" },
  names: new Map(
    Object.entries(names).map(([ref, name]) => [
      ref,
      {
        called: `button "${name}"`,
        seen: name,
        words: `the button "${name}"`,
        names: [name],
        rows: [""],
        at: 0,
        counted: true,
      },
    ]),
  ),
});
const enter = { do: "key" as const, text: "Enter" };
const press = { do: "press" as const, ref: "e1" };

describe("an act's card", () => {
  it("ties the act to the page it came up for", () => {
    const cards = new ActCards();
    // Both wait while the first page is there; the first act leaves it.
    cards.shown(asks("a", press), page("one", { e1: "Next" }));
    cards.shown(asks("b", enter), page("one"));
    cards.answered("a", true);
    assert.equal(cards.take(press)?.at?.document, "one");
    cards.answered("b", true);
    cards.answered("b", false);
    assert.equal(cards.take(enter)?.at?.document, "one");
    // Used up: the next one of the same words has a card of its own.
    assert.equal(cards.take(enter), null);
  });

  it("counts for nothing before it is allowed, nor once it is denied", () => {
    const cards = new ActCards();
    cards.shown(asks("a", enter), page("one"));
    assert.equal(cards.take(enter), null);
    cards.answered("a", false);
    cards.shown(asks("b", enter), page("two"));
    cards.answered("b", true);
    assert.equal(cards.take(enter)?.at?.document, "two");
    cards.shown(asks("c", enter), page("two"));
    cards.answered("c", true);
    cards.clear();
    assert.equal(cards.take(enter), null);
  });

  it("has the name of its own time, not another card's", () => {
    const cards = new ActCards();
    const words = (id: string, ref = "e1") => {
      const card = cards.of(id);
      return card && toldOf(card, ref)?.words;
    };
    cards.shown(asks("a", press), page("one", { e1: "Delete Ada" }));
    assert.equal(words("a"), 'the button "Delete Ada"');
    cards.answered("a", false);
    assert.equal(cards.of("a"), null);
    cards.shown(
      asks("b", { steps: [press] }),
      page("one", { e1: "Delete Bob", e2: "Other" }),
    );
    // Two that wait and differ: each has its own.
    cards.shown(asks("c", press), page("one", { e1: "Delete Cy" }));
    assert.equal(words("b"), 'the button "Delete Bob"');
    assert.equal(words("c"), 'the button "Delete Cy"');
    cards.answered("b", true);
    const taken = cards.take({ steps: [press] });
    assert.deepEqual([...(taken?.names.keys() ?? [])], ["e1"]);
    assert.equal(taken?.names.get("e1")?.seen, "Delete Bob");
  });

  it("says a ref is of nothing on the page, once there is a page", () => {
    assert.equal(
      toldOf(page("one"), "e1")?.words,
      "a control that is no longer on the page",
    );
    assert.equal(toldOf({ at: null, names: new Map() }, "e1"), null);
  });

  it("is known by its tool where it does not hold the act", () => {
    const cards = new ActCards();
    const codex = { tool: "mcp__lanework_control", input: "{}" };
    cards.shown(
      asks("a", {}, { ...codex, summary: 'run tool "browser_open"?' }),
      page("one"),
    );
    cards.answered("a", true);
    assert.equal(cards.take(enter), null);
    cards.shown(
      asks("b", {}, { ...codex, summary: 'run tool "browser_act"?' }),
      page("one", { e1: "Save" }),
    );
    cards.answered("b", true);
    assert.equal(cards.take(press)?.names.get("e1")?.seen, "Save");
    cards.shown(asks("c", enter, { tool: "Bash" }), page("one"));
    cards.answered("c", true);
    assert.equal(cards.take(enter), null);
  });
});

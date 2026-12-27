// Run with `bun test apps/desktop/electron/main/conversation/conductor-prompt`.
//
// When a conductor's chat is sent its rules again (INF-07): only when they
// changed, never for an edit that changes none of their words.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  compactedSinceRules,
  conductorContext,
  conductorTurn,
  pendingConductorContext,
  wrapUpPrompt,
} from "../../../shared/conductor-prompt";
import type { Turn } from "../../../shared/conversation";
import type { TeamLead } from "../../../shared/orchestration";

const lead = {
  id: "lead-1",
  name: "Mira",
  icon: "bot",
  lead: { model: "claude-sonnet-5-5", effort: "medium" },
  instructions: "Be brief.",
  contextFiles: [],
  workers: [],
  maxWorkers: 3,
  checks: [],
  jev: null,
  permission: null,
  source: "personal",
} as unknown as TeamLead;

const rulesOf = (context: string) => context.slice(0, 7);

describe("conductor context", () => {
  test("an edit that changes no rule keeps the rules half", () => {
    const base = conductorContext(lead, "/repo");
    const edited = conductorContext(
      {
        ...lead,
        icon: "star",
        permission: "plan",
        lead: { model: "claude-sonnet-5-5", effort: "high" },
      } as unknown as TeamLead,
      "/repo",
    );
    assert.equal(rulesOf(edited), rulesOf(base));
  });

  test("new instructions change the rules half", () => {
    const edited = conductorContext(
      { ...lead, instructions: "Be thorough." },
      "/repo",
    );
    assert.notEqual(rulesOf(edited), rulesOf(conductorContext(lead, "/repo")));
  });

  test("a turn on the same context is a reminder, not the rules", () => {
    const context = conductorContext(lead, "/repo");
    const text = conductorTurn("hi", lead, "claude", "/repo", context);
    assert.match(text, /You are still "Mira"/);
    assert.doesNotMatch(text, /<delegation_rules>/);
  });

  test("Claude Code's own command goes as typed, or the CLI never sees it", () => {
    const context = conductorContext(lead, "/repo");
    for (const previous of [null, context]) {
      const say = (text: string) =>
        conductorTurn(text, lead, "claude", "/repo", previous);
      assert.equal(say("/compact"), "/compact");
      assert.equal(say(" /compact keep the plan\n"), "/compact keep the plan");
      assert.match(say("/compactor"), /^<lanework_conductor /);
      assert.match(say("/my-skill"), /^<lanework_conductor /);
      assert.match(say("run /compact"), /^<lanework_conductor /);
      assert.match(say("/toString"), /^<lanework_conductor /);
    }
  });

  test("another agent's command, or one with a handoff, is still wrapped", () => {
    assert.match(
      conductorTurn("/compact", lead, "codex", "/repo", null),
      /^<lanework_conductor /,
    );
    assert.match(
      conductorTurn("/cost", lead, "claude", "/repo", null, null, [], [], "Go"),
      /<handoff>/,
    );
  });

  test("the rules carry the image rule", () => {
    const text = conductorTurn("hi", lead, "claude", "/repo", null);
    assert.match(text, /read_image/);
  });
});

describe("pendingConductorContext", () => {
  test("reads the newest unlanded conductor turn", () => {
    const first = conductorTurn("one", lead, "claude", "/repo", null);
    const context = conductorContext(lead, "/repo");
    assert.equal(
      pendingConductorContext([{ text: "plain" }, { text: first }]),
      context,
    );
    assert.equal(pendingConductorContext([{ text: "plain" }]), null);
  });
});

describe("compactedSinceRules", () => {
  const user = (text: string) => ({ role: "user", text }) as unknown as Turn;
  const compaction = { role: "compaction" } as unknown as Turn;
  const context = conductorContext(lead, "/repo");
  const full = user(conductorTurn("one", lead, "claude", "/repo", null));
  const reminder = user(conductorTurn("two", lead, "claude", "/repo", context));

  test("a compaction after the rules asks for them again", () => {
    assert.equal(compactedSinceRules([full, reminder, compaction]), true);
    assert.equal(compactedSinceRules([full, compaction, compaction]), true);
  });

  test("the rules sent after it settle it", () => {
    assert.equal(compactedSinceRules([full, compaction, full]), false);
    assert.equal(compactedSinceRules([full, reminder]), false);
  });

  test("a window that settles nothing answers as main did", () => {
    assert.equal(compactedSinceRules([reminder], true), true);
    assert.equal(compactedSinceRules([reminder], false), false);
  });
});

describe("the wrap-up turn", () => {
  test("PD-14: it suggests rules after the memory and before the handoff", () => {
    const text = wrapUpPrompt(lead, "/repo");
    const at = ["memory_append", "rules_suggest", "Then reply with only"].map(
      (part) => text.indexOf(part),
    );
    assert.ok(at.every((index) => index !== -1));
    assert.deepEqual(
      [...at].sort((a, b) => a - b),
      at,
    );
  });
});

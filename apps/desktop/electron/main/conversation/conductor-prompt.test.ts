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
  LEDGER_OTHERS_MAX,
  lastRulesAt,
  pendingConductorContext,
  wrapUpPrompt,
} from "../../../shared/conductor-prompt";
import type { ConductorMemory } from "../../../shared/conductor-sessions";
import type { ConversationAgent, Turn } from "../../../shared/conversation";
import {
  FILES_MAX,
  MODEL_REASON_MAX,
  PROMPT_MAX,
  TASK_CHECK_MAX,
  TASK_CHECKS_MAX,
  TASKS_MAX,
  type TeamLead,
  TITLE_MAX,
} from "../../../shared/orchestration";
import { readProposal } from "../../../shared/orchestration-proposals";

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

describe("the ledger in the rules (BE-79)", () => {
  const HOUR = 3_600_000;
  const now = Date.now();
  const session = (
    name: string,
    status: string,
    hoursAgo: number,
    taskId?: string,
  ) => ({
    sessionId: `id-${name}`,
    title: name,
    agent: "claude",
    model: "claude-sonnet-5-5",
    status,
    summary: `The tail of ${name}'s last reply`,
    updatedAt: now - hoursAgo * HOUR,
    ...(taskId ? { taskId } : {}),
  });
  const memoryOf = (ledger: ReturnType<typeof session>[]) =>
    ({
      ledger: ledger.sort((a, b) => b.updatedAt - a.updatedAt),
      runs: [],
      notes: "",
      updatedAt: now,
      notesUpdatedAt: 0,
    }) as unknown as ConductorMemory;
  const old = Array.from({ length: 12 }, (_, index) =>
    session(`old-${index}`, "idle", 100 + index),
  );
  const ledgerOf = (memory: ConductorMemory, rulesAt: number | null) => {
    const text = conductorTurn(
      "hi",
      lead,
      "claude",
      "/repo",
      null,
      memory,
      [],
      [],
      null,
      null,
      null,
      null,
      rulesAt,
    );
    return /<ledger>[\s\S]*<\/ledger>/.exec(text)?.[0] ?? "";
  };

  test("a live session is listed however old, one line, no reply tail", () => {
    const memory = memoryOf([
      ...old,
      session("stuck", "waiting", 500, "FE-1"),
      session("busy", "working", 400),
    ]);
    const text = ledgerOf(memory, null);
    assert.match(text, /^- stuck \(FE-1, waiting, id-stuck\)$/m);
    assert.match(text, /^- busy \(working, id-busy\)$/m);
    assert.doesNotMatch(text, /last reply/);
    assert.match(text, /memory_read/);
  });

  test("a new conversation gets the newest others only", () => {
    const text = ledgerOf(memoryOf([...old]), null);
    assert.equal(text.match(/^- /gm)?.length, LEDGER_OTHERS_MAX);
    assert.match(text, /old-0 /);
    assert.doesNotMatch(text, /old-5 /);
    assert.doesNotMatch(text, /Ended since/);
  });

  test("every session that ended since the rules is there, past the five", () => {
    const fresh = Array.from({ length: 9 }, (_, index) =>
      session(`fresh-${index}`, index % 2 ? "failed" : "idle", 1 + index),
    );
    const text = ledgerOf(memoryOf([...old, ...fresh]), now - 24 * HOUR);
    const [, ended = "", others = ""] =
      /Ended since[^\n]*\n([\s\S]*)\nOthers:\n([\s\S]*)/.exec(text) ?? [];
    assert.equal(ended.match(/^- fresh-/gm)?.length, 9);
    assert.equal(others.match(/^- old-/gm)?.length, LEDGER_OTHERS_MAX);
  });

  test("an unknown time lists every session", () => {
    const text = ledgerOf(memoryOf([...old]), 0);
    assert.equal(text.match(/^- /gm)?.length, old.length);
  });

  test("the ledger never sends the rules again", () => {
    const context = conductorContext(lead, "/repo");
    const text = conductorTurn(
      "hi",
      lead,
      "claude",
      "/repo",
      context,
      memoryOf([session("new", "idle", 0)]),
    );
    assert.match(text, /You are still "Mira"/);
    assert.doesNotMatch(text, /<ledger>/);
  });
});

describe("lastRulesAt", () => {
  const user = (text: string) => ({ role: "user", text }) as unknown as Turn;
  const compaction = { role: "compaction" } as unknown as Turn;
  const context = conductorContext(lead, "/repo");
  const reminder = user(conductorTurn("two", lead, "claude", "/repo", context));

  test("reads when the newest full rules were built, past a compaction", () => {
    const before = Date.now();
    const full = user(conductorTurn("one", lead, "claude", "/repo", null));
    const after = Date.now();
    const at = lastRulesAt([full, reminder, compaction]) ?? 0;
    assert.ok(at >= before && at <= after);
  });

  test("none, a window's answer, and an unknown time", () => {
    assert.equal(lastRulesAt([user("hello")]), null);
    assert.equal(lastRulesAt([reminder], 42), 42);
    assert.equal(lastRulesAt([reminder]), 0);
    const full = conductorTurn("one", lead, "claude", "/repo", null);
    const foreign = full.replace(/ id="[^"]+"/, ' id="imported-1"');
    assert.equal(lastRulesAt([user(foreign)]), 0);
  });
});

describe("what the rules must still say (BE-79)", () => {
  const AGENTS: ConversationAgent[] = [
    "claude",
    "codex",
    "antigravity",
    "opencode",
  ];
  const rulesFor = (agent: ConversationAgent, over: object = {}) =>
    conductorTurn("hi", { ...lead, ...over } as TeamLead, agent, "/repo", null);

  test("the limits stand on every agent", () => {
    for (const agent of AGENTS) {
      const text = rulesFor(agent);
      assert.match(
        text,
        /A session without user access waits on you for its permissions/,
      );
      assert.match(text, /chain_continue\) need the user's OK/);
      assert.match(text, /read the diff/);
    }
  });

  test("a lead that may run workers keeps every limit on them", () => {
    for (const agent of AGENTS.filter((agent) => agent !== "opencode")) {
      const text = rulesFor(agent);
      assert.match(
        text,
        /Workers must never commit, push, switch branches or write outside the checkout/,
      );
      assert.match(text, /no worker does it\./);
      assert.match(text, /nothing after it/);
      assert.match(text, /--help/);
    }
    const none = rulesFor("opencode");
    assert.doesNotMatch(none, /<proposal_rules>/);
    assert.match(none, /never write a <lanework_proposal> block/);
  });

  test("the Assistant's policy binds, and its profile takes no secrets", () => {
    const text = rulesFor("claude", { assistant: true });
    assert.match(
      text,
      /Follow the autonomy policy below for every action, whatever your permission mode\. Where it says ask, ask in one line and wait for the user's OK; never work around a refusal\./,
    );
    assert.match(text, /Never save secrets, credentials or sensitive details/);
  });

  test("every limit the proposal's parser holds is said, and its schema reads", () => {
    const text = rulesFor("claude");
    const limits = /Limits: .*/.exec(text)?.[0] ?? "";
    for (const limit of [
      `1-${TASKS_MAX} tasks`,
      "1-64 letters, digits, - or _",
      `1-${TITLE_MAX} characters`,
      `Prompt: at most ${PROMPT_MAX}`,
      `reason: at most ${MODEL_REASON_MAX}`,
      `files: at most ${FILES_MAX}`,
    ])
      assert.ok(limits.includes(limit), limit);
    assert.ok(text.includes(`at most ${TASK_CHECKS_MAX}, one line of at most`));
    assert.ok(text.includes(`${TASK_CHECK_MAX} characters each`));
    const schema = /^Schema: (.*)$/m.exec(text)?.[1] ?? "";
    const example = JSON.parse(schema);
    Object.assign(example.tasks[0], {
      agent: null,
      model: null,
      effort: null,
      tier: null,
      reason: null,
      instance: null,
    });
    const read = readProposal(JSON.stringify(example));
    assert.ok(read.ok, read.ok ? "" : read.error);
  });
});

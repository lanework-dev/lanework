// Run with `bun test ./shared/exchanges.test.ts`.
//
// How a chat folds what it and another project sent each other (FE-301): in
// order, one project to a line, ended by the user alone, and nothing of a
// reply lost or read as sent when it was not.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type {
  AssistantTurn,
  Block,
  PeerTurn,
  ToolCall,
  Turn,
  UserTurn,
} from "./conversation";
import {
  foldPeers,
  placesOf,
  sameParts,
  type TurnPart,
  type TurnRow,
} from "./exchanges";

const TOOL = "mcp__lanework_control__conversation_message";
const at = "2026-12-28T10:00:00.000Z";

const user = (id: string, text = id): UserTurn => ({
  role: "user",
  id,
  text,
  attachments: [],
  at,
});
const peer = (id: string, extra: Partial<PeerTurn> = {}): PeerTurn => ({
  role: "peer",
  id,
  from: "lanework:head",
  name: "Release lead",
  mode: "lanework",
  pid: null,
  sender: null,
  text: `text of ${id}`,
  at,
  ...extra,
});
const from = (id: string, project = "Billing") =>
  peer(id, {
    from: `lanework-project:p-${project}/head`,
    name: `Ada in ${project}`,
    project: { id: `p-${project}`, name: project },
  });
const call = (id: string, extra: Partial<ToolCall> = {}): ToolCall => ({
  id,
  tool: "Bash",
  kind: "command",
  summary: id,
  input: "{}",
  output: "ok",
  error: false,
  filePath: null,
  subagent: null,
  startedAt: at,
  durationMs: 1,
  ...extra,
});
const answer = (project = "Billing", extra: object = {}) =>
  JSON.stringify({
    to: "head",
    name: "Ada",
    channel: "lanework",
    status: "delivered",
    queued: false,
    project: { id: `p-${project}`, name: project },
    ...extra,
  });
const sent = (id: string, project = "Billing", extra: Partial<ToolCall> = {}) =>
  call(id, {
    tool: TOOL,
    kind: "mcp",
    input: JSON.stringify({ to: "head", text: `text of ${id}` }, null, 2),
    output: answer(project),
    ...extra,
  });
const text = (value: string): Block => ({ type: "text", text: value });
const tools = (...calls: ToolCall[]): Block => ({ type: "tools", calls });
const reply = (id: string, ...blocks: Block[]): AssistantTurn => ({
  role: "assistant",
  id,
  blocks,
  model: null,
  usage: null,
  at,
  endedAt: at,
  open: false,
});

/** A part as one word: its text, its calls' ids, or its messages' ids. */
const word = (part: TurnPart): string =>
  part.type === "text"
    ? part.text
    : part.type === "tools"
      ? `[${part.calls.map((one) => one.id).join(" ")}]`
      : part.type === "exchange"
        ? exchange(part.exchange)
        : part.type;
const exchange = (one: Extract<TurnPart, { type: "exchange" }>["exchange"]) =>
  `${one.project.name}(${one.messages.map((m) => `${m.way} ${m.id}`).join(", ")})`;
const drawn = (rows: TurnRow[]): string[] =>
  rows.map((row) =>
    row.kind === "peers"
      ? `peers(${row.turns.map((turn) => turn.id).join(" ")})`
      : row.kind === "exchange"
        ? exchange(row.exchange)
        : row.turn.role === "assistant"
          ? `${row.turn.id}: ${(row.parts ?? row.turn.blocks).map(word).join(" ")}`
          : row.turn.id,
  );
const fold = (...turns: Turn[]) => drawn(foldPeers(turns));

describe("one line per exchange", () => {
  test("both ways, in order, at the place of the newest as they come", () => {
    const turns = [
      user("u1"),
      reply("a1", text("Asking."), tools(sent("s1")), text("Asked.")),
      from("r1"),
      reply("a2", text("It is live."), tools(sent("s2")), text("Thanked.")),
      from("r2"),
    ];
    assert.deepEqual(fold(...turns.slice(0, 2)), [
      "u1",
      "a1: Asking. Billing(to s1) Asked.",
    ]);
    assert.deepEqual(fold(...turns.slice(0, 3)), [
      "u1",
      "a1: Asking. Asked.",
      "Billing(to s1, from r1)",
    ]);
    assert.deepEqual(fold(...turns.slice(0, 4)), [
      "u1",
      "a1: Asking. Asked.",
      "a2: It is live. Billing(to s1, from r1, to s2) Thanked.",
    ]);
    assert.deepEqual(fold(...turns), [
      "u1",
      "a1: Asking. Asked.",
      "a2: It is live. Thanked.",
      "Billing(to s1, from r1, to s2, from r2)",
    ]);
  });

  test("one that ends with a message going out is in its reply", () => {
    assert.deepEqual(
      fold(user("u1"), from("r1"), reply("a1", tools(sent("s1")), text("ok"))),
      ["u1", "a1: Billing(from r1, to s1) ok"],
    );
  });

  test("the user's message ends it", () => {
    assert.deepEqual(
      fold(from("r1"), user("u1"), from("r2"), reply("a1", tools(sent("s1")))),
      ["Billing(from r1)", "u1", "a1: Billing(from r2, to s1)"],
    );
  });

  test("never two projects in one", () => {
    assert.deepEqual(
      fold(
        from("r1"),
        from("r2", "Shop"),
        reply("a1", tools(sent("s1", "Shop"), sent("s2"))),
        from("r3"),
      ),
      ["a1: Shop(from r2, to s1)", "Billing(from r1, to s2, from r3)"],
    );
  });

  test("two projects of one name stay two, one renamed stays one", () => {
    const named = (id: string, project: string, name: string) =>
      peer(id, { project: { id: project, name } });
    const rows = foldPeers([
      named("r1", "p-1", "Web"),
      named("r2", "p-2", "Web"),
      named("r3", "p-1", "Website"),
    ]);
    assert.deepEqual(drawn(rows), [
      "Web(from r2)",
      "Website(from r1, from r3)",
    ]);
  });

  test("a compaction and a move to a fresh session do not end it", () => {
    const rolled: Turn = {
      role: "handoff",
      id: "handoff:b",
      from: [],
      to: { conversation: "b", agent: "claude", model: null },
      at,
      carried: {} as never,
      rolled: { handoff: "where it stood" },
    };
    assert.deepEqual(
      fold(from("r1"), rolled, from("r2"), reply("a1", tools(sent("s1")))),
      ["handoff:b", "a1: Billing(from r1, from r2, to s1)"],
    );
  });

  test("an older page joins the line it belongs to", () => {
    const newer = [from("r2"), reply("a1", text("ok"))];
    assert.deepEqual(fold(...newer), ["Billing(from r2)", "a1: ok"]);
    assert.deepEqual(fold(user("u1"), from("r1"), ...newer), [
      "u1",
      "Billing(from r1, from r2)",
      "a1: ok",
    ]);
  });

  test("the place of its newest message, and what came before each row", () => {
    const day = (turn: Turn, on: string) => ({ ...turn, at: on }) as Turn;
    const rows = foldPeers([
      day(user("u1"), "day 1"),
      day(from("r1"), "day 2"),
      day(reply("a1", text("ok")), "day 2"),
      day(from("r2"), "day 3"),
    ]);
    // r1 is drawn in day 3's line: a1 is the first of day 2 on screen.
    assert.deepEqual(
      rows.map((row) => [row.index, row.before]),
      [
        [0, null],
        [2, "day 1"],
        [3, "day 2"],
      ],
    );
  });

  test("its places as text change when a line moves, ends or begins, only then", () => {
    const places = (...turns: Turn[]) => placesOf(foldPeers(turns));
    const one = [from("r1"), reply("a1", tools(sent("s1", "Shop")))];
    const before = places(...one);
    assert.equal(before, "r1 s1");
    assert.equal(places(...one, reply("a2", text("ok"))), before);
    assert.equal(places(from("r0"), ...one), before);
    assert.equal(places(...one, from("r2")), "s1 r2");
    assert.equal(places(...one, user("u1"), from("r2")), "r1 s1 r2");
  });

  test("a message read as a user turn is one too, and names its conductor", () => {
    const [row] = foldPeers([
      user(
        "r1",
        'Another Lanework conversation sent a message:\n<cross-session-message from="lanework-project:p-Billing/head" from-name="Ada in charge" from-project="Billing" from-mode="lanework">\nHi\n</cross-session-message>\nLanework delivered this.',
      ),
    ]);
    assert.ok(row?.kind === "exchange");
    assert.deepEqual(row.exchange.project, {
      id: "p-Billing",
      name: "Billing",
    });
    assert.equal(row.exchange.messages[0]?.name, "Ada in charge");
    assert.equal(row.exchange.messages[0]?.text, "Hi");
  });
});

describe("the rest of a reply", () => {
  const busy = reply(
    "a1",
    text("First."),
    tools(call("c1"), sent("s1"), call("c2"), sent("s2"), call("c3")),
    tools(call("c4")),
    text("Last."),
  );

  test("keeps its work and its order around a sent message", () => {
    assert.deepEqual(fold(busy), [
      "a1: First. [c1 c2] Billing(to s1, to s2) [c3] [c4] Last.",
    ]);
  });

  test("two groups of work stay two when a message leaves each", () => {
    const two = reply(
      "a1",
      tools(call("c1"), sent("s1")),
      tools(sent("s2"), call("c2")),
    );
    assert.equal(fold(two, from("r1"))[0], "a1: [c1] [c2]");
  });

  test("closes up where the line left it", () => {
    assert.deepEqual(fold(busy, from("r1")), [
      "a1: First. [c1 c2 c3] [c4] Last.",
      "Billing(to s1, to s2, from r1)",
    ]);
  });

  test("a reply that was only messages leaves no row once the line moves on", () => {
    const only = reply("a1", tools(sent("s1")), tools(sent("s2")));
    assert.deepEqual(fold(only), ["a1: Billing(to s1, to s2)"]);
    assert.deepEqual(fold(only, from("r1")), [
      "Billing(to s1, to s2, from r1)",
    ]);
    // Still at work, or with files it edited: there is something to draw.
    assert.deepEqual(fold({ ...only, open: true }, from("r1")), [
      "a1: ",
      "Billing(to s1, to s2, from r1)",
    ]);
    const files = [{ path: "a.ts", op: "edit" as never, added: 1, removed: 0 }];
    assert.equal(fold({ ...only, files }, from("r1")).length, 2);
  });

  test("is untouched, the same objects, when it sent none", () => {
    const turn = reply("a1", text("Hi"), tools(call("c1")));
    const [row] = foldPeers([turn]);
    assert.ok(row?.kind === "turn");
    assert.equal(row.turn, turn);
    assert.equal(row.parts, undefined);
  });

  test("what was not delivered to another project stays a call", () => {
    const stays = {
      waiting: { output: null },
      failed: { error: true },
      denied: { error: true, output: "The user did not allow it." },
      refused: { output: '{"error":"turned off for Billing"}' },
      "send-it": { output: answer("Billing", { status: "send-it" }) },
      inside: { output: answer("Billing", { project: undefined }) },
      other: { tool: "mcp__elsewhere__conversation_message" },
    } satisfies Record<string, Partial<ToolCall>>;
    for (const [id, extra] of Object.entries(stays))
      assert.deepEqual(fold(reply("a1", tools(sent(id, "Billing", extra)))), [
        `a1: [${id}]`,
      ]);
  });

  test("a message longer than the chat is sent reads up to the cut", () => {
    const input = JSON.stringify(
      { to: "head", summary: "Plan", text: 'Say "hi"\n\u0001 and more' },
      null,
      2,
    );
    for (const [end, read] of [
      ["and", 'Say "hi"\n\u0001 and…'],
      ["\\u00", 'Say "hi"\n…'],
      ["hi\\", 'Say "hi…'],
    ] as const) {
      const cutAt = input.indexOf(end) + end.length;
      const [row] = foldPeers([
        reply(
          "a1",
          tools(sent("s1", "Billing", { input: `${input.slice(0, cutAt)}…` })),
        ),
      ]);
      const part = row?.kind === "turn" ? row.parts?.[0] : undefined;
      assert.ok(part?.type === "exchange");
      assert.equal(
        part.exchange.messages[0]?.text,
        `<lanework_summary>Plan</lanework_summary>\n\n${read}`,
      );
    }
  });
});

describe("messages of this project", () => {
  test("fold as they did, one from another project between them or not", () => {
    const same = [peer("p1"), peer("p2")] as const;
    assert.deepEqual(fold(...same), ["peers(p1 p2)"]);
    assert.deepEqual(fold(same[0], from("r1"), same[1]), [
      "peers(p1 p2)",
      "Billing(from r1)",
    ]);
    assert.deepEqual(fold(same[0], reply("a1", text("ok")), same[1]), [
      "peers(p1)",
      "a1: ok",
      "peers(p2)",
    ]);
  });
});

test("a reply is drawn again only when its messages changed", () => {
  const one = reply("a1", tools(call("c1"), sent("s1")));
  const partsOf = (...turns: Turn[]) =>
    foldPeers(turns).flatMap((row) =>
      row.kind === "turn" && row.turn.id === "a1" ? [row.parts] : [],
    )[0];
  assert.equal(sameParts(partsOf(one), partsOf(one)), true);
  // The line gone down, and one more or another message in it.
  assert.equal(sameParts(partsOf(one), partsOf(one, from("r1"))), false);
  assert.equal(sameParts(partsOf(one), partsOf(from("r1"), one)), false);
  assert.equal(
    sameParts(partsOf(from("r1"), one), partsOf(from("r2"), one)),
    false,
  );
  assert.equal(sameParts(undefined, partsOf(one)), false);
  assert.equal(sameParts(undefined, undefined), true);
});

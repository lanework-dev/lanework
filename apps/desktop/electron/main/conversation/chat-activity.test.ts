// Run with `bun test apps/desktop/electron/main/conversation/chat-activity.test.ts`.
//
// FE-299: the words of what a running turn does, its sub-agents, and that a
// window hears of it only while it follows, no more than once a second.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type AgentStep,
  CHAT_ACTIVITY_MS,
  type ChatActivityChange,
  type ConversationEvent,
  type EngineState,
  STEP_DETAIL_MAX,
  type ToolCall,
  type ToolKind,
  type Turn,
} from "../../../shared/conversation";
import { stepText } from "../../../src/lib/conversation-format";
import { codexItemStep, createChatActivity, stepOf } from "./chat-activity";
import { opencodeToolCall } from "./opencode-transcript";
import { buildTurns } from "./transcript";

/** A Claude `tool_use`, read as the chat reads it. */
function claudeCall(name: string, input: unknown, id = "t1"): ToolCall {
  const [turn] = buildTurns(
    [
      {
        type: "assistant",
        timestamp: "2026-12-28T10:00:00.000Z",
        message: { content: [{ type: "tool_use", id, name, input }] },
      },
    ],
    "/work/shop",
  );
  const block = turn?.role === "assistant" ? turn.blocks[0] : null;
  assert.ok(block?.type === "tools" && block.calls[0]);
  return block.calls[0];
}
const says = (name: string, input: unknown) =>
  stepText(stepOf(claudeCall(name, input)));

describe("words", () => {
  test("a Claude call, by its file, its pattern or its description", () => {
    assert.equal(
      says("Read", { file_path: "/work/shop/src/cart.ts", offset: 5 }),
      "Reading cart.ts",
    );
    assert.equal(
      says("Edit", { file_path: "/work/shop/src/a b.ts" }),
      "Editing a b.ts",
    );
    assert.equal(
      says("Grep", { pattern: "displayCommand", path: "src" }),
      'Searching "displayCommand"',
    );
    assert.equal(says("WebSearch", { query: "tea" }), "Searching the web");
    assert.equal(says("WebFetch", { url: "https://a.b" }), "Fetching a page");
    assert.equal(
      says("Bash", { command: "npm test", description: "Run the tests" }),
      "Running the tests",
    );
    assert.equal(
      says("Agent", { description: "Find the parser", prompt: "…" }),
      "Running Find the parser",
    );
    assert.equal(
      says("mcp__lanework__get_review", { card: "FE-1" }),
      "Calling GetReview",
    );
    assert.equal(says("mcp__github__get_issue", {}), "Calling get_issue");
    assert.equal(
      says("mcp__lanework_control__browser_look", {}),
      "Using a page",
    );
    assert.equal(says("TodoWrite", { todos: [] }), "Using TodoWrite");
  });

  test("a command with no description: from its program on, no folders", () => {
    assert.equal(
      says("Bash", { command: "cd /Users/mai/shop && bun run build" }),
      "Running bun run build",
    );
    assert.equal(
      says("Bash", { command: "cd /Users/mai/shop\nrg -n x /Users/mai/a.ts" }),
      "Running rg -n x a.ts",
    );
  });

  test("one line, cut", () => {
    const { detail } = stepOf(
      claudeCall("Bash", { command: `echo ${"word\n\t ".repeat(400)}` }),
    );
    assert.ok(detail.length <= STEP_DETAIL_MAX);
    assert.doesNotMatch(detail, /[\n\t]/);
  });

  test("a Codex item and an OpenCode call read the same", () => {
    const codex = (item: Record<string, unknown>) => {
      const step = codexItemStep(item);
      return step && stepText(step);
    };
    assert.equal(
      codex({
        type: "commandExecution",
        command: "/bin/zsh -lc 'cd src && rg -n cart'",
      }),
      "Running rg -n cart",
    );
    assert.equal(
      codex({ type: "fileChange", changes: [{ path: "/work/src/cart.ts" }] }),
      "Editing cart.ts",
    );
    assert.equal(codex({ type: "webSearch", query: "" }), "Searching the web");
    assert.equal(
      codex({ type: "mcpToolCall", server: "lanework", tool: "checkpoint" }),
      "Calling Checkpoint",
    );
    assert.equal(codex({ type: "contextCompaction" }), "Compacting");
    assert.equal(codex({ type: "reasoning" }), null);
    const part = {
      id: "p1",
      name: "read",
      state: { status: "running", input: { filePath: "src/cart.ts" } },
    };
    assert.equal(
      stepText(stepOf(opencodeToolCall(part, "/work"))),
      "Reading cart.ts",
    );
  });

  test("only what the work names is masked", () => {
    const step = (kind: ToolKind, detail: string): AgentStep => ({
      kind,
      tool: "Read",
      detail,
    });
    const mask = (text: string) => "x".repeat(text.length);
    assert.equal(stepText(step("read", "key.pem"), mask), "Reading xxxxxxx");
    assert.equal(stepText(step("read", ""), mask), "Reading a file");
  });
});

const at = { project: "alpha", conversation: "c1" };
const state = (engine: EngineState, conversation = "c1") =>
  ({ type: "state", ...at, conversation, engine }) as ConversationEvent;
const running = state({ state: "running" });
const turn = (...calls: ToolCall[]): ConversationEvent => ({
  type: "turn",
  ...at,
  turn: {
    role: "assistant",
    id: "a1",
    blocks: calls.length
      ? [{ type: "tools", calls }]
      : [{ type: "text", text: "Done." }],
    model: null,
    usage: null,
    at: "",
    endedAt: null,
    open: true,
  } as Turn,
});
const delta: ConversationEvent = { type: "delta", ...at, text: "a" };

function ledger() {
  const sent: { to: string; change: ChatActivityChange }[] = [];
  const activity = createChatActivity<string>({
    headOf: (id) => id,
    send: (to, change) => sent.push({ to, change }),
  });
  const now = () => activity.follow("probe")[0];
  return { activity, sent, now };
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a running turn", () => {
  test("thinks, calls, writes, compacts, and is gone when it ends", () => {
    const { activity, now } = ledger();
    const step = () => {
      const { step: is } = now() ?? {};
      return is ? stepText(is) : null;
    };
    assert.equal(step(), null);
    activity.onEvent(running);
    assert.equal(step(), "Thinking");
    const read = claudeCall("Read", { file_path: "/a/one.ts" }, "t1");
    const bash = claudeCall("Bash", { command: "ls" }, "t2");
    activity.onEvent(turn(read, bash));
    assert.equal(step(), "Running ls");
    // The one still open of two that ran side by side.
    activity.onEvent(turn(read, { ...bash, output: "" }));
    assert.equal(step(), "Reading one.ts");
    activity.onEvent(turn({ ...read, output: "" }, { ...bash, output: "" }));
    assert.equal(step(), "Thinking");
    activity.onEvent(delta);
    assert.equal(step(), "Writing");
    activity.onEvent(turn());
    assert.equal(step(), "Thinking");
    activity.onEvent(state({ state: "running", compacting: "2026-12-28" }));
    assert.equal(step(), "Compacting");
    activity.onEvent(running);
    assert.equal(step(), "Thinking");
    activity.onEvent(state({ state: "idle" }));
    assert.equal(now(), undefined);
    activity.unfollow("probe");
  });

  test("a Codex item is its step until it completes", () => {
    const { activity, now } = ledger();
    const item = { id: "i1", type: "commandExecution", command: "ls -a" };
    activity.onEvent(running);
    activity.item("alpha", "c1", item, false);
    assert.equal(now()?.step?.detail, "ls -a");
    activity.item("alpha", "c1", item, true);
    assert.equal(now()?.step?.kind, "thinking");
    activity.unfollow("probe");
  });

  test("a sub-agent does what its own lines say, and goes with its call", () => {
    const { activity, now } = ledger();
    const agent = claudeCall(
      "Agent",
      { description: "Find the parser", subagent_type: "Explore" },
      "t9",
    );
    activity.onEvent(running);
    activity.onEvent(turn(agent));
    const [first] = now()?.subagents ?? [];
    assert.equal(first?.title, "Find the parser");
    assert.equal(first?.type, "Explore");
    assert.equal(first?.step, null);
    const line = (content: unknown[], type = "assistant") => ({
      type,
      parent_tool_use_id: "t9",
      message: { content },
    });
    activity.aside(
      "alpha",
      "c1",
      line([
        { type: "tool_use", id: "s1", name: "Grep", input: { pattern: "ab" } },
      ]),
    );
    const step = () => now()?.subagents[0]?.step;
    assert.equal(step() && stepText(step() as AgentStep), 'Searching "ab"');
    activity.aside(
      "alpha",
      "c1",
      line([{ type: "tool_result", tool_use_id: "s1" }], "user"),
    );
    assert.equal(step()?.kind, "thinking");
    activity.aside("alpha", "c1", {
      type: "system",
      subtype: "task_started",
      task_id: "a1b2c3d4e5f6a7b8",
      tool_use_id: "t9",
    });
    assert.equal(now()?.subagents[0]?.agent, "a1b2c3d4e5f6a7b8");
    activity.onEvent(turn({ ...agent, output: "Found it." }));
    assert.deepEqual(now()?.subagents, []);
    activity.unfollow("probe");
  });

  test("one left in the background runs on until its notice", () => {
    const { activity, now } = ledger();
    const agent = claudeCall("Agent", { description: "Dig" }, "t9");
    activity.onEvent(running);
    activity.onEvent(turn(agent));
    const output = "Async agent launched successfully.\nagentId: a1";
    activity.onEvent(turn({ ...agent, output }));
    activity.onEvent(turn());
    assert.equal(now()?.subagents.length, 1);
    activity.aside("alpha", "c1", {
      type: "system",
      subtype: "task_notification",
      tool_use_id: "t9",
    });
    assert.equal(now()?.subagents.length, 0);
    activity.unfollow("probe");
  });
});

describe("follow", () => {
  test("nothing is sent with no one following, or after the last left", async () => {
    const { activity, sent } = ledger();
    activity.onEvent(running);
    activity.onEvent(delta);
    await wait(20);
    assert.equal(sent.length, 0);
    assert.equal(activity.follow("w1").length, 1);
    activity.onEvent(turn());
    activity.unfollow("w1");
    await wait(20);
    assert.equal(sent.length, 0);
  });

  test("a burst is one message a second, with the last word in it", async () => {
    const { activity, sent } = ledger();
    activity.onEvent(running);
    activity.follow("w1");
    const from = Date.now();
    let n = 0;
    while (Date.now() - from < CHAT_ACTIVITY_MS * 2.2) {
      for (let i = 0; i < 50; i++) activity.onEvent(delta);
      n += 1;
      activity.onEvent(turn(claudeCall("Bash", { command: `echo ${n}` })));
      await wait(10);
    }
    await wait(CHAT_ACTIVITY_MS);
    assert.ok(sent.length >= 2 && sent.length <= 4, `${sent.length} messages`);
    assert.equal(sent.at(-1)?.change.changed[0]?.step?.detail, `echo ${n}`);
    activity.unfollow("w1");
  });

  test("only what changed goes, and streamed text is no change", async () => {
    const { activity, sent } = ledger();
    activity.onEvent(running);
    activity.onEvent(state({ state: "running" }, "c2"));
    activity.onEvent(delta);
    activity.follow("w1");
    for (let i = 0; i < 100; i++) activity.onEvent(delta);
    await wait(20);
    assert.equal(sent.length, 0);
    activity.onEvent(turn());
    await wait(20);
    assert.deepEqual(
      sent[0]?.change.changed.map((entry) => entry.conversation),
      ["c1"],
    );
    activity.onEvent(state({ state: "idle" }));
    await wait(CHAT_ACTIVITY_MS + 50);
    assert.deepEqual(sent[1]?.change, { changed: [], ended: [at] });
    activity.unfollow("w1");
  });
});

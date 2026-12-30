// Run with `bun test ./electron/main/conversation/messaging/exchange-tools.test.ts`.
//
// A message sent to another project folds in the chat of every CLI that may
// conduct (FE-301), each read by its own transcript reader: Claude Code and
// Codex name the tool `mcp__lanework_control__…`, OpenCode `lanework_control_…`.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Turn } from "../../../../shared/conversation";
import { foldPeers } from "../../../../shared/exchanges";
import { controlTool } from "../../../../shared/tool-names";
import { buildCodexTurns } from "../codex-transcript";
import { opencodeToolCall } from "../opencode-transcript";
import { buildTurns } from "../transcript";

const at = "2026-12-28T10:00:00.000Z";
const INPUT = { project: "p-billing", to: "head", text: "Is it live?" };
const RESULT = JSON.stringify({
  to: "head",
  name: "Ada",
  channel: "lanework",
  status: "delivered",
  queued: false,
  project: { id: "p-billing", name: "Billing" },
});

/** The texts of the exchange lines `turns` draw. */
const folded = (turns: Turn[]) =>
  foldPeers(turns).flatMap((row) =>
    row.kind === "turn"
      ? (row.parts ?? []).flatMap((part) =>
          part.type === "exchange"
            ? part.exchange.messages.map((message) => message.text)
            : [],
        )
      : [],
  );

describe("a sent message folds, as each CLI's transcript has it", () => {
  test("Claude Code", () => {
    const line = (type: string, content: unknown[]) => ({
      type,
      uuid: `${type}-1`,
      timestamp: at,
      message: { role: type, content },
    });
    const turns = buildTurns(
      [
        line("assistant", [
          {
            type: "tool_use",
            id: "t1",
            name: "mcp__lanework_control__conversation_message",
            input: INPUT,
          },
        ]),
        line("user", [
          { type: "tool_result", tool_use_id: "t1", content: RESULT },
        ]),
      ],
      "/work",
    );
    assert.deepEqual(folded(turns), ["Is it live?"]);
  });

  test("Codex", () => {
    const event = (payload: object) => ({
      type: "event_msg",
      timestamp: at,
      payload,
    });
    const item = {
      type: "McpToolCall",
      id: "t1",
      server: "lanework_control",
      tool: "conversation_message",
      arguments: INPUT,
      status: "completed",
      result: { content: [{ type: "text", text: RESULT }] },
    };
    const turns = buildCodexTurns(
      [
        event({ type: "task_started", turn_id: "a" }),
        event({ type: "item_completed", turn_id: "a", item }),
        event({ type: "task_complete", turn_id: "a" }),
      ],
      "/work",
    );
    assert.deepEqual(folded(turns), ["Is it live?"]);
  });

  test("OpenCode", () => {
    const call = opencodeToolCall(
      {
        id: "t1",
        name: "lanework_control_conversation_message",
        state: {
          status: "completed",
          input: INPUT,
          content: [{ type: "text", text: RESULT }],
        },
      },
      "/work",
    );
    const turn: Turn = {
      role: "assistant",
      id: "a1",
      blocks: [{ type: "tools", calls: [call] }],
      model: null,
      usage: null,
      at,
      endedAt: at,
      open: false,
    };
    assert.deepEqual(folded([turn]), ["Is it live?"]);
  });

  test("a tool of another server is not one", () => {
    for (const name of [
      "conversation_message",
      "my_lanework_control_conversation_message",
      "mcp__other__conversation_message",
      "lanework_get_review",
    ])
      assert.equal(controlTool(name), null);
  });
});

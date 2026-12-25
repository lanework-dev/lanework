// Which of the app's own MCP tools a read-only routine may call unasked.
import assert from "node:assert/strict";
import { it } from "node:test";
import { isReadOnlyMcpTool } from "./read-only";

it("reads the rules and a file's history, and suggests no rule", () => {
  assert.ok(isReadOnlyMcpTool("mcp__lanework_control__file_history"));
  assert.ok(isReadOnlyMcpTool("mcp__lanework_control__rules_read"));
  assert.ok(!isReadOnlyMcpTool("mcp__lanework_control__rules_suggest"));
});

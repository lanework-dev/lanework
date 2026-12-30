// What a permission request asks, in words short enough for the island and a
// desktop notification. The card in the chat reads the same command.
import { toolDisplayName } from "./tool-names";

type Asked = { tool: string; summary: string; input: string };

/** A Bash request's `command`, or null when the input holds none. */
export function bashCommand(input: string): string | null {
  try {
    const parsed: unknown = JSON.parse(input);
    const command =
      parsed && typeof parsed === "object"
        ? (parsed as { command?: unknown }).command
        : null;
    return typeof command === "string" && command !== "" ? command : null;
  } catch {
    return null;
  }
}

/**
 * What a Deny without words tells the agent (FE-300). Denied one way, an agent
 * may make the same change another: this says not to.
 */
export const USER_DENIED =
  "The user denied this and it did not run. Do not make the same change with another tool or command: stop and ask the user how to go on.";

/** A denied call's result as the chat shows it: the rest is for the agent. */
export function shownDenial(result: string): string {
  return result.replace(USER_DENIED, "The user denied this.");
}

/** Whether a summary is only a line cut from the input's JSON. */
export function isJsonLine(summary: string | undefined): boolean {
  return /^\s*["{[]/.test(summary ?? "");
}

/**
 * The value of a summary cut from the input's JSON: `"file_path": "a.ts",`
 * is `a.ts`. A text cut short keeps what is left of it; "" for a value that
 * is no text.
 */
function textIn(line: string): string {
  const value = /^\s*"(?:[^"\\]|\\.)*":\s*(".*?),?\s*$/s.exec(line)?.[1];
  if (!value) return "";
  for (const text of [value, `${value}"`, `${value.replace(/\\[^\\]*$/, "")}"`])
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Cut short: closed by the next one.
    }
  return "";
}

/**
 * What a tool's request asks, without the tool's name: a Bash command, else
 * the CLI's own words, else the first thing the tool was called on. Never
 * JSON; "" when there is nothing to say beyond the tool.
 */
export function askedText({ tool, summary, input }: Asked): string {
  const command = tool === "Bash" ? bashCommand(input) : null;
  if (command !== null) return command;
  if (!isJsonLine(summary)) return summary;
  // One of Lanework's own starts with its board's id, which says nothing.
  return toolDisplayName(tool) === tool ? textIn(summary) : "";
}

/** The same as one text, for a notification: it names the tool when the words do not. */
export function askedLine(request: Asked): string {
  const text = askedText(request);
  if (!text) return toolDisplayName(request.tool);
  return request.tool !== "Bash" && isJsonLine(request.summary)
    ? `${toolDisplayName(request.tool)} ${text}`
    : text;
}

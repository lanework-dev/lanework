// How an agent's use of a page reads in the chat (BE-77), for every agent that
// has the tools: while it runs, once it is done and when it was refused, so
// the tool's own name never shows.
import { browserTool } from "#/../shared/browser-agent";
import type { ToolCall } from "#/../shared/conversation";
import type {
  Json,
  LaneworkRow,
  LaneworkSegment,
} from "#/components/shared/conversation/lanework-tools";
import {
  field,
  parse,
  str,
} from "#/components/shared/conversation/lanework-tools";

/** A page as its row names it: no scheme, and no more than fits. */
function shortUrl(value: string): string {
  const url = value.replace(/^https?:\/\//i, "").replace(/\/$/, "");
  return url.length > 60 ? `${url.slice(0, 59)}…` : url;
}

/** A line's verb once done, under way, and not done. */
type Verbs = readonly [string, string, string];

const OPEN: Verbs = ["Opened page", "Opening page", "Did not open page"];
const READ: Verbs = ["Read page", "Reading page", "Did not read page"];
const WAIT: Verbs = ["Waited for", "Waiting for", "Did not see"];
const PICTURE: Verbs = [
  "Took a picture of the page",
  "Taking a picture of the page",
  "Did not read page",
];
const ACTS: Record<string, Verbs | undefined> = {
  press: ["Pressed", "Pressing", "Did not press"],
  type: ["Typed in", "Typing in", "Did not type in"],
  key: ["Pressed", "Pressing", "Did not press"],
  choose: ["Chose in", "Choosing in", "Did not choose in"],
  scroll: ["Scrolled", "Scrolling", "Did not scroll"],
};

function lineOf(
  tool: string,
  input: Json,
  output: string | null,
  at: 0 | 1 | 2,
): LaneworkSegment[] {
  const line = (verbs: Verbs, rest = ""): LaneworkSegment[] => [
    { kind: "verb", text: verbs[at] },
    ...(rest ? [{ kind: "text" as const, text: rest }] : []),
  ];
  if (tool === "open") return line(OPEN, shortUrl(str(input.url)));
  if (tool === "look") {
    const wait = str(input.waitFor);
    if (wait) return line(WAIT, input.gone === true ? `${wait} to go` : wait);
    return line(input.picture === true ? PICTURE : READ);
  }
  const act = str(input.do);
  const verbs = ACTS[act];
  if (!verbs) return line(["Used the page", "Using the page", "Refused"]);
  if (act === "key") return line(verbs, str(input.text));
  // Main's answer names the control: a ref says nothing to a person.
  const used = /^used: (.+?) \[e\d+\]/m.exec(output ?? "")?.[1] ?? "";
  if (act === "scroll") return line(verbs, used || str(input.text));
  return line(verbs, used || "a control");
}

/** The row of a browser tool's call, or null for any other tool. */
export function browserRow(call: ToolCall): LaneworkRow | null {
  const tool = browserTool(call.tool);
  if (!tool) return null;
  const input = parse(call.input) ?? {};
  // A text that never came is an answer too, not an error.
  const missed = /^Waited \d+ s: /.test(call.output ?? "");
  const at = call.error || missed ? 2 : call.output === null ? 1 : 0;
  return {
    line: lineOf(tool, input, call.output, at),
    fields: [
      ...field("Page", input.url, { mono: true }),
      ...field("Text", input.text, { block: true }),
    ],
  };
}

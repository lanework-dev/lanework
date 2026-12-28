// How an agent's use of a page reads in the chat (BE-77), for every agent that
// has the tools: while it runs, once it is done and when it was refused, so
// the tool's own name never shows.
import { browserTool } from "#/../shared/browser-agent";
import { usedWords } from "#/../shared/browser-control";
import { stepsIn, stepsRan, unnamed } from "#/../shared/browser-steps";
import type { ToolCall } from "#/../shared/conversation";
import type {
  Json,
  LaneworkField,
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
const ERRORS: Verbs = [
  "Read the page's errors",
  "Reading the page's errors",
  "Did not read page",
];
const ACTS: Record<string, Verbs | undefined> = {
  press: ["Pressed", "Pressing", "Did not press"],
  type: ["Typed in", "Typing in", "Did not type in"],
  key: ["Pressed", "Pressing", "Did not press"],
  choose: ["Chose in", "Choosing in", "Did not choose in"],
  scroll: ["Scrolled", "Scrolling", "Did not scroll"],
};
const EMPTY: Verbs = ["Emptied", "Emptying", "Did not empty"];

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
    if (input.picture === true || input.refs === true) return line(PICTURE);
    return line(input.errors === true ? ERRORS : READ);
  }
  const steps = stepsIn(input)?.length;
  if (steps) {
    const all = `${steps} ${steps > 1 ? "steps" : "step"} on the page`;
    const ran = stepsRan(answerOf(output));
    // Stopped on the way: how many it took says more than that it failed.
    return ran
      ? [
          { kind: "verb", text: "Took" },
          { kind: "text", text: `${ran} of ${all}` },
        ]
      : line(["Took", "Taking", "Did not take"], all);
  }
  const act = str(input.do);
  const verbs = act === "type" && input.text === "" ? EMPTY : ACTS[act];
  if (!verbs) return line(["Used the page", "Using the page", "Refused"]);
  if (act === "key") return line(verbs, str(input.text));
  // Main's answer names the control: a ref says nothing to a person. With no
  // ref there is none, whatever a line of the page says.
  const used = input.ref ? usedWords(answerOf(output)) : null;
  if (act === "scroll")
    return line(verbs, used ? `to ${used}` : str(input.text));
  return line(verbs, used || "a control");
}

/** What main answered: a refusal comes as JSON. */
function answerOf(output: string | null): string {
  const { error } = parse(output ?? "") ?? {};
  return typeof error === "string" ? error : (output ?? "");
}

/** Each step of one call, by the names main's answer has for the controls. */
function stepFields(input: Json, output: string | null): LaneworkField[] {
  const answer = answerOf(output);
  return (stepsIn(input) ?? []).flatMap(({ does, ref, text }, index) => {
    const name = ref ? (usedWords(answer, index + 1) ?? unnamed(ref)) : "";
    return field(
      `Step ${index + 1}`,
      `${does} ${name}`.trim() + (text ? `\n${text}` : ""),
      { block: true },
    );
  });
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
      ...stepFields(input, call.output),
    ],
  };
}

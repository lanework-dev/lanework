// FE-237: the permission prompt of one of Lanework's own tools, readable. It
// reads a call's INPUT through the FE-236 summariser (`boardRow`/`controlRow`
// in lanework-tools.ts), so a tool has one parser. Display only: every input
// key is either shown or listed in HIDDEN (ids and revisions that carry no
// meaning for a person); the raw JSON stays under the card's ⋯ menu.
//
// FE-289: the title names the thing ("Move FE-288 to Done"), so no field
// below repeats it. A card's title and a lane's name come from the board the
// app already holds (`BoardNames`): text from a card, shown beside the id and
// never in its place.
import { type StepWords, stepsIn, visibly } from "#/../shared/browser-steps";
import {
  boardRow,
  controlRow,
  field,
  type Json,
  type LaneworkField,
  obj,
  parse,
  shortId,
  str,
  TOOL,
} from "./lanework-tools";

/** One checklist line of a card about to be written. */
export interface PromptItem {
  text: string;
  /** A pick-ONE group's name, when the option belongs to one. */
  group: string | null;
  recommended: boolean;
  stream: string | null;
  checked: boolean;
  note: string | null;
}

export interface PromptChecklist {
  decisions: PromptItem[];
  verify: PromptItem[];
}

export interface LanePrompt {
  /** The header, naming what it acts on ("Move FE-288 to Done"). */
  title: string;
  /**
   * The quiet line under it: the card's title when the app holds its board,
   * else the whole of an id the title cut short. Empty when neither.
   */
  subtitle: string;
  /** A quiet warning for a call that cannot be undone, or null. */
  warning: "deletes card" | "moves repo link" | "replaces notes" | null;
  /** The headline of a card about to be written: its title. */
  headline: string;
  /** Quiet badges: category, priority, tags, type, lane. */
  chips: string[];
  /** A long text clamped to a few lines (a card's body). */
  prose: string;
  checklist: PromptChecklist | null;
  /** A message, a fact or notes: every character of it. */
  message: string;
  /** The control of a page it acts on (BE-77), by its ref; main names it. */
  control: string | null;
  /** The steps it takes on a page, in order (BE-81); empty for a single act. */
  steps: StepWords[];
  fields: LaneworkField[];
}

/** What the app already holds of a board; null for anything it does not. */
export interface BoardNames {
  card: (
    board: string,
    card: string,
  ) => { taskId: string | null; title: string } | null;
  lane: (board: string, key: string) => string | null;
}

const NO_NAMES: BoardNames = { card: () => null, lane: () => null };

/** Ids and revisions that mean nothing to a person; the raw input has them. */
const HIDDEN = new Set([
  "board_id",
  "expected_revision",
  "revision",
  "notesUpdatedAt",
]);

type TitleOf = (input: Json, names: BoardNames) => string;

const cardOf = (input: Json) => shortId(str(input.card));

/** A lane as its board names it, else its key. */
const laneOf = (input: Json, key: string, names: BoardNames) =>
  names.lane(str(input.board_id), key) ?? key;

const aboutYou = (input: Json) => (input.about === "you" ? " about you" : "");

const BOARD_TOOLS: Record<string, TitleOf> = {
  create_review: () => "Create card",
  update_review: (input) => `Update ${cardOf(input)}`,
  review_card: (input) => `Record review of ${cardOf(input)}`,
  set_status: (input, names) =>
    `Move ${cardOf(input)} to ${laneOf(input, str(input.status), names)}`,
  toggle_item: (input) => {
    const act =
      input.checked === true
        ? "Tick"
        : input.checked === false
          ? "Untick"
          : "Update";
    return `${act} ${str(input.key)} on ${cardOf(input)}`;
  },
  checkpoint: (input) => `Save checkpoint on ${cardOf(input)}`,
  delete_review: (input) => `Delete ${cardOf(input)}`,
  create_board: (input) => `Create board ${str(input.name)}`,
  link_repo: (input) =>
    input.replace === true
      ? `Move ${str(input.repo)} to another board`
      : `Link ${str(input.repo)}`,
};

const CONTROL_TOOLS: Record<string, TitleOf> = {
  conversation_message: (input) => `Message ${shortId(str(input.to))}`,
  sessions_start: (input) => `Start session ${str(input.title)}`,
  sessions_send: (input) => `Message session ${shortId(str(input.sessionId))}`,
  sessions_answer: (input) =>
    `${input.allow === true ? "Allow" : "Deny"} a request in session ${shortId(str(input.sessionId))}`,
  sessions_access: (input) =>
    `${input.userAccess === true ? "Give you access" : "Take back your access"} to session ${shortId(str(input.sessionId))}`,
  memory_append: (input) => `Remember a fact${aboutYou(input)}`,
  memory_write: (input) =>
    `${str(input.notes) ? "Replace" : "Clear"} notes${aboutYou(input)}`,
  routines_create: (input) => `Save routine ${str(input.name)}`,
  routines_update: (input) => `Update routine ${shortId(str(input.id))}`,
  routines_set_enabled: (input) =>
    `Turn ${input.enabled === true ? "on" : "off"} routine ${shortId(str(input.id))}`,
  conductors_create: (input) => `Create conductor ${str(input.name)}`,
  conductors_update: (input) => `Update conductor ${shortId(str(input.id))}`,
  conductors_stop: (input) => `Stop conductor ${shortId(str(input.to))}`,
  conductors_reset: (input) => `Reset conductor ${shortId(str(input.to))}`,
  chain_start: (input) => `Start chain ${str(input.title)}`,
  chain_continue: (input) => `Continue chain ${shortId(str(input.chainId))}`,
  chain_stop: (input) => `Stop chain ${shortId(str(input.chainId))}`,
  browser_act: (input) => {
    const steps = stepsIn(input)?.length;
    if (steps)
      return `Take ${steps} ${steps > 1 ? "steps" : "step"} on the page`;
    return (
      {
        press: "Press on the page",
        type:
          input.text === "" ? "Empty a field on the page" : "Type in the page",
        key: "Press a key on the page",
        choose: "Choose on the page",
        scroll: "Scroll the page",
      }[str(input.do)] ?? "Act on the page"
    );
  },
};

/** The input keys a tool's title, layout or summariser fields show. */
const SHOWN: Record<string, string[]> = {
  create_review: [
    "title",
    "body",
    "category",
    "priority",
    "tags",
    "type",
    "column",
    "checklist",
    "parent_id",
  ],
  update_review: [
    "card",
    "title",
    "body",
    "category",
    "priority",
    "tags",
    "type",
    "column",
    "checklist",
  ],
  review_card: ["card", "picks"],
  set_status: ["card", "status", "reason"],
  toggle_item: ["card", "key", "checked", "note", "evidence"],
  checkpoint: ["card", "summary", "next_step", "request", "commands", "files"],
  delete_review: ["card"],
  create_board: ["name", "slug", "repo"],
  link_repo: ["repo", "replace"],
  conversation_message: ["to", "text", "summary"],
  sessions_send: ["sessionId", "prompt", "summary"],
  sessions_start: [
    "title",
    "prompt",
    "agent",
    "model",
    "effort",
    "specialist",
    "role",
    "taskId",
  ],
  sessions_answer: ["sessionId", "allow", "message", "requestId"],
  sessions_access: ["sessionId", "userAccess"],
  memory_append: ["text", "about"],
  memory_write: ["notes", "about"],
  routines_create: [
    "name",
    "prompt",
    "schedule",
    "timezone",
    "allowWrites",
    "model",
    "effort",
    "allowCommands",
    "enabled",
  ],
  routines_update: [
    "id",
    "name",
    "prompt",
    "schedule",
    "timezone",
    "allowWrites",
    "model",
    "effort",
    "allowCommands",
  ],
  routines_set_enabled: ["id", "enabled"],
  conductors_create: [
    "name",
    "agent",
    "model",
    "effort",
    "permission",
    "instructions",
  ],
  conductors_update: ["id", "name", "model", "instructions"],
  conductors_stop: ["to"],
  conductors_reset: ["to", "wrapUp"],
  chain_start: ["title", "steps", "loop", "check", "taskId"],
  chain_continue: ["chainId"],
  chain_stop: ["chainId"],
  browser_act: ["do", "ref", "text"],
};

/** Fields of the summariser that only say the title again. */
const SAID: Record<string, string[]> = {
  review_card: ["Card", "Answers"],
  set_status: ["Card", "Title", "Lane"],
  toggle_item: ["Item", "Card", "State"],
  checkpoint: ["Card"],
  create_board: ["Name"],
  link_repo: ["Repo"],
  conversation_message: ["To", "Message"],
  sessions_send: ["To", "Message"],
  sessions_start: ["Title"],
  sessions_answer: ["Session", "Answer"],
  sessions_access: ["Session", "Your access"],
  memory_append: ["Fact", "About"],
  memory_write: ["Notes", "About"],
  routines_create: ["Name"],
  // A name here is a new one: said as such, never as the routine's own.
  routines_update: ["Name"],
  routines_set_enabled: ["Name", "Status"],
  conductors_create: ["Name"],
  conductors_update: ["Name"],
  conductors_stop: ["Name"],
  conductors_reset: ["Name"],
  chain_start: ["Chain", "Steps", "Loop"],
  chain_continue: ["Chain"],
  chain_stop: ["Chain"],
};

/** Edits of something that exists: an empty value they send empties it. */
const EDITS = new Set([
  "update_review",
  "toggle_item",
  "routines_update",
  "conductors_update",
]);

/** The key holding the id a title may cut short. */
const TARGET: Record<string, string> = {
  update_review: "card",
  review_card: "card",
  set_status: "card",
  toggle_item: "card",
  checkpoint: "card",
  delete_review: "card",
  conversation_message: "to",
  sessions_send: "sessionId",
  sessions_answer: "sessionId",
  sessions_access: "sessionId",
  routines_update: "id",
  routines_set_enabled: "id",
  conductors_update: "id",
  conductors_stop: "to",
  conductors_reset: "to",
  chain_continue: "chainId",
  chain_stop: "chainId",
};

const RECOMMENDED = /\s*\*\(recommended\)\*\s*$/i;

/** A key as a label: `next_step` → `Next step`. */
function label(key: string): string {
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

/** A card's checklist, split in its two sections; null when it has none. */
function checklistOf(value: unknown): PromptChecklist | null {
  if (!Array.isArray(value)) return null;
  const out: PromptChecklist = { decisions: [], verify: [] };
  for (const entry of value) {
    const item = obj(entry);
    const raw = str(item?.text);
    if (!item || !raw) continue;
    const group = str(item.group);
    const stream = str(item.stream);
    (item.section === "decisions" ? out.decisions : out.verify).push({
      text: raw.replace(RECOMMENDED, ""),
      group: group || null,
      recommended: RECOMMENDED.test(raw),
      stream: stream || null,
      checked: item.checked === true,
      note: str(item.note) || null,
    });
  }
  return out.decisions.length + out.verify.length ? out : null;
}

const empty = (value: unknown): boolean =>
  value == null || value === "" || (Array.isArray(value) && !value.length);

/** Any value as one line of text: a list of words reads as one. */
function plain(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value) && value.every((v) => typeof v === "string"))
    return value.join(", ");
  return JSON.stringify(value) ?? "";
}

/** Input keys nothing above shows, as fields: never hide a thing that writes. */
function leftovers(tool: string, input: Json): LaneworkField[] {
  const shown = new Set(SHOWN[tool] ?? []);
  return Object.entries(input).flatMap(([key, value]) => {
    if (HIDDEN.has(key)) return [];
    if (empty(value)) {
      // The summariser says a cleared list of commands itself.
      const said = key === "allowCommands" && Array.isArray(value);
      return EDITS.has(tool) && !said ? field(label(key), "empty") : [];
    }
    if (shown.has(key)) return [];
    const words =
      typeof value !== "object" ||
      (Array.isArray(value) && value.every((v) => typeof v === "string"));
    return field(
      label(key),
      plain(value),
      words ? {} : { mono: true, block: true },
    );
  });
}

/** Every answer a review records: "Tick D1", its note after it. */
function pickLines(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .map((entry) => {
      const pick = obj(entry);
      if (!pick || typeof pick.checked !== "boolean") return plain(entry);
      const note = str(pick.note);
      return `${pick.checked ? "Tick" : "Untick"} ${str(pick.key)}${note ? `: ${note}` : ""}`;
    })
    .join("\n");
}

/** A chain's steps whole: each one's title, what it runs on and its prompt. */
function stepFields(value: unknown): LaneworkField[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry, index) => {
    const step = obj(entry);
    if (!step) return field(`Step ${index + 1}`, plain(entry));
    const { title: _title, prompt: _prompt, ...rest } = step;
    const runsOn = Object.entries(rest)
      .filter(([, own]) => !empty(own))
      .map(([key, own]) => `${label(key)}: ${plain(own)}`)
      .join(", ");
    return field(
      `Step ${index + 1}`,
      [str(step.title), runsOn, str(step.prompt)].filter(Boolean).join("\n"),
      { block: true },
    );
  });
}

/** A chain's loop, its steps numbered from 1 as they are listed. */
function loopFields(value: unknown): LaneworkField[] {
  const loop = obj(value);
  if (!loop) return [];
  const rounds =
    loop.maxRounds == null ? "" : `, at most ${plain(loop.maxRounds)} rounds`;
  return field(
    "Loop",
    `steps ${Number(loop.from) + 1} to ${Number(loop.to) + 1}${rounds}`,
  );
}

/** A card's meta, id-less: category, priority, type, lane and tags. */
function chipsOf(input: Json, names: BoardNames): string[] {
  const tags = Array.isArray(input.tags)
    ? input.tags.map(str).filter(Boolean)
    : [];
  return [
    str(input.category),
    input.priority ? `${str(input.priority)} priority` : "",
    str(input.type),
    input.column ? `in ${laneOf(input, str(input.column), names)}` : "",
    ...tags,
  ].filter(Boolean);
}

/** What a page act's `text` is, by the act. */
const ACT_TEXT: Record<string, string> = {
  key: "Key",
  choose: "Option",
  scroll: "To",
};

/**
 * The line under the title: the card's title when its board is loaded (with
 * its task id when the call named it by another id), else a cut id whole.
 */
function subtitleOf(tool: string, input: Json, names: BoardNames): string {
  const id = str(input[TARGET[tool] ?? ""]);
  if (!id) return "";
  const known =
    TARGET[tool] === "card" ? names.card(str(input.board_id), id) : null;
  if (known)
    return known.taskId && known.taskId !== id
      ? `${known.taskId} ${known.title}`
      : known.title;
  return shortId(id) === id ? "" : id;
}

/**
 * How a Lanework tool's permission prompt reads, or null for any other tool,
 * a read-only one, or an input the summariser cannot read: the generic card
 * then shows as before.
 */
export function laneworkPrompt(
  tool: string,
  inputText: string,
  names: BoardNames = NO_NAMES,
): LanePrompt | null {
  const match = TOOL.exec(tool);
  const server = match?.[1];
  const name = match?.[2];
  if (!server || !name) return null;
  const titles = server === "lanework" ? BOARD_TOOLS : CONTROL_TOOLS;
  const titleOf = Object.hasOwn(titles, name) ? titles[name] : null;
  const input = parse(inputText);
  if (!titleOf || !input) return null;
  const act = server === "lanework_control" && name === "browser_act";
  const row = act
    ? { fields: [] }
    : server === "lanework"
      ? boardRow(name, input, null)
      : controlRow(name, input, null);
  if (!row) return null;

  const prompt: LanePrompt = {
    title: titleOf(input, names).trim(),
    subtitle: subtitleOf(name, input, names),
    warning: null,
    headline: "",
    chips: [],
    prose: "",
    checklist: null,
    message: "",
    control: null,
    steps: [],
    fields: [],
  };
  // What the summariser says, less what the title or this layout says.
  const said = SAID[name] ?? [];
  let fields = row.fields.filter((entry) => !said.includes(entry.label));

  switch (name) {
    case "create_review":
    case "update_review": {
      const heading = str(input.title);
      prompt.headline =
        heading && name === "update_review" ? `New title: ${heading}` : heading;
      prompt.chips = chipsOf(input, names);
      prompt.prose = str(input.body);
      prompt.checklist = checklistOf(input.checklist);
      fields =
        name === "create_review"
          ? field("Parent card", shortId(str(input.parent_id)), { mono: true })
          : [];
      break;
    }
    case "review_card":
      fields = field("Answers", pickLines(input.picks), { block: true });
      break;
    case "delete_review":
      prompt.warning = "deletes card";
      fields = [];
      break;
    case "link_repo":
      prompt.warning = "moves repo link";
      break;
    case "memory_write":
      prompt.warning = "replaces notes";
      prompt.message = str(input.notes);
      break;
    case "memory_append":
    case "conversation_message":
      prompt.message = str(input.text);
      break;
    case "sessions_send":
      prompt.message = str(input.prompt);
      break;
    case "routines_update":
    case "conductors_update":
      fields = [...field("New name", input.name), ...fields];
      break;
    case "chain_start":
      fields = [
        ...stepFields(input.steps),
        ...loopFields(input.loop),
        ...fields,
      ];
      break;
    case "browser_act":
      prompt.steps = stepsIn(input) ?? [];
      prompt.control = str(input.ref) || null;
      fields = field(
        ACT_TEXT[str(input.do)] ?? "Text",
        typeof input.text === "string" ? visibly(input.text) : input.text,
        { block: true },
      );
      break;
    default:
      break;
  }
  // A list of steps that reads as none stays below as it was sent.
  const { steps: _, ...rest } = input;
  const left = act && prompt.steps.length ? rest : input;
  prompt.fields = [...fields, ...leftovers(name, left)];
  return prompt;
}

/** Whether there is anything to read below the title and its line. */
export function hasContent(prompt: LanePrompt): boolean {
  return Boolean(
    prompt.warning ||
      prompt.headline ||
      prompt.chips.length ||
      prompt.prose ||
      prompt.checklist ||
      prompt.message ||
      prompt.steps.length ||
      prompt.fields.length,
  );
}

/** Every text of a prompt through `map`: Broadcast mode's mask (FE-247). */
export function mapPrompt<T>(value: T, map: (text: string) => string): T {
  if (typeof value === "string") return map(value) as T;
  if (Array.isArray(value))
    return value.map((entry) => mapPrompt(entry, map)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, mapPrompt(entry, map)]),
    ) as T;
  return value;
}

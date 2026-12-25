// Rules for agents (PD-14): one list per project, plus the rules for every
// project, that each agent Lanework starts is given. This file is the
// contract: the caps, how a rule's text is cleaned, the exact block an agent
// receives, and the plain text comparison behind "this looks like a rule you
// already have".
//
// - Rules live in the app database (`main/memory/rules-store.ts`). An agent
//   may only suggest one (`rules_suggest`); the user's click makes it a rule.
// - A conversation is given its block once, when it starts, and keeps those
//   bytes for its whole life ({@link rulesBlock}, `rule_deliveries`): a
//   changed list reaches the next conversation, never a running one, or every
//   turn after it would miss the prompt cache.
// - A rule's text may come from an agent. It is held to one line, stripped of
//   invisible characters, and every `<` is escaped on the way into the block,
//   so no rule can close the tag around it or open another.
import type { ConversationAgent } from "./conversation";

/** The most characters of rules one conversation is sent, tags included. */
export const RULES_SENT_MAX = 2000;
/** The longest rule. */
export const RULE_MAX = 300;
/** The longest reason. */
export const RULE_WHY_MAX = 200;
/** The longest quote of the user's own words. */
export const RULE_QUOTE_MAX = 500;
/** The longest idea for a check, and each conflict an agent names. */
export const RULE_NOTE_MAX = 300;
/** The most paths one rule names, and conflicts one suggestion names. */
export const RULE_LIST_MAX = 5;
/** The longest path pattern. */
export const RULE_PATH_MAX = 200;
/** The most suggestions one project keeps waiting. */
export const RULES_PENDING_MAX = 20;

/** The tag around what an agent receives. */
const RULES_TAG = "lanework_rules";

/** The agents a rule may reach, in the order the screen lists them. */
export const RULE_AGENTS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const satisfies readonly ConversationAgent[];

/** `pending`: suggested. `active`: a rule. `dismissed`: never suggest again. */
export type RuleStatus = "pending" | "active" | "dismissed";

/** What the user, or a suggesting agent, writes of a rule. */
export interface RuleDraft {
  /** One line. */
  rule: string;
  why: string;
  /** The user's own words; empty for a rule typed on the Memory screen. */
  quote: string;
  /** When they said it, `YYYY-MM-DD`; empty without a quote. */
  quotedOn: string;
  /** For every project, not only this one. */
  everywhere: boolean;
  /** Path patterns relative to the project's folder; [] applies to all. */
  paths: string[];
  /** The agents it reaches; [] reaches every one. */
  agents: ConversationAgent[];
}

export interface Rule extends RuleDraft {
  id: string;
  status: RuleStatus;
  /** What the suggesting agent says it overlaps or contradicts. */
  conflicts: string[];
  /** The test or lint rule that could hold it instead; empty for none. */
  checkIdea: string;
  /** When it was last written to an AGENTS.md; null for never. */
  exportedAt: number | null;
  createdAt: number;
}

/** What `rules.suggest` takes, checked. */
export interface RuleSuggestion extends RuleDraft {
  conflicts: string[];
  checkIdea: string;
}

/** Something already written that a rule overlaps or contradicts. */
export interface RuleMatch {
  /** Stable for the same passage: what `RuleSave.seen` names it by. */
  key: string;
  source: "rule" | "file" | "memory";
  /** The file it is in; empty for a rule of the list. */
  where: string;
  /** The rule it is, when it is one of the list. */
  ruleId: string | null;
  text: string;
}

/** What saving a draft would mean, told before it is saved. */
export interface RuleCheck {
  matches: RuleMatch[];
  /** Characters the fullest conversation would be sent. */
  used: number;
}

/** A draft to save: a new rule, an edit, or a suggestion approved. */
export interface RuleSave {
  /** The rule or suggestion it is; null for a new one. */
  id: string | null;
  draft: RuleDraft;
  /** Rules it takes the place of (a merge): dismissed as it is saved. */
  replaces: string[];
  /** The matches the user was shown, by key. */
  seen: string[];
}

export type RuleSaved =
  | { ok: true }
  /** Over {@link RULES_SENT_MAX}: nothing was saved. */
  | { ok: false; reason: "size"; used: number }
  /** A match the user has not been shown: nothing was saved. */
  | { ok: false; reason: "matches"; check: RuleCheck };

export interface RuleList {
  /** Rules and suggestions, oldest first; dismissed ones left out. */
  rules: Rule[];
  /** Characters the fullest conversation is sent; 0 without a rule. */
  used: number;
  /**
   * The rules for certain paths are too long to send whole to a conversation
   * that cannot read them on demand: it gets their paths only.
   */
  pathsNamedOnly: boolean;
}

/** `rules_read`'s answer. */
export interface RulesReading {
  rules: {
    rule: string;
    why?: string;
    paths?: string[];
    /** Left out when it reaches every agent. */
    agents?: ConversationAgent[];
  }[];
  /** Without a path only: suggestions the user has not answered. */
  waiting?: string[];
  /** Without a path only: what the user turned down. */
  dismissed?: string[];
}

export interface RuleSuggested {
  status: "waiting" | "known" | "dismissed";
  note: string;
}

export const ruleChannels = {
  list: "rules:list",
  check: "rules:check",
  save: "rules:save",
  dismiss: "rules:dismiss",
  export: "rules:export",
  /** Main → renderer: a rule or a suggestion changed. */
  changed: "rules:changed",
} as const;

/** Every call names a project by slug; main resolves its folder itself. */
export interface DesktopRulesApi {
  list: (project: string) => Promise<RuleList>;
  /** What `save` would meet, without saving. */
  check: (project: string, save: RuleSave) => Promise<RuleCheck>;
  save: (project: string, save: RuleSave) => Promise<RuleSaved>;
  /** Turn a suggestion down, or take a rule off the list. */
  dismiss: (project: string, id: string) => Promise<void>;
  /** Add a rule to the project's AGENTS.md; the user's own action only. */
  export: (project: string, id: string) => Promise<void>;
  onChange: (listener: () => void) => () => void;
}

// ─── Cleaning ───────────────────────────────────────────────────────────────

/**
 * `text` as one line a person can read whole: control and line characters as
 * spaces, invisible ones (zero-width, bidi) gone.
 */
export function ruleLine(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{Cf}\p{Co}\p{Cs}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function line(value: unknown, name: string, max: number, required = false) {
  if (value !== undefined && typeof value !== "string")
    throw new Error(`${name} must be text`);
  const text = ruleLine((value as string | undefined) ?? "");
  if (required && !text) throw new Error(`Provide ${name}`);
  if (text.length > max)
    throw new Error(`${name} must be at most ${max} characters`);
  return text;
}

function list(value: unknown, name: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${name} must be a list`);
  if (value.length > RULE_LIST_MAX)
    throw new Error(`${name} takes at most ${RULE_LIST_MAX}`);
  return value;
}

/**
 * A path pattern relative to the project's folder: `*`, `**` and `?` are the
 * only wildcards, and a folder covers what is under it.
 */
function pathPattern(value: unknown): string {
  const path = line(value, "Each path", RULE_PATH_MAX, true)
    .replace(/^\.\//, "")
    .replace(/\/+$/, "/**");
  if (
    path.startsWith("/") ||
    /[<>`\\,]/.test(path) ||
    path.split("/").includes("..")
  )
    throw new Error(
      `"${path}" is not a path inside the project, such as src/components/**`,
    );
  return path;
}

const unique = <T>(values: T[]): T[] => [...new Set(values)];

/**
 * A draft off the wire, every field checked and cleaned.
 *
 * @throws When a field is missing, of the wrong type or too long; the
 *   message is ready to show.
 */
export function parseRuleDraft(value: unknown): RuleDraft {
  if (!value || typeof value !== "object") throw new Error("Provide the rule");
  const input = value as Record<string, unknown>;
  const quote = line(input.quote, "The quote", RULE_QUOTE_MAX);
  const quotedOn = line(input.quotedOn, "The date", 10);
  if (
    quotedOn &&
    !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(quotedOn)
  )
    throw new Error("The date must be YYYY-MM-DD");
  const agents = unique(
    list(input.agents, "agents").map((agent) => {
      const known = RULE_AGENTS.find((one) => one === agent);
      if (!known) throw new Error(`agents may be ${RULE_AGENTS.join(", ")}`);
      return known;
    }),
  );
  return {
    rule: line(input.rule, "The rule", RULE_MAX, true),
    why: line(input.why, "The reason", RULE_WHY_MAX),
    quote,
    quotedOn: quote ? quotedOn : "",
    everywhere: input.everywhere === true,
    paths: unique(list(input.paths, "paths").map(pathPattern)),
    // Every agent named is every agent: a new one is then reached too.
    agents:
      agents.length === RULE_AGENTS.length
        ? []
        : RULE_AGENTS.filter((agent) => agents.includes(agent)),
  };
}

/**
 * A `rules.suggest` input, checked: a draft with the user's words, what it
 * conflicts with and the check that could hold it.
 *
 * @throws As {@link parseRuleDraft}.
 */
export function parseRuleSuggestion(
  input: Record<string, unknown>,
): RuleSuggestion {
  const draft = parseRuleDraft(input);
  if (!draft.why) throw new Error("Provide why");
  if (!draft.quote) throw new Error("Provide quote: the user's own words");
  return {
    ...draft,
    conflicts: list(input.conflicts, "conflicts").map((entry) =>
      line(entry, "Each conflict", RULE_NOTE_MAX, true),
    ),
    checkIdea: line(input.check, "check", RULE_NOTE_MAX),
  };
}

// ─── What an agent receives ─────────────────────────────────────────────────

/** No `<` survives, so the text can neither close nor open a tag. */
export const escaped = (text: string) => text.replace(/</g, "&lt;");

/** A rule and its reason as one sentence each. */
function sentence(rule: Pick<RuleDraft, "rule" | "why">): string {
  if (!rule.why) return rule.rule;
  const ended = /[.!?…]$/.test(rule.rule) ? rule.rule : `${rule.rule}.`;
  return `${ended} Why: ${rule.why}`;
}

/** The line an AGENTS.md gets for a rule. */
export function agentsMdLine(rule: RuleDraft): string {
  const where = rule.paths.length
    ? `In ${rule.paths.map((path) => `\`${path}\``).join(", ")}: `
    : "";
  return `- ${where}${escaped(sentence(rule))}`;
}

function block(lines: readonly string[]): string {
  return [
    `<${RULES_TAG}>`,
    "The user's standing rules, approved in Lanework. Follow them in every turn; what the user says in this conversation wins over them.",
    ...lines,
    "A sub-agent does not see these: put the ones its work needs in its prompt.",
    `</${RULES_TAG}>`,
  ].join("\n");
}

/**
 * What `agent` is given of `rules`, or null when none reaches it. The same
 * rules in the same order always give the same bytes.
 *
 * @param reads Whether the conversation has `rules_read`: rules for certain
 *   paths are then only named. Without it they are sent whole, or, when that
 *   would pass {@link RULES_SENT_MAX}, named with a line saying so.
 */
export function rulesBlock(
  rules: readonly RuleDraft[],
  agent: ConversationAgent,
  reads: boolean,
): string | null {
  const reached = rules.filter(
    (rule) => !rule.agents.length || rule.agents.includes(agent),
  );
  if (!reached.length) return null;
  const general = reached
    .filter((rule) => !rule.paths.length)
    .map((rule) => `- ${escaped(sentence(rule))}`);
  const scoped = reached.filter((rule) => rule.paths.length);
  if (!scoped.length) return block(general);
  if (!reads) {
    const whole = block([
      ...general,
      "Rules for certain paths:",
      ...scoped.map(
        (rule) => `- In ${rule.paths.join(", ")}: ${escaped(sentence(rule))}`,
      ),
    ]);
    if (whole.length <= RULES_SENT_MAX) return whole;
  }
  const counts = new Map<string, number>();
  for (const rule of scoped)
    for (const path of rule.paths)
      counts.set(path, (counts.get(path) ?? 0) + 1);
  return block([
    ...general,
    reads
      ? "These paths have rules of their own. Before you change a file there, call the lanework_control tool rules_read with the file's path:"
      : "These paths have rules of their own that did not fit here. Say so in your reply when you change a file there:",
    ...[...counts].map(
      ([path, count]) =>
        `- ${path} (${count} ${count === 1 ? "rule" : "rules"})`,
    ),
  ]);
}

/** Characters the fullest conversation is sent of `rules`. */
export function rulesUsed(rules: readonly RuleDraft[]): number {
  return Math.max(
    ...RULE_AGENTS.flatMap((agent) =>
      [true, false].map(
        (reads) => rulesBlock(rules, agent, reads)?.length ?? 0,
      ),
    ),
  );
}

/** See {@link RuleList.pathsNamedOnly}. */
export function pathsNamedOnly(rules: readonly RuleDraft[]): boolean {
  return RULE_AGENTS.some((agent) =>
    rulesBlock(rules, agent, false)?.includes("that did not fit here"),
  );
}

// ─── Paths ──────────────────────────────────────────────────────────────────

/** `text` against one path segment's pattern (`*`, `?`), without backtracking
 * over more than the last `*`. */
function segmentMatches(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let from = 0;
  while (t < text.length) {
    if (pattern[p] === "*") {
      star = p++;
      from = t;
    } else if (
      p < pattern.length &&
      (pattern[p] === "?" || pattern[p] === text[t])
    ) {
      p++;
      t++;
    } else if (star !== -1) {
      p = star + 1;
      t = ++from;
    } else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

/**
 * Whether `path` is under `pattern`. A pattern without a trailing wildcard
 * also covers what is inside it, so `src/lib` matches `src/lib/a.ts`.
 */
export function pathMatches(pattern: string, path: string): boolean {
  const patterns = pattern.split("/");
  const parts = path.replace(/^\.\//, "").split("/").filter(Boolean);
  // reach[i]: the patterns so far may have used up the first i parts.
  let reach = parts.map(() => false);
  reach = [true, ...reach];
  for (const one of patterns) {
    const next = reach.map(() => false);
    if (one === "**") {
      let open = false;
      for (let i = 0; i <= parts.length; i++) {
        open ||= reach[i] === true;
        next[i] = open;
      }
    } else
      for (let i = 0; i < parts.length; i++)
        if (reach[i] && segmentMatches(one, parts[i] as string))
          next[i + 1] = true;
    reach = next;
  }
  return reach.some(Boolean) && parts.length > 0;
}

// ─── Comparing ──────────────────────────────────────────────────────────────
//
// NOTE: Words only. It finds a passage that shares wording; it does not know
// what a sentence means. "Reply in Vietnamese" and "Answer in English" share
// no word, and a rule written in another language than its double shares none
// either. Those are the suggesting agent's to name (`conflicts`).

const STOPWORDS = new Set(
  "a an the this that these those it its is are be was were to of in on at by for from with as and or if when then than so you your we our i me my they them their do does did can may must should will would have has had always only also any all every each use using used make sure please và là của cho các những một với khi thì mà để trong trên ở được bị này đó phải nên hãy anh em tôi bạn".split(
    " ",
  ),
);
const NEGATIONS =
  /(?:^|[^\p{L}])(?:never|not|no|don['’]?t|doesn['’]?t|without|avoid|stop|không|đừng|chớ|cấm|tránh)(?=$|[^\p{L}])/iu;

function words(text: string): Set<string> {
  const found = ruleLine(text)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu);
  return new Set(
    (found ?? [])
      .filter((word) => word.length > 1 && !STOPWORDS.has(word))
      .map((word) => (/^[a-z]{4,}s$/.test(word) ? word.slice(0, -1) : word)),
  );
}

function compare(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  const smaller = Math.min(a.size, b.size);
  return {
    shared,
    /** Of the shorter one, how much the other holds. */
    overlap: smaller ? shared / smaller : 0,
    /** Of both together, how much they share. */
    alike: shared ? shared / (a.size + b.size - shared) : 0,
  };
}

/** Whether two texts say the same thing, word for word or nearly. */
export function sameRule(a: string, b: string): boolean {
  if (ruleLine(a).toLowerCase() === ruleLine(b).toLowerCase()) return true;
  // "Never run tests" is no repeat of "Run tests".
  if (NEGATIONS.test(a) !== NEGATIONS.test(b)) return false;
  const { shared, alike } = compare(words(a), words(b));
  return shared >= 2 && alike >= 0.7;
}

/**
 * Whether `next` is `past` over again: the same rule, or a rule on the same
 * subject drawn from the same words of the user.
 */
export function sameCorrection(
  next: Pick<RuleDraft, "rule" | "quote">,
  past: Pick<RuleDraft, "rule" | "quote">,
): boolean {
  if (sameRule(next.rule, past.rule)) return true;
  const quotes = compare(words(next.quote), words(past.quote));
  return (
    quotes.shared >= 3 &&
    quotes.alike >= 0.8 &&
    compare(words(next.rule), words(past.rule)).overlap >= 0.3
  );
}

/** The most matches one check lists. */
const MATCHES_MAX = 5;

/** The passages among `known` that share wording with `rule`, closest first. */
export function matchesOf(
  rule: string,
  known: readonly RuleMatch[],
): RuleMatch[] {
  const mine = words(rule);
  const seen = new Set<string>();
  return known
    .map((entry) => ({ entry, ...compare(mine, words(entry.text)) }))
    .filter(({ entry, shared, overlap }) => {
      if (shared < 2 || overlap < 0.5 || seen.has(entry.text)) return false;
      seen.add(entry.text);
      return true;
    })
    .sort((a, b) => b.shared * b.overlap - a.shared * a.overlap)
    .slice(0, MATCHES_MAX)
    .map(({ entry }) => entry);
}

/** The longest passage a match shows. */
const PASSAGE_MAX = 400;

/** A Markdown file's list items, table rows and paragraphs, one line each. */
export function passagesOf(markdown: string): string[] {
  const out: string[] = [];
  let open = "";
  const close = () => {
    const text = ruleLine(open.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""));
    if (text)
      out.push(
        text.length > PASSAGE_MAX ? `${text.slice(0, PASSAGE_MAX - 1)}…` : text,
      );
    open = "";
  };
  for (const row of markdown.split(/\r?\n/)) {
    if (!row.trim() || /^\s*(?:#|\||```)/.test(row)) {
      close();
      if (/^\s*\|/.test(row)) {
        open = row.replace(/\|/g, " ");
        close();
      }
      continue;
    }
    if (/^\s*(?:[-*+]|\d+[.)])\s/.test(row)) close();
    open += ` ${row.trim()}`;
  }
  close();
  return out;
}

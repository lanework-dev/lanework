// The rules agents are given (PD-14): the Memory screen's channels, what the
// `rules_*` tools answer, and the text each conversation starts with.
//
// - Only `rules:save` makes a rule, and only the app's own window reaches it.
//   An agent's `suggest` lands in the pending list.
// - Only `rules:export` writes an AGENTS.md, one rule per click. Nothing here
//   ever writes Claude's memory.
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import {
  agentsMdLine,
  escaped,
  matchesOf,
  parseRuleDraft,
  passagesOf,
  pathMatches,
  pathsNamedOnly,
  type Rule,
  type RuleCheck,
  type RuleList,
  type RuleMatch,
  type RuleSave,
  type RuleSaved,
  type RuleSuggested,
  type RuleSuggestion,
  type RulesReading,
  ruleChannels,
  rulesUsed,
} from "../../../shared/rules";
import { appDb } from "../app-db/db";
import { configTarget, updateConfigFile } from "../config-file";
import type { StandingRules } from "../conversation/standing-rules";
import { broadcast, handle } from "../ipc";
import * as check from "../ipc-args";
import { localDate } from "../json-file";
import { localStore } from "../projects/local-backend";
import { knownProject } from "../projects/session";
import { resolveDir } from "./claude-dir";
import { listMemory, readMemory } from "./read";
import { RulesStore } from "./rules-store";

const store = new RulesStore(appDb);

const changed = () => broadcast(ruleChannels.changed, null);

/**
 * The key `project`'s rules are filed under: its id, whichever of id and
 * slug it was named by. A local board synced to the cloud has a new id, and
 * its rules follow it.
 */
async function keyOf(project: string): Promise<string> {
  const { project: known } = await knownProject(project);
  const key = known.id ?? known.slug;
  const local = localStore()
    ?.listProjects()
    .find((entry) => entry.syncedAt && entry.cloudId === key);
  if (local && local.id !== key) store.adopt(local.id, key);
  return key;
}

// ─── What is already written ────────────────────────────────────────────────

/** The most of one instruction file that is compared. */
const FILE_MAX = 256 * 1024;

async function textOf(path: string): Promise<string> {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || info.size > FILE_MAX) return "";
  return readFile(path, "utf8").catch(() => "");
}

/** The folders a path pattern goes through before its first wildcard. */
function foldersOf(pattern: string): string[] {
  const parts = pattern.split("/");
  const wild = parts.findIndex((part) => /[*?]/.test(part));
  const fixed = wild === -1 ? parts : parts.slice(0, wild);
  return fixed.map((_, at) => fixed.slice(0, at + 1).join("/"));
}

/**
 * What a rule is compared with: the list, the project's AGENTS.md and
 * CLAUDE.md (and those on the way to its paths), and Claude's memory of it.
 *
 * @param except Rules that are the draft itself or that it replaces.
 */
async function knownPassages(
  project: string,
  key: string,
  paths: readonly string[],
  except: readonly string[],
): Promise<RuleMatch[]> {
  const rules = store
    .list(key, "active")
    .filter((rule) => !except.includes(rule.id))
    .map(
      (rule): RuleMatch => ({
        key: `rule:${rule.id}:${rule.rule}`,
        source: "rule",
        where: "",
        ruleId: rule.id,
        text: rule.rule,
      }),
    );
  const { folder, dir } = await resolveDir(project).catch(() => ({
    folder: null,
    dir: null,
  }));
  const files = folder
    ? await Promise.all(
        [...new Set(["", ...paths.flatMap(foldersOf)])]
          .flatMap((at) =>
            ["AGENTS.md", "CLAUDE.md"].map((name) =>
              at ? `${at}/${name}` : name,
            ),
          )
          .map(async (where) =>
            passagesOf(await textOf(join(folder, where))).map(
              (text): RuleMatch => ({
                key: `file:${where}:${text}`,
                source: "file",
                where,
                ruleId: null,
                text,
              }),
            ),
          ),
      )
    : [];
  const listed = dir ? await listMemory(dir).catch(() => null) : null;
  const memories = await Promise.all(
    (listed?.entries ?? []).map(async (entry) => {
      const read = await readMemory(dir as string, entry.file).catch(
        () => null,
      );
      return [
        ...(entry.description ? [entry.description] : []),
        ...passagesOf(read?.body ?? ""),
      ].map(
        (text): RuleMatch => ({
          key: `memory:${entry.file}:${text}`,
          source: "memory",
          where: entry.file,
          ruleId: null,
          text,
        }),
      );
    }),
  );
  return [...rules, ...files.flat(), ...memories.flat()];
}

async function checkOf(
  project: string,
  key: string,
  save: RuleSave,
): Promise<RuleCheck> {
  const gone = [...(save.id ? [save.id] : []), ...save.replaces];
  return {
    matches: matchesOf(
      save.draft.rule,
      await knownPassages(project, key, save.draft.paths, gone),
    ),
    used: store.usedWith(key, save.draft, gone),
  };
}

// ─── The Memory screen ──────────────────────────────────────────────────────

async function list(project: string): Promise<RuleList> {
  const key = await keyOf(project);
  const active = store.list(key, "active");
  return {
    rules: [...active, ...store.list(key, "pending")],
    used: rulesUsed(active),
    pathsNamedOnly: pathsNamedOnly(active),
  };
}

async function save(project: string, request: RuleSave): Promise<RuleSaved> {
  const key = await keyOf(project);
  const found = await checkOf(project, key, request);
  // Shown before it is saved, whatever the page asked.
  if (found.matches.some((match) => !request.seen.includes(match.key)))
    return { ok: false, reason: "matches", check: found };
  const over = store.save(key, request.id, request.draft, request.replaces);
  if (over !== null) return { ok: false, reason: "size", used: over };
  changed();
  return { ok: true };
}

/** The heading rules are written under in an AGENTS.md. */
const EXPORT_HEADING = "## Rules";

/** `text` with `line` at the end of its {@link EXPORT_HEADING} section. */
function withRule(text: string | null, line: string): string | null {
  const rows = (text ?? "").replace(/\s+$/, "").split(/\r?\n/);
  if (rows.includes(line)) return null;
  const at = rows.indexOf(EXPORT_HEADING);
  if (at === -1)
    return `${[...(text?.trim() ? [...rows, ""] : []), EXPORT_HEADING, "", line].join("\n")}\n`;
  const next = rows.findIndex((row, i) => i > at && /^#{1,2}\s/.test(row));
  let end = next === -1 ? rows.length : next;
  while (end > at + 1 && !rows[end - 1]?.trim()) end--;
  // An empty section keeps the blank line under its heading.
  rows.splice(end, 0, ...(end === at + 1 ? ["", line] : [line]));
  return `${rows.join("\n")}\n`;
}

async function exportRule(project: string, id: string): Promise<void> {
  const rule = store.find(await keyOf(project), id);
  if (rule?.status !== "active")
    throw new Error("That rule is not on the list any more.");
  const { folder } = await resolveDir(project);
  if (!folder) throw new Error("This project has no folder on this machine.");
  const path = join(folder, "AGENTS.md");
  // A link that leads out of the project is not the project's file.
  const within = relative(await realpath(folder), await configTarget(path));
  if (
    (await stat(path).catch(() => null)) &&
    (within.startsWith("..") || isAbsolute(within))
  )
    throw new Error("AGENTS.md is a link out of this project's folder.");
  await updateConfigFile(path, (text) => withRule(text, agentsMdLine(rule)));
  store.exported(id);
  changed();
}

const ids = (value: unknown, max: number, longest: number): string[] => {
  if (
    !Array.isArray(value) ||
    value.length > max ||
    value.some((entry) => typeof entry !== "string" || entry.length > longest)
  )
    throw new Error("A list is required");
  return value as string[];
};

function saveArg(value: unknown): RuleSave {
  const input = (value ?? {}) as Record<string, unknown>;
  return {
    id: input.id === null ? null : check.id(input.id),
    draft: parseRuleDraft(input.draft),
    replaces: ids(input.replaces, 50, 200),
    seen: ids(input.seen, 200, 2000),
  };
}

export function registerRules(devUrl?: string): void {
  handle(ruleChannels.list, devUrl, (args) => {
    const [project] = check.arity(args, 1);
    return list(check.slug(project));
  });
  handle(ruleChannels.check, devUrl, async (args) => {
    const [project, request] = check.arity(args, 2);
    const slug = check.slug(project);
    return checkOf(slug, await keyOf(slug), saveArg(request));
  });
  handle(ruleChannels.save, devUrl, (args) => {
    const [project, request] = check.arity(args, 2);
    return save(check.slug(project), saveArg(request));
  });
  handle(ruleChannels.dismiss, devUrl, async (args) => {
    const [project, id] = check.arity(args, 2);
    store.dismiss(await keyOf(check.slug(project)), check.id(id));
    changed();
  });
  handle(ruleChannels.export, devUrl, (args) => {
    const [project, id] = check.arity(args, 2);
    return exportRule(check.slug(project), check.id(id));
  });
}

// ─── Agents ─────────────────────────────────────────────────────────────────

/** The most waiting and dismissed rules `rules_read` lists, newest kept. */
const LISTED_MAX = 50;

/** `rules_suggest`: into the pending list, or why not. */
export async function suggestRule(
  project: string,
  suggestion: RuleSuggestion,
): Promise<RuleSuggested> {
  const answer = store.suggest(await keyOf(project), {
    ...suggestion,
    quotedOn: suggestion.quotedOn || localDate(),
  });
  if (answer.status === "waiting") changed();
  return answer;
}

/**
 * `rules_read`: the rules for one path, those for the whole project included;
 * without a path the whole list, what waits and what was turned down.
 */
export async function readRules(
  project: string,
  path?: string,
): Promise<RulesReading> {
  const key = await keyOf(project);
  const told = (rule: Rule) => ({
    rule: escaped(rule.rule),
    ...(rule.why ? { why: escaped(rule.why) } : {}),
    ...(rule.paths.length ? { paths: rule.paths } : {}),
    ...(rule.agents.length ? { agents: rule.agents } : {}),
  });
  const active = store.list(key, "active");
  if (path !== undefined)
    return {
      rules: active
        .filter(
          (rule) =>
            !rule.paths.length ||
            rule.paths.some((pattern) => pathMatches(pattern, path)),
        )
        .map(told),
    };
  const lines = (status: "pending" | "dismissed") =>
    store
      .list(key, status)
      .slice(-LISTED_MAX)
      .map((rule) => escaped(rule.rule));
  return {
    rules: active.map(told),
    waiting: lines("pending"),
    dismissed: lines("dismissed"),
  };
}

/** What the chat engines start each conversation with. */
export const standingRules: StandingRules = {
  textFor: async ({ project, agent, conversation, fresh, reads }) => {
    try {
      const had = conversation ? store.delivered(conversation) : null;
      if (had !== null || !fresh) return had;
      const text = store.blockFor(await keyOf(project), agent, reads);
      if (text && conversation) store.keep(conversation, text);
      return text;
    } catch (error) {
      console.error("Could not read the rules for a conversation", error);
      return null;
    }
  },
  keep: (conversation, text) => {
    try {
      store.keep(conversation, text);
    } catch (error) {
      console.error("Could not keep a conversation's rules", error);
    }
  },
};

/** A fork carries on `from`'s prefix, so it keeps `from`'s text. */
export function forkRules(from: string, to: string): void {
  try {
    const text = store.delivered(from);
    if (text !== null) store.keep(to, text);
  } catch (error) {
    console.error("Could not carry a conversation's rules to its fork", error);
  }
}

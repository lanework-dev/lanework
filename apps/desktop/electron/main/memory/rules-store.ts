// The rules agents are given (PD-14), in the app database's `rules` table,
// and the exact text each conversation was given, in `rule_deliveries`.
//
// NOTE: A suggestion only ever lands as `pending`. `save` is the one way to
// an active rule, and only the Memory screen's channel calls it.
//
// Nothing here imports Electron: `rules.ts` hands in the database.
import { randomUUID } from "node:crypto";
import type { ConversationAgent } from "../../../shared/conversation";
import {
  parseRuleDraft,
  RULES_PENDING_MAX,
  RULES_SENT_MAX,
  type Rule,
  type RuleDraft,
  type RuleStatus,
  type RuleSuggested,
  type RuleSuggestion,
  rulesBlock,
  rulesUsed,
  sameCorrection,
  sameRule,
} from "../../../shared/rules";
import type { SqlDatabase } from "../../local-store/driver";

/** The `project` of a rule for every project. */
const EVERYWHERE = "";

const COLUMNS =
  "id, project, status, rule, why, quote, quoted_on, paths, agents, conflicts, check_idea, exported_at, created_at";

/** A stored rule with the project it is filed under. */
type StoredRule = Rule & { project: string };

function strings(value: unknown): string[] {
  try {
    const list: unknown = JSON.parse(String(value));
    return Array.isArray(list)
      ? list.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function ruleOf(row: Record<string, unknown>): StoredRule {
  const project = String(row.project);
  return {
    id: String(row.id),
    project,
    status: String(row.status) as RuleStatus,
    rule: String(row.rule),
    why: String(row.why),
    quote: String(row.quote),
    quotedOn: String(row.quoted_on),
    everywhere: project === EVERYWHERE,
    paths: strings(row.paths),
    agents: strings(row.agents) as ConversationAgent[],
    conflicts: strings(row.conflicts),
    checkIdea: String(row.check_idea),
    exportedAt: row.exported_at === null ? null : Number(row.exported_at),
    createdAt: Number(row.created_at),
  };
}

/** Rules for every project first, then the project's, each oldest first. */
const inOrder = (a: StoredRule, b: StoredRule) =>
  Number(b.everywhere) - Number(a.everywhere) ||
  a.createdAt - b.createdAt ||
  (a.id < b.id ? -1 : 1);

export class RulesStore {
  constructor(
    private readonly db: () => SqlDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  /** Every row `project` sees: its own and those for every project. */
  private seenBy(project: string): StoredRule[] {
    return this.db()
      .prepare(`SELECT ${COLUMNS} FROM rules WHERE project IN (?, '')`)
      .all(project)
      .map(ruleOf)
      .sort(inOrder);
  }

  /** `project`'s rules, suggestions and dismissed ones, as it sees them. */
  list(project: string, status: RuleStatus): Rule[] {
    return this.seenBy(project).filter((rule) => rule.status === status);
  }

  /**
   * Take a suggestion, unless the list has it, or the user turned it down.
   *
   * @throws When the project already has {@link RULES_PENDING_MAX} waiting.
   */
  suggest(project: string, suggestion: RuleSuggestion): RuleSuggested {
    const known = this.seenBy(project);
    const past = known.find(
      (rule) => rule.status === "dismissed" && sameCorrection(suggestion, rule),
    );
    if (past)
      return {
        status: "dismissed",
        note: `The user turned this down before ("${past.rule}"). Do not suggest it again.`,
      };
    const same = known.find(
      (rule) =>
        rule.status !== "dismissed" && sameRule(suggestion.rule, rule.rule),
    );
    if (same)
      return {
        status: "known",
        note:
          same.status === "active"
            ? `Already a rule: "${same.rule}".`
            : `Already waiting for the user: "${same.rule}".`,
      };
    if (
      known.filter((rule) => rule.status === "pending").length >=
      RULES_PENDING_MAX
    )
      throw new Error(
        `${RULES_PENDING_MAX} suggestions already wait for the user. Ask them to go through those in Settings, Memory first.`,
      );
    this.insert(project, suggestion, "pending", suggestion);
    return {
      status: "waiting",
      note: "Waiting for the user in Settings, Memory. It is not a rule until they approve it: do not say it was added.",
    };
  }

  private insert(
    project: string,
    draft: RuleDraft,
    status: RuleStatus,
    extra: { conflicts: string[]; checkIdea: string } = {
      conflicts: [],
      checkIdea: "",
    },
  ): void {
    const at = this.now();
    this.db()
      .prepare(
        "INSERT INTO rules (id, project, status, rule, why, quote, quoted_on, paths, agents, conflicts, check_idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        randomUUID(),
        draft.everywhere ? EVERYWHERE : project,
        status,
        draft.rule,
        draft.why,
        draft.quote,
        draft.quotedOn,
        JSON.stringify(draft.paths),
        JSON.stringify(draft.agents),
        JSON.stringify(extra.conflicts),
        extra.checkIdea,
        at,
        at,
      );
  }

  /** The rule `project` sees by `id`; null for none or a dismissed one. */
  find(project: string, id: string): Rule | null {
    return (
      this.seenBy(project).find(
        (rule) => rule.id === id && rule.status !== "dismissed",
      ) ?? null
    );
  }

  /**
   * Characters the fullest conversation of any project would be sent once
   * `draft` is a rule in place of `gone`.
   */
  usedWith(project: string, draft: RuleDraft, gone: readonly string[]): number {
    const active = this.db()
      .prepare(`SELECT ${COLUMNS} FROM rules WHERE status = 'active'`)
      .all()
      .map(ruleOf)
      .filter((rule) => !gone.includes(rule.id));
    // A rule for every project counts in each one's list.
    const projects = draft.everywhere
      ? [...new Set([project, ...active.map((rule) => rule.project)])]
      : [project];
    return Math.max(
      ...projects.map((one) =>
        rulesUsed([
          ...active.filter((rule) => rule.everywhere || rule.project === one),
          draft,
        ]),
      ),
    );
  }

  /**
   * Make `draft` an active rule: a new one, an edit of `id`, or suggestion
   * `id` approved. `replaces` are dismissed with it.
   *
   * @returns The characters it would take when that passes
   *   {@link RULES_SENT_MAX}, and nothing is saved; else null.
   * @throws When `id` or one of `replaces` is not on the list any more.
   */
  save(
    project: string,
    id: string | null,
    value: RuleDraft,
    replaces: readonly string[],
  ): number | null {
    const draft = parseRuleDraft(value);
    for (const one of [...(id ? [id] : []), ...replaces])
      if (!this.find(project, one))
        throw new Error("That rule is not on the list any more.");
    const used = this.usedWith(project, draft, [
      ...(id ? [id] : []),
      ...replaces,
    ]);
    if (used > RULES_SENT_MAX) return used;
    const db = this.db();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const one of replaces) if (one !== id) this.setDismissed(one);
      if (id)
        db.prepare(
          "UPDATE rules SET project = ?, status = 'active', rule = ?, why = ?, quote = ?, quoted_on = ?, paths = ?, agents = ?, updated_at = ? WHERE id = ?",
        ).run(
          draft.everywhere ? EVERYWHERE : project,
          draft.rule,
          draft.why,
          draft.quote,
          draft.quotedOn,
          JSON.stringify(draft.paths),
          JSON.stringify(draft.agents),
          this.now(),
          id,
        );
      else this.insert(project, draft, "active");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return null;
  }

  private setDismissed(id: string): void {
    this.db()
      .prepare(
        "UPDATE rules SET status = 'dismissed', updated_at = ? WHERE id = ?",
      )
      .run(this.now(), id);
  }

  /**
   * Turn a suggestion down or take a rule off the list. The row stays, so
   * the same rule is not suggested again.
   */
  dismiss(project: string, id: string): void {
    if (this.find(project, id)) this.setDismissed(id);
  }

  /** Note that a rule was written to an AGENTS.md. */
  exported(id: string): void {
    this.db()
      .prepare("UPDATE rules SET exported_at = ? WHERE id = ?")
      .run(this.now(), id);
  }

  /** File what a local board kept under its old id under its cloud one. */
  adopt(from: string, to: string): void {
    this.db()
      .prepare("UPDATE rules SET project = ? WHERE project = ?")
      .run(to, from);
  }

  // ── Deliveries ──

  /** The text `conversation` was given when it started; null for none. */
  delivered(conversation: string): string | null {
    const row = this.db()
      .prepare("SELECT text FROM rule_deliveries WHERE conversation = ?")
      .get(conversation);
    return row ? String(row.text) : null;
  }

  /** Keep what `conversation` is given, for good: the first text stands. */
  keep(conversation: string, text: string): void {
    this.db()
      .prepare(
        "INSERT INTO rule_deliveries (conversation, text, created_at) VALUES (?, ?, ?) ON CONFLICT (conversation) DO NOTHING",
      )
      .run(conversation, text, this.now());
  }

  /** What a conversation of `project` starting now on `agent` is given. */
  blockFor(
    project: string,
    agent: ConversationAgent,
    reads: boolean,
  ): string | null {
    return rulesBlock(this.list(project, "active"), agent, reads);
  }
}

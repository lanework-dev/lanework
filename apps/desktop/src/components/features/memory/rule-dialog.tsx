import { useEffect, useId, useState } from "react";
import { AGENT_LABELS } from "#/../shared/conversation";
import {
  RULE_AGENTS,
  RULE_MAX,
  RULE_WHY_MAX,
  RULES_SENT_MAX,
  type Rule,
  type RuleCheck,
  type RuleDraft,
  type RuleMatch,
  type RuleSave,
} from "#/../shared/rules";
import { SegmentedControl } from "#/components/shared/common/segmented-control";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import { Textarea } from "#/components/ui/textarea";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import { desktopSurface } from "#/server/desktop";

/** How long typing rests before the draft is compared again. */
const CHECK_DELAY_MS = 300;

const EMPTY: RuleDraft = {
  rule: "",
  why: "",
  quote: "",
  quotedOn: "",
  everywhere: false,
  paths: [],
  agents: [],
};

const whereOf = (match: RuleMatch) =>
  match.source === "memory" ? `Claude's memory, ${match.where}` : match.where;

/** One thing already written, beside the new rule. */
function Known({
  label,
  text,
  replaced,
  onReplace,
}: {
  label: string;
  text: string;
  /** Set for a rule of the list, which the new one can take the place of. */
  replaced?: boolean;
  onReplace?: (on: boolean) => void;
}) {
  return (
    <li className="border-border flex flex-col gap-1 rounded-md border px-2.5 py-2">
      <span className="text-muted-foreground break-all">{label}</span>
      <span
        className={cn(
          "[overflow-wrap:anywhere]",
          replaced && "text-muted-foreground line-through",
        )}
      >
        {text}
      </span>
      {onReplace && (
        // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is inside.
        <label className="mt-0.5 flex w-fit cursor-pointer items-center gap-1.5">
          <Checkbox
            checked={replaced}
            onCheckedChange={(on) => onReplace(on === true)}
          />
          Replace it
        </label>
      )}
    </li>
  );
}

/**
 * Write, edit or approve one rule (PD-14). What it overlaps or contradicts
 * stands beside it before it is saved, and nothing is saved past the size
 * limit: the user picks which rules it replaces instead.
 *
 * Mount it anew for each rule (a `key`): its fields are seeded once.
 */
export function RuleDialog({
  slug,
  rule,
  rules,
  onClose,
}: {
  slug: string;
  /** The rule or suggestion to open; null for a new one. */
  rule: Rule | null;
  /** The active rules, to replace when there is no room. */
  rules: readonly Rule[];
  onClose: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<RuleDraft>(() =>
    rule
      ? {
          rule: rule.rule,
          why: rule.why,
          quote: rule.quote,
          quotedOn: rule.quotedOn,
          everywhere: rule.everywhere,
          paths: rule.paths,
          agents: rule.agents,
        }
      : EMPTY,
  );
  const [paths, setPaths] = useState(() => draft.paths.join(", "));
  const [replaces, setReplaces] = useState<string[]>([]);
  const [check, setCheck] = useState<RuleCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const request: RuleSave = {
    id: rule?.id ?? null,
    draft: {
      ...draft,
      paths: paths
        .split(",")
        .map((path) => path.trim())
        .filter(Boolean),
    },
    replaces,
    seen: check?.matches.map((match) => match.key) ?? [],
  };
  // The check depends on the draft and what it replaces, not on `seen`.
  const asked = JSON.stringify({ ...request, seen: [] });
  useEffect(() => {
    const next = JSON.parse(asked) as RuleSave;
    if (!next.draft.rule.trim()) {
      setCheck(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      desktopSurface("rules")
        .check(slug, next)
        // A field still being typed (half a path) is told on save.
        .then((found) => live && setCheck(found))
        .catch(() => {});
    }, CHECK_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [asked, slug]);

  const set = (change: Partial<RuleDraft>) =>
    setDraft((now) => ({ ...now, ...change }));
  const over = (check?.used ?? 0) > RULES_SENT_MAX;
  const matched = check?.matches ?? [];
  // A replaced rule stays in view, so it can be put back. Without room, any
  // rule may make some.
  const listed = rules.filter(
    (entry) =>
      entry.id !== rule?.id &&
      (over ||
        replaces.includes(entry.id) ||
        matched.some((match) => match.ruleId === entry.id)),
  );
  const passages = matched.filter((match) => match.source !== "rule");
  const named = rule?.conflicts ?? [];
  const beside = listed.length + passages.length + named.length > 0;
  const suggestion = rule?.status === "pending";

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const saved = await desktopSurface("rules").save(slug, request);
      if (saved.ok) return onClose();
      if (saved.reason === "matches") setCheck(saved.check);
      else setCheck({ matches: matched, used: saved.used });
    } catch (failure) {
      setError(ipcMessage(failure, "Could not save the rule."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={cn(
          "flex max-h-[85vh] flex-col",
          beside ? "sm:max-w-3xl" : "sm:max-w-lg",
        )}
      >
        <DialogHeader>
          <DialogTitle>
            {suggestion ? "Approve a rule" : rule ? "Edit rule" : "New rule"}
          </DialogTitle>
          <DialogDescription>
            Agents get it from their next conversation on.
          </DialogDescription>
        </DialogHeader>
        <form
          id={id}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
          // Only the fields scroll: why it cannot be saved stays in view.
          className={cn(
            "-mx-4 grid min-h-0 gap-4 overflow-y-auto px-4 py-1",
            beside && "sm:grid-cols-2",
          )}
        >
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={`${id}-rule`}>Rule</label>
              <Textarea
                id={`${id}-rule`}
                value={draft.rule}
                maxLength={RULE_MAX}
                placeholder="Never run the tests unless I ask."
                onChange={(event) => set({ rule: event.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${id}-why`}>Why</label>
              <Input
                id={`${id}-why`}
                value={draft.why}
                maxLength={RULE_WHY_MAX}
                onChange={(event) => set({ why: event.target.value })}
              />
            </div>
            {draft.quote && (
              <blockquote className="text-muted-foreground border-border border-l-2 pl-2.5 [overflow-wrap:anywhere]">
                “{draft.quote}”
                {draft.quotedOn && (
                  <span className="ml-2 tabular-nums">{draft.quotedOn}</span>
                )}
              </blockquote>
            )}
            <SegmentedControl
              label="Projects"
              value={draft.everywhere ? "all" : "one"}
              onChange={(value) => set({ everywhere: value === "all" })}
              options={[
                { value: "one", label: "This project" },
                { value: "all", label: "All projects" },
              ]}
            />
            <div className="flex flex-col gap-1">
              <label htmlFor={`${id}-paths`}>Only for these paths</label>
              <Input
                id={`${id}-paths`}
                value={paths}
                placeholder="src/ui/**, docs/*.md"
                className="font-mono"
                onChange={(event) => setPaths(event.target.value)}
              />
            </div>
            <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
              <legend className="mb-1">Agents</legend>
              {RULE_AGENTS.map((agent) => (
                // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is inside.
                <label
                  key={agent}
                  className="flex cursor-pointer items-center gap-1.5"
                >
                  <Checkbox
                    checked={
                      !draft.agents.length || draft.agents.includes(agent)
                    }
                    onCheckedChange={(on) => {
                      const now = draft.agents.length
                        ? draft.agents
                        : [...RULE_AGENTS];
                      const next = RULE_AGENTS.filter((one) =>
                        one === agent ? on === true : now.includes(one),
                      );
                      // The last one stays: a rule reaches someone.
                      if (next.length)
                        set({
                          agents:
                            next.length === RULE_AGENTS.length ? [] : next,
                        });
                    }}
                  />
                  {AGENT_LABELS[agent]}
                </label>
              ))}
            </fieldset>
          </div>
          {beside && (
            <section
              aria-label="Already written"
              className="flex min-w-0 flex-col gap-2"
            >
              <h3>Already written</h3>
              <ul className="flex flex-col gap-2">
                {named.map((text) => (
                  <Known key={text} label="The agent says" text={text} />
                ))}
                {listed.map((entry) => (
                  <Known
                    key={entry.id}
                    label={entry.everywhere ? "Rule, all projects" : "Rule"}
                    text={entry.rule}
                    replaced={replaces.includes(entry.id)}
                    onReplace={(on) =>
                      setReplaces((now) =>
                        on
                          ? [...now, entry.id]
                          : now.filter((one) => one !== entry.id),
                      )
                    }
                  />
                ))}
                {passages.map((match) => (
                  <Known
                    key={match.key}
                    label={whereOf(match)}
                    text={match.text}
                  />
                ))}
              </ul>
            </section>
          )}
        </form>
        {over && (
          <p role="alert" className="text-destructive">
            {check?.used.toLocaleString()} of {RULES_SENT_MAX.toLocaleString()}{" "}
            characters. Shorten this rule, or pick the ones it replaces.
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={id}
            disabled={busy || over || !draft.rule.trim()}
          >
            {suggestion ? "Approve" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import {
  Add01Icon,
  Cancel01Icon,
  Edit02Icon,
  FileExportIcon,
  TaskDaily01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { AGENT_LABELS } from "#/../shared/conversation";
import { agentsMdLine, RULES_SENT_MAX, type Rule } from "#/../shared/rules";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { MemoryMessage } from "#/components/shared/memory/memory-message";
import { BackToList } from "#/components/shared/navigation/list-detail";
import { Badge } from "#/components/ui/badge";
import { Button, buttonVariants } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { ipcMessage } from "#/lib/ipc-error";
import { cn } from "#/lib/utils";
import { desktopSurface } from "#/server/desktop";
import { useRules } from "#/stores/rules";
import { RuleDialog } from "./rule-dialog";

/** An icon button whose name shows on hover. */
function Action({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: IconSvgElement;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            className="text-muted-foreground"
            onClick={onClick}
          />
        }
      >
        <HugeiconsIcon icon={icon} strokeWidth={1.8} aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** One rule or suggestion; its text is an agent's, so it is only ever text. */
function RuleRow({ rule, children }: { rule: Rule; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
      <div className="flex min-w-[min(100%,14rem)] flex-1 flex-col gap-1 text-xs/relaxed [overflow-wrap:anywhere]">
        <p className="text-[length:calc(13px*var(--lw-font-scale,1))]">
          {rule.rule}
        </p>
        {rule.why && <p className="text-muted-foreground">{rule.why}</p>}
        {rule.quote && (
          <p className="text-muted-foreground">
            “{rule.quote}”
            {rule.quotedOn && (
              <span className="ml-2 whitespace-nowrap tabular-nums">
                {rule.quotedOn}
              </span>
            )}
          </p>
        )}
        {(rule.paths.length > 0 || rule.agents.length > 0) && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {rule.paths.map((path) => (
              <Badge
                key={path}
                variant="outline"
                className="h-auto max-w-full font-mono [line-height:calc(14px*var(--lw-font-scale,1))] whitespace-normal"
              >
                {path}
              </Badge>
            ))}
            {rule.agents.map((agent) => (
              <Badge key={agent} variant="secondary">
                {AGENT_LABELS[agent]}
              </Badge>
            ))}
          </div>
        )}
      </div>
      {/* Under the text when both do not fit side by side. */}
      <div className="ml-auto flex shrink-0 items-center gap-1 self-center">
        {children}
      </div>
    </li>
  );
}

function Group({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section aria-label={name} className="flex flex-col">
      <h2 className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] font-medium tracking-wide uppercase">
        {name}
      </h2>
      <ul className="divide-border flex flex-col divide-y">{children}</ul>
    </section>
  );
}

/** What the open dialog is about. */
type Open =
  | { kind: "edit"; rule: Rule | null }
  | { kind: "export"; rule: Rule }
  | { kind: "remove"; rule: Rule };

/**
 * The rules every agent is given (PD-14): what waits for an answer first,
 * then the rules for every project and this one's.
 */
export function RulesView({ slug }: { slug: string }) {
  const list = useRules((state) => (state.slug === slug ? state.list : null));
  const failed = useRules((state) =>
    state.slug === slug ? state.error : null,
  );
  const [open, setOpen] = useState<Open | null>(null);
  const [error, setError] = useState<string | null>(null);

  const active = list?.rules.filter((rule) => rule.status === "active") ?? [];
  const pending = list?.rules.filter((rule) => rule.status === "pending") ?? [];
  const add = () => setOpen({ kind: "edit", rule: null });

  /** Run a one-click change; what it throws shows above the list. */
  async function change(work: () => Promise<unknown>) {
    setError(null);
    try {
      await work();
      return true;
    } catch (failure) {
      setError(ipcMessage(failure, "That did not work. Try again."));
      return false;
    }
  }

  /** Approve as suggested; anything to look at first opens the dialog. */
  const approve = (rule: Rule) =>
    void change(async () => {
      const saved = rule.conflicts.length
        ? null
        : await desktopSurface("rules").save(slug, {
            id: rule.id,
            draft: rule,
            replaces: [],
            seen: [],
          });
      if (!saved?.ok) setOpen({ kind: "edit", rule });
    });

  const row = (rule: Rule) => (
    <RuleRow key={rule.id} rule={rule}>
      <Action
        label="Edit"
        icon={Edit02Icon}
        onClick={() => setOpen({ kind: "edit", rule })}
      />
      <Action
        label={
          rule.exportedAt === null ? "Add to AGENTS.md" : "Added to AGENTS.md"
        }
        icon={FileExportIcon}
        onClick={() => setOpen({ kind: "export", rule })}
      />
      <Action
        label="Remove"
        icon={Cancel01Icon}
        onClick={() => setOpen({ kind: "remove", rule })}
      />
    </RuleRow>
  );
  const shared = active.filter((rule) => rule.everywhere);
  const own = active.filter((rule) => !rule.everywhere);

  return (
    <section
      aria-label="Rules"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="window-drag-region border-sidebar-border flex h-11 shrink-0 items-center gap-3 border-b ps-6 pe-4">
        <BackToList className="-ml-3" />
        <h1 className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
          Rules
        </h1>
        {list && list.used > 0 && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  data-testid="rules-used"
                  className={cn(
                    "text-muted-foreground text-xs tabular-nums",
                    list.used > RULES_SENT_MAX && "text-destructive",
                  )}
                />
              }
            >
              {list.used.toLocaleString()} of {RULES_SENT_MAX.toLocaleString()}
            </TooltipTrigger>
            <TooltipContent>
              Characters sent once, when a conversation starts
            </TooltipContent>
          </Tooltip>
        )}
        <Button
          variant="outline"
          size="sm"
          className="ml-auto shrink-0"
          onClick={add}
        >
          <HugeiconsIcon icon={Add01Icon} strokeWidth={1.8} aria-hidden />
          Add rule
        </Button>
      </header>
      {error && (
        <p role="alert" className="text-destructive px-6 pt-3 text-xs">
          {error}
        </p>
      )}
      {!list ? (
        failed ? (
          <MemoryMessage
            alert
            title="The rules could not be read"
            description={failed}
          />
        ) : (
          <ListSkeleton label="Reading rules" />
        )
      ) : list.rules.length ? (
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
          {pending.length > 0 && (
            <Group name="Suggested">
              {pending.map((rule) => (
                <RuleRow key={rule.id} rule={rule}>
                  {rule.checkIdea && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Link
                            to="/w/$slug/issues/new"
                            params={{ slug }}
                            search={{
                              title: `Check: ${rule.rule}`.slice(0, 200),
                              body: `${rule.checkIdea}\n\nInstead of the rule: ${rule.rule}${rule.why ? `\nWhy: ${rule.why}` : ""}`,
                            }}
                            className={buttonVariants({
                              variant: "ghost",
                              size: "sm",
                            })}
                          />
                        }
                      >
                        <HugeiconsIcon
                          icon={TaskDaily01Icon}
                          strokeWidth={1.8}
                          aria-hidden="true"
                        />
                        Make it a check
                      </TooltipTrigger>
                      <TooltipContent>{rule.checkIdea}</TooltipContent>
                    </Tooltip>
                  )}
                  <Button size="sm" onClick={() => approve(rule)}>
                    Approve
                  </Button>
                  <Action
                    label="Edit"
                    icon={Edit02Icon}
                    onClick={() => setOpen({ kind: "edit", rule })}
                  />
                  <Action
                    label="Dismiss, and never suggest it again"
                    icon={Cancel01Icon}
                    onClick={() =>
                      void change(() =>
                        desktopSurface("rules").dismiss(slug, rule.id),
                      )
                    }
                  />
                </RuleRow>
              ))}
            </Group>
          )}
          {shared.length > 0 && (
            <Group name="All projects">{shared.map(row)}</Group>
          )}
          {own.length > 0 && <Group name="This project">{own.map(row)}</Group>}
          {list.pathsNamedOnly && (
            <p className="text-muted-foreground text-xs">
              The rules for certain paths are too long to send whole. OpenCode
              chats and orchestration workers get only the paths.
            </p>
          )}
        </div>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HugeiconsIcon icon={TaskDaily01Icon} strokeWidth={1.8} />
            </EmptyMedia>
            <EmptyTitle>No rules yet</EmptyTitle>
            <EmptyDescription>
              Every agent is given these when a conversation starts. Add one, or
              ask an agent to suggest rules from your chat.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" onClick={add}>
              Add rule
            </Button>
          </EmptyContent>
        </Empty>
      )}
      {open?.kind === "edit" && (
        <RuleDialog
          key={open.rule?.id ?? "new"}
          slug={slug}
          rule={open.rule}
          rules={active}
          onClose={() => setOpen(null)}
        />
      )}
      {open && open.kind !== "edit" && (
        <Dialog open onOpenChange={(next) => !next && setOpen(null)}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {open.kind === "export"
                  ? "Add to AGENTS.md"
                  : "Remove this rule?"}
              </DialogTitle>
              <DialogDescription>
                {open.kind === "export"
                  ? "Written under “Rules” in this project's folder and not committed. The rule stays on this list."
                  : "Agents will not suggest it again. You can add it back yourself."}
              </DialogDescription>
            </DialogHeader>
            <pre className="bg-muted/50 max-h-60 overflow-auto rounded-md px-3 py-2 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">
              {open.kind === "export"
                ? agentsMdLine(open.rule)
                : open.rule.rule}
            </pre>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(null)}>
                Cancel
              </Button>
              <Button
                variant={open.kind === "remove" ? "destructive" : "default"}
                onClick={() => {
                  const { kind, rule } = open;
                  setOpen(null);
                  void change(() =>
                    kind === "export"
                      ? desktopSurface("rules").export(slug, rule.id)
                      : desktopSurface("rules").dismiss(slug, rule.id),
                  );
                }}
              >
                {open.kind === "export" ? "Add" : "Remove"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

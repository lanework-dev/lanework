import { ArrowDown01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useState } from "react";
import {
  type ComposerSettings,
  EFFORT_LABELS,
  effortFor,
  modelName,
  type SessionTokens,
} from "#/../shared/conversation";
import type { HarnessAgent } from "#/../shared/harness";
import {
  type AgentSession,
  type AgentSubagent,
  isTerminalAgent,
} from "#/../shared/terminal";
import {
  ACTIVITY_SMALL,
  ActivityLine,
  AgentStateMark,
  CardCount,
  RunTime,
  StepText,
  SubagentLine,
  SubagentRows,
  shownSubagents,
  TreeBranch,
  useActivityOf,
} from "#/components/shared/agents/activity-row";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import {
  backgroundCue,
  TASK_KIND_ICONS,
  taskLabel,
  taskStatusText,
  workflowCounts,
} from "#/components/shared/agents/background-tasks.utils";
import type { StatusTone } from "#/components/shared/agents/status-ping";
import { useBackgroundTasks } from "#/components/shared/agents/use-background-tasks";
import { Spinner } from "#/components/shared/common/spinner";
import { useModels } from "#/components/shared/conversation/composer.models";
import {
  TOKENS_ICON,
  TokenBreakdown,
  TokenTotal,
  tokenTotalText,
} from "#/components/shared/conversation/token-total";
import {
  type SessionFacts,
  useSessionFacts,
} from "#/components/shared/conversation/use-session-facts";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { addTokens } from "#/lib/session-cost";
import { cn } from "#/lib/utils";
import { subagentKey, useAgentSessions } from "#/stores/agent-sessions";
import { useSidePane } from "#/stores/side-pane";
import { useConductorSessions } from "./conductor-sessions.list";

interface CapsuleRow {
  key: string;
  label: string;
  /** The right-hand value: a kind, a status. */
  value: string;
  running: boolean;
  icon: ReactNode;
  onOpen?: () => void;
}

/**
 * The model and its effort as the composer's pill names them: `Sonnet 5.5
 * Medium`, after the agent's mark where the row does not lead with it.
 * Nothing until the settings are read.
 */
function ModelDetail({
  agent,
  settings,
}: {
  agent?: HarnessAgent;
  settings: ComposerSettings | null;
}) {
  const effort = settings ? effortFor(settings.model, settings.effort) : null;
  if (!agent && !settings) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {agent && (
        <AgentMark kind={agent} className="size-3 shrink-0 opacity-60" />
      )}
      {settings && <span>{modelName(settings.model) ?? settings.model}</span>}
      {effort && <span className="opacity-70">{EFFORT_LABELS[effort]}</span>}
    </span>
  );
}

/** Where a session the conductor started stands, as its row's mark says. */
function sessionStatus(
  activity: string,
  background: number,
): { tone: StatusTone; text: string } {
  if (activity === "awaiting")
    return { tone: "awaiting", text: "Waiting for you" };
  if (activity === "working") return { tone: "working", text: "Working" };
  // Its turn ended, but a job it left is still going.
  if (background > 0)
    return {
      tone: "running",
      text: `Turn ended, ${background} background ${background === 1 ? "job" : "jobs"} running`,
    };
  return { tone: "done", text: "Done" };
}

/** Where a row's branch stands: the guide is under the capsule's own mark. */
const BRANCH = "-start-[13px] w-[19px]";

/**
 * One session the conductor started: its title, time and card, what it does
 * now, and its running sub-agents under it (FE-299).
 *
 * Its model and tokens are beside the title where there is room, and always
 * in the row's tooltip.
 */
function SessionRow({
  slug,
  project,
  session,
  activity,
  background,
  facts,
}: {
  slug: string;
  project: string;
  session: AgentSession;
  activity: string;
  background: number;
  facts: SessionFacts | undefined;
}) {
  const { tone, text } = sessionStatus(activity, background);
  const running = activity !== "idle";
  const now = useActivityOf(project, running ? session.id : null);
  const live = useAgentSessions((state) => state.live);
  const settings = facts?.settings ?? null;
  const tokens = facts?.tokens ?? null;
  const open = () =>
    useSidePane.getState().openConversation({
      slug,
      id: session.id,
      title: session.title,
    });
  const subs = running
    ? shownSubagents(
        now?.subagents,
        session.subagents.map((sub) => ({
          ...sub,
          working: live[subagentKey(session, sub)] ?? sub.working,
        })),
      )
    : [];
  return (
    <li className="relative">
      <TreeBranch className={BRANCH} />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={open}
              className="hover:bg-foreground/[0.04] flex w-full min-w-0 rounded-md px-1.5 py-1 text-left text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors"
            />
          }
        >
          <ActivityLine
            lead={
              <>
                <AgentStateMark
                  kind={session.agent}
                  tone={tone}
                  className="ring-card"
                />
                <span className="sr-only">{text}</span>
              </>
            }
            stem={subs.length > 0}
            title={session.title}
            muted={!running && background === 0}
            facts={
              <>
                <span
                  className={cn(
                    "text-muted-foreground hidden shrink-0 items-center gap-2 tabular-nums @2xl/capsule:flex",
                    ACTIVITY_SMALL,
                  )}
                >
                  <ModelDetail settings={settings} />
                  {tokens && (
                    <span className="flex items-center gap-0.5">
                      <HugeiconsIcon
                        icon={TOKENS_ICON}
                        className="size-3 shrink-0 opacity-70"
                        strokeWidth={1.8}
                        aria-hidden="true"
                      />
                      {tokenTotalText(tokens)}
                    </span>
                  )}
                </span>
                {now && <RunTime since={now.since} />}
                {running && (
                  <CardCount
                    project={project}
                    session={session}
                    card={session.card}
                  />
                )}
              </>
            }
            under={
              activity === "awaiting" ? (
                <span className="text-destructive font-medium">{text}</span>
              ) : (
                now?.step && <StepText step={now.step} />
              )
            }
          />
        </TooltipTrigger>
        <TooltipContent side="left" className="flex-col items-start gap-1.5">
          <span className="font-medium">{session.title}</span>
          <span>{text}</span>
          <ModelDetail agent={session.agent} settings={settings} />
          {tokens && <TokenBreakdown tokens={tokens} />}
        </TooltipContent>
      </Tooltip>
      <SubagentRows
        subs={subs}
        kind={session.agent}
        ring="ring-card"
        onOpen={(sub) => {
          // Until the stream names its transcript, its session shows it.
          if (!sub.agent || !isTerminalAgent(session.agent)) return open();
          useSidePane.getState().openSubagent({
            slug,
            conversation: session.id,
            sub: sub.agent,
            agent: session.agent,
            title: sub.title,
          });
        }}
      />
    </li>
  );
}

/** One running sub-agent of this chat, with what the stream says of it. */
function SubagentRow({
  project,
  conversation,
  kind,
  sub,
  onOpen,
}: {
  project: string;
  conversation: string;
  kind: HarnessAgent;
  sub: AgentSubagent;
  onOpen: () => void;
}) {
  // NOTE: By its transcript's id once the stream named it, else by the title
  // its call gave it, which the listing reads too.
  const told = useActivityOf(project, conversation)?.subagents.find((entry) =>
    entry.agent ? entry.agent === sub.id : entry.title === sub.title,
  );
  return (
    <li className="relative">
      <TreeBranch className={BRANCH} />
      <button
        type="button"
        onClick={onOpen}
        className="hover:bg-foreground/[0.04] flex w-full min-w-0 rounded-md px-1.5 py-1 text-left text-[length:calc(13px*var(--lw-font-scale,1))] transition-colors"
      >
        <SubagentLine
          kind={kind}
          ring="ring-card"
          sub={{
            id: sub.id,
            agent: sub.id,
            title: sub.title,
            type: sub.type,
            since: told?.since ?? null,
            step: told?.step ?? null,
          }}
        />
      </button>
    </li>
  );
}

/** Still going: the spinner; its count is the capsule's `meta`. Done: a tick. */
function CapsuleMark({ running }: { running: boolean }) {
  if (running)
    return (
      <span className="grid size-5 shrink-0 place-items-center">
        <Spinner className="size-3.5" />
      </span>
    );
  return (
    <span
      aria-hidden="true"
      className="bg-tone-emerald text-background grid size-5 shrink-0 place-items-center rounded-full"
    >
      <HugeiconsIcon icon={Tick02Icon} className="size-3" strokeWidth={3} />
    </span>
  );
}

/**
 * One group of jobs: a mark, its name, a count, Completed once none runs, and
 * its rows under a fold.
 */
function Capsule({
  title,
  meta,
  aside,
  rows,
  drawn,
  running: going,
}: {
  title: string;
  meta: ReactNode;
  /** Beside the count: what the rows add up to, such as their tokens. */
  aside?: ReactNode;
  rows: CapsuleRow[];
  /** List items before `rows`, for a kind with a row of its own. */
  drawn?: ReactNode;
  /** How many are going, when the rows alone do not say; else theirs. */
  running?: number;
}) {
  const running = going ?? rows.filter((row) => row.running).length;
  const [choice, setChoice] = useState<boolean | null>(null);
  // Open while one runs, unless the reader said otherwise.
  const open = choice ?? running > 0;
  if (running === 0) return null;
  return (
    <section
      aria-label={title}
      className="bg-card border-border @container/capsule rounded-xl border shadow-xs"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setChoice(!open)}
        className="flex h-10 w-full min-w-0 items-center gap-2.5 px-3 text-left"
      >
        <CapsuleMark running={running > 0} />
        <span className="min-w-0 flex-1 truncate text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
          {title}
        </span>
        {aside}
        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
          {meta}
        </span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          className={cn(
            "text-muted-foreground size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
            open && "rotate-180",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
      </button>
      {open && (
        <ul className="ms-[21px] me-3 mb-2.5 flex flex-col ps-[13px]">
          {drawn}
          {rows.map((row) => (
            <li key={row.key} className="relative">
              <TreeBranch className={BRANCH} />
              <button
                type="button"
                disabled={!row.onOpen}
                onClick={row.onOpen}
                className="hover:bg-foreground/[0.04] flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-[length:calc(13px*var(--lw-font-scale,1))] disabled:pointer-events-none"
              >
                <span className="grid w-4 shrink-0 place-items-center">
                  {row.icon}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    row.running ? "text-breathe" : "text-muted-foreground",
                  )}
                >
                  {row.label}
                </span>
                <span className="text-muted-foreground shrink-0 font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
                  {row.value}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * What the conversation has going besides its own turn, as capsules above the
 * composer.
 *
 * Its sub-agents, background shells and monitors, and each workflow run with
 * its agents (FE-01/D3): the ones still running, and those of the current
 * prompt once done. Hidden when there are none.
 *
 * On a conductor's chat, also the sessions it started (FE-128) while one
 * works or waits, or that ended since the last prompt: this keeps them in
 * sight under the conversation, not only in the Sessions panel.
 */
export function JobCapsules({
  slug,
  project,
  session,
  since,
  conductor = null,
}: {
  slug: string;
  project: string;
  session: AgentSession | undefined;
  /** The conductor whose chat this is, by id; null on any other chat. */
  conductor?: string | null;
  /** When the last prompt was sent, ISO: older finished jobs are not shown. */
  since: string | null;
}) {
  const live = useAgentSessions((state) => state.live);
  const { sessions: started } = useConductorSessions(project, conductor);
  // Labels for Codex's and OpenCode's models, as the composer reads them.
  useModels();
  // Each session's place, as first seen: the listing puts the last one
  // written to first, and rows one follows must not trade places.
  const [places] = useState(() => new Map<string, number>());
  const launched = started.filter(
    (entry) =>
      entry.activity !== "idle" ||
      entry.background > 0 ||
      (since !== null && entry.session.updatedAt >= since),
  );
  for (const {
    session: { id },
  } of launched)
    if (!places.has(id)) places.set(id, places.size);
  const rank = (entry: (typeof launched)[number]) =>
    (entry.activity === "idle" && entry.background === 0 ? 1e6 : 0) +
    (places.get(entry.session.id) ?? 0);
  launched.sort((a, b) => rank(a) - rank(b));
  const factsById = useSessionFacts(project, launched);
  // Read for a Claude conversation on screen whatever its listing counted:
  // the listing skips a quiet transcript it never read (FE-111/D2).
  const { tasks } = useBackgroundTasks(
    project,
    session?.id ?? null,
    backgroundCue(session),
    session?.agent === "claude",
  );
  if (!session) return null;
  const recent = (at: string) => since !== null && at >= since;

  const subagents = session.subagents
    .map((sub) => ({
      sub,
      working: live[subagentKey(session, sub)] ?? sub.working,
    }))
    .filter((entry) => entry.working || recent(entry.sub.updatedAt))
    .sort(
      (a, b) =>
        Number(b.working) - Number(a.working) ||
        b.sub.updatedAt.localeCompare(a.sub.updatedAt),
    );
  const shown = (tasks ?? []).filter(
    (task) => task.status === "running" || recent(task.startedAt),
  );
  // NOTE: An agent task is a sub-agent already listed above, and a workflow
  // has a capsule of its own, so shells and monitors only.
  const jobs = shown.filter(
    (task) => task.kind === "shell" || task.kind === "monitor",
  );
  const workflows = shown.filter((task) => task.workflow !== null);

  if (
    subagents.length === 0 &&
    jobs.length === 0 &&
    workflows.length === 0 &&
    launched.length === 0
  )
    return null;

  const going = subagents.filter((entry) => entry.working).length;
  const runningJobs = jobs.filter((task) => task.status === "running").length;
  const runningWorkflows = workflows.filter(
    (task) => task.status === "running",
  );
  // A session whose turn ended but left jobs going is background, not working.
  const busy = launched.filter((entry) => entry.activity !== "idle").length;
  const waiting = launched.filter(
    (entry) => entry.activity === "awaiting",
  ).length;
  const working = busy - waiting;
  const backgroundJobs = launched.reduce(
    (sum, entry) => sum + (entry.activity === "idle" ? entry.background : 0),
    0,
  );
  if (
    going === 0 &&
    runningJobs === 0 &&
    runningWorkflows.length === 0 &&
    busy === 0 &&
    backgroundJobs === 0
  )
    return null;

  const launchedTokens = launched.reduce<SessionTokens | null>(
    (sum, entry) => addTokens(sum, factsById[entry.session.id]?.tokens ?? null),
    null,
  );
  const openSub = (sub: AgentSubagent) => {
    // Only a terminal agent's transcript lists sub-agents.
    if (!isTerminalAgent(session.agent)) return;
    useSidePane.getState().openSubagent({
      slug,
      conversation: session.id,
      sub: sub.id,
      agent: session.agent,
      title: sub.title,
    });
  };
  return (
    <div className="flex max-h-72 flex-col gap-2 overflow-y-auto">
      {(busy > 0 || backgroundJobs > 0) && (
        <Capsule
          title="Sessions"
          meta={
            busy > 0 || backgroundJobs > 0 ? (
              <>
                {working > 0 &&
                  (busy === launched.length
                    ? `${working} working`
                    : `${working} of ${launched.length} working`)}
                {working > 0 && waiting > 0 && ", "}
                {waiting > 0 && `${waiting} waiting for you`}
                {busy > 0 && backgroundJobs > 0 && (
                  <span className="mx-1">and</span>
                )}
                {backgroundJobs > 0 &&
                  `${backgroundJobs} background job${backgroundJobs === 1 ? "" : "s"}`}
              </>
            ) : (
              `${launched.length} session${launched.length === 1 ? "" : "s"}`
            )
          }
          aside={
            launchedTokens && (
              <TokenTotal
                tokens={launchedTokens}
                note="Across these sessions"
                className="text-xs"
              />
            )
          }
          running={busy + backgroundJobs}
          rows={[]}
          drawn={launched.map((entry) => (
            <SessionRow
              key={entry.session.id}
              slug={slug}
              project={project}
              session={entry.session}
              activity={entry.activity}
              background={entry.background}
              facts={factsById[entry.session.id]}
            />
          ))}
        />
      )}
      {going > 0 && (
        <Capsule
          title="Sub-agents"
          meta={
            going > 0
              ? `${going} of ${subagents.length} working`
              : `${subagents.length} agent${subagents.length === 1 ? "" : "s"}`
          }
          running={going}
          drawn={subagents
            .filter((entry) => entry.working)
            .map(({ sub }) => (
              <SubagentRow
                key={sub.id}
                project={project}
                conversation={session.id}
                kind={session.agent}
                sub={sub}
                onOpen={() => openSub(sub)}
              />
            ))}
          rows={subagents
            .filter((entry) => !entry.working)
            .map(({ sub }) => ({
              key: sub.id,
              label: sub.title,
              value: sub.type ?? "done",
              running: false,
              icon: <AgentStateMark kind={session.agent} tone={null} sub />,
              onOpen: () => openSub(sub),
            }))}
        />
      )}
      {runningWorkflows.map((task) => {
        const workflow = task.workflow;
        if (!workflow) return null;
        const counts = workflowCounts(workflow);
        const running = task.status === "running";
        return (
          <Capsule
            key={task.id}
            title={taskLabel(task)}
            meta={
              running && counts.working > 0
                ? `${counts.working} of ${counts.total} working`
                : `${counts.total} agent${counts.total === 1 ? "" : "s"}`
            }
            // Between two phases no agent works, yet the run goes on.
            running={running ? Math.max(1, counts.working) : 0}
            rows={workflow.phases.flatMap((phase) =>
              phase.agents.map((agent) => ({
                key: agent.id,
                label: agent.label,
                value: agent.working ? "working" : (phase.name ?? "done"),
                running: agent.working,
                icon: (
                  <AgentStateMark
                    kind="claude"
                    tone={agent.working ? "working" : null}
                    sub
                    className="ring-card"
                  />
                ),
                onOpen: () =>
                  useSidePane.getState().openSubagent({
                    slug,
                    conversation: session.id,
                    sub: agent.id,
                    agent: "claude",
                    run: workflow.runId,
                    title: agent.label,
                  }),
              })),
            )}
          />
        );
      })}
      {runningJobs > 0 && (
        <Capsule
          title="Background jobs"
          meta={
            runningJobs > 0
              ? `${runningJobs} running`
              : `${jobs.length} job${jobs.length === 1 ? "" : "s"}`
          }
          rows={jobs.map((task) => ({
            key: task.id,
            label: task.description || task.command || task.id,
            value: taskStatusText(task),
            running: task.status === "running",
            icon: (
              <HugeiconsIcon
                icon={TASK_KIND_ICONS[task.kind]}
                className="text-muted-foreground size-3 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            ),
            onOpen: () =>
              useSidePane.getState().openTask(slug, session.id, task),
          }))}
        />
      )}
    </div>
  );
}

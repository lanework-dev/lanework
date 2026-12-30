import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  Copy01Icon,
  HelpCircleIcon,
  StopCircleIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type AgentSession,
  BACKGROUND_OUTPUT_MAX,
  type BackgroundTask,
  type BackgroundTaskStatus,
} from "#/../shared/terminal";
import {
  useStopBackgroundTask,
  WorkflowPhases,
} from "#/components/shared/agents/background-tasks";
import {
  backgroundCue,
  canStop,
  pidText,
  taskLabel,
  workflowCounts,
} from "#/components/shared/agents/background-tasks.utils";
import { type Fact, Facts } from "#/components/shared/agents/facts";
import { durationText } from "#/components/shared/agents/facts.utils";
import {
  useBackgroundTasks,
  useTaskOutput,
} from "#/components/shared/agents/use-background-tasks";
import { HighlightedCode } from "#/components/shared/common/highlighted-code";
import {
  FloatingFoot,
  FOOT_BAR_PANE,
} from "#/components/shared/conversation/floating-foot";
import { ReadOnlyBar } from "#/components/shared/conversation/read-only-bar";
import { Button } from "#/components/ui/button";
import {
  Empty,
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
import { useBroadcast } from "#/hooks/use-broadcast";
import { useCopy } from "#/hooks/use-copy";
import { useProjectKey } from "#/hooks/use-project-key";
import { useSessionListing } from "#/hooks/use-session-listing";
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useSidePane } from "#/stores/side-pane";
import { type OutputKind, outputSpans } from "./shell-task-view.output";

/** Within this many pixels of the end counts as "at the bottom". */
const BOTTOM_SLACK = 24;

/** The text itself scrolls in its box; the box never grows past the tab. */
const CODE_BOX =
  "bg-foreground/[0.04] overflow-auto rounded-lg p-3 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] leading-relaxed";

/** Each ended status's name, icon and tone, as a sub-agent's foot has it. */
const ENDED: Record<
  Exclude<BackgroundTaskStatus, "running">,
  { text: string; icon: IconSvgElement; tone: string }
> = {
  completed: {
    text: "Done",
    icon: CheckmarkCircle02Icon,
    tone: "text-tone-emerald",
  },
  failed: { text: "Failed", icon: Alert02Icon, tone: "text-destructive" },
  killed: { text: "Killed", icon: StopCircleIcon, tone: "text-foreground" },
  lost: { text: "Lost", icon: HelpCircleIcon, tone: "text-foreground" },
};

const OUTPUT_TONES: Record<OutputKind, string | undefined> = {
  text: undefined,
  muted: "text-muted-foreground",
  bad: "text-destructive font-medium",
  warn: "text-tone-amber font-medium",
  good: "text-tone-emerald",
  link: "text-tone-blue",
  string: "text-tone-teal",
  number: "text-tone-violet",
};

/** One line of output, coloured once: a new line leaves the others alone. */
const OutputLine = memo(function OutputLine({ text }: { text: string }) {
  return outputSpans(text).map((span, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of a line are positional.
    <span key={index} className={OUTPUT_TONES[span.kind]}>
      {span.text}
    </span>
  ));
});

function OutputText({ text }: { text: string }) {
  return text.split("\n").map((line, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: lines are only ever added at the end.
    <Fragment key={index}>
      {index > 0 && "\n"}
      <OutputLine text={line} />
    </Fragment>
  ));
}

/** What `lost` means, said where it is shown. */
const LOST_NOTE =
  "Its conversation ended and no word of it ever came: the CLI that ran it is gone.";

/** Now, again every second while `ticking`, so a running task's age moves. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [ticking]);
  return ticking ? now : Date.now();
}

/**
 * A background shell, monitor or workflow of a Claude conversation,
 * read-only, in a tab of the side pane beside its chat (FE-42/D3, FE-294).
 *
 * Shows what it runs and the end of its output, followed live while it runs,
 * and where it stands in the bar at its foot, as a sub-agent's or a file's. A workflow shows its agents by phase instead, each
 * opening in a tab of its own (FE-01/D3). A running one can be stopped after
 * confirmation; its pid is its process group's. The tab has its name.
 */
export function ShellTaskView({
  slug,
  conversation,
  last,
}: {
  slug: string;
  conversation: string;
  /** The task as it was last read: shown until it is read again. */
  last: BackgroundTask;
}) {
  const project = useProjectKey(slug);
  const parent: AgentSession | undefined = useAgentSessions((state) =>
    project
      ? state.byProject[project]?.find(
          (entry) => entry.agent === "claude" && entry.id === conversation,
        )
      : undefined,
  );
  // Its parent conversation is the listing's.
  useSessionListing(project, true);
  const stopping = useStopBackgroundTask(project, conversation);
  const { tasks, error } = useBackgroundTasks(
    project,
    conversation,
    `${backgroundCue(parent)}:${stopping.revision}`,
  );
  const task: BackgroundTask | undefined =
    tasks === null && !error
      ? last
      : tasks?.find((entry) => entry.id === last.id);
  const running = task?.status === "running";
  // Its tab, and any other of this conversation's, shows what was just read.
  useEffect(() => {
    if (tasks) useSidePane.getState().updateTasks(slug, conversation, tasks);
  }, [tasks, slug, conversation]);
  // A workflow has no output: its agents are its record.
  const { output, error: outputError } = useTaskOutput(
    project,
    conversation,
    last.id,
    running,
    task?.kind === "shell",
  );
  const now = useNow(running);
  const [copied, copy] = useCopy();
  const { maskText } = useBroadcast();
  const pid = task ? pidText(task) : null;

  // Follows the end only while the reader is at the end: scrolled up to read
  // something, the next second's lines must not yank them back down.
  const scroller = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  const text = output?.text ?? "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `text` is the cue to follow
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [text]);

  const title = taskLabel(task ?? last);
  const counts = task?.workflow ? workflowCounts(task.workflow) : null;

  const facts: Fact[] = [];
  if (task) {
    const ended = task.status === "running" ? null : ENDED[task.status];
    facts.push(
      ended
        ? {
            key: "status",
            label: "Status",
            icon: ended.icon,
            text: ended.text,
            className: cn("shrink-0 font-medium", ended.tone),
            title: task.status === "lost" ? LOST_NOTE : undefined,
          }
        : {
            key: "status",
            label: "Status",
            // The tab has the spinner; here the rail's dot, as a sub-agent's.
            mark: (
              <span
                aria-hidden="true"
                className="bg-tone-emerald mx-1 size-1.5 shrink-0 rounded-full"
              />
            ),
            text: "Running",
            className: "text-foreground shrink-0 font-medium",
          },
    );
    // A lost one has no end: how long it ran is not known.
    const end = task.endedAt
      ? Date.parse(task.endedAt)
      : task.status === "running"
        ? now
        : null;
    const took =
      end === null ? null : durationText(end - Date.parse(task.startedAt));
    if (took)
      facts.push({
        key: "took",
        label: running ? "Running for" : "Ran for",
        text: took,
        className: "shrink-0 tabular-nums",
      });
    if (counts)
      facts.push({
        key: "agents",
        label: "Agents",
        text:
          running && counts.working > 0
            ? `${counts.working} of ${counts.total} working`
            : `${counts.total} agent${counts.total === 1 ? "" : "s"}`,
        className: "tabular-nums",
      });
    if (task.exitCode !== null)
      facts.push({
        key: "exit",
        label: "Exit code",
        text: `exit ${task.exitCode}`,
        className: cn(
          "shrink-0 tabular-nums",
          task.exitCode !== 0 && "text-destructive",
        ),
      });
    // Its tab's icon is the spinner while it runs.
    if (task.kind !== "shell")
      facts.push({
        key: "kind",
        label: "Kind",
        text: task.kind,
        className: "hidden @[26rem]:flex",
      });
  }

  return (
    <section
      aria-label={`Background task — ${title}`}
      className="@container relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      {stopping.feedback}
      {!task ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Empty className="py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} />
              </EmptyMedia>
              <EmptyTitle>Could not open this task</EmptyTitle>
              <EmptyDescription>
                {error ?? "Its conversation no longer lists it."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : task.workflow ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 pb-[calc(var(--chat-foot,0px)+0.75rem)]">
          {task.description !== title && (
            <p className="text-muted-foreground text-[length:calc(13px*var(--lw-font-scale,1))]">
              {task.description}
            </p>
          )}
          <section aria-label="Agents" className="flex flex-col gap-1">
            <h2 className="text-foreground text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
              Agents
            </h2>
            <WorkflowPhases
              workflow={task.workflow}
              className="-mx-1.5"
              onOpen={(agent) =>
                useSidePane.getState().openSubagent({
                  slug,
                  conversation,
                  sub: agent.id,
                  agent: "claude",
                  run: task.workflow?.runId,
                  title: agent.label,
                })
              }
            />
          </section>
          {/* Stopping, resuming or editing a run is the CLI's (FE-01/D7). */}
          <p className="text-muted-foreground text-xs">
            To control the run, use{" "}
            <code className="font-mono">/workflows</code> in Claude Code.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 p-3 pb-[calc(var(--chat-foot,0px)+0.5rem)]">
          {task.command && (
            <section aria-label="Command" className="flex flex-col gap-2">
              <h2 className="text-foreground text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
                Command
              </h2>
              {/* Wide or long, it scrolls inside its own box. */}
              <pre className={cn(CODE_BOX, "max-h-40 shrink-0")}>
                <code>
                  <HighlightedCode text={maskText(task.command)} lang="bash" />
                </code>
              </pre>
            </section>
          )}
          <section
            aria-label="Output"
            className="flex min-h-0 flex-1 flex-col gap-2"
          >
            <h2 className="text-foreground flex items-baseline gap-2 text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
              Output
              {output?.truncated && (
                <span className="text-muted-foreground text-xs font-normal">
                  Showing last {BACKGROUND_OUTPUT_MAX / 1024} KB
                </span>
              )}
            </h2>
            {task.kind === "monitor" ? (
              // The CLI writes a monitor no output file: nothing to read.
              <Empty className="flex-none items-start p-0 text-left">
                <EmptyHeader className="items-start">
                  <EmptyDescription className="text-xs">
                    A monitor keeps no output: what it sees goes to Claude in
                    the chat.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : outputError && !output ? (
              <p role="alert" className="text-destructive text-xs">
                {outputError}
              </p>
            ) : output && (output.missing || output.text === "") ? (
              <Empty className="flex-none items-start p-0 text-left">
                <EmptyHeader className="items-start">
                  <EmptyDescription className="text-xs">
                    {output.missing
                      ? "No output file for it: the CLI never wrote one where it said, or has cleaned it up since."
                      : running
                        ? "Nothing written yet."
                        : "It wrote nothing."}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              output && (
                <pre
                  ref={scroller}
                  data-testid="task-output"
                  onScroll={(event) => {
                    const element = event.currentTarget;
                    pinned.current =
                      element.scrollHeight -
                        element.scrollTop -
                        element.clientHeight <
                      BOTTOM_SLACK;
                  }}
                  className={cn(CODE_BOX, "min-h-0 flex-1 whitespace-pre")}
                >
                  <code>
                    <OutputText text={maskText(output.text)} />
                  </code>
                </pre>
              )
            )}
          </section>
        </div>
      )}
      {task && (
        <FloatingFoot {...FOOT_BAR_PANE}>
          <ReadOnlyBar
            data-testid="task-meta"
            end={
              <div className="-me-1.5 flex shrink-0 items-center gap-1">
                {pid && task.pid !== null && (
                  // Its process, to find in `ps` or Activity Monitor (FE-56/D3).
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-muted-foreground hidden font-normal tabular-nums @[20rem]:inline-flex"
                          aria-label={
                            copied === "pid" ? `Copied ${pid}` : `Copy ${pid}`
                          }
                          onClick={() => copy("pid", String(task.pid))}
                        />
                      }
                    >
                      {pid}
                      <HugeiconsIcon
                        icon={copied === "pid" ? Tick02Icon : Copy01Icon}
                        strokeWidth={1.8}
                        data-icon="inline-end"
                        aria-hidden="true"
                      />
                    </TooltipTrigger>
                    <TooltipContent>
                      Copy the pid leading its process group
                    </TooltipContent>
                  </Tooltip>
                )}
                {canStop(task) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-foreground"
                    onClick={() => stopping.requestStop(task)}
                  >
                    <HugeiconsIcon
                      icon={StopCircleIcon}
                      strokeWidth={1.8}
                      data-icon="inline-start"
                    />
                    Stop
                  </Button>
                )}
              </div>
            }
          >
            <Facts inline facts={facts} />
          </ReadOnlyBar>
        </FloatingFoot>
      )}
    </section>
  );
}

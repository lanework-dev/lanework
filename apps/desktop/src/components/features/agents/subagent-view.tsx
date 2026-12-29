import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  StopCircleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect } from "react";
import type { ConversationAgent } from "#/../shared/conversation";
import { isTerminalAgent, type TerminalAgent } from "#/../shared/terminal";
import { type Fact, Facts } from "#/components/shared/agents/facts";
import {
  durationText,
  modelLabel,
} from "#/components/shared/agents/facts.utils";
import { SessionFilesLine } from "#/components/shared/conversation/embedded-conversation";
import { FileOpenerProvider } from "#/components/shared/conversation/file-opener";
import {
  FloatingFoot,
  FOOT_BAR_PANE,
} from "#/components/shared/conversation/floating-foot";
import { ReadOnlyBar } from "#/components/shared/conversation/read-only-bar";
import { TerminalKindIcon } from "#/components/shared/terminal/terminal-kind-icon";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { useProjectKey } from "#/hooks/use-project-key";
import { useSessionListing } from "#/hooks/use-session-listing";
import { subagentKey, useAgentSessions } from "#/stores/agent-sessions";
import { subagentTabKey, useSidePane } from "#/stores/side-pane";
import { SubagentTurns } from "./subagent-view.turns";
import { useSubagentTranscript } from "./use-subagent-transcript";

/** How long it ran, as a person reads it: `68s`, `4m 12s`, `1h 3m`. */
function elapsed(from: string | null, to: string | null): string | null {
  if (!from || !to) return null;
  return durationText(Date.parse(to) - Date.parse(from));
}

/**
 * A sub-agent's transcript, read-only, in a tab of the side pane beside its
 * chat (FE-35, FE-303). Drawn as a session's chat is: what it was asked, its
 * words and its tool calls, and what it reported back. How it went and what
 * it ran as stand where a session's composer would.
 *
 * Nothing here resumes or stops it: a sub-agent has nothing of its own to
 * resume. The tab has its name.
 */
export function SubagentView({
  slug,
  conversation,
  sub,
  agent: ranBy,
  run,
}: {
  slug: string;
  conversation: string;
  sub: string;
  /** Whose conversation it is; Claude's when not said. */
  agent: ConversationAgent | undefined;
  /** The workflow run it is an agent of (FE-01), or null. */
  run: string | null;
}) {
  const agent: TerminalAgent = isTerminalAgent(ranBy) ? ranBy : "claude";
  const project = useProjectKey(slug);
  const parent = useAgentSessions((state) =>
    project
      ? state.byProject[project]?.find(
          (entry) => entry.agent === agent && entry.id === conversation,
        )
      : undefined,
  );
  const listed = parent?.subagents.find((entry) => entry.id === sub);
  // The rail may know first that it ended: a stopped one writes no more.
  const going = useAgentSessions((state) =>
    parent && listed
      ? (state.live[subagentKey(parent, listed)] ?? listed.working)
      : undefined,
  );
  const { transcript, error } = useSubagentTranscript(
    project,
    agent,
    conversation,
    sub,
    run,
    run ? `${parent?.background.running}` : `${going}`,
  );
  // Its parent conversation, and the sub-agent's title, are the listing's.
  useSessionListing(project, true);

  const title = transcript?.title ?? listed?.title ?? "Sub-agent";
  const working = transcript?.working ?? false;
  const read = transcript !== null;
  // Its tab's mark, for one the rail does not list: a workflow's agent.
  useEffect(() => {
    if (read)
      useSidePane
        .getState()
        .setSubagentWorking(subagentTabKey(slug, conversation, sub), working);
  }, [read, working, slug, conversation, sub]);

  // How it went, then what ran it, as far as they are known.
  const outcome: Fact[] = [];
  const ranAs: Fact[] = [];
  if (transcript) {
    const { type, model, startedAt, endedAt, turns, truncated, report } =
      transcript;
    const calls = turns
      .flatMap((turn) => (turn.role === "assistant" ? turn.blocks : []))
      .reduce(
        (sum, block) => sum + (block.type === "tools" ? block.calls.length : 0),
        0,
      );
    outcome.push(
      working
        ? {
            key: "status",
            label: "Status",
            // The rail's dot for one still going: the spinner is the tab's.
            mark: (
              <span
                aria-hidden="true"
                className="bg-tone-emerald mx-1 size-1.5 shrink-0 rounded-full"
              />
            ),
            text: "Working",
            className: "text-foreground shrink-0 font-medium",
          }
        : report
          ? {
              key: "status",
              label: "Status",
              icon: CheckmarkCircle02Icon,
              text: "Done",
              className: "text-tone-emerald shrink-0 font-medium",
            }
          : {
              key: "status",
              label: "Status",
              icon: StopCircleIcon,
              text: "Ended",
              className: "text-foreground shrink-0 font-medium",
            },
    );
    const took = elapsed(startedAt, endedAt);
    if (took)
      outcome.push({
        key: "took",
        label: working ? "Running for" : "Ran for",
        text: took,
        className: "shrink-0 tabular-nums",
      });
    // None is nothing to say: the chat above shows it.
    if (calls > 0)
      outcome.push({
        key: "tools",
        label: "Tool calls",
        text: `${calls}${truncated ? "+" : ""} tool${calls === 1 ? "" : "s"}`,
        className: "shrink-0 tabular-nums",
      });
    if (type)
      ranAs.push({
        key: "type",
        label: "Agent type",
        text: type,
        className: "hidden @[26rem]:flex",
      });
    if (model)
      ranAs.push({
        key: "model",
        label: "Model",
        // As the composer names its model: by its harness's mark, whose room
        // the name takes in a narrow pane.
        mark: (
          <TerminalKindIcon
            kind={agent}
            className="hidden size-3.5 shrink-0 @[20rem]:block"
          />
        ),
        text: modelLabel(model),
        title: `Model: ${model}`,
        className: "text-foreground",
      });
  }

  return (
    // Its file badges open and reveal as the chat's do.
    <FileOpenerProvider
      slug={slug}
      project={project}
      conversation={conversation}
    >
      <section
        aria-label={`Sub-agent — ${title}`}
        className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col"
      >
        {!transcript ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {error && (
              <Empty className="py-16">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} />
                  </EmptyMedia>
                  <EmptyTitle>Could not open this sub-agent</EmptyTitle>
                  <EmptyDescription>{error}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        ) : (
          <div className="relative flex min-h-0 flex-1 flex-col">
            <SubagentTurns
              turns={transcript.turns}
              working={working}
              agent={agent}
              slug={slug}
              conversation={conversation}
              before={
                <>
                  {transcript.truncated && (
                    <Alert variant="warning">
                      <AlertDescription>
                        Transcript cut: it is longer than one read takes, so the
                        middle of it is missing.
                      </AlertDescription>
                    </Alert>
                  )}
                  {!transcript.prompt && (
                    <p className="text-muted-foreground self-end text-xs">
                      {agent === "codex"
                        ? "Codex keeps the task it gave this thread encrypted."
                        : "Its prompt is not in its transcript."}
                    </p>
                  )}
                </>
              }
              after={
                !working &&
                !transcript.report && (
                  <p className="text-muted-foreground text-xs">
                    It ended without a report.
                  </p>
                )
              }
            />
            <SessionFilesLine
              slug={slug}
              conversation={conversation}
              sub={{ agent, id: sub, run }}
              turns={transcript.turns}
              working={working}
              className="px-5"
            />
            <FloatingFoot {...FOOT_BAR_PANE}>
              <ReadOnlyBar
                data-testid="subagent-meta"
                // In a narrow pane it gives way first: how it went matters more.
                end={<Facts facts={ranAs} inline className="shrink-[999]" />}
              >
                <Facts facts={outcome} inline />
              </ReadOnlyBar>
            </FloatingFoot>
          </div>
        )}
      </section>
    </FileOpenerProvider>
  );
}

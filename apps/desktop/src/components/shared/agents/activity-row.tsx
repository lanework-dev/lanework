// One running session or sub-agent, drawn the same above the composer and in
// the bottom bar's list (FE-299): its title, how long its turn has run and how
// far its card is; under it, what it does now.
import { type ReactNode, useEffect } from "react";
import type { AgentStep, SubagentActivity } from "#/../shared/conversation";
import type { HarnessAgent } from "#/../shared/harness";
import type { AgentCard, AgentSubagent } from "#/../shared/terminal";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import {
  StatusPing,
  type StatusTone,
} from "#/components/shared/agents/status-ping";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useClock } from "#/hooks/use-clock";
import { checklistProgress } from "#/lib/board-view";
import { stepText } from "#/lib/conversation-format";
import { shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { useBoard } from "#/stores/board";
import { activityKey, useChatActivity } from "#/stores/chat-activity";

/** The size of a row's facts and of its second line. */
export const ACTIVITY_SMALL =
  "text-[length:calc(11px*var(--lw-font-scale,1))] leading-4";

/** What the conversation's running turn does; followed while mounted. */
export function useActivityOf(project: string, conversation: string | null) {
  const follow = useChatActivity((state) => state.follow);
  useEffect(
    () => (conversation ? follow() : undefined),
    [conversation, follow],
  );
  return useChatActivity((state) =>
    conversation ? state.byKey[activityKey(project, conversation)] : undefined,
  );
}

/** How long since `since`. Its own component: only it redraws as time goes. */
export function RunTime({ since }: { since: number }) {
  const age = shortAge(new Date(since).toISOString(), useClock());
  return (
    <span
      className={cn(
        "text-muted-foreground shrink-0 text-end tabular-nums",
        ACTIVITY_SMALL,
      )}
    >
      {age === "now" ? "<1m" : age}
    </span>
  );
}

/**
 * How far the card a session works on is, as its board draws it: read off the
 * board this window holds, never asked for. Nothing for a card not on it.
 */
export function CardCount({
  project,
  session,
  card,
}: {
  project: string;
  session: { agent: HarnessAgent; id: string };
  /** The card its listing says; the watcher's newer word wins. */
  card: AgentCard | null;
}) {
  const key = agentKey(session);
  const on = useAgentSessions((state) =>
    key in state.cards ? state.cards[key] : card,
  );
  const count = useBoard((state) => {
    if (!on || on.boardId !== project || state.active?.id !== project)
      return null;
    const name = on.card.toUpperCase();
    const held = state.view?.cards.find(
      (entry) => entry.id === on.card || entry.taskId?.toUpperCase() === name,
    );
    const progress = held && checklistProgress(held);
    return progress?.total ? `${progress.done}/${progress.total}` : null;
  });
  if (!count) return null;
  return (
    <span
      data-testid="card-count"
      className={cn(
        "text-muted-foreground shrink-0 text-end tabular-nums",
        ACTIVITY_SMALL,
      )}
    >
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">
        {count.replace("/", " of ")} checked on its card
      </span>
    </span>
  );
}

/** A step in words, Broadcast mode's mask over what the work names. */
export function StepText({ step }: { step: AgentStep }) {
  const { maskText } = useBroadcast();
  return <>{stepText(step, maskText)}</>;
}

/** The row's agent with its state's dot, as the rail draws it. */
export function AgentStateMark({
  kind,
  tone,
  sub = false,
  className,
}: {
  kind: HarnessAgent;
  /** Null at rest: no dot. */
  tone: StatusTone | null;
  /** Under another row: smaller and quieter, as in the rail. */
  sub?: boolean;
  /** The dot's ring, in the surface's colour. */
  className?: string;
}) {
  return (
    <span className="relative flex shrink-0">
      <AgentMark
        kind={kind}
        className={sub ? "size-3 opacity-60" : "size-3.5"}
      />
      {tone && <StatusPing tone={tone} className={className} />}
    </span>
  );
}

/**
 * The curve into a row's icon from the guide above it, and the guide on to
 * the next row: the rail's branch, for rows that may be two lines tall.
 *
 * Goes first in a `relative` list item; `className` says where the guide is
 * (`start-*`) and how far the icon is from it (`w-*`).
 */
export function TreeBranch({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("pointer-events-none absolute inset-y-0", className)}
    >
      <span className="border-border absolute inset-x-0 top-0 h-[13px] rounded-es-[6px] border-s border-b" />
      <span className="bg-border absolute inset-y-0 start-0 w-px [li:last-child>span>&]:hidden" />
    </span>
  );
}

/**
 * The row's layout. The title is cut first; what follows it never is.
 */
export function ActivityLine({
  lead,
  stem = false,
  title,
  muted = false,
  facts,
  under,
  aside,
}: {
  lead: ReactNode;
  /** Rows hang under it: the guide starts below its mark. */
  stem?: boolean;
  title: ReactNode;
  muted?: boolean;
  /** After the title, on its line. */
  facts?: ReactNode;
  /** The second line; none draws the row as one line. */
  under?: ReactNode;
  /** At the end of the last line. */
  aside?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-1 items-start gap-2">
      <span className="flex w-4 shrink-0 flex-col self-stretch">
        <span className="grid h-4.5 shrink-0 place-items-center">{lead}</span>
        {/* Down through the row's own padding, to its first branch. */}
        {stem && (
          <span
            aria-hidden="true"
            className="bg-border ms-[7px] mt-0.5 -mb-1 w-px flex-1"
          />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate leading-4.5",
              muted && "text-muted-foreground",
            )}
          >
            {title}
          </span>
          {facts}
          {!under && aside}
        </span>
        {under && (
          <span
            className={cn(
              "text-muted-foreground flex min-w-0 items-center gap-2",
              ACTIVITY_SMALL,
            )}
          >
            <span
              data-testid="activity-step"
              className="min-w-0 flex-1 truncate"
            >
              {under}
            </span>
            {aside}
          </span>
        )}
      </span>
    </span>
  );
}

/** A sub-agent as a row draws it: from the stream, or its listing alone. */
export type ShownSubagent = Pick<
  SubagentActivity,
  "id" | "agent" | "title" | "type" | "step"
> & { since: number | null };

/**
 * A session's running sub-agents: its engine's word, else the ones its
 * listing says work, by title only.
 */
export function shownSubagents(
  told: readonly SubagentActivity[] | undefined,
  listed: readonly AgentSubagent[],
): ShownSubagent[] {
  if (told?.length) return [...told];
  return listed
    .filter((sub) => sub.working)
    .map(({ id, title, type }) => ({
      id,
      agent: id,
      title,
      type,
      since: null,
      step: null,
    }));
}

/** One running sub-agent: its kind and title, its time, what it does. */
export function SubagentLine({
  sub,
  kind,
  ring,
}: {
  sub: ShownSubagent;
  /** Whose sub-agent it is. */
  kind: HarnessAgent;
  /** See {@link AgentStateMark}'s `className`. */
  ring: string;
}) {
  const { maskText } = useBroadcast();
  const title = maskText(sub.title);
  return (
    <ActivityLine
      lead={<AgentStateMark kind={kind} tone="working" sub className={ring} />}
      title={sub.type ? `${sub.type}: ${title}` : title}
      facts={sub.since !== null && <RunTime since={sub.since} />}
      under={sub.step && <StepText step={sub.step} />}
    />
  );
}

/** The running sub-agents under their session's row. */
export function SubagentRows({
  subs,
  kind,
  ring,
  onOpen,
}: {
  subs: readonly ShownSubagent[];
  kind: HarnessAgent;
  ring: string;
  onOpen?: (sub: ShownSubagent) => void;
}) {
  if (!subs.length) return null;
  return (
    <ul aria-label="Sub-agents" className="flex flex-col ps-6">
      {subs.map((sub) => (
        <li key={sub.id} className="relative">
          <TreeBranch className="-start-[11px] w-[17px]" />
          <button
            type="button"
            disabled={!onOpen}
            onClick={() => onOpen?.(sub)}
            className="hover:bg-foreground/[0.04] flex w-full min-w-0 rounded-md px-1.5 py-1 text-left text-[length:calc(12px*var(--lw-font-scale,1))] transition-colors disabled:pointer-events-none"
          >
            <SubagentLine sub={sub} kind={kind} ring={ring} />
          </button>
        </li>
      ))}
    </ul>
  );
}

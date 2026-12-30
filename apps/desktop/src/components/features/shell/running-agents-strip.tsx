import { Robot02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { AGENT_LABELS, type PowerSettings } from "#/../shared/conversation";
import type { HarnessAgent } from "#/../shared/harness";
import type { Project } from "#/../shared/projects";
import { formatBytes } from "#/../shared/storage";
import {
  type AgentCard,
  type AgentSubagent,
  isTerminalAgent,
} from "#/../shared/terminal";
import {
  ActivityLine,
  AgentStateMark,
  CardCount,
  RunTime,
  type ShownSubagent,
  ACTIVITY_SMALL as SMALL,
  StepText,
  SubagentRows,
  shownSubagents,
  useActivityOf,
} from "#/components/shared/agents/activity-row";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import type { StatusTone } from "#/components/shared/agents/status-ping";
import { StopGlyph } from "#/components/shared/common/stop-glyph";
import { keyOfProject } from "#/components/shared/projects/project-list";
import { Button } from "#/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import { Skeleton } from "#/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useClock } from "#/hooks/use-clock";
import { shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { agentKey, useAgentSessions } from "#/stores/agent-sessions";
import { useAgentTerminals } from "#/stores/agent-terminals";
import { useBoard } from "#/stores/board";
import { useNewChats } from "#/stores/new-chats";
import { useRunningAgents } from "#/stores/running-agents";
import { useSidePane } from "#/stores/side-pane";

/** How often memory is read while the popover is open. */
const MEMORY_MS = 5000;

const NO_SUBAGENTS: AgentSubagent[] = [];

/** One live agent: a chat's engine, or an agent in a terminal tab. */
interface AgentRow {
  key: string;
  /** Its project's key, as main names it. */
  project: string;
  agent: HarnessAgent;
  title: string;
  state: "needs-you" | "working" | "idle";
  /** Epoch ms its state began; null when not known. */
  since: number | null;
  /** Why "Stop idle" leaves it: a background task, or Keep running. */
  note: string | null;
  /** What its stop button ends; null for one that is not stopped here. */
  stop: { project: string; conversation: string } | null;
  /** The card its agent last named, as main read it. */
  card: AgentCard | null;
  /** Its listing's sub-agents; none in a project not listed here. */
  subagents: AgentSubagent[];
  target: { terminalId: string } | { conversation: string };
}

/** Each state's dot, as the rail's. */
const TONES: Record<AgentRow["state"], StatusTone | null> = {
  "needs-you": "awaiting",
  working: "working",
  idle: null,
};

/**
 * Every live agent of every project, in no order.
 *
 * NOTE: A tab is not a chat: ending it loses its screen, and no message
 * brings it back. So a tab is listed and opened from here, never stopped.
 */
function useAgentRows(): AgentRow[] {
  const chats = useRunningAgents((state) => state.chats);
  const terminals = useAgentTerminals((state) => state.sessions);
  const sessions = useAgentSessions((state) => state.byProject);
  const live = useAgentSessions((state) => state.live);
  const started = useNewChats((state) => state.started);
  return useMemo(() => {
    const rows: AgentRow[] = [];
    const inTabs = new Set<string>();
    for (const [project, tabs] of Object.entries(terminals))
      for (const tab of tabs) {
        const agent = tab.kind;
        if (tab.exit || agent === "shell") continue;
        const session = sessions[project]?.find(
          (entry) => entry.id === tab.resume && entry.agent === agent,
        );
        if (tab.resume) inTabs.add(`${project}\n${tab.resume}`);
        const working =
          (tab.resume ? live[agentKey({ agent, id: tab.resume })] : false) ??
          session?.working ??
          false;
        rows.push({
          key: `tab\n${tab.id}`,
          project,
          agent,
          title: session?.title || "Terminal session",
          state: working ? "working" : "idle",
          since:
            working || !session ? null : new Date(session.updatedAt).getTime(),
          note: null,
          stop: null,
          card: null,
          subagents: NO_SUBAGENTS,
          target: { terminalId: tab.id },
        });
      }
    for (const chat of chats) {
      const { project, conversation } = chat;
      const key = `${project}\n${conversation}`;
      // A tab running it stands for it, as in the project lists.
      if (inTabs.has(key)) continue;
      rows.push({
        key,
        project,
        agent: chat.agent,
        title:
          chat.title || started[conversation]?.text.trim() || "New session",
        state: chat.state,
        since: chat.since,
        note: chat.background
          ? "Background task"
          : chat.kept
            ? "Kept running"
            : null,
        stop: chat.stoppable ? { project, conversation } : null,
        card: chat.card,
        subagents:
          sessions[project]?.find((entry) => entry.id === conversation)
            ?.subagents ?? NO_SUBAGENTS,
        target: { conversation },
      });
    }
    return rows;
  }, [chats, terminals, sessions, live, started]);
}

/**
 * Follow the chats and the agent tabs of every project, on their events.
 *
 * A project with an agent tab is listed once, for its title and whether it
 * works; no other project's listing is read.
 */
function useFollowAgents() {
  const watch = useRunningAgents((state) => state.watch);
  const projects = useBoard((state) => state.projects);
  const refreshTabs = useAgentTerminals((state) => state.refresh);
  const terminals = useAgentTerminals((state) => state.sessions);
  const ensure = useAgentSessions((state) => state.ensure);
  const keys = projects.map(keyOfProject).join("\n");

  useEffect(() => watch(), [watch]);
  useEffect(() => {
    if (!keys) return;
    const all = keys.split("\n");
    for (const project of all) void refreshTabs(project);
    return window.desktop?.terminal.onChange((changed) => {
      for (const project of all)
        if (changed === "*" || changed === project) void refreshTabs(project);
    });
  }, [keys, refreshTabs]);

  const tabbed = Object.entries(terminals)
    .filter(([, tabs]) => tabs.some((tab) => tab.kind !== "shell" && !tab.exit))
    .map(([project]) => project)
    .join("\n");
  useEffect(() => {
    if (tabbed) for (const project of tabbed.split("\n")) ensure(project);
  }, [tabbed, ensure]);
}

/**
 * How many agents work now, in every project, on the terminal bar (FE-277).
 *
 * The number is the working ones; the tooltip also counts the idle ones, and
 * the popover lists them all. Nothing shows while no agent is alive.
 */
export function RunningAgentsStrip() {
  useFollowAgents();
  const rows = useAgentRows();
  const [open, setOpen] = useState(false);
  if (rows.length === 0) return null;
  const count = (state: AgentRow["state"]) =>
    rows.filter((row) => row.state === state).length;
  const working = count("working");
  const waiting = count("needs-you");
  const summary = [
    `${working} working`,
    `${count("idle")} idle`,
    ...(waiting ? [`${waiting} ${waiting === 1 ? "needs" : "need"} you`] : []),
  ].join(", ");
  return (
    // In a box of its own: the popover puts focus guards beside its trigger,
    // and the bar draws a line before every item.
    <div className="flex shrink-0 items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={<button type="button" />}
                data-testid="running-agents"
                aria-label={`Running agents: ${summary}`}
                className="text-muted-foreground hover:bg-rail-hover hover:text-foreground aria-expanded:bg-rail-hover aria-expanded:text-foreground flex h-6 items-center gap-1.5 rounded-md px-1.5 text-xs leading-5 whitespace-nowrap tabular-nums transition-colors"
              />
            }
          >
            <HugeiconsIcon
              icon={Robot02Icon}
              className="size-3.5 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span>{working}</span>
          </TooltipTrigger>
          {!open && <TooltipContent side="top">{summary}</TooltipContent>}
        </Tooltip>
        <PopoverContent
          side="top"
          align="end"
          sideOffset={6}
          className="w-96 max-w-[calc(100vw-16px)] gap-2 p-2"
          aria-label="Running agents"
          data-testid="running-agents-details"
        >
          <AgentsList rows={rows} onLeave={() => setOpen(false)} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * Each chat's memory by `project\nconversation`, read every
 * {@link MEMORY_MS} while the caller is mounted and the window shows.
 *
 * Undefined until the first answer; null where it cannot be read.
 */
function useMemory(): Map<string, number> | null | undefined {
  const [memory, setMemory] = useState<Map<string, number> | null>();
  useEffect(() => {
    const surface = window.desktop?.conversation;
    if (!surface) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    let gone = false;
    const pause = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const read = () =>
      void surface
        .runningMemory()
        .then((list) => {
          if (gone) return;
          if (!list) {
            gone = true;
            pause();
          }
          setMemory(
            list &&
              new Map(
                list.map((entry) => [
                  `${entry.project}\n${entry.conversation}`,
                  entry.bytes,
                ]),
              ),
          );
        })
        // A read that failed keeps the last one; with none, no column.
        .catch(() => {
          if (!gone) setMemory((last) => last ?? null);
        });
    const follow = () => {
      if (document.visibilityState === "hidden") {
        pause();
        return;
      }
      if (timer || gone) return;
      read();
      timer = setInterval(read, MEMORY_MS);
    };
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => {
      gone = true;
      pause();
      document.removeEventListener("visibilitychange", follow);
    };
  }, []);
  return memory;
}

/** Settings → Power saver as it stands; null until read. */
function usePower(): PowerSettings | null {
  const [power, setPower] = useState<PowerSettings | null>(null);
  useEffect(() => {
    let gone = false;
    void window.desktop?.conversation
      .power()
      .then((value) => {
        if (!gone) setPower(value);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);
  return power;
}

/** Whether main reads its memory: OpenCode's server is shared, a tab's is not known. */
const hasFigure = (row: AgentRow) =>
  "conversation" in row.target && row.agent !== "opencode";

/** Working first, then the idle ones, the newest first in each. */
const byState = (a: AgentRow, b: AgentRow) =>
  Number(b.state === "working") - Number(a.state === "working") ||
  (b.since ?? 0) - (a.since ?? 0);

/** What the open popover shows. Mounted only while it is open. */
function AgentsList({
  rows,
  onLeave,
}: {
  rows: AgentRow[];
  onLeave: () => void;
}) {
  const projects = useBoard((state) => state.projects);
  const refresh = useRunningAgents((state) => state.refresh);
  const navigate = useNavigate();
  const memory = useMemory();
  const power = usePower();
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [stoppingAll, setStoppingAll] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // A title or a background task is read from the transcript after the
  // engine's event: asked again on opening, and as main lists it.
  useEffect(() => {
    void refresh();
    return window.desktop?.terminal.onChange(() => void refresh());
  }, [refresh]);

  const byKey = new Map(projects.map((item) => [keyOfProject(item), item]));
  const waiting = rows.filter((row) => row.state === "needs-you");
  const rest = rows.filter((row) => row.state !== "needs-you");
  const order = [...byKey.keys()];
  const place = (key: string) => {
    const at = order.indexOf(key);
    return at < 0 ? order.length : at;
  };
  const groups = [...new Set(rest.map((row) => row.project))]
    .sort((a, b) => place(a) - place(b))
    .map((key) => ({
      key,
      name: byKey.get(key)?.name ?? "Another project",
      rows: rest.filter((row) => row.project === key).sort(byState),
    }));
  const idle = rows.filter((row) => row.stop && !row.note).length;

  const open = (row: AgentRow, project: Project) => {
    onLeave();
    const { slug } = project;
    if ("terminalId" in row.target)
      void navigate({
        to: "/w/$slug/agents/$terminalId",
        params: { slug, terminalId: row.target.terminalId },
      });
    else
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug, conversation: row.target.conversation },
      });
  };

  /** A sub-agent of `row`, in the side pane beside the chat (FE-303). */
  const openSub = (row: AgentRow, project: Project, sub: ShownSubagent) => {
    open(row, project);
    // Until the stream names its transcript, its chat shows it.
    if (!sub.agent || !isTerminalAgent(row.agent)) return;
    if (!("conversation" in row.target)) return;
    useSidePane.getState().openSubagent({
      slug: project.slug,
      conversation: row.target.conversation,
      sub: sub.agent,
      agent: row.agent,
      title: sub.title,
    });
  };

  const stop = async (row: AgentRow) => {
    if (!row.stop) return;
    const { project, conversation } = row.stop;
    setNotice(null);
    setStopping((last) => new Set(last).add(row.key));
    try {
      const ended = await window.desktop?.conversation.stopIdle(
        project,
        conversation,
      );
      if (ended === false) setNotice("That agent is no longer idle.");
    } catch {
      setNotice("Could not stop that agent.");
    } finally {
      setStopping((last) => {
        const next = new Set(last);
        next.delete(row.key);
        return next;
      });
      void refresh();
    }
  };

  const stopAll = async () => {
    setNotice(null);
    setStoppingAll(true);
    try {
      await window.desktop?.conversation.stopAllIdle();
    } catch {
      setNotice("Could not stop the idle agents.");
    } finally {
      setStoppingAll(false);
      void refresh();
    }
  };

  const figure = (key: string) => (memory ? (memory.get(key) ?? 0) : memory);

  const draw = (row: AgentRow, inProject?: string) => {
    const project = byKey.get(row.project);
    return (
      <AgentLine
        key={row.key}
        row={row}
        inProject={inProject}
        memory={hasFigure(row) ? figure(row.key) : memory === null ? null : 0}
        stopping={stoppingAll || stopping.has(row.key)}
        onOpen={project ? () => open(row, project) : undefined}
        onOpenSub={project ? (sub) => openSub(row, project, sub) : undefined}
        onStop={() => void stop(row)}
      />
    );
  };

  return (
    <>
      <h2 className="px-1 pt-0.5 text-[length:calc(13px*var(--lw-font-scale,1))] leading-4 font-medium">
        Running agents
      </h2>
      <div className="flex max-h-[min(24rem,60vh)] flex-col gap-2 overflow-y-auto">
        {waiting.length > 0 && (
          <ul aria-label="Needs you" className="flex flex-col">
            {waiting.map((row) =>
              draw(row, byKey.get(row.project)?.name ?? "Another project"),
            )}
          </ul>
        )}
        {groups.map((group) => (
          <section key={group.key} aria-label={group.name}>
            <h3
              className={cn(
                "text-muted-foreground truncate px-1 pb-0.5",
                SMALL,
              )}
            >
              {group.name}
            </h3>
            <ul className="flex flex-col">
              {group.rows.map((row) => draw(row))}
            </ul>
          </section>
        ))}
      </div>
      {notice && (
        <p role="status" className={cn("text-tone-amber px-1", SMALL)}>
          {notice}
        </p>
      )}
      <div className="flex min-h-6 items-center justify-between gap-2 border-t pt-2">
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground min-w-0"
          onClick={() => {
            onLeave();
            void navigate({ to: "/settings/power" });
          }}
        >
          <span className="truncate">
            {!power
              ? "Power saver"
              : power.enabled
                ? `Power saver after ${power.minutes}m`
                : "Power saver off"}
          </span>
        </Button>
        {idle > 0 && (
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0"
            disabled={stoppingAll}
            onClick={() => void stopAll()}
          >
            Stop {idle} idle
          </Button>
        )}
      </div>
    </>
  );
}

/**
 * One agent. While it works or waits, two lines: its title, time and card,
 * then what it does now, its sub-agents under it (FE-299). Idle, one line
 * with its memory and Stop.
 */
function AgentLine({
  row,
  inProject,
  memory,
  stopping,
  onOpen,
  onOpenSub,
  onStop,
}: {
  row: AgentRow;
  /** Its project's name, for a row outside its project's group. */
  inProject?: string;
  /** Bytes; 0 for no figure, undefined while read, null for no column. */
  memory: number | null | undefined;
  stopping: boolean;
  /** Absent, as `onOpenSub`, when this window does not know its project. */
  onOpen?: () => void;
  onOpenSub?: (sub: ShownSubagent) => void;
  onStop: () => void;
}) {
  const conversation =
    row.state !== "idle" && "conversation" in row.target
      ? row.target.conversation
      : null;
  const now = useActivityOf(row.project, conversation);
  const since = now?.since ?? row.since;
  const figure =
    memory === undefined ? (
      <Skeleton className="h-3 w-10 shrink-0" />
    ) : memory ? (
      <span
        className={cn("text-muted-foreground shrink-0 tabular-nums", SMALL)}
      >
        {formatBytes(memory)}
      </span>
    ) : null;
  const subs =
    row.state === "working"
      ? shownSubagents(now?.subagents, row.subagents)
      : [];
  const under =
    row.state === "needs-you" ? (
      <>
        <span className="text-destructive font-medium">Needs you</span>
        {inProject && <span className="ms-2">{inProject}</span>}
      </>
    ) : (
      now?.step && <StepText step={now.step} />
    );
  return (
    <li data-testid="running-agent" data-state={row.state}>
      <div className="hover:bg-foreground/[0.04] focus-within:bg-foreground/[0.04] flex items-start rounded-md pr-1 transition-colors">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                disabled={!onOpen}
                onClick={onOpen}
                className="flex min-w-0 flex-1 rounded-md px-1.5 py-1 text-left text-[length:calc(12px*var(--lw-font-scale,1))]"
              />
            }
          >
            <ActivityLine
              lead={
                <AgentStateMark
                  kind={row.agent}
                  tone={TONES[row.state]}
                  className="ring-popover"
                />
              }
              stem={subs.length > 0}
              title={row.title}
              facts={
                row.state === "idle" ? (
                  <span
                    className={cn(
                      "text-muted-foreground flex shrink-0 gap-2 tabular-nums",
                      SMALL,
                    )}
                  >
                    {row.note && <span>{row.note}</span>}
                    <IdleTime since={row.since} />
                  </span>
                ) : (
                  <>
                    {since !== null && <RunTime since={since} />}
                    {conversation && (
                      <CardCount
                        project={row.project}
                        session={{ agent: row.agent, id: conversation }}
                        card={row.card}
                      />
                    )}
                  </>
                )
              }
              under={under}
              aside={figure}
            />
          </TooltipTrigger>
          <TooltipContent side="left" className="flex-col items-start gap-1">
            <span className="font-medium">{row.title}</span>
            <span className="flex items-center gap-1">
              <AgentMark kind={row.agent} className="size-3.5" />
              {AGENT_LABELS[row.agent]}
            </span>
          </TooltipContent>
        </Tooltip>
        {/* The slot stays for a row without Stop, so the figures line up. */}
        <span className="flex h-6.5 w-6 shrink-0 items-center justify-end">
          {row.stop && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground"
                    aria-label={`Stop “${row.title}”`}
                    disabled={stopping}
                    onClick={onStop}
                  />
                }
              >
                <StopGlyph className="size-3.5" />
              </TooltipTrigger>
              <TooltipContent side="top">Stop</TooltipContent>
            </Tooltip>
          )}
        </span>
      </div>
      {/* Clear of the Stop slot, so the times line up. */}
      <div className="pe-7">
        <SubagentRows
          subs={subs}
          kind={row.agent}
          ring="ring-popover"
          onOpen={onOpenSub}
        />
      </div>
    </li>
  );
}

/** `Idle 3m`: only this redraws as time goes. */
function IdleTime({ since }: { since: number | null }) {
  const now = useClock();
  const age = since === null ? "" : shortAge(iso(since), now);
  return <span>{age && age !== "now" ? `Idle ${age}` : "Idle"}</span>;
}

/** Epoch ms as the age formatter takes it. */
const iso = (at: number) => new Date(at).toISOString();

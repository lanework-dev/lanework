import {
  Analytics01Icon,
  Comment01Icon,
  Copy01Icon,
  FileAddIcon,
  GitForkIcon,
  NoteAddIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { type ReactNode, useEffect, useState } from "react";
import type { TurnUsage } from "#/../shared/conversation";
import { TokenBreakdown } from "#/components/shared/conversation/token-total";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { cn } from "#/lib/utils";

/** One icon-only action; its tooltip names it before a click. */
function Action({
  label,
  icon,
  onClick,
  disabled,
  tip,
}: {
  label: string;
  icon: IconSvgElement;
  onClick?: () => void;
  disabled?: boolean;
  /** A richer tooltip than the label — the Usage one. */
  tip?: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            onClick={onClick}
            disabled={disabled}
            className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] flex size-7 items-center justify-center rounded-md transition-colors disabled:opacity-40"
          />
        }
      >
        <HugeiconsIcon
          icon={icon}
          className="size-4"
          strokeWidth={1.6}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>{tip ?? label}</TooltipContent>
    </Tooltip>
  );
}

/** Copy, with a tick for a moment once it has copied. */
function CopyAction({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  const { maskText } = useBroadcast();
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1200);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <Action
      label={done ? "Copied" : label}
      icon={done ? Tick02Icon : Copy01Icon}
      onClick={() =>
        void navigator.clipboard
          .writeText(maskText(text))
          .then(() => setDone(true))
      }
    />
  );
}

/**
 * The row under a message: its actions and its time, shown while the pointer
 * is on the message (`group/turn`, turn-view.tsx) or focus is in the row. It
 * keeps its height hidden, so nothing below moves when it shows.
 */
function Row({
  align,
  time,
  fullTime,
  children,
}: {
  align: "start" | "end";
  time: string | null;
  fullTime?: string | null;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex h-8 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/turn:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 motion-reduce:transition-none",
        align === "end" ? "justify-end" : "justify-start",
      )}
    >
      <div className="flex items-center gap-0.5">{children}</div>
      {time && (
        <span className="text-muted-foreground flex items-center gap-1.5 px-1 text-xs tabular-nums">
          {/* A hairline sets the time apart from the actions, not a "·". */}
          {align === "start" && (
            <span aria-hidden="true" className="bg-border h-3 w-px" />
          )}
          {fullTime ? (
            <Tooltip>
              <TooltipTrigger render={<span className="cursor-default" />}>
                {time}
              </TooltipTrigger>
              <TooltipContent>{fullTime}</TooltipContent>
            </Tooltip>
          ) : (
            time
          )}
        </span>
      )}
    </div>
  );
}

export function UserActions({
  text,
  time,
  fullTime,
  onSave,
}: {
  text: string;
  time: string | null;
  fullTime?: string | null;
  onSave: () => void;
}) {
  return (
    <Row align="end" time={time} fullTime={fullTime}>
      <CopyAction text={text} label="Copy" />
      <Action label="Add as file" icon={FileAddIcon} onClick={onSave} />
    </Row>
  );
}

/** The Usage tooltip: the token breakdown, then its cache hit and speed. */
function usageTip(usage: TurnUsage): ReactNode {
  const cacheWrite = usage.cacheWrite ?? null;
  const rates: [string, string][] = [];
  if (usage.cacheHitPct !== null)
    rates.push(["Cache hit", `${Math.round(usage.cacheHitPct)}%`]);
  if (usage.tokPerSec !== null)
    rates.push(["Speed", `${Math.round(usage.tokPerSec)} tok/s`]);
  return (
    <TokenBreakdown
      tokens={{
        input: usage.input - (cacheWrite ?? 0),
        output: usage.output,
        cacheRead: usage.cached,
        cacheWrite,
        subagents: false,
      }}
      rates={rates}
    />
  );
}

export function AssistantActions({
  text,
  time,
  fullTime,
  usage,
  onSave,
  onFork,
  onReply,
  forking,
  sources,
}: {
  text: string;
  time: string | null;
  fullTime?: string | null;
  usage: TurnUsage | null;
  onSave: () => void;
  /** None for a conversation that cannot be forked (Codex's). */
  onFork?: () => void;
  onReply?: () => void;
  forking: boolean;
  /** "N sources", after the actions, when the answer stands on any. */
  sources?: ReactNode;
}) {
  return (
    <Row align="start" time={time} fullTime={fullTime}>
      <CopyAction text={text} label="Copy" />
      <Action label="Save as note" icon={NoteAddIcon} onClick={onSave} />
      {onFork && (
        <Action
          label="Fork into a new conversation"
          icon={GitForkIcon}
          onClick={onFork}
          disabled={forking}
        />
      )}
      {onReply && (
        <Action label="Reply" icon={Comment01Icon} onClick={onReply} />
      )}
      {usage && (
        <Action label="Usage" icon={Analytics01Icon} tip={usageTip(usage)} />
      )}
      {sources}
    </Row>
  );
}

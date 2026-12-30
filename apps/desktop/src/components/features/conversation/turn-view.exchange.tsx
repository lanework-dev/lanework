import { Collapsible } from "@base-ui/react/collapsible";
import {
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { peerSummary } from "#/../shared/conversation";
import type { Exchange, ExchangeMessage } from "#/../shared/exchanges";
import {
  PEER_LINE,
  toneOf,
} from "#/components/shared/conversation/turn-view.peer.utils";
import { ProjectTile } from "#/components/shared/projects/project-tile";
import { relativeClock } from "#/lib/conversation-format";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { ExchangeFolds, MessengerContext } from "./turn-view.context";
import { PeerAvatar, PeerBody, PeerLine } from "./turn-view.peer";

/** The fold's timing, as the tool group's. */
const PANEL =
  "h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 motion-reduce:transition-none";

/**
 * What the turns of one chat read of how it is drawn: as a messenger or not,
 * and which of its exchanges are unfolded, which this holds.
 */
export function ChatDrawing({
  messenger,
  children,
}: {
  messenger: { mark: ReactNode } | null;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const value = useMemo(
    () => ({
      opened,
      set: (messages: string[], open: boolean) =>
        setOpened((now) => {
          const next = new Set(now);
          for (const id of messages)
            if (open) next.add(id);
            else next.delete(id);
          return next;
        }),
    }),
    [opened],
  );
  return (
    <MessengerContext.Provider value={messenger}>
      <ExchangeFolds.Provider value={value}>{children}</ExchangeFolds.Provider>
    </MessengerContext.Provider>
  );
}

/** One message, marked as from the other project or sent to it. */
function Message({
  message,
  project,
}: {
  message: ExchangeMessage;
  project: string;
}) {
  const name = message.name ?? project;
  const tone = toneOf(name);
  const received = message.way === "from";
  const time = message.at ? relativeClock(message.at) : null;
  return (
    <li
      data-turn={message.id}
      className="flex min-w-0 flex-col items-start gap-1"
    >
      <p className="flex max-w-full min-w-0 items-center gap-2 text-[length:calc(12px*var(--lw-font-scale,1))]">
        <span className="text-muted-foreground min-w-0 truncate">
          {received ? "From " : "Sent to "}
          <span className={cn("font-medium", tone.name)}>{name}</span>
        </span>
        {time && (
          <span className="text-muted-foreground shrink-0 tabular-nums">
            {time}
          </span>
        )}
      </p>
      <div
        data-find-text=""
        className="flex max-w-[85%] min-w-0 flex-col gap-1"
      >
        <PeerBody
          text={message.text}
          bubble={received ? tone.bubble : "bg-muted dark:bg-foreground/[0.07]"}
        />
      </div>
    </li>
  );
}

/**
 * What this conversation and one other project sent each other, as one line
 * (FE-301): "2 messages with <project>". Pressing it unfolds them under it,
 * in order.
 *
 * NOTE: `data-holds` names the messages inside while they are not drawn, so
 * find in chat and a jump to a turn reach them: they send the line a
 * `beforematch` (`foldHolding`), as the browser does to a `hidden` it opens.
 */
export function ExchangeLine({ exchange }: { exchange: Exchange }) {
  const { messages } = exchange;
  const { opened, set } = useContext(ExchangeFolds);
  const ids = messages.map((message) => message.id);
  const open = ids.some((id) => opened.has(id));
  const root = useRef<HTMLDivElement>(null);
  const held = ids.join(" ");
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const unfold = () => set(held.split(" "), true);
    node.addEventListener("beforematch", unfold);
    return () => node.removeEventListener("beforematch", unfold);
  }, [held, set]);
  // By its name now, when the user still has it: it may have been renamed.
  const project = useBoard(
    (state) =>
      state.projects.find(
        (entry) => (entry.id ?? entry.slug) === exchange.project.id,
      ) ?? null,
  );
  const name = project?.name ?? exchange.project.name;
  const last = messages[messages.length - 1];
  if (!last) return null;
  return (
    <Collapsible.Root
      ref={root}
      open={open}
      onOpenChange={(next) => set(ids, next)}
      data-exchange=""
      data-holds={held}
      className="flex min-w-0 flex-col"
    >
      <Collapsible.Trigger className={PEER_LINE}>
        {project ? (
          <ProjectTile
            project={project}
            className="size-5 text-[length:calc(10px*var(--lw-font-scale,1))]"
          />
        ) : (
          <PeerAvatar
            lead={null}
            name={name}
            toneKey={exchange.project.id}
            size="sm"
          />
        )}
        <PeerLine
          name={`${messages.length} ${messages.length === 1 ? "message" : "messages"} with ${name}`}
          text={peerSummary(last.text)}
          at={last.at}
          open={open}
        />
      </Collapsible.Trigger>
      <Collapsible.Panel className={PANEL}>
        <ol className="flex min-w-0 flex-col gap-3 ps-7 pt-3 pb-1">
          {messages.map((message) => (
            <Message key={message.id} message={message} project={name} />
          ))}
        </ol>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

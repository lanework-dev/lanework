import { type ReactNode, useContext } from "react";
import type { Exchange } from "#/../shared/exchanges";
import { MessengerContext } from "#/components/features/conversation/turn-view.context";
import { FileOpenerProvider } from "#/components/shared/conversation/file-opener";
import {
  PEER_LINE,
  toneOf,
} from "#/components/shared/conversation/turn-view.peer.utils";
import { ScrollArea } from "#/components/ui/scroll-area";
import { useProjectKey } from "#/hooks/use-project-key";
import { cn } from "#/lib/utils";
import { useSidePane } from "#/stores/side-pane";
import { type PeerTurn, peerSummary } from "../../../../shared/conversation";
import { ExchangeLine } from "./turn-view.exchange";
import {
  PeerAvatar,
  PeerLine,
  PeerTurnView,
  usePeerSender,
} from "./turn-view.peer";

/** One sender's messages in a row, oldest first. */
interface Sender {
  key: string;
  turns: PeerTurn[];
  /** The newest of `turns`: the line reads as it. */
  last: PeerTurn;
}

function bySender(turns: PeerTurn[]): Sender[] {
  const groups: Sender[] = [];
  for (const turn of turns) {
    const key =
      turn.report?.conductor ??
      turn.sender?.conversation ??
      turn.name ??
      turn.from;
    const group = groups.find((entry) => entry.key === key);
    if (group) {
      group.turns.push(turn);
      group.last = turn;
    } else groups.push({ key, turns: [turn], last: turn });
  }
  return groups;
}

/**
 * One sender's messages as a single folded line: its mark, name and the
 * latest summary, the time and a chevron, all on the line's middle. A click
 * opens the sender's whole conversation in the side panel, the chat still on
 * screen; a sender Lanework cannot place (a Claude session it does not run,
 * or ran before a restart) has only its messages to show ({@link ReportsView}).
 */
function SenderLine({ group, slug }: { group: Sender; slug: string }) {
  const { turns, last } = group;
  const openReports = useSidePane((state) => state.openReports);
  const openConversation = useSidePane((state) => state.openConversation);
  const sender = last.sender?.conversation ?? null;
  const { lead, name, toneKey } = usePeerSender(last, slug);
  const tone = toneOf(lead?.id ?? toneKey);
  const many = turns.length > 1;
  const noun = last.report ? "reports" : "messages";
  return (
    <button
      type="button"
      onClick={() =>
        sender
          ? openConversation({ slug, id: sender, title: name })
          : openReports(slug, name, turns)
      }
      className={PEER_LINE}
    >
      <PeerAvatar lead={lead} name={name} toneKey={toneKey} size="sm" />
      <PeerLine
        name={many ? `${name}, ${turns.length} ${noun}` : name}
        tone={tone.name}
        text={last.report?.summary ?? peerSummary(last.text)}
        card={many ? null : last.report?.card}
        at={last.at}
      />
    </button>
  );
}

/** The messages of a sender with no conversation to open, in full. */
export function ReportsView({
  slug,
  turns,
}: {
  slug: string;
  turns: PeerTurn[];
}) {
  const project = useProjectKey(slug);
  return (
    // Its file badges open as the chat's do, from the project's folders.
    <FileOpenerProvider
      slug={slug}
      project={project}
      conversation={turns[0]?.sender?.conversation ?? null}
    >
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex min-w-0 flex-col gap-4 p-4">
          {turns.map((turn) => (
            <PeerTurnView key={turn.id} turn={turn} slug={slug} />
          ))}
        </div>
      </ScrollArea>
    </FileOpenerProvider>
  );
}

/**
 * A row of folded messages at its place in the chat. In the Assistant's
 * messenger it is as wide as a bubble and starts where one does, after the
 * mark's column.
 */
function FoldedRow({
  turn,
  label,
  compacted,
  children,
}: {
  /** The turn it stands for, when it stands for one. */
  turn?: string;
  label: string;
  /** Before the latest compaction: dimmed, as the turns around it. */
  compacted: boolean;
  children: ReactNode;
}) {
  const messenger = useContext(MessengerContext) !== null;
  return (
    <section
      data-turn={turn}
      aria-label={label}
      className={cn(
        messenger && "flex min-w-0 items-start gap-2",
        compacted &&
          "opacity-60 transition-opacity focus-within:opacity-100 hover:opacity-100 motion-reduce:transition-none",
      )}
    >
      {messenger && <span aria-hidden="true" className="size-7 shrink-0" />}
      <div className={cn("min-w-0", messenger && "w-full max-w-[78%]")}>
        {children}
      </div>
    </section>
  );
}

/** An exchange with another project that a message from there began. */
export function ExchangeBlock({
  exchange,
  compacted,
}: {
  exchange: Exchange;
  compacted: boolean;
}) {
  return (
    <FoldedRow label="Messages with another project" compacted={compacted}>
      <ExchangeLine exchange={exchange} />
    </FoldedRow>
  );
}

/**
 * Messages from other conversations that arrived back to back (FE-244/D6),
 * folded: one line per sender, each opening the sender in the side panel. The
 * block keeps the place of its first message, so a later one joins it without
 * moving it.
 */
export function PeerBlock({
  turns,
  slug,
  compacted,
}: {
  turns: PeerTurn[];
  slug: string;
  /** Before the latest compaction: dimmed, as the turns around it. */
  compacted: boolean;
}) {
  const first = turns[0];
  if (!first) return null;
  return (
    <FoldedRow
      turn={first.id}
      label={
        turns.length === 1
          ? "Message from another conversation"
          : `${turns.length} messages from other conversations`
      }
      compacted={compacted}
    >
      <ul className="flex min-w-0 flex-col gap-1.5">
        {bySender(turns).map((group) => (
          <li key={group.key} className="min-w-0">
            <SenderLine group={group} slug={slug} />
          </li>
        ))}
      </ul>
    </FoldedRow>
  );
}

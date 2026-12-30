// The rows a chat draws its turns as: a turn as itself, or messages folded
// (FE-244, FE-301). Pure, and drawn from the turns alone: nothing is kept
// anywhere, so a chat read again folds the same way.
//
// An exchange is what this conversation and ONE other project sent each other
// while no message of the user's came between. What came in is a turn; what
// went out is a tool call inside a reply. Both are taken from where they were
// and joined into one line at the place of the newest, so the chat reads in
// order: asked, waiting, the line with the answer, what the agent makes of it.
// All else of a reply stays, in its order.
import {
  type AssistantTurn,
  type Block,
  type PeerTurn,
  readCrossSession,
  type ToolCall,
  type Turn,
  withSummary,
} from "./conversation";
import { controlTool } from "./tool-names";

/** One message of an exchange. */
export interface ExchangeMessage {
  /** Its turn's id when it came in, its tool call's when it went out. */
  id: string;
  way: "from" | "to";
  /** The turn it is, or whose reply sent it. */
  turn: string;
  /** The conductor at the other end; null when it was not named. */
  name: string | null;
  /** With its summary ahead of it, as `withSummary` writes one. */
  text: string;
  /** As an ISO timestamp; null when not known. */
  at: string | null;
}

export interface Exchange {
  /** The other project, named as its newest message names it. */
  project: { id: string; name: string };
  /** In the order they went. */
  messages: ExchangeMessage[];
}

/** A piece of a reply some messages were taken out of. */
export type TurnPart = Block | { type: "exchange"; exchange: Exchange };

/** What the chat draws in a turn's place: itself, or a fold of messages. */
export type TurnRow = {
  /** The place in the turns of its first turn; an exchange's, of its newest. */
  index: number;
  /** When the turn before it was, of those drawn where they are. */
  before: string | null;
} & (
  | {
      kind: "turn";
      turn: Turn;
      /** What is left to draw of a reply that sent messages; else absent. */
      parts?: TurnPart[];
    }
  | { kind: "peers"; turns: PeerTurn[] }
  | { kind: "exchange"; exchange: Exchange }
);

/**
 * A user turn that is a message from another conversation (PD-06), read as
 * the peer turn Claude's transcript gives one; null for anything else.
 */
export function peerOfUserTurn(turn: Turn): PeerTurn | null {
  if (turn.role !== "user") return null;
  const read = readCrossSession(turn.text);
  if (!read) return null;
  return {
    role: "peer",
    id: turn.id,
    from: read.from,
    name: read.name,
    ...(read.project ? { project: read.project } : {}),
    mode: read.mode,
    pid: null,
    sender: read.from.startsWith("lanework:")
      ? { conversation: read.from.slice(9), title: null }
      : null,
    text: read.text,
    at: turn.at,
  };
}

type Json = Record<string, unknown>;

function objectOf(text: string): Json | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Json)
      : null;
  } catch {
    return null;
  }
}

/** One text field of a call's input, as far as it goes when it was cut. */
function inputText(input: string, field: "text" | "summary"): string {
  const value = objectOf(input)?.[field];
  if (typeof value === "string") return value;
  const found = new RegExp(`"${field}": "((?:[^"\\\\]|\\\\.)*)`).exec(input);
  if (!found) return "";
  const read = (found[1] ?? "").replace(/…$/, "");
  const whole = input[found.index + found[0].length] === '"';
  // The cut may have gone through an escape: dropped, at most six characters.
  for (let drop = 0; drop <= 6; drop++)
    try {
      const text = JSON.parse(`"${read.slice(0, read.length - drop)}"`);
      return whole ? text : `${text}…`;
    } catch {
      // One character less.
    }
  return "";
}

/**
 * The message to another project `call` delivered, or null.
 *
 * NOTE: By its result alone. One that failed or was refused, one still
 * waiting on the user's answer and one within the project stay the tool call
 * they are: none of them may read as sent to another project.
 */
function sentAcross(
  call: ToolCall,
  turn: string,
): { project: Exchange["project"]; message: ExchangeMessage } | null {
  if (call.error || !call.output) return null;
  if (controlTool(call.tool) !== "conversation_message") return null;
  const result = objectOf(call.output);
  const project = result?.project as Json | undefined;
  if (
    result?.status !== "delivered" ||
    typeof project?.id !== "string" ||
    typeof project.name !== "string"
  )
    return null;
  return {
    project: { id: project.id, name: project.name },
    message: {
      id: call.id,
      way: "to",
      turn,
      name: typeof result.name === "string" ? result.name : null,
      text: withSummary(
        inputText(call.input, "summary"),
        inputText(call.input, "text"),
      ),
      at: call.startedAt,
    },
  };
}

/** The message a peer turn from project `project` is. */
function received(
  turn: PeerTurn,
  project: Exchange["project"],
): ExchangeMessage {
  // "<name> in <project>" (BE-73): the line says the project already.
  const suffix = ` in ${project.name}`;
  return {
    id: turn.id,
    way: "from",
    turn: turn.id,
    name: turn.name?.endsWith(suffix)
      ? turn.name.slice(0, -suffix.length)
      : turn.name,
    text: turn.text,
    at: turn.at,
  };
}

/**
 * The turns as rows.
 *
 * - Messages from conversations of this project that arrived back to back
 *   (a conductor's report, a brief) are one row. Any other turn ends the
 *   run: a user turn, an Assistant reply (a question it asked among them), so
 *   a fold never sits between a question and its answer.
 * - Messages from and to another project are one row for each project, until
 *   the user's next message. A reply does not end it, nor does a compaction
 *   or the chat moving to a fresh session.
 */
export function foldPeers(turns: readonly Turn[]): TurnRow[] {
  /** Each other project's exchange since the user last wrote. */
  const open = new Map<string, Exchange>();
  /** The place each message was at; its exchange's line is at the newest. */
  const newest = new Map<Exchange, Place>();
  const join = (
    project: Exchange["project"],
    message: ExchangeMessage,
  ): Place => {
    const exchange = open.get(project.id) ?? { project, messages: [] };
    open.set(project.id, exchange);
    exchange.messages.push(message);
    exchange.project = project;
    const place: Place = { type: "exchange", exchange };
    newest.set(exchange, place);
    return place;
  };

  // Every message's place first: which one is the newest is known at the end.
  type Drawn =
    | { kind: "turn"; turn: Turn; pieces: Piece[] | null }
    | { kind: "peers"; turns: PeerTurn[] }
    | { kind: "place"; place: Place }
    /** In the run above it. */
    | { kind: "joined" };
  let run: PeerTurn[] | null = null;
  const drawn = turns.map((turn): Drawn => {
    const peer = turn.role === "peer" ? turn : peerOfUserTurn(turn);
    // Not the end of a run: those of this project fold as without it.
    if (peer?.project)
      return {
        kind: "place",
        place: join(peer.project, received(peer, peer.project)),
      };
    if (peer) {
      if (run) {
        run.push(peer);
        return { kind: "joined" };
      }
      run = [peer];
      return { kind: "peers", turns: run };
    }
    run = null;
    if (turn.role === "user") open.clear();
    return {
      kind: "turn",
      turn,
      pieces: turn.role === "assistant" ? piecesOf(turn, join) : null,
    };
  });

  const rows: TurnRow[] = [];
  const isNewest = (place: Place) => newest.get(place.exchange) === place;
  let before: string | null = null;
  drawn.forEach((entry, index) => {
    if (entry.kind === "peers")
      rows.push({ kind: "peers", turns: entry.turns, index, before });
    else if (entry.kind === "place") {
      if (!isNewest(entry.place)) return;
      const { exchange } = entry.place;
      rows.push({ kind: "exchange", exchange, index, before });
    } else if (entry.kind === "turn") {
      const { turn } = entry;
      const parts = entry.pieces && closeUp(entry.pieces, isNewest);
      // Nothing of it is left here: no row, or its actions would stand alone.
      if (parts?.length === 0 && turn.role === "assistant")
        if (!turn.open && !turn.files?.length) return;
      rows.push({
        kind: "turn",
        turn,
        index,
        before,
        ...(parts ? { parts } : {}),
      });
    }
    before = turns[index]?.at ?? before;
  });
  return rows;
}

/** Where a message was: the line is drawn at one of its exchange's places. */
type Place = Extract<TurnPart, { type: "exchange" }>;

/** A reply's block, a place in it, or the calls beside one, `of` a block. */
type Piece =
  | Exclude<TurnPart, Place>
  | Place
  | { of: Block; calls: ToolCall[] };

/** `turn`'s blocks with each message it sent across as a place; else null. */
function piecesOf(
  turn: AssistantTurn,
  join: (project: Exchange["project"], message: ExchangeMessage) => Place,
): Piece[] | null {
  let taken = false;
  const pieces = turn.blocks.flatMap((block): Piece[] => {
    if (block.type !== "tools") return [block];
    const out: Piece[] = [];
    let calls: ToolCall[] = [];
    for (const call of block.calls) {
      const sent = sentAcross(call, turn.id);
      if (!sent) {
        calls.push(call);
        continue;
      }
      out.push({ of: block, calls }, join(sent.project, sent.message));
      calls = [];
    }
    if (!out.length) return [block];
    taken = true;
    return [...out, { of: block, calls }];
  });
  return taken ? pieces : null;
}

/** What is drawn of a reply: calls a place stood between are one group again. */
function closeUp(
  pieces: readonly Piece[],
  isNewest: (place: Place) => boolean,
): TurnPart[] {
  const parts: TurnPart[] = [];
  /** The block the last part's calls are of. */
  let of: Block | null = null;
  for (const piece of pieces) {
    if ("of" in piece) {
      if (!piece.calls.length) continue;
      const last = parts.at(-1);
      if (of === piece.of && last?.type === "tools")
        last.calls.push(...piece.calls);
      else parts.push({ type: "tools", calls: [...piece.calls] });
      of = piece.of;
    } else if (piece.type !== "exchange" || isNewest(piece)) {
      parts.push(piece);
      of = null;
    }
  }
  return parts;
}

/**
 * Where the lines of `rows` stand, as text: another one once a message moved
 * a line, ended one or began one.
 */
export function placesOf(rows: readonly TurnRow[]): string {
  const ids: string[] = [];
  const add = ({ messages }: Exchange) => ids.push(messages.at(-1)?.id ?? "");
  for (const row of rows)
    if (row.kind === "exchange") add(row.exchange);
    else if (row.kind === "turn")
      for (const part of row.parts ?? [])
        if (part.type === "exchange") add(part.exchange);
  return ids.join(" ");
}

/** Whether two drawings of one reply show the same messages. */
export function sameParts(
  a: TurnPart[] | undefined,
  b: TurnPart[] | undefined,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.length === b.length &&
    a.every((part, at) => {
      const other = b[at];
      if (part.type !== other?.type) return false;
      if (part.type === "tools")
        return (
          part.calls.length ===
          (other as Extract<Block, { type: "tools" }>).calls.length
        );
      if (part.type !== "exchange") return true;
      const { exchange } = other as Extract<TurnPart, { type: "exchange" }>;
      return (
        part.exchange.project.name === exchange.project.name &&
        part.exchange.messages.length === exchange.messages.length &&
        part.exchange.messages.every(
          (message, i) => message.id === exchange.messages[i]?.id,
        )
      );
    })
  );
}

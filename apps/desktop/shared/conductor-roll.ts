// A conductor's roll-over as text (BE-80): Lanework moves a full chat to a
// fresh session by itself, and to the user it stays one chat. Main writes
// both turns here (the old session's ask, the new one's first request) and
// the block the new session starts from; the chat, the phone and a later
// handoff read a thread without them.
//
// Nothing here says what a conductor's first turn carries anyway: its rules,
// its memory notes and its session ledger.
import { HANDOFF_CLOSE, HANDOFF_OPEN } from "./conductor-prompt";
import type { Turn } from "./conversation";
import { readConductorEnvelope } from "./orchestration-proposals";

/** The most a roll-over's handoff may hold (D3). */
export const ROLL_HANDOFF_MAX = 4_000;
/** How many of the last messages the new session gets word for word (D3). */
export const ROLL_MESSAGES = 6;
/**
 * The most of one of them, in characters: past it (a pasted log, a whole
 * file) its middle is left out, so six messages never fill the new session.
 */
export const ROLL_MESSAGE_MAX = 8_000;

const ROLL_OPEN = "<lanework_roll>";
const ROLL_CLOSE = "</lanework_roll>";

/** What the old session is asked, in a turn the chat never shows. */
export function rollAskPrompt(): string {
  return `${ROLL_OPEN}
Lanework is moving this chat to a fresh session of yours before it gets too full. To the user it stays the same chat, and this turn is hidden from them.
First append to your memory with memory_append what must last from this conversation and is not there yet: at most 8 short lines, none when there is nothing. Use no other tool, start nothing and ask nothing.
Then reply with only ${HANDOFF_OPEN}...${HANDOFF_CLOSE}, holding at most ${ROLL_HANDOFF_MAX} characters of plain text (no Markdown): what the user wants, where it stands, what they decided or forbade in this chat that still holds, open questions, what you promised them, the next step, and the key files. Your next session gets your rules, memory notes, session ledger and the last ${ROLL_MESSAGES} messages by itself: do not repeat them.
${ROLL_CLOSE}`;
}

/**
 * The new session's first request: it only has to show that the session
 * works. Its answer is hidden with it.
 */
export const ROLL_REQUEST = `${ROLL_OPEN}\nThis is Lanework, not the user, who does not see this turn. Read the above, use no tool, and reply with only: Ready.\n${ROLL_CLOSE}`;

/** Whether a user turn's text is one of a roll-over's two. */
export function isRollText(text: string): boolean {
  if (!text.includes(ROLL_OPEN)) return false;
  const asked = readConductorEnvelope(text)?.request ?? text;
  return asked.trimStart().startsWith(ROLL_OPEN);
}

/**
 * `turns` without what a roll-over asked and what was answered: the user
 * never wrote the one, nor reads the other. The same array when it has none.
 *
 * NOTE: An answer runs up to the next message, whoever wrote it, or the next
 * session; a compaction inside it is hidden too.
 */
export function withoutRolls(turns: Turn[]): Turn[] {
  if (!turns.some((turn) => turn.role === "user" && isRollText(turn.text)))
    return turns;
  let hiding = false;
  return turns.filter((turn) => {
    if (turn.role === "user") hiding = isRollText(turn.text);
    else if (turn.role === "peer" || turn.role === "handoff") hiding = false;
    return !hiding;
  });
}

/** `text` with its middle left out past {@link ROLL_MESSAGE_MAX}. */
function capped(text: string): string {
  if (text.length <= ROLL_MESSAGE_MAX) return text;
  const half = Math.floor(ROLL_MESSAGE_MAX / 2);
  return `${text.slice(0, half)}\n[${text.length - 2 * half} characters left out]\n${text.slice(-half)}`;
}

/**
 * `text` with the tags Lanework's own blocks are read by defused: a message
 * that quotes one must not end the block it is carried in.
 */
function safe(text: string): string {
  return text.replace(/<(?=\/?(?:[a-z]+_[a-z_]+|handoff)\b)/g, "<\\");
}

/**
 * The last `count` messages of `turns`, oldest first, as the chat shows
 * them: main's own notes to the conductor, and a roll-over's turns, are none.
 *
 * @param visible What a person sees of a turn's text (the hidden blocks out).
 */
export function lastMessages(
  turns: Turn[],
  visible: (text: string) => string,
  count = ROLL_MESSAGES,
): { from: string; text: string }[] {
  const out: { from: string; text: string }[] = [];
  const shown = withoutRolls(turns);
  for (let at = shown.length - 1; at >= 0 && out.length < count; at--) {
    const turn = shown[at] as Turn;
    if (turn.role === "user") {
      const text = visible(turn.text);
      const envelope = readConductorEnvelope(text);
      const said = envelope
        ? [envelope.request, envelope.attached].filter(Boolean).join("\n\n")
        : text;
      if (said.trim()) out.push({ from: "User", text: said.trim() });
    } else if (turn.role === "peer") {
      if (turn.text.trim())
        out.push({
          from: `Message from ${turn.name ?? "another conversation"}`,
          text: turn.text.trim(),
        });
    } else if (turn.role === "assistant") {
      const said = turn.blocks
        .flatMap((block) => (block.type === "text" ? [block.text.trim()] : []))
        .filter(Boolean)
        .join("\n\n");
      if (said) out.push({ from: "You", text: said });
    }
  }
  return out.reverse();
}

/** What the new session's `<handoff>` block holds (D3). */
export function rollHandoff(
  summary: string,
  messages: readonly { from: string; text: string }[],
): string {
  const last = messages
    .map(({ from, text }) => `${from}:\n${safe(capped(text))}`)
    .join("\n\n");
  return [
    "To the user this is still the same chat: never say that it was moved or started again.",
    safe(summary),
    last && `The last messages before it was moved, word for word:\n\n${last}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

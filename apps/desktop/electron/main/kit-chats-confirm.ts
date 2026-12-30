// The native dialog that asks the user before an agent's `chats_archive` /
// `chats_restore` over kit.sock moves anything (BE-20).
//
// It lists each chat (title, agent, date) and offers the action or Cancel.
// Every call asks: there is no "always allow" and nothing is remembered.
// `kit-socket.ts` owns the 55 s limit and passes a signal that closes the
// dialog when it runs out; it never acts on a late answer.
//
// NOTE: Electron lives here, not in `kit-socket.ts`, which stays testable
// under Node; the socket loads this file only when no `ask` was handed in.
import { BrowserWindow, dialog } from "electron";
import type { TerminalAgent } from "../../shared/terminal";
import { inPool } from "./in-pool";
import type { KitChat } from "./kit-socket";
import { describeChat } from "./terminal/agent-archive";
import { chatFacts, wholeChats } from "./terminal/thread-files";
import { agentHomeDir } from "./test-seams";

/** The most chats the dialog lists before "and N more". */
const LISTED = 12;
const TITLE_MAX = 80;

const AGENT_NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
};

/** What the rail calls a chat; null for one Lanework does not know. */
export type ChatName = (agent: string, id: string) => string | null;

/**
 * One line of the dialog's list: name or title (else the id), agent, date.
 *
 * NOTE: Of the whole chat (BE-80): it moves whole, whichever of its sessions
 * the agent named, and that one's own date may be months old.
 */
async function lineOf(
  { chat, sessions }: ReturnType<typeof wholeChats<KitChat>>[number],
  nameOf: ChatName,
): Promise<string> {
  const head = sessions[0];
  const facts = await chatFacts(sessions, ({ agent, conversation }) =>
    describeChat(
      agentHomeDir(),
      chat.cwd,
      agent as TerminalAgent,
      conversation,
    ),
  );
  const title = (
    (head && nameOf(head.agent, head.conversation)) ||
    facts?.title ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TITLE_MAX);
  const agent = AGENT_NAMES[head?.agent ?? chat.agent] ?? chat.agent;
  const date = facts?.updatedAt.slice(0, 10);
  const parts = sessions.length > 1 ? `${sessions.length} sessions` : null;
  return `• ${title || chat.id}  (${[agent, date, parts].filter(Boolean).join(", ")})`;
}

/**
 * Ask the user, in a native modal, to confirm moving `named`.
 *
 * @returns "allow" only when the user chose the action; "cancel" for Cancel,
 *   Escape, or `signal` closing the dialog.
 * @throws When the dialog cannot be shown: the caller treats it as a cancel.
 */
export async function askToMoveChats(
  action: "archive" | "restore",
  named: KitChat[],
  signal: AbortSignal,
  nameOf: ChatName = () => null,
): Promise<"allow" | "cancel"> {
  const chats = wholeChats(named);
  const lines = await inPool(chats.slice(0, LISTED), 8, (chat) =>
    lineOf(chat, nameOf),
  );
  if (chats.length > LISTED) lines.push(`…and ${chats.length - LISTED} more`);
  const verb = action === "archive" ? "Archive" : "Restore";
  const noun = chats.length === 1 ? "chat" : "chats";
  const options = {
    type: "question" as const,
    message: `An agent wants to ${action} ${chats.length} ${noun}`,
    detail: `${lines.join("\n")}\n\nIt asked through lwk. Nothing moves unless you choose ${verb}.`,
    buttons: [verb, "Cancel"],
    defaultId: 1,
    cancelId: 1,
    signal,
  };
  const window =
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const { response } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return response === 0 ? "allow" : "cancel";
}

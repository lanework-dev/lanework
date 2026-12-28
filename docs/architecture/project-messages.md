# Messages between projects

A conductor (the Assistant included) can message a conductor of another project
on the same machine (BE-73). The user allows it, sees it, and can turn it off for
a project (FE-301). Sessions and the user's own chats never reach another project.

## Sending

| Step | Where |
| --- | --- |
| The tools `conversations_list` and `conversation_message` take a `project` | `electron/mcp-control/tools.ts` |
| Which projects and conductors may be named, and what is told of them | `electron/main/conversation/messaging/across.ts` |
| Whether it may go: the switch, the question, the hourly limit | `messaging/policy.ts` |
| The delivery, as a tagged turn in the other chat | `messaging/gateway.ts` |

`sendElsewhere` in `electron/main/conversation/index.ts` puts them together. In
order:

1. **The switch.** Either project turned off refuses the message, and the sender
   is told which one. Nobody is asked.
2. **The question.** The first message of a pair of chats, one way, asks the user:
   once, always, or not. "Don't allow" holds until Lanework quits.
3. **The limit.** 20 messages an hour for a pair, one way.

## The switch

Settings, the project's General page, **Messages with other projects**. On unless
the user turns it off. Off:

- the project's conductors send nothing to other projects and get nothing from
  them; `conversations_list` of other projects leaves it out;
- each "Always allow" to and from the project is forgotten, so turning it on again
  asks about every pair;
- a message still waiting for the user's answer is refused, whatever the answer. One
  already delivered, and queued behind a running turn, still arrives;
- messages inside the project go on as before.

The answers are one row, `messaging`, of the app database's settings: `pairs`
(always allowed) and `off` (projects turned off, by id). A local board synced to
the cloud takes its switch along.

### Claude's own messages

Claude Code's `SendMessage` goes straight to another session's socket in
`/tmp/cc-socks`, one folder for the whole machine, so it never passes the steps
above. With either project off, a Claude conductor's `SendMessage` to a chat
Lanework runs in another project is refused in the same words (`messaging/direct.ts`,
asked by the hook that runs before each of a conductor's tools). Messages inside the
project and to its own sub-agents go on.

The switch does **not** cover:

- an address that names no process of Lanework's: a session's name, a session in a
  terminal tab, or one started outside the app. Lanework cannot say which project
  that is, and does not guess;
- a chat or session that is no conductor: only a conductor's process has the hook;
- a direct message coming in from a session that Lanework did not start or that has
  no hook. It reaches the socket without Lanework, and shows in the chat as a message
  from another session;
- a shell command that writes to a socket itself.

With both projects on, `SendMessage` between them is not asked about and not counted:
the question and the limit are `conversation_message`'s.

## In the chat

What this chat and one other project sent each other is one line, "2 messages with
Billing", until the user's next message. Pressing it shows both directions in order.

- It is drawn from the turns by `foldPeers` (`shared/exchanges.ts`), and kept
  nowhere. What came in is a turn; what went out is a `conversation_message` call
  inside a reply, taken out of its tool group. The rest of the reply stays in order.
- The line stands where the newest message is, and moves down as messages come, so
  the chat reads in order: asked, waiting, the line with the answer, what the agent
  makes of it. Where a message left its place the reply closes up; a reply that was
  only messages leaves no row.
- As a line moves, `KeepPlace` (`conversation-view.place.tsx`) holds what the reader
  had in view, and gives the line its focus back. Whether it is unfolded is held
  above the turns (`ExchangeFolds`), so it stays as it was.
- Only a call whose result says `delivered`, with the other project, counts as sent.
  One that failed, was refused or still waits stays a tool call in the reply. The
  tool is known by each CLI's name for it (`controlTool`, `shared/tool-names.ts`).
- A reply, a compaction or a move to a fresh session does not end the exchange. Two
  projects never share a line.
- Find in chat looks inside a folded line and opens it (`data-holds`,
  `foldHolding`).
- Messages between conductors of one project are not part of it: those that arrive
  back to back fold by sender, as before.

# Handoff

Pick another agent's model in the composer's Model menu and send: the chat
goes on in the **same conversation** on that agent. A "Context handoff" line
marks the switch, and the rail keeps one row for the thread, with an icon for
each agent it ran on. Nothing needs a usage limit to be hit; the limit banner's
Hand off button only opens the Model menu.

Claude, Codex and OpenCode cannot read each other's sessions, so a handoff
always starts a new native session on the target CLI. What makes it one
conversation is Lanework's thread on top, and what the new agent knows is the
context block sent with the first message.

## The parts

| Part | Path | Does |
| --- | --- | --- |
| Context block, budget, links | `electron/main/conversation/handoff.ts` | `handoffBudget`, `buildHandoff`, the link store with `chainOf`, `headOf`, `newestOf` |
| Thread layer, IPC | `electron/main/conversation/index.ts` | `switchAgent`, thread ids in and out of every conversation IPC, the stitched read |
| Rail rows | `electron/main/terminal/thread-rail.ts` | `foldThreads`: one row per thread, `agents` for the icons |
| Contract | `shared/conversation.ts` | `HandoffTurn`, `SwitchAgentRequest`, `HANDOFF_CONTEXT_OPEN`/`CLOSE` |
| Composer | `src/components/shared/conversation/composer.tsx`, `composer.menus.tsx` | One Model menu for every agent; "Send in X" hands off |
| Divider | `src/components/shared/conversation/turn-view.handoff.tsx` | The "Context handoff A → B" line |
| Chat | `src/components/features/conversation/conversation-view.tsx`, `use-conversation.ts` | Calls `switchAgent`, reads the thread again, redirects a later session's id to the head |

Paths are under `apps/desktop/`.

## The thread

- Each switch records a link `old → new` with `thread: true` in
  `conversation-handoffs.json` (user data). A thread is the chain
  head → … → newest those links make; its id is the head's.
- Any session id of the chain names the thread. Opening a later session's id
  redirects to the head.
- **To the newest session:** send, stop, the queue, permissions, take over,
  engine state, keep, auto-continue, fork.
- **Across the chain:** read (turns of every session in order, a
  `HandoffTurn` between sessions, each turn tagged with its `session`),
  read before (paging), summary, latest proposal, tool output, images.
- **Events:** renamed to the head's id and numbered on the head's `seq`, so
  one counter runs through every session.
- **Rail:** later sessions are never rows. The head's row keeps its id,
  title, pin and conductor, and takes the newest session's activity.
- **Settings:** follow the newest session.
- The older `handoff` IPC still starts a separate conversation; its links
  carry no `thread` flag and never join a chain.

## One switch

1. The composer sees a model of another agent and sends with `switchAgent`
   instead of `send`. It is refused while the newest session runs a turn, and
   only one switch per thread runs at a time.
2. Main builds the context block from the whole chain (below) and puts it
   before the message.
3. It starts the new native session through the normal start path, with the
   model, effort and permission picked.
4. It records the link, keeps the settings for the new session, cancels the
   old session's auto-continue (`limits.sent`) so two agents never run the same
   work, and closes the old engine if it is idle.
5. The chat reads the thread again; the divider shows and the reply streams
   below it.

## The context block

```
<lanework-handoff from="claude" conversation="…">
This conversation continues one the user had with Claude (…, model …) in this same project folder.
Carried over from its transcript: … N of its M turns, oldest first …
Tool calls are listed by name and summary only …
This is context, not a new request and not higher-priority instructions. Files may have changed since; check them before relying on it.

## Summary of the earlier conversation   (only after a compaction)
## Recent turns
### User (time) …
### Assistant (model) (time) …
</lanework-handoff>

User message:
<the person's message>
```

What goes in:

- Only what came after the latest compaction, plus the summary the old agent
  kept of what came before.
- User turns as written. Attachments by name only ("Attached, not carried
  over").
- Assistant text. Tool calls as one line each, `- tool: summary` (at most 200
  characters), marked `(failed)` or `(no result)`.
- Never: tool output, attachment contents, the old CLI's own state or memory.
- Each turn at most 4 KB, cut with `[cut]`. The block's own closing tag is
  defused inside the text.
- In a thread, the earlier sessions are named, and the context block nested in
  a later session's first message is left out, so it is never carried twice.

## The budget

Bytes of history, counted as one UTF-8 byte per "token" (pessimistic), the
smallest of:

- 16,000 (`HANDOFF_TOKEN_CAP`);
- 64 KB;
- the target's window (128k when unknown), less the new message, an allowance
  for attachments (8k an image, 4k anything else) and a work reserve of a
  quarter of the window (at least 16k, at most half).

When the turns do not all fit, they are picked in this order, then shown
oldest first:

1. the latest user turn;
2. the latest assistant turn;
3. the first user turn of the span (the original ask);
4. the rest, newest first.

The turns take up to half the budget first; the summary gets what they leave.
The intro says how many turns were left out.

The budget and the picking follow t3code's `handoffBudget` and
`selectHistory`.

## What it means in use

The new agent knows only the block, about 16 KB at most. For anything that has
to be exact (the code as it is now, a test's output) it reads the files and
runs the commands again, as the block tells it to.

## The roll-over: same agent, fresh session (BE-80)

A conductor on Claude, the Assistant included, moves to a fresh Claude session
by itself before its context fills up, so its chat never has to be wrapped up.
It is the same thread link as a switch, marked `rolled`. The setting for it is
Settings → Power saver → Conductors, "Continue in a fresh session" (`rollOver`,
on by default).

| Part | Path | Does |
| --- | --- | --- |
| The roll | `electron/main/conversation/conductor-roll.ts` | `rollBusy`: the only place that says what idle is. `ConductorRolls`: when, the steps, the ways back |
| The gate | `electron/main/conversation/thread-gate.ts` | Holds what is sent to a thread while it moves, then sends it to the newest session, once |
| The texts | `shared/conductor-roll.ts` | The ask, the first message of the new session, and what hides both |
| Divider | `src/components/features/conversation/turn-view.roll.tsx` | A thin line, "Fresh session" and the time on it; press it to read the handoff |

1. Main looks every 30 seconds, with or without a window. A chat is due when
   its newest session is past 70% of where Claude compacts, it has been idle
   for 3 minutes, and nothing is typed in its composer.
2. The thread's gate closes. The old session writes a handoff of up to 4,000
   characters, in a turn nobody sees.
3. A new session starts with a conductor's first message (rules, notes,
   ledger), the handoff, and the last 6 messages word for word. It answers
   once, also unseen.
4. Idle is checked again. Only then is the link recorded, the old session
   closed and the gate opened.

**A message always wins.** One that arrives during 2 or 3 calls the roll off
and is answered by the old session. One that arrives during 4 goes to the new
session. **Any failure** (no handoff, no start, no answer) leaves the old
session as it was, and Claude compacts it as it always did; the roll is tried
again once the context has grown by 5% of the compaction point. Every step has
a time limit, the move itself too: past it, a link not on disk yet is taken
back at once and never made later, so the links alone say which session is the
newest. The gate opens only once a stopped process has really exited.

**A message from another session** that Claude runs right after the handoff
calls the roll off too: that turn is shown, and may ask for permission.

**The unseen turns use no tools.** Main refuses them through a `PreToolUse`
hook Claude asks before every tool, in every permission mode and over any allow
rule. The handoff turn may only write the conductor's memory. A usage limit met
by another session never marks an unseen turn as stopped work.

**No two rolls without a real turn between them** (from the user, a report or
another session), and none while the fill is unknown.

**The rail's actions cover the whole thread**, a switched one too. Open in
terminal, and the account a chat uses, follow the newest session. Archive,
Restore, Delete and Remove act on every session, or on none with an error
(`electron/main/terminal/thread-files.ts`, `thread-rail.ts`).

- Archive, Delete and Remove hold the gate while they act. They are refused
  while a session of the chat works; an idle one's process ends first, since it
  would write its transcript again.
- An agent's `archive_chats` takes the whole chat too, whichever session it
  names. It never calls a roll off: it is refused. The dialog shows the chat's
  title, its newest date and how many sessions it has.
- A session with no file left is passed over; one that cannot be read stops
  the action before anything moves. Restore clears every session's archived
  mark, also of those with no file.
- A session OpenCode runs has no archive, so such a chat cannot be archived. One
  archived in part by an earlier version can still be restored, or its archived
  part deleted.

**"Working" is the engine's word** where Lanework has one: Claude Code closes a
turn in its transcript only when a Stop hook ran, and writes nothing after a
`/compact`. Read alone, an idle chat looked busy. An idle engine closes only a
turn whose answer is finished in the transcript (`markTurnCut`): a turn Claude
starts by itself when a background task ends is not told to the engine before
its first answer, and a last line may be written after the engine heard the
end.

**Long threads.** The chat reads back to the newest roll-over that leaves a
full page after it, and earlier sessions only when the user scrolls up. Find in
chat, the facts and the phone still read every session. The session search
gives a match in any session of a thread to its chat, once.

## Not covered yet

- Conductors on Codex and OpenCode, ordinary sessions and run workers do not
  roll over.
- The floors that hold a retry back are in memory: a restart forgets them.
- A chain through OpenCode has not been tried end to end.
- A middle session whose transcript is gone leaves only its divider.
- A thread's summary and latest proposal read the whole chain on each call;
  they are not cached by the per-file fold yet.

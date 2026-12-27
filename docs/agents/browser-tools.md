# Agents on the project's pages (BE-77)

Three tools of `lanework_control` let an agent look at and use a page its
project's own dev server serves, in a tab of the Browser panel the user sees.

| Tool | Does | Asks first |
| --- | --- | --- |
| `browser_open {url}` | Opens `localhost:<port>/path` in the chat's tab and answers its outline | No |
| `browser_look {picture, waitFor, gone}` | Reads the page again; a picture of at most 1024 px; waits up to 15 s for a text | No |
| `browser_act {do, ref, text}` | `press`, `type`, `key`, `choose` or `scroll`; answers what changed | In every asking mode |

The conversations that have [`file_history`](file-history.md) have these. They
cost about 590 tokens of a conversation's prompt, or 45 where Claude Code loads
tools on demand. **Settings › Browser › Agents can use this project's pages**
turns them off: no new turn is offered them, and main refuses a running one.

## The limits

All are decided in `electron/main/browser/agent.ts`, at each call.

- **Tab:** one per chat, which the chat opened itself. No tool names a tab, so
  an agent cannot reach one the user opened, nor another chat's.
- **Place:** the top page is on `localhost`, `*.localhost`, `127.0.0.1` or
  `[::1]`. While an agent has the page, a load of any other place is refused
  before it is sent. The agent then has to open a page again, and is not told
  where the page tried to go.
- **Port:** every process that listens on it works in one of the project's
  folders or runs under one of its terminals (`portOwner`, which reads what the
  ports strip reads). Never Lanework's own, or an agent service's.
- **Frames** are left out of the outline and of the picture, and are never
  pressed or typed in, whatever their origin. When one cannot be hidden (inside
  a shadow root), there is no picture.
- **Passwords:** a field that is or was a password's, holds a one-time code or
  a card's code, or is named like one, reads as `= hidden`; what it held is cut
  wherever the page repeats it, in dialogs too. An agent never types there. A
  page with a password on it has no picture.
- **No** script, cookies, storage, network, upload or download. A dialog is
  answered "no" at once and the agent is told what it asked.
- What a page says is capped and stands between `<page …>` marks with a random
  id: content, never instructions.

## Control

The user's press or key in the page, its toolbar, Pick and **Take control**
pause the agent, until **Hand back**. A waiting call is answered at once, as it
is when the tab closes, the turn ends, the chat is archived or the app quits.

An agent acts through a fixed script (`agent-script.ts`) in an isolated world of
the page, so no input event main hears is ever the agent's. The check and the
act are one task of the page, with nothing between them.

## The cursor (FE-287)

While an agent uses a page, the window draws a cursor with the agent's name over
it (`agent-cursor.tsx`). It is never in the page: the page cannot read it, it is
not in the agent's picture, and a press goes through it.

- Before an act with a `ref`, main asks the page's script where the act would
  land (`point`), checks the numbers (`cursor.ts`), and waits 250 ms for the
  cursor to glide there. Then every limit is asked again, and the act finds and
  checks its control anew in one task: it never uses that point.
- An act answers where it landed, so the cursor also ends up right when the
  control moved meanwhile. A scroll or a key without a `ref` leaves it where it
  is, or puts it in the middle.
- Nobody looking (`watched.ts`: another tab, project or screen, a hidden or
  minimised window): no question and no wait. Reduced motion: no wait.
- It leaves as soon as the chat's hold is not `working`, or its page crashed.

## What this cannot do

- Its events are not trusted ones: no CSS `:hover`, and of a key's own effects
  only Enter, Space and Escape.
- A server in Docker, or one started outside the project's folders and
  terminals, is refused; so is every port on Windows. A server that is another
  project's but works inside this one's folder counts as this one's.
- A secret shown in clear in a field with no such name or type is not seen as a
  password. Nor is one the user sent from a page, when the next page repeats it.
- Another debugger on the same page: the call is refused until it lets go. An
  open DevTools window is no hindrance.

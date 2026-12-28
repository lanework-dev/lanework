# Agents on the project's pages (BE-77)

Three tools of `lanework_control` let an agent look at and use a page its
project's own dev server serves, in a tab of the Browser panel the user sees.

| Tool | Does | Asks first |
| --- | --- | --- |
| `browser_open {url}` | Opens `localhost:<port>/path` in the chat's tab and answers its outline | No |
| `browser_look {picture, refs, ref, errors, waitFor, gone}` | Reads the page again, or one part of it (`ref`), or its errors; a picture of at most 1024 px, with the refs on it (`refs`); waits up to 15 s for a text | No |
| `browser_act {do, ref, text}`, or `{steps}` in Claude Code | `press`, `type`, `key`, `choose` or `scroll`, or up to 8 of them in order; answers what changed | In every asking mode |

The conversations that have [`file_history`](file-history.md) have these. They
cost about 730 tokens of a conversation's prompt, or 45 where Claude Code loads
tools on demand. **Settings › Browser › Agents can use this project's pages**
turns them off: no new turn is offered them, and main refuses a running one.

## The page's errors (BE-81)

Every answer ends with how many errors the page has had since the last call. The
texts come with `browser_look {errors: true}`, once each: up to 20, the first ten
and the last ten, repeats folded (`agent-errors.ts`).

- **What:** `console.error`, a failed `console.assert`, uncaught errors, promises
  refused with nobody to catch, and failed requests: method, address, status or
  network error. Never a header or a body.
- **Whose:** the top document's in the agent's own tab, from `browser_open` on.
  Nothing from a frame, and nothing from while the user has the page. The
  console comes through the debugger: Electron's `console-message` says the top
  frame of what a frame of the same site logs.
- **Kept** in memory, and forgotten when the page is opened again, the tab closes
  or the chat's hold ends.
- **Cut:** each to 300 characters on one line. The page's own script takes out
  what it hides, so an error whose document went away before that is counted, and
  its text never shown. Nor is that of a document which came while the user had
  the page: no script of ours saw what they typed in it. Main then takes out
  known kinds of keys.
- **Flood:** a page that logs more than about 1,500 entries or 6 million
  characters in a second is not heard until its next document, and the answer
  says so.
- **Addresses** lose their query, fragment and sign-in. In a path, `[hidden]`
  stands for a UUID, a long run no person wrote, and a code after a word like
  `reset`, `verify` or `token`. Names, short ids and a build's file names stay.
- What the dev server's overlay says is in the outline already, and is only
  counted here.

## A long page, by its parts

An outline is cut at 150 lines or 7,000 characters. One that was cut says so and
lists the parts of the page with a ref each, which `browser_look {ref}` reads. A
part too long for one answer lists its own. A control's ref reads it alone. A
page of more than 20,000 elements is not read to its end, and the answer says so.

## Several steps

`agent-steps.ts` does each step as a call of its own: the page is read, the
cursor glides, and every limit below is asked again, right before each act. It
stops at the first step that fails, when the page becomes another one, when the
user takes over, and before a step that would start 15 s after the first. The
answer says which steps ran, which did not, and which one may have.

One card asks for all of them and lists each with what it types. **Always allow**
covers what it did: the tool, whose steps are the acts it takes one by one.

- **Only where the card can list them** (`cardListsSteps`), which is Claude Code:
  its request has the tool's arguments. Codex asks with a sentence, OpenCode with
  the tool's name, and Antigravity was never seen to send them. Those three are
  not told of `steps`, and main refuses it from them. `lanework-control
  browser.act` in a shell takes one act too: its card shows only the command.
- **Never more than a card lists:** a call's steps are at most 12,000 characters
  as JSON. An act whose input would be cut on the card is denied without asking.
  The phone has less room: it shortens long texts and keeps a line for each step.

## The control on the card

A card says which control an act is for, as `the button "Place order"`. The
phone, the chat's row and the agent's answer use the same words (`controlWords`
in `shared/browser-control.ts`).

- **What is seen comes first:** the words drawn on the control, or for a field
  its label or placeholder. What the page calls it for a screen reader is added
  when it differs: `the button "Delete everything", labelled "OK"`. Words that
  are hidden, clear, tiny or drawn outside the control do not count as seen.
- **From the page's script, never from the agent:** its call has only a ref. An
  agent that edits the page's source changes what the page shows, and the card
  then says that.
- **No value:** what a field holds is never its name, and a password is cut as in
  the outline.
- **Not Lanework's words:** a name is one line in double quotes, with none inside
  it, at most 50 characters, and what is invisible shows as a code. It is
  isolated (U+2068 to U+2069), so a right-to-left one turns nothing after it.
- **Alike:** controls the card has the same words for are told apart by their
  order on the page (`2nd of 3`), also when only one of them was read. A ref is
  nothing a person can find there, so it shows only for a control with no name at
  all, or while no page was read.
- **From the last look:** a card never waits for the page. A control the last
  look did not find on it is `a control that is no longer on the page`.
- **On the phone**, what is typed in a field is left out when any of the field's
  names is one of a secret (`holdsSecret` in `mobile/wire.ts`).

### Still the same control

As the act comes, a control that is not what the card said is refused, and the
agent has to look again. That is one of these:

- **Its name or the words on it are others.** A clock on it (`0:12`) may tick if
  the control has a label of its own; without one the clock is its name. A
  field's label may go once the field is filled.
- **It is another one of those alike** (`isSameControl` in `agent-names.ts`). A
  list drawn anew by index gives one row's button to the next row. So the words
  around each are kept too: its row, which is all that holds it and no other one
  alike. It is the same when that row moved and has the same words, or when it
  is in the same place, of as many, and the row was no other one's and has at
  least half of the words that set it apart. The page then wants the row as it
  was a moment ago; one that counts meanwhile is looked at again, three times.

## The picture

Where the page draws no background, the picture has the canvas a browser puts
there: white, or near black when the page says `color-scheme: dark`. Main draws
it (`drawCanvas`), so the page stays as it is.

`refs: true` draws each control's ref on the picture, in main and after it was
taken (`agent-marks.ts`): the page cannot see it. A control that is covered, out
of view or moving gets none. Where there is no picture, there is no numbered one.

## The limits

All are decided in `electron/main/browser/agent.ts`, at each call.

- **Tab:** one per chat, which the chat opened itself. No tool names a tab, so
  an agent cannot reach one the user opened, nor another chat's.
- **Place:** the top page is on `localhost`, `*.localhost`, `127.0.0.1` or
  `[::1]`. While an agent has the page, a load of any other place is refused
  before it is sent. The agent then has to open a page again, and is not told
  where the page tried to go.
- **The page it read:** an act is for the document and the address (path, query
  and route) the agent had read when its permission card came up, and for a
  control that is still the one it was then (`agent-cards.ts`). With no card, when
  the call came. So an act that waits behind another never lands on the page that
  one led to. Otherwise nothing is done, and the agent has to look again. The
  page checks both as it acts.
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
  password. Nor is one the user sent from a page, when the next page repeats it,
  or one they typed and cleared in a page that loaded while they had it.
- An error can hold a secret that looks like plain words, or like a short id in a
  path: that is shown.
- A page that looks for a debugger can notice this one.
- Codex, OpenCode and Antigravity ask with their own words, which do not say what
  a single act does.
- A page that writes what is typed into its address stops the steps after it, as
  does a control whose name changes.
- A card cannot tell words in the background's own colour from visible ones, nor
  read words that are a picture, CSS `content` or an icon font.
- A control that is the only one of its name has no row to compare. A "Confirm"
  drawn anew for something else while its card waits is not noticed.
- Of controls alike with nothing around them to read, or with rows of the same
  words, only the place and the count are known: a list of those that is sorted
  is not noticed. Nor is a row that came in the place of another with half of
  its words, such as "Zed 12 May" for "Ada 12 May".
- A page of more than 2,000 controls, or with no end, has no order on the card.
  There only the row tells those alike apart. Out of view it has to be the very
  same as on the card, so one that counts is refused; with nothing in it to read,
  a redrawn list is not noticed.
- The phone knows a field for a secret by the words seen on it and its label
  alone: not by a placeholder that stands beside a label.
- A time of day on a button that has a label of its own ("10:30" to "11:30")
  reads as a clock that ticked.
- Another debugger on the same page: the call is refused until it lets go. An
  open DevTools window is no hindrance.

## A project's .html file as a page (FE-290)

The user can open an `.html` or `.htm` file of the project in the Browser tab:
a press on its name in a chat (a name with a line, `index.html:40`, opens the
code), **Open in Browser** in a file's menu, or the globe on its code. No agent
can: the three tools take `localhost` only, and an agent's tab gets no file.

`file:` stays refused. `page-files.ts` serves the page on `lanework-page:`,
registered in the Browser's session alone.

- **Grant:** the host of an address is a random id main makes as the user opens
  a file, for that file's folder and that tab. It ends with the tab. The window
  names a project, a folder and a path, and is never told the address.
- **Served:** files in the page's folder and below, of the types a page loads,
  whose real path is in there too. Never a name that starts with a dot below
  that folder. The file is checked after it is opened, so a link swapped in
  between is refused.
- **Who may ask:** a document of the same grant, in the same tab (`mayAsk`, and
  `initiator` in `guests.ts`). A web page that has the address, in a tab or in a
  frame of the page itself, gets the same failed load for every file.
- **What its scripts read:** no other file. Every answer has a CSP `sandbox`
  without `allow-same-origin`, so the origin is opaque, and the scheme has
  neither `corsEnabled` nor `supportFetchAPI`. Never add those: with
  `corsEnabled` alone, XHR and `import()` read every file of the grant.
- **The internet** is open to the page, as in Chrome.
- **Following the file:** `page-watch.ts` loads the page again once a file it
  asked for is written, and `page-scroll.ts` keeps its place. Not during a Pick.

What does not work in such a page, for the same reason: `<script type="module">`
and `@font-face` with a file beside it (from the internet or inline they work),
`fetch` of a file beside it, and storage, for it and for a site it embeds.

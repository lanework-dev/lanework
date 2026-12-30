// What the file_history tool answers (BE-66): a file's commits, one line
// each, with the card and the decisions each names. The card's title comes
// from the project's own board.
//
// A card id outlives its card: a project may move to another board, or have
// its cards numbered again, and its old commits then name an id that is a
// different card today. A title is given only when the card of that id was
// already on the board when the commit was written (`cardOf`). Any other id
// stands alone, marked old. This holds for every project: it reads the two
// dates and knows of no move.
//
// NOTE: Pure but for the two reads its caller passes, so a unit run can call
// it. Subjects and titles are other people's text: one line each, cut.
import type { SessionResults } from "../../../shared/conductor-sessions";
import type { FileCommit, FileCommits } from "../git/file-history";
import { inPool } from "../in-pool";

/** The most commits one answer lists. */
export const HISTORY_LINES = 15;
/** The most characters of an answer's JSON: under 2,000 with its envelope. */
const REPLY_MAX = 1_950;
/** When the answer goes out with the titles it has, from the call's start. */
const BOARD_BY_MS = 800;
/** What the board gets at least, after a slow git. */
const BOARD_MIN_MS = 150;
/** The most ids looked up for one answer, and at once. */
const LOOKUPS_MAX = 24;
const LOOKUPS_AT_ONCE = 12;
/** Ids and decisions one line names; the rest are counted. */
const IDS_PER_LINE = 3;
const DECISIONS_PER_LINE = 5;

// ── What a commit names ─────────────────────────────────────────────────────

const ID = "[A-Z]{2,5}-\\d{1,5}";
/** Ids of other things that look like a card's. */
const NOT_A_CARD =
  /^(?:UTF|SHA|ISO|RFC|HTTP|TLS|CVE|MD|AES|RSA|ES|ECMA|GPT|GLM|UTC|GMT|IPV)-/;
const TRAILER =
  /^(?:cards?|tasks?|issues?|tickets?|closes|fixes|resolves|refs?)\s*:\s*(.+)$/gim;
/** Words before an id that do not make it another board's. */
const PLAIN_WORD =
  /^(?:and|or|see|for|from|of|in|on|to|with|by|the|per|via|after|card|cards|task|issue|ticket|refs?|part|close[sd]?|fix|fixes|fixed|resolve[sd]?|add|implement|finish|revert|update)$/i;

/** A card id a commit names. */
export interface NamedCard {
  id: string;
  /** False when a word before it may name another board: `(cloud BE-37)`. */
  sure: boolean;
}

function idsIn(text: string): NamedCard[] {
  const out: NamedCard[] = [];
  for (const match of text.matchAll(
    new RegExp(`(?<![\\w-])${ID}(?!\\w|-\\w|\\.\\d)`, "g"),
  )) {
    if (NOT_A_CARD.test(match[0])) continue;
    const before = /([\w./-]+)[ \t#]+$/.exec(text.slice(0, match.index))?.[1];
    out.push({
      id: match[0],
      sure:
        !before ||
        PLAIN_WORD.test(before) ||
        new RegExp(`^${ID}$`).test(before),
    });
  }
  return out;
}

/**
 * The cards a commit is for: its `Card:` line and the ids its subject puts in
 * brackets or first; else any in the subject; else the ids alone in brackets
 * or opening a line of its body. An id its prose only mentions is left out.
 */
export function cardsNamed(commit: {
  subject: string;
  body: string;
}): NamedCard[] {
  const { subject, body } = commit;
  const trailers = [...body.matchAll(TRAILER)].map((m) => m[1] ?? "");
  const brackets = [...subject.matchAll(/\(([^()]*)\)/g)].map(
    (m) => m[1] ?? "",
  );
  const first = new RegExp(`^(?:[\\w-]+(?:\\([^)]*\\))?!?: *)?(${ID})\\b`).exec(
    subject,
  )?.[1];
  let found = [...trailers, first ?? "", ...brackets].flatMap(idsIn);
  if (!found.length) found = idsIn(subject);
  if (!found.length)
    found = [
      ...body.matchAll(new RegExp(`\\((${ID}(?:, *${ID})*)\\)`, "g")),
      ...body.matchAll(new RegExp(`^[-*] +(${ID}):`, "gm")),
    ].flatMap((m) => idsIn(m[1] ?? ""));
  const seen = new Map<string, NamedCard>();
  for (const card of found)
    if (!seen.has(card.id)) seen.set(card.id, card);
    else if (!card.sure) seen.set(card.id, card);
  return [...seen.values()];
}

/**
 * The decision ids a commit names: `BE-52 D10`, `FE-197/D4a`, `(D1, D4)`,
 * `- D1: …`. With the card's id in front when it is not one of `own`.
 *
 * NOTE: A bare one in prose is left out: `D1` is also Cloudflare's database.
 */
export function decisionsNamed(
  commit: { subject: string; body: string },
  own: readonly string[],
): string[] {
  const text = `${commit.subject}\n${commit.body}`;
  const out = new Set<string>();
  const D = "D\\d{1,2}[a-z]?";
  for (const match of text.matchAll(
    new RegExp(`(?<![\\w-])(${ID})(?:/| +)(${D})(?![\\w-])`, "g"),
  )) {
    const [, id = "", decision = ""] = match;
    out.add(own.includes(id) ? decision : `${id}/${decision}`);
  }
  const lists = [
    ...text.matchAll(
      new RegExp(`\\((?:decisions? +)?(${D}(?:(?:, *| +and +)${D})*)\\)`, "gi"),
    ),
    ...text.matchAll(new RegExp(`^[-*] +(${D}):`, "gm")),
  ];
  for (const match of lists)
    for (const decision of (match[1] ?? "").match(new RegExp(D, "g")) ?? [])
      out.add(decision);
  return [...out];
}

// ── The board ───────────────────────────────────────────────────────────────

/** A card as the board has it now. */
export interface HistoryCard {
  /** The card's own id, not its task id. */
  id: string;
  taskId: string | null;
  title: string;
  createdAt: string | null;
}

/** The project's board; null when it has none. */
export type HistoryBoard = {
  /** The card a task id names; null when there is none. */
  lookup: (taskId: string) => Promise<HistoryCard | null>;
} | null;

/**
 * When a card came onto its board, Unix ms, or null when that is unknown.
 *
 * NOTE: The later of two dates. An import may give a card the date it had on
 * its old board, with a new number; a UUIDv7 still holds when this board
 * made the row.
 */
export function cardBorn(card: HistoryCard): number | null {
  const dates = [card.createdAt ? Date.parse(card.createdAt) : Number.NaN];
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(card.id))
    dates.push(Number.parseInt(card.id.replace("-", "").slice(0, 12), 16));
  const known = dates.filter(Number.isFinite);
  return known.length ? Math.max(...known) : null;
}

/** The title of the card `named` in a commit written `at`, or null: unsure. */
export function titleFor(
  named: NamedCard,
  at: number,
  card: HistoryCard | null,
): string | null {
  if (!card || !named.sure || card.taskId !== named.id) return null;
  const born = cardBorn(card);
  return born !== null && born <= at ? card.title : null;
}

/**
 * The title of each asked card for a commit written `at`, by the rule of
 * {@link titleFor}: null when the card may be a different one. For File
 * History (FE-282). A card the board did not answer for is left out.
 */
export async function cardTitles(
  asks: readonly { taskId: string; at: number }[],
  board: HistoryBoard,
): Promise<{ taskId: string; at: number; title: string | null }[]> {
  if (!board) return [];
  const cards = new Map<string, HistoryCard | null>();
  await inPool(
    [...new Set(asks.map((ask) => ask.taskId))],
    LOOKUPS_AT_ONCE,
    async (id) => {
      const card = await board.lookup(id).catch(() => undefined);
      if (card !== undefined) cards.set(id, card);
    },
  );
  return asks.flatMap(({ taskId, at }) => {
    const card = cards.get(taskId);
    return card === undefined
      ? []
      : [{ taskId, at, title: titleFor({ id: taskId, sure: true }, at, card) }];
  });
}

// ── The answer ──────────────────────────────────────────────────────────────

/** One line of `text`: no line break, control or direction character. */
function oneLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
}

function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max
    ? text
    : `${chars
        .slice(0, Math.max(1, max - 1))
        .join("")
        .trimEnd()}…`;
}

const rest = (total: number, shown: number) =>
  total > shown ? ` +${total - shown}` : "";

/** A looked-up card, null for none; an id the board did not answer is absent. */
type Cards = ReadonlyMap<string, HistoryCard | null>;

function lineOf(
  commit: FileCommit,
  named: NamedCard[],
  cards: Cards,
  max: number,
): { line: string; old: boolean } {
  const shown = named.slice(0, IDS_PER_LINE).map((card) => {
    const answered = cards.has(card.id);
    const title = answered
      ? titleFor(card, commit.at, cards.get(card.id) ?? null)
      : null;
    return { id: card.id, title, old: answered && title === null };
  });
  const decisions = decisionsNamed(
    commit,
    named.map((card) => card.id),
  );
  const tail = decisions.length
    ? ` [${decisions.slice(0, DECISIONS_PER_LINE).join(", ")}${rest(decisions.length, DECISIONS_PER_LINE)}]`
    : "";
  const head = `${commit.day} ${commit.sha}`;
  const titled = shown.filter((card) => card.title !== null).length;
  const bare = shown
    .map((card) => `${card.id}${card.old ? " (old)" : ""}`)
    .join("; ");
  const room = max - head.length - bare.length - tail.length - 5;
  const each = Math.max(12, Math.floor(room / Math.max(1, titled)) - 2);
  const names =
    shown
      .map((card) =>
        card.title === null
          ? `${card.id}${card.old ? " (old)" : ""}`
          : `${card.id}: ${cut(oneLine(card.title), each)}`,
      )
      .join("; ") + rest(named.length, IDS_PER_LINE);
  // No title on the line: the commit's own words, after a bar.
  const subject = titled
    ? ""
    : `| ${cut(oneLine(commit.subject), Math.max(12, room))}`;
  return {
    line: `${[head, names, subject].filter(Boolean).join(" ")}${tail}`,
    old: shown.some((card) => card.old),
  };
}

/** The answer for `found`, with the cards the board gave (`cards`). */
export function historyReply(
  found: FileCommits,
  cards: Cards,
  boardNote: string | null,
): SessionResults["files.history"] {
  if (!found.commits.length)
    return {
      commits: [],
      note: found.exists
        ? "No commit has this path: it is untracked, or not committed yet."
        : "There is no such path, and no commit has it. Check the spelling; it is relative to the project's folder.",
    };
  const named = found.commits.map(cardsNamed);
  const build = (max: number) => {
    const lines = found.commits.map((commit, i) =>
      lineOf(commit, named[i] ?? [], cards, max),
    );
    const notes = [
      lines.some((line) => line.old)
        ? "(old): the board's card of that id may be a different one; do not open it for this commit."
        : null,
      named.some((ids) => ids.length) ? boardNote : null,
      found.exists ? null : "The path is not there now.",
      found.more ? "Older commits exist." : null,
    ].filter((note) => note !== null);
    return {
      commits: lines.map((line) => line.line),
      ...(notes.length ? { note: notes.join(" ") } : {}),
    };
  };
  let max = 160;
  let reply = build(max);
  while (JSON.stringify(reply).length > REPLY_MAX && max > 40) {
    max -= 5;
    reply = build(max);
  }
  // Lines of many ids and decisions do not shrink past those.
  while (JSON.stringify(reply).length > REPLY_MAX) reply.commits.pop();
  return reply;
}

/**
 * One call: git first, then the board for as long as the answer may wait.
 *
 * @throws When git's side refuses (`fileCommits`). The board never fails a
 *   call: without it the ids stand alone.
 */
export async function fileHistory(reads: {
  commits: (limit: number) => Promise<FileCommits>;
  board: () => Promise<HistoryBoard>;
}): Promise<SessionResults["files.history"]> {
  const started = Date.now();
  const board = reads.board().then(
    (value) => ({ value }),
    () => null,
  );
  const found = await reads.commits(HISTORY_LINES);
  const ids = [
    ...new Set(found.commits.flatMap(cardsNamed).map((card) => card.id)),
  ].slice(0, LOOKUPS_MAX);
  const cards = new Map<string, HistoryCard | null>();
  if (!ids.length) return historyReply(found, cards, null);
  let note: string | null = null;
  const asking = board.then(async (read) => {
    if (!read) {
      note = "The board could not be read, so ids come without titles.";
      return;
    }
    const { value } = read;
    if (!value) {
      note = "This project has no board, so ids come without titles.";
      return;
    }
    await inPool(ids, LOOKUPS_AT_ONCE, async (id) => {
      const card = await value.lookup(id).catch(() => undefined);
      if (card !== undefined) cards.set(id, card);
    });
  });
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    asking,
    new Promise<void>((resolve) => {
      timer = setTimeout(
        resolve,
        Math.max(BOARD_MIN_MS, BOARD_BY_MS - (Date.now() - started)),
      );
    }),
  ]);
  clearTimeout(timer);
  if (!note && cards.size < ids.length)
    note = cards.size
      ? "The board did not answer for every id."
      : "The board did not answer in time, so ids come without titles.";
  return historyReply(found, cards, note);
}

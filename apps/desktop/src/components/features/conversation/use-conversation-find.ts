import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  splitHandoffText,
  splitSummary,
  type Turn,
  type UserTurn,
  withoutAttachmentPlaceholders,
} from "#/../shared/conversation";
import {
  type ExchangeMessage,
  foldPeers,
  type TurnPart,
} from "#/../shared/exchanges";
import { pickLines } from "#/../shared/pick";
import { withoutEnvelopes } from "#/lib/conversation-format";
import { type Block, type Inline, parseMarkdown } from "#/lib/markdown";
import {
  placeAttachments,
  shouldRenderPromptMarkdown,
} from "#/lib/prompt-markdown";
import { placePicks } from "#/lib/prompt-picks";
import { splitQuotes } from "#/lib/quote";
import { foldHolding } from "./turn-view.utils";

const FIND_HIGHLIGHT = "lw-chat-find";
const FIND_ACTIVE_HIGHLIGHT = "lw-chat-find-active";
const FIND_TEXT_SELECTOR = "[data-find-text]";
const FIND_IGNORE_SELECTOR = '[role="toolbar"], .sr-only, [data-quotes]';
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

export interface ChatFindMatch {
  /** The turn it is in, or the message of an exchange (FE-301). */
  readonly turnId: string;
  /** The turn to draw for it: `turnId`, or the reply that sent the message. */
  readonly within: string;
  readonly occurrence: number;
}

interface FindRunNode {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

interface FindRun {
  readonly text: string;
  readonly nodes: readonly FindRunNode[];
}

interface DomFindRange {
  readonly turnId: string;
  readonly occurrence: number;
  readonly range: Range;
}

let styled = false;

function ensureHighlightStyles(): void {
  if (styled || typeof CSS === "undefined" || !CSS.highlights) return;
  styled = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(
    [
      `::highlight(${FIND_HIGHLIGHT}) { background-color: oklch(0.88 0.14 95 / 0.45); color: inherit; }`,
      `::highlight(${FIND_ACTIVE_HIGHLIGHT}) { background-color: oklch(0.76 0.18 65 / 0.78); color: inherit; }`,
    ].join("\n"),
  );
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/** What a turn, a block of a reply or a message of an exchange says. */
const searchCache = new WeakMap<object, readonly string[]>();

function inlinePlainText(spans: readonly Inline[]): string {
  let out = "";
  for (const span of spans) {
    switch (span.kind) {
      case "break":
        out += " ";
        break;
      case "image":
        out += span.alt;
        break;
      default:
        out += span.text;
        break;
    }
  }
  return out;
}

function pushRenderedBlocks(blocks: readonly Block[], parts: string[]): void {
  for (const block of blocks) {
    switch (block.kind) {
      case "heading":
      case "paragraph":
      case "quote": {
        const text = inlinePlainText(block.spans).trim();
        if (text) parts.push(text.toLocaleLowerCase());
        break;
      }
      case "code": {
        if (block.text.trim()) parts.push(block.text.toLocaleLowerCase());
        break;
      }
      case "list": {
        for (const item of block.items) {
          const text = inlinePlainText(item.spans).trim();
          if (text) parts.push(text.toLocaleLowerCase());
          if (item.children) pushRenderedBlocks([item.children], parts);
        }
        break;
      }
      case "table": {
        for (const cell of block.header) {
          if (cell.trim()) parts.push(cell.toLocaleLowerCase());
        }
        for (const row of block.rows) {
          for (const cell of row) {
            if (cell.trim()) parts.push(cell.toLocaleLowerCase());
          }
        }
        break;
      }
      case "rule":
        break;
    }
  }
}

/** A user turn's text, as its bubble draws it. */
function userLowerTexts(turn: UserTurn): readonly string[] {
  const cached = searchCache.get(turn);
  if (cached) return cached;
  const parts: string[] = [];
  const raw = splitHandoffText(turn.text)?.message ?? turn.text;
  const titled = splitSummary(raw);
  const { rest } = splitQuotes(titled?.text ?? raw);
  if (titled?.summary) parts.push(titled.summary.toLocaleLowerCase());
  // As the bubble draws it: a picked element's two lines, then the words.
  const { words, picks, attachments } = placePicks(
    rest.trim(),
    turn.attachments,
  );
  for (const { hints } of picks) {
    const { name, where } = pickLines(hints);
    parts.push(name.toLocaleLowerCase());
    if (where) parts.push(where.toLocaleLowerCase());
  }
  const body = withoutAttachmentPlaceholders(words, attachments).trim();
  if (body) {
    const placement = placeAttachments(body, attachments);
    if (shouldRenderPromptMarkdown(body, placement.at.size > 0)) {
      pushRenderedBlocks(parseMarkdown(body, { links: true }), parts);
    } else {
      parts.push(body.toLocaleLowerCase());
    }
  }
  searchCache.set(turn, parts);
  return parts;
}

/** A block of a reply's text; `open`, one still being written. */
function textLowerTexts(
  block: { text: string },
  open: boolean,
): readonly string[] {
  const cached = searchCache.get(block);
  if (cached) return cached;
  const parts: string[] = [];
  const text = block.text.includes("<lanework_")
    ? withoutEnvelopes(block.text, false)
    : block.text;
  if (text.trim())
    pushRenderedBlocks(parseMarkdown(text, { links: true }), parts);
  if (!open) searchCache.set(block, parts);
  return parts;
}

/** A message of an exchange, as `PeerBody` draws it. */
function messageLowerTexts(text: string): readonly string[] {
  const titled = splitSummary(text);
  const parts = titled ? [titled.summary.toLocaleLowerCase()] : [];
  pushRenderedBlocks(
    parseMarkdown(titled?.text ?? text, { links: true }),
    parts,
  );
  return parts;
}

/** One piece of the chat's text, in the order the chat draws them. */
interface FindText {
  readonly turnId: string;
  readonly within: string;
  readonly texts: () => readonly string[];
}

/**
 * All the chat draws that find looks in. An exchange with another project is
 * in it folded too; messages between this project's conductors are not.
 */
function findTexts(turns: readonly Turn[]): FindText[] {
  const messages = (entries: readonly ExchangeMessage[]): FindText[] =>
    entries.map((message) => {
      let read: readonly string[] | null = null;
      return {
        turnId: message.id,
        within: message.turn,
        texts: () => {
          read ??= messageLowerTexts(message.text);
          return read;
        },
      };
    });
  return foldPeers(turns).flatMap((row): FindText[] => {
    if (row.kind === "peers") return [];
    if (row.kind === "exchange") return messages(row.exchange.messages);
    const { turn } = row;
    const own = (texts: () => readonly string[]): FindText => ({
      turnId: turn.id,
      within: turn.id,
      texts,
    });
    if (turn.role === "user") return [own(() => userLowerTexts(turn))];
    if (turn.role !== "assistant") return [];
    const parts: readonly TurnPart[] = row.parts ?? turn.blocks;
    return parts.flatMap((part) =>
      part.type === "text"
        ? [own(() => textLowerTexts(part, turn.open))]
        : part.type === "exchange"
          ? messages(part.exchange.messages)
          : [],
    );
  });
}

function countOccurrences(haystackLower: string, needleLower: string): number {
  if (!needleLower) return 0;
  let count = 0;
  let at = 0;
  while (true) {
    const found = haystackLower.indexOf(needleLower, at);
    if (found === -1) break;
    count++;
    at = found + needleLower.length;
  }
  return count;
}

function collectRuns(scope: Element): FindRun[] {
  const runs: FindRun[] = [];
  let text = "";
  let nodes: FindRunNode[] = [];
  const flush = () => {
    if (nodes.length > 0) runs.push({ text, nodes });
    text = "";
    nodes = [];
  };
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? "";
      if (value.length > 0) {
        const start = text.length;
        text += value;
        nodes.push({ node: node as Text, start, end: text.length });
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    if (element.matches(`svg, ${FIND_IGNORE_SELECTOR}`)) {
      flush();
      return;
    }
    const block = BLOCK_TAGS.has(element.tagName.toLowerCase());
    if (block) flush();
    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child);
    }
    if (block) flush();
  };
  visit(scope);
  flush();
  return runs;
}

function runRange(run: FindRun, offset: number, length: number): Range | null {
  const { nodes } = run;
  const nodeAt = (position: number, from: number, inclusive: boolean) => {
    let low = from;
    let high = nodes.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const entry = nodes[mid];
      if (!entry) break;
      if (inclusive ? entry.end >= position : entry.end > position) high = mid;
      else low = mid + 1;
    }
    return low;
  };
  const startIndex = nodeAt(offset, 0, false);
  const endIndex = nodeAt(offset + length, startIndex, true);
  const start = nodes[startIndex];
  const end = nodes[endIndex];
  if (!start || !end) return null;
  const range = new Range();
  range.setStart(start.node, offset - start.start);
  range.setEnd(end.node, offset + length - end.start);
  return range;
}

function collectTurnRanges(
  turnEl: Element,
  turnId: string,
  needleLower: string,
): DomFindRange[] {
  const ranges: DomFindRange[] = [];
  let occurrence = 0;
  for (const scope of turnEl.querySelectorAll(FIND_TEXT_SELECTOR)) {
    if (scope.parentElement?.closest(FIND_TEXT_SELECTOR)) continue;
    // Of a message unfolded inside this reply (FE-301): that one's own.
    if (scope.closest("[data-turn]") !== turnEl) continue;
    for (const run of collectRuns(scope)) {
      const lower = run.text.toLocaleLowerCase();
      let at = 0;
      while (true) {
        const found = lower.indexOf(needleLower, at);
        if (found === -1) break;
        const range = runRange(run, found, needleLower.length);
        if (range) {
          ranges.push({ turnId, occurrence, range });
          occurrence++;
        }
        at = found + needleLower.length;
      }
    }
  }
  return ranges;
}

/** Frames a match must hold its place before its scroll counts as done. */
const SETTLED_FRAMES = 3;
/** Frames a match is followed for at most. */
const SETTLE_LIMIT = 60;
/** How long typing must pause before the view goes to the first match. */
const TYPING_PAUSE_MS = 250;

/** Scrolls `range` into view; false when it is there, or can get no closer. */
function scrollRangeIntoView(
  scroller: HTMLElement,
  range: Range,
  onScroll: () => void,
): boolean {
  const rect = range.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  if (rect.height === 0 || view.height === 0) return false;
  const foot = Number.parseFloat(
    getComputedStyle(scroller).scrollPaddingBottom,
  );
  const bottomInset = Number.isNaN(foot) ? 0 : foot;
  const margin = Math.min(
    96,
    Math.max(16, (view.height - bottomInset - rect.height) / 2),
  );
  const topBound = view.top + margin;
  const bottomBound = view.bottom - margin - bottomInset;
  if (rect.top >= topBound && rect.bottom <= bottomBound) return false;
  const delta =
    rect.top < topBound
      ? rect.top - topBound
      : Math.min(rect.bottom - bottomBound, rect.top - topBound);
  const top = Math.max(
    0,
    Math.min(
      scroller.scrollTop + delta,
      scroller.scrollHeight - scroller.clientHeight,
    ),
  );
  if (Math.abs(top - scroller.scrollTop) <= 1) return false;
  onScroll();
  scroller.scrollTop = top;
  return true;
}

/**
 * Follows the match until it holds its place: turns take their height only
 * once on screen (`content-visibility`), which moves it after the scroll.
 *
 * Returns what stops it. The reader scrolling stops it too.
 */
function settleRange(
  scroller: HTMLElement,
  rangeNow: () => Range | null,
  onScroll: () => void,
): () => void {
  let raf = 0;
  let tries = 0;
  let still = 0;
  const inputs = ["wheel", "touchmove", "pointerdown"] as const;
  const stop = () => {
    cancelAnimationFrame(raf);
    for (const type of inputs) scroller.removeEventListener(type, stop);
  };
  const place = () => {
    const range = rangeNow();
    if (range && !scrollRangeIntoView(scroller, range, onScroll)) still++;
    else still = 0;
    if (still >= SETTLED_FRAMES || ++tries >= SETTLE_LIMIT) stop();
    else raf = requestAnimationFrame(place);
  };
  for (const type of inputs)
    scroller.addEventListener(type, stop, { passive: true });
  place();
  return stop;
}

export function useConversationFind({
  project,
  conversationId,
  turns,
  earlier,
  scrollerRef,
  contentRef,
  onRevealTurn,
  onScrollToMatch,
}: {
  project: string | null;
  conversationId: string;
  turns: readonly Turn[];
  earlier: number;
  scrollerRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  onRevealTurn: (turnId: string) => void;
  /** Called before the view moves to a match: the chat lets go of its end. */
  onScrollToMatch: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [focusRequestId, setFocusRequestId] = useState(0);
  const [stepRequestId, setStepRequestId] = useState(0);
  const [fullState, setFullState] = useState<{
    key: string;
    turns: readonly Turn[] | null;
    loading: boolean;
  }>({ key: "", turns: null, loading: false });

  const conversationKey = `${project ?? ""}:${conversationId}`;
  const fetchRef = useRef<{ key: string; inFlight: boolean; done: boolean }>({
    key: "",
    inFlight: false,
    done: false,
  });

  // Reset per-conversation state when switching conversations.
  useEffect(() => {
    setIsOpen(false);
    setQuery("");
    setDebouncedQuery("");
    setActiveIndex(0);
    fetchRef.current = { key: conversationKey, inFlight: false, done: false };
    setFullState({ key: conversationKey, turns: null, loading: false });
  }, [conversationKey]);

  /** Typing: matches are counted and painted, the view stays put (FE-263/V4). */
  const heldRef = useRef(false);
  useEffect(() => {
    if (!query.trim()) return;
    heldRef.current = true;
    const timer = setTimeout(() => {
      heldRef.current = false;
      setStepRequestId((id) => id + 1);
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // Debounce query updates so typing stays responsive on 500-turn chats.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery("");
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedQuery(trimmed);
      setActiveIndex(0);
    }, 60);
    return () => clearTimeout(timer);
  }, [query]);

  // Fetch full conversation turns once when find opens on a paged conversation.
  useEffect(() => {
    if (!isOpen || earlier === 0 || !project) return;
    const surface = window.desktop?.conversation;
    if (!surface) return;
    const req = fetchRef.current;
    if (req.key === conversationKey && (req.inFlight || req.done)) return;

    let cancelled = false;
    fetchRef.current = { key: conversationKey, inFlight: true, done: false };
    setFullState({ key: conversationKey, turns: null, loading: true });
    surface
      .read(project, conversationId, { full: true })
      .then((full) => {
        if (cancelled) return;
        fetchRef.current = {
          key: conversationKey,
          inFlight: false,
          done: true,
        };
        setFullState({
          key: conversationKey,
          turns: full.turns,
          loading: false,
        });
      })
      .catch(() => {
        if (cancelled) return;
        fetchRef.current = {
          key: conversationKey,
          inFlight: false,
          done: true,
        };
        setFullState({ key: conversationKey, turns: null, loading: false });
      });
    return () => {
      cancelled = true;
      if (
        fetchRef.current.key === conversationKey &&
        fetchRef.current.inFlight
      ) {
        fetchRef.current.inFlight = false;
        setFullState((current) =>
          current.key === conversationKey && current.loading
            ? { ...current, loading: false }
            : current,
        );
      }
    };
  }, [isOpen, earlier, project, conversationId, conversationKey]);

  const allTurns = useMemo(() => {
    if (fullState.key !== conversationKey || !fullState.turns?.length)
      return turns;
    const firstVisibleId = turns[0]?.id;
    if (!firstVisibleId) return fullState.turns;
    const joinAt = fullState.turns.findIndex(
      (turn) => turn.id === firstVisibleId,
    );
    if (joinAt <= 0) return turns;
    return [...fullState.turns.slice(0, joinAt), ...turns];
  }, [conversationKey, fullState.key, fullState.turns, turns]);

  const needleLower = useMemo(
    () => (isOpen ? debouncedQuery.toLocaleLowerCase() : ""),
    [isOpen, debouncedQuery],
  );

  const texts = useMemo(
    () => (isOpen ? findTexts(allTurns) : []),
    [isOpen, allTurns],
  );

  const matches = useMemo<ChatFindMatch[]>(() => {
    if (!needleLower) return [];
    const found: ChatFindMatch[] = [];
    // A reply's text may be in several pieces: counted through them all.
    const occurrences = new Map<string, number>();
    for (const { turnId, within, texts: read } of texts) {
      let occ = occurrences.get(turnId) ?? 0;
      for (const part of read()) {
        const count = countOccurrences(part, needleLower);
        for (let i = 0; i < count; i++) {
          found.push({ turnId, within, occurrence: occ });
          occ++;
        }
      }
      occurrences.set(turnId, occ);
    }
    return found;
  }, [texts, needleLower]);

  const clampedIndex =
    matches.length === 0 ? 0 : Math.min(activeIndex, matches.length - 1);
  const activeMatch = matches[clampedIndex] ?? null;

  const open = useCallback(() => {
    setIsOpen(true);
    setFocusRequestId((id) => id + 1);
  }, []);

  const close = useCallback(() => {
    setIsOpen(false);
  }, []);

  const step = useCallback(
    (delta: 1 | -1) => {
      if (matches.length === 0) return;
      // A step does not wait. Enter before the view went to the first match
      // goes there, not past it.
      const waiting = heldRef.current;
      heldRef.current = false;
      if (waiting && delta === 1) {
        setStepRequestId((id) => id + 1);
        return;
      }
      setActiveIndex((prev) => {
        const current = Math.min(prev, matches.length - 1);
        return (current + delta + matches.length) % matches.length;
      });
      setStepRequestId((id) => id + 1);
    },
    [matches.length],
  );

  // Keep latest activeMatch and scroller refs for highlight painting and reveal.
  const activeMatchRef = useRef<ChatFindMatch | null>(null);
  activeMatchRef.current = activeMatch;
  const onRevealRef = useRef(onRevealTurn);
  onRevealRef.current = onRevealTurn;
  const onScrollRef = useRef(onScrollToMatch);
  onScrollRef.current = onScrollToMatch;
  const stepSeqRef = useRef(stepRequestId);
  stepSeqRef.current = stepRequestId;

  const rangesByTurnRef = useRef<Map<string, Range[]>>(new Map());
  const cacheRef = useRef<Map<Element, readonly DomFindRange[]>>(new Map());
  const revealedStepRef = useRef<string | null>(null);
  /** Stops following the match the view last went to. */
  const stopSettleRef = useRef<(() => void) | null>(null);

  const revealActiveMatch = useCallback(() => {
    const match = activeMatchRef.current;
    const container = contentRef.current;
    const scroller = scrollerRef.current;
    if (!match || !container || !scroller || heldRef.current) return;

    const revealKey = `${stepSeqRef.current}:${match.turnId}:${match.occurrence}:${needleLower}`;
    if (revealedStepRef.current === revealKey) return;

    const turnEl = container.querySelector<HTMLElement>(
      `[data-turn="${CSS.escape(match.turnId)}"]`,
    );
    if (!turnEl) {
      // In a folded line: unfolded, which draws it. Else its turn is drawn.
      const fold = foldHolding(container, match.turnId);
      if (fold) fold.dispatchEvent(new Event("beforematch"));
      else onRevealRef.current(match.within);
      return;
    }

    const closedFold = turnEl.querySelector<HTMLElement>(
      '[data-find-fold="closed"]',
    );
    if (closedFold) {
      closedFold.dispatchEvent(new Event("beforematch"));
      return;
    }

    // Read each frame: a turn drawn again has new ranges.
    const rangeNow = () => {
      const ranges = rangesByTurnRef.current.get(match.turnId);
      const range = ranges?.[Math.min(match.occurrence, ranges.length - 1)];
      return range && range.getBoundingClientRect().height > 0 ? range : null;
    };
    const letGo = () => onScrollRef.current();

    stopSettleRef.current?.();
    if (!rangeNow()) {
      letGo();
      turnEl.scrollIntoView({ block: "center", behavior: "instant" });
    }
    stopSettleRef.current = settleRange(scroller, rangeNow, letGo);
    revealedStepRef.current = revealKey;
  }, [contentRef, needleLower, scrollerRef]);

  // Paint CSS Custom Highlights and observe DOM mutations while find is active.
  useEffect(() => {
    const container = contentRef.current;
    const highlights = typeof CSS !== "undefined" ? CSS.highlights : undefined;
    if (!isOpen || !needleLower || !container || !highlights) {
      highlights?.delete(FIND_HIGHLIGHT);
      highlights?.delete(FIND_ACTIVE_HIGHLIGHT);
      rangesByTurnRef.current.clear();
      cacheRef.current.clear();
      return;
    }

    ensureHighlightStyles();
    const inactive = new Highlight();
    const active = new Highlight();
    highlights.set(FIND_HIGHLIGHT, inactive);
    highlights.set(FIND_ACTIVE_HIGHLIGHT, active);

    const paintSelection = () => {
      active.clear();
      const match = activeMatchRef.current;
      if (!match) return;
      const domRanges = rangesByTurnRef.current.get(match.turnId);
      if (!domRanges?.length) return;
      const range = domRanges[Math.min(match.occurrence, domRanges.length - 1)];
      if (range) active.add(range);
    };

    const repaintAll = () => {
      inactive.clear();
      rangesByTurnRef.current.clear();
      const turnEls = container.querySelectorAll<HTMLElement>("[data-turn]");
      const seen = new Set<Element>();
      for (const turnEl of turnEls) {
        seen.add(turnEl);
        const turnId = turnEl.getAttribute("data-turn");
        if (!turnId) continue;
        let domMatches = cacheRef.current.get(turnEl);
        if (
          !domMatches ||
          domMatches.some(
            ({ range }) =>
              !turnEl.contains(range.startContainer) ||
              !turnEl.contains(range.endContainer),
          )
        ) {
          domMatches = collectTurnRanges(turnEl, turnId, needleLower);
          cacheRef.current.set(turnEl, domMatches);
        }
        const turnRanges: Range[] = [];
        for (const item of domMatches) {
          turnRanges.push(item.range);
          inactive.add(item.range);
        }
        if (turnRanges.length > 0) {
          rangesByTurnRef.current.set(turnId, turnRanges);
        }
      }
      for (const cached of cacheRef.current.keys()) {
        if (!seen.has(cached)) cacheRef.current.delete(cached);
      }
      paintSelection();
      revealActiveMatch();
    };

    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        repaintAll();
      });
    };

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        const target =
          mutation.target.nodeType === 1
            ? (mutation.target as Element)
            : mutation.target.parentElement;
        const turnEl = target?.closest("[data-turn]");
        if (turnEl) cacheRef.current.delete(turnEl);
      }
      schedule();
    });
    observer.observe(container, {
      subtree: true,
      childList: true,
      characterData: true,
    });

    repaintAll();

    return () => {
      observer.disconnect();
      stopSettleRef.current?.();
      if (frame !== null) cancelAnimationFrame(frame);
      cacheRef.current.clear();
      rangesByTurnRef.current.clear();
      highlights.delete(FIND_HIGHLIGHT);
      highlights.delete(FIND_ACTIVE_HIGHLIGHT);
    };
  }, [contentRef, isOpen, needleLower, revealActiveMatch]);

  // Update active highlight & reveal whenever activeMatch or stepRequestId changes.
  useEffect(() => {
    if (!isOpen || !needleLower) return;
    void stepRequestId;
    const highlights = typeof CSS !== "undefined" ? CSS.highlights : undefined;
    const active = highlights?.get(FIND_ACTIVE_HIGHLIGHT);
    if (active) {
      active.clear();
      if (activeMatch) {
        const domRanges = rangesByTurnRef.current.get(activeMatch.turnId);
        const range =
          domRanges && domRanges.length > 0
            ? domRanges[Math.min(activeMatch.occurrence, domRanges.length - 1)]
            : null;
        if (range) active.add(range);
      }
    }
    revealActiveMatch();
  }, [activeMatch, isOpen, needleLower, revealActiveMatch, stepRequestId]);

  const loadingFull = fullState.key === conversationKey && fullState.loading;

  return {
    isOpen,
    query,
    setQuery,
    matchCount: matches.length,
    activeIndex: clampedIndex,
    loadingFull,
    focusRequestId,
    open,
    close,
    step,
  };
}

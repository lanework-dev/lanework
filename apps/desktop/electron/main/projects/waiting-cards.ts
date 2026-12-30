// The cards that wait on the person, for the menu bar (FE-194/D2): those in
// a review-role lane, and those in an active-role lane whose decisions are
// not all settled.
//
// NOTE: It asks nobody. A cloud board is followed from the answers main hands
// the window anyway (a board read, a page, a card, a change feed, a write),
// so one that was not opened since the app started has no cards here. A local
// board's cards are main's own store, read again when that store changed.
//
// NOTE: No import of Electron, the store or the API client: the parts that
// decide are tested without them.
import {
  type BoardCard,
  type BoardChanges,
  type BoardChecklistItem,
  type BoardColumn,
  type BoardMoveWrite,
  type BoardQuery,
  type BoardView,
  countChecklist,
} from "../../../shared/projects";

/** Why a card waits: to be reviewed, or for its decisions. */
export type WaitingWhy = "review" | "decisions";

export interface WaitingCard {
  /** The board's project id. */
  project: string;
  id: string;
  taskId: string | null;
  title: string;
  why: WaitingWhy;
}

/** The fields of a card this file keeps. */
type SeenCard = Pick<
  BoardCard,
  | "id"
  | "taskId"
  | "title"
  | "rank"
  | "revision"
  | "columnKey"
  | "archivedAt"
  | "checklist"
  | "checklistProgress"
>;

interface Kept {
  id: string;
  taskId: string | null;
  title: string;
  rank: string;
  revision: number;
  lane: string;
  progress: { done: number; total: number } | null;
  /** Whether a decision is open; null when no read has said. */
  open: boolean | null;
}

interface Board {
  /** Lane key to role; empty until the board itself was read. */
  roles: Map<string, string | null>;
  cards: Map<string, Kept>;
}

/**
 * Whether a decision is still open: an unticked one on its own, or a
 * pick-ONE group with no option ticked. The same rule as `checklistGate`.
 */
export function hasOpenDecisions(
  items: readonly Pick<BoardChecklistItem, "section" | "group" | "checked">[],
): boolean {
  const groups = new Map<string, boolean>();
  for (const item of items) {
    if (item.section !== "decisions") continue;
    if (item.group)
      groups.set(item.group, groups.get(item.group) || item.checked);
    else if (!item.checked) return true;
  }
  return [...groups.values()].some((settled) => !settled);
}

/**
 * Whether `card` has an open decision, from what its read carried.
 *
 * A list read has no checklist, only the count of ticked boxes, verify items
 * included. All ticked means none is open; the same count as before means
 * nothing was ticked since `known` was read whole; anything else is unknown.
 */
function openOf(card: SeenCard, known: Kept | undefined): boolean | null {
  if (card.checklist) return hasOpenDecisions(card.checklist);
  const progress = card.checklistProgress;
  if (!progress) return null;
  if (progress.done >= progress.total) return false;
  return known?.progress?.done === progress.done &&
    known.progress.total === progress.total
    ? known.open
    : null;
}

const byRank = (a: Kept, b: Kept) =>
  a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id.localeCompare(b.id);

/**
 * The boards seen so far, and the cards on them that wait.
 *
 * @param changed Called after anything it was told may have changed
 *   {@link WaitingCards.list}.
 */
export function createWaitingCards(changed: () => void = () => {}) {
  const boards = new Map<string, Board>();

  const boardOf = (project: string): Board => {
    let board = boards.get(project);
    if (!board) {
      board = { roles: new Map(), cards: new Map() };
      boards.set(project, board);
    }
    return board;
  };

  const take = (board: Board, card: SeenCard): void => {
    const known = board.cards.get(card.id);
    // Two reads can land out of order; the older one says nothing new.
    if (known && card.revision < known.revision) return;
    if (card.archivedAt) {
      board.cards.delete(card.id);
      return;
    }
    board.cards.set(card.id, {
      id: card.id,
      taskId: card.taskId,
      title: card.title,
      rank: card.rank,
      revision: card.revision,
      lane: card.columnKey,
      // The service's own count first: a list row's is compared with it.
      progress:
        card.checklistProgress ??
        (card.checklist ? countChecklist(card.checklist) : null),
      open: openOf(card, known),
    });
  };

  const setLanes = (
    board: Board,
    columns: readonly Pick<BoardColumn, "key" | "role">[],
  ) => {
    board.roles = new Map(columns.map((column) => [column.key, column.role]));
  };

  return {
    /**
     * A cloud board as it was just read. A saved copy served offline
     * (`stale`) is left out: it can be from any day.
     *
     * A card known before and absent from this read is gone when the read
     * covered its whole lane; otherwise it may be on a later page.
     */
    board(view: BoardView, query: BoardQuery): void {
      if (view.stale) return;
      const board = boardOf(view.projectId);
      setLanes(board, view.columns);
      const { category, priority, tag } = query.filters;
      const narrowed = Boolean(category || priority || tag);
      const present = new Set(view.cards.map((card) => card.id));
      for (const card of [...board.cards.values()]) {
        if (present.has(card.id) || narrowed) continue;
        const complete = view.groups
          ? query.groupBy === "status" &&
            view.groups[card.lane]?.cursor === null
          : true;
        if (complete) board.cards.delete(card.id);
      }
      for (const card of view.cards) take(board, card);
      changed();
    },

    /** Cards of a board read some other way: a page, one card, a write. */
    cards(project: string, cards: readonly SeenCard[]): void {
      if (!cards.length) return;
      const board = boardOf(project);
      for (const card of cards) take(board, card);
      changed();
    },

    /** What the change feed answered. A tombstone takes its card away. */
    changes(project: string, feed: Pick<BoardChanges, "cards">): void {
      this.cards(project, feed.cards);
    },

    /** A write's answer: the card as it stands now, when it carries one. */
    write(project: string, result: BoardMoveWrite): void {
      if (result.kind === "ok") this.cards(project, [result.card]);
      else if (result.kind === "conflict")
        this.cards(project, [result.current]);
    },

    /** A card that was taken off its board. */
    gone(project: string, card: string): void {
      if (boards.get(project)?.cards.delete(card)) changed();
    },

    /**
     * A local board as main's store has it now: its lanes, and every card in
     * a review or an active one, each with its checklist.
     */
    local(
      project: string,
      columns: readonly Pick<BoardColumn, "key" | "role">[],
      cards: readonly SeenCard[],
    ): void {
      const board: Board = { roles: new Map(), cards: new Map() };
      setLanes(board, columns);
      for (const card of cards) take(board, card);
      boards.set(project, board);
      changed();
    },

    /** Forget a board: it was deleted, moved, or its account left. */
    forget(projects: Iterable<string>): void {
      let dropped = false;
      for (const project of projects)
        dropped = boards.delete(project) || dropped;
      if (dropped) changed();
    },

    /** The boards it holds. */
    projects(): string[] {
      return [...boards.keys()];
    },

    /** The cards that wait: to review first, then those with decisions. */
    list(): WaitingCard[] {
      const review: WaitingCard[] = [];
      const decisions: WaitingCard[] = [];
      for (const [project, board] of boards)
        for (const card of [...board.cards.values()].sort(byRank)) {
          const role = board.roles.get(card.lane);
          const why: WaitingWhy | null =
            role === "review"
              ? "review"
              : role === "active" && card.open
                ? "decisions"
                : null;
          if (!why) continue;
          const { id, taskId, title } = card;
          (why === "review" ? review : decisions).push({
            project,
            id,
            taskId,
            title,
            why,
          });
        }
      return [...review, ...decisions];
    },
  };
}

export type WaitingCards = ReturnType<typeof createWaitingCards>;

// ── Main's own ───────────────────────────────────────────────────────────────

const listeners = new Set<() => void>();

/** Every board this process has seen since it started. */
export const waitingCards = createWaitingCards(() => {
  for (const listener of listeners) {
    try {
      listener();
    } catch (error) {
      console.error("A waiting-cards listener failed", error);
    }
  }
});

/** Hear every change of {@link waitingCards}. Returns the unsubscribe. */
export function onWaitingCardsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

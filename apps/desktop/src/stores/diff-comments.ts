// The comments written on lines of a project's Changes diff (FE-259), until
// they are put in a conversation's composer or cleared.
//
// - Kept in this machine's `localStorage`, by project, so they outlive a
//   restart. Never sent anywhere by themselves.
// - Each keeps the code it was written on: the diff moves on, the comment
//   still says what it was about.
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { readStored, writeStored } from "#/lib/stored";
import { useComposerHandoff } from "#/stores/composer-handoff";

/** One line of the diff, as a comment keeps it. */
export interface CommentRow {
  kind: "+" | "-" | " ";
  /** Its number in the old file when `kind` is `-`, else in the new one. */
  line: number;
  text: string;
}

export interface DiffComment {
  id: string;
  path: string;
  /** The lines it was written on, the first {@link MAX_ROWS} of them. */
  rows: CommentRow[];
  /** How many lines were selected: more than `rows` holds when cut. */
  count: number;
  /** The last selected line, which the comment stands under. */
  end: Pick<CommentRow, "kind" | "line">;
  text: string;
}

/** Longest comment, in characters. */
export const MAX_COMMENT = 10_000;
const MAX_ROWS = 300;
const MAX_ROW_CHARS = 2_000;
const MAX_CODE_CHARS = 20_000;
const MAX_PER_PROJECT = 100;
/** All projects together: `localStorage` holds about 5 MB for the app. */
const MAX_TOTAL_CHARS = 1_000_000;

/** A line's text as a comment keeps it. */
export const clipRow = (text: string) => text.slice(0, MAX_ROW_CHARS);

/** The leading rows a comment keeps, within the caps. */
export function clipRows(rows: readonly CommentRow[]): CommentRow[] {
  const out: CommentRow[] = [];
  let chars = 0;
  for (const { kind, line, text } of rows.slice(0, MAX_ROWS)) {
    const kept = clipRow(text);
    chars += kept.length;
    if (out.length && chars > MAX_CODE_CHARS) break;
    out.push({ kind, line, text: kept });
  }
  return out;
}

type Comments = Record<string, DiffComment[]>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

const isKind = (value: unknown): value is CommentRow["kind"] =>
  value === "+" || value === "-" || value === " ";

function readRow(value: unknown): CommentRow | null {
  if (!isRecord(value)) return null;
  const { kind, line, text } = value;
  return isKind(kind) && isLine(line) && typeof text === "string"
    ? { kind, line, text }
    : null;
}

function readComment(value: unknown): DiffComment | null {
  if (!isRecord(value) || !Array.isArray(value.rows)) return null;
  const { id, path, text, count, end } = value;
  if (typeof id !== "string" || !id) return null;
  if (typeof path !== "string" || !path) return null;
  if (typeof text !== "string" || !text.trim()) return null;
  const read = value.rows.map(readRow);
  const rows = clipRows(read.filter((row) => row !== null));
  const last = rows.at(-1);
  // A row lost from the middle would show code nobody commented on.
  if (!last || read.includes(null)) return null;
  const cut = isLine(count) && count > rows.length;
  return {
    id,
    path,
    rows,
    count: cut ? count : rows.length,
    end:
      cut && isRecord(end) && isKind(end.kind) && isLine(end.line)
        ? { kind: end.kind, line: end.line }
        : { kind: last.kind, line: last.line },
    text: text.slice(0, MAX_COMMENT),
  };
}

/** What storage held, with everything unusable left out. */
function readComments(value: unknown): Comments {
  if (!isRecord(value)) return {};
  const out: Comments = {};
  let total = 0;
  for (const [slug, list] of Object.entries(value)) {
    if (!Array.isArray(list)) continue;
    const seen = new Set<string>();
    const kept: DiffComment[] = [];
    for (const entry of list) {
      if (kept.length === MAX_PER_PROJECT) break;
      const comment = readComment(entry);
      if (!comment || seen.has(comment.id)) continue;
      total += sizeOf(comment);
      if (total > MAX_TOTAL_CHARS) return out;
      seen.add(comment.id);
      kept.push(comment);
      out[slug] = kept;
    }
  }
  return out;
}

/** Roughly what a comment takes in storage, in characters. */
const sizeOf = (comment: DiffComment) =>
  comment.path.length +
  comment.text.length +
  comment.rows.reduce((sum, row) => sum + row.text.length + 40, 100);

interface DiffCommentsState {
  bySlug: Comments;
  /**
   * Adds a comment, or replaces the one with its id.
   *
   * @returns False when there is no room: nothing was kept, and no older
   *   comment was dropped for it.
   */
  save: (slug: string, comment: DiffComment) => boolean;
  remove: (slug: string, ids: readonly string[]) => void;
}

export const useDiffComments = create<DiffCommentsState>()(
  persist(
    (set, get) => ({
      bySlug: {},
      save: (slug, comment) => {
        const { bySlug } = get();
        const list = bySlug[slug] ?? [];
        const at = list.findIndex((entry) => entry.id === comment.id);
        const next =
          at === -1 ? [...list, comment] : list.with(at, { ...comment });
        const all = { ...bySlug, [slug]: next };
        const total = Object.values(all)
          .flat()
          .reduce((sum, entry) => sum + sizeOf(entry), 0);
        if (next.length > MAX_PER_PROJECT || total > MAX_TOTAL_CHARS)
          return false;
        set({ bySlug: all });
        return true;
      },
      remove: (slug, ids) => {
        const { [slug]: list, ...rest } = get().bySlug;
        if (!list) return;
        const next = list.filter((entry) => !ids.includes(entry.id));
        if (next.length === list.length) return;
        set({ bySlug: next.length ? { ...rest, [slug]: next } : rest });
      },
    }),
    {
      name: "lanework-diff-comments",
      version: 1,
      storage: createJSONStorage(() => ({
        getItem: readStored,
        setItem: writeStored,
        removeItem: (name) => writeStored(name, null),
      })),
      partialize: ({ bySlug }) => ({ bySlug }),
      // Another version's data is read for what it still has in common.
      migrate: (persisted) => persisted as { bySlug: Comments },
      merge: (persisted, current) => ({
        ...current,
        bySlug: readComments(
          isRecord(persisted) ? persisted.bySlug : undefined,
        ),
      }),
    },
  ),
);

/**
 * The comment boxes open now, by project: a new comment, or a kept one being
 * edited (same id).
 *
 * In memory only, and here rather than in the box: the diff draws only what is
 * on screen, so a box scrolled away unmounts with what was typed in it.
 */
interface DiffDraftsState {
  /** What each open box is on. Its `text` is what it opened with. */
  open: Comments;
  /** What is typed in each, by id. */
  texts: Record<string, string>;
  /** The box to put the caret in once it is drawn. */
  focus: string | null;
  start: (slug: string, comment: DiffComment) => void;
  write: (id: string, text: string) => void;
  close: (slug: string, id: string) => void;
  /** Whether `id` is the box to focus; asked once, then it is not. */
  takeFocus: (id: string) => boolean;
}

const sameLines = (a: DiffComment, b: DiffComment) =>
  a.path === b.path &&
  a.count === b.count &&
  a.rows[0]?.kind === b.rows[0]?.kind &&
  a.rows[0]?.line === b.rows[0]?.line;

export const useDiffDrafts = create<DiffDraftsState>((set, get) => ({
  open: {},
  texts: {},
  focus: null,
  start: (slug, comment) => {
    const { open, texts } = get();
    const list = open[slug] ?? [];
    const kept = useDiffComments.getState().bySlug[slug] ?? [];
    // The same lines again: the new-comment box already open on them.
    const already = list.find(
      (entry) =>
        entry.id === comment.id ||
        (sameLines(entry, comment) &&
          !kept.some((saved) => saved.id === entry.id)),
    );
    if (already) {
      set({ focus: already.id });
      return;
    }
    set({
      open: { ...open, [slug]: [...list, comment] },
      texts: { ...texts, [comment.id]: comment.text },
      focus: comment.id,
    });
  },
  write: (id, text) =>
    set((state) => ({ texts: { ...state.texts, [id]: text } })),
  close: (slug, id) =>
    set((state) => {
      const { [id]: _gone, ...texts } = state.texts;
      return {
        open: {
          ...state.open,
          [slug]: (state.open[slug] ?? []).filter((entry) => entry.id !== id),
        },
        texts,
      };
    }),
  takeFocus: (id) => {
    if (get().focus !== id) return false;
    set({ focus: null });
    return true;
  },
}));

/** The composer handoff's name for a conversation's own composer. */
export const chatHandoff = (conversation: string) => `chat:${conversation}`;
/** The composer handoff's name for a project's new-conversation page. */
export const newChatHandoff = (slug: string) => `new-chat:${slug}`;

/**
 * Leaves `text` for the composer named `to`, and drops the comments it was
 * made of once that composer has it.
 *
 * NOTE: Not before. A conversation that never opens takes nothing, and the
 * comments are then still there to send elsewhere.
 */
export function handDiffComments(
  slug: string,
  ids: readonly string[],
  to: string,
  text: string,
) {
  useComposerHandoff.getState().hand(to, text);
  const mine = useComposerHandoff.getState().pending;
  const off = useComposerHandoff.subscribe(({ pending }) => {
    if (pending === mine) return;
    off();
    if (pending === null) useDiffComments.getState().remove(slug, ids);
  });
}

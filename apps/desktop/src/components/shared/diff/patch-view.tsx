import { GitCompareIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type {
  CodeViewItem,
  FileContents,
  FileDiffLoadedFiles,
  FileDiffMetadata,
  SelectedLineRange,
} from "@pierre/diffs";
import { CodeView, type CodeViewHandle } from "@pierre/diffs/react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { CODE_THEME } from "#/components/shared/common/code-theme";
import { DiffFileHeader } from "#/components/shared/diff/patch-view.file-header";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { useDark } from "#/hooks/use-dark";
import { LineAction } from "./patch-view.line-action";
import {
  type DiffRow,
  diffRows,
  parsePatch,
  pickedRows,
  rangeOf,
  rowIndex,
} from "./patch-view.lines";

interface FileCounts {
  additions: number;
  deletions: number;
}

/** What stands in the diff between its lines. */
interface Annotation {
  /** A preview's file, before it was renamed. */
  previousPath?: string;
  /** The notes under a line, from {@link DiffLines}. */
  notes?: readonly string[];
}

/** The notes that stand under one line of a file. */
export interface LineNotes {
  side: "additions" | "deletions";
  /** 0 is above the file's first line. */
  lineNumber: number;
  ids: readonly string[];
}

/** What a screen does with single lines: pick some, draw notes under them. */
export interface DiffLines {
  /** What the button on a picked line does: "Comment". */
  label: string;
  onPick: (file: FileDiffMetadata, rows: DiffRow[]) => void;
  notes: ReadonlyMap<string, readonly LineNotes[]>;
  /**
   * NOTE: Kept the same between renders, or every file on screen draws its
   * notes again. `focusLines` gives the keyboard back to the diff.
   */
  render: (ids: readonly string[], focusLines: () => void) => ReactNode;
}

/** Lines a page key moves by. */
const PAGE = 20;
/** A file header's height: `h-9` in {@link DiffFileHeader}. */
const HEADER = 36;

/** The first line on screen, below the header pinned over it. */
function firstLineShown(
  view: CodeViewHandle<Annotation, undefined>,
): { id: string; line: number; side: "additions" | "deletions" } | null {
  const instance = view.getInstance();
  const root = instance?.getContainerElement();
  if (!instance || !root) return null;
  const top = root.getBoundingClientRect().top + HEADER - 1;
  for (const { id, type, element } of instance.getRenderedItems()) {
    if (type !== "diff") continue;
    const numbers =
      element.shadowRoot?.querySelectorAll<HTMLElement>(
        "[data-column-number]",
      ) ?? [];
    for (const cell of numbers) {
      const line = Number(cell.dataset.columnNumber);
      if (!line || cell.getBoundingClientRect().top < top) continue;
      return {
        id,
        line,
        side:
          cell.dataset.lineType === "change-deletion"
            ? "deletions"
            : "additions",
      };
    }
  }
  return null;
}

const SPOKEN = { "+": "added", "-": "removed", " ": "unchanged" } as const;

/** The line a selection ends on, for a screen reader. */
function spokenSelection(
  items: readonly CodeViewItem<Annotation>[],
  { id, range }: { id: string; range: SelectedLineRange },
): string | null {
  const item = items.find((entry) => entry.id === id);
  if (item?.type !== "diff") return null;
  const rows = diffRows(item.fileDiff);
  const row = rows[rowIndex(rows, range.end, range.endSide ?? range.side)];
  return row
    ? `${item.fileDiff.name}, line ${row.line} ${SPOKEN[row.kind]}: ${row.text}`
    : null;
}

const STEPS: Record<string, number> = {
  ArrowDown: 1,
  ArrowUp: -1,
  PageDown: PAGE,
  PageUp: -PAGE,
};

/** Both sides of one file in full, to expand the lines a patch leaves out. */
export type LoadSides = (
  oldPath: string,
  newPath: string,
) => Promise<{ oldText: string; newText: string }>;

/**
 * A unified patch, rendered by `@pierre/diffs`: the part of the pull request
 * diff that does not care where the patch came from.
 *
 * Shared by the pull request's Code tab and the local repository's Changes
 * and History. It takes a PATCH, not a pull request's file list: GitHub hands
 * over hunks that need headers first, local git prints a whole patch, and
 * both end here as the same string.
 *
 * `CodeView`, not `PatchDiff`. `PatchDiff` refuses a patch naming more than
 * one file ("Provided patch must contain exactly 1 file diff"), and
 * `CodeView` virtualizes, so a forty-file change renders what is on screen,
 * not all of it.
 */
export function PatchView({
  patch,
  files: parsed,
  counts,
  loadSides,
  diffStyle,
  focus,
  header,
  fileLeading,
  fileActions,
  preview,
  lines,
}: {
  patch: string;
  /** `patch` parsed already ({@link parsePatch}), when the caller needs it too. */
  files?: FileDiffMetadata[];
  /**
   * Line counts by path, from whoever produced the patch.
   *
   * NOTE: The caller's numbers, not ones summed from parsed hunks: they are
   * the numbers the list beside the diff already shows, and a patch GitHub
   * truncated has hunks that add up to less than what changed.
   */
  counts: Map<string, FileCounts>;
  loadSides: LoadSides;
  diffStyle: "split" | "unified";
  /** A file to bring on screen; `at` moves on every request, even a repeat. */
  focus: { path: string; at: number } | null;
  /** Drawn above the first file, inside the scroller. */
  header?: ReactNode;
  /** Per-file controls before the name: a stage checkbox. */
  fileLeading?: (path: string) => ReactNode;
  /** Per-file controls after the counts: restore. */
  fileActions?: (path: string) => ReactNode;
  /** Non-text files use a file-level annotation in the same virtual scroller. */
  preview?: {
    paths: ReadonlySet<string>;
    render: (path: string, previousPath?: string) => ReactNode;
  };
  /** Lines can be picked, and carry notes. */
  lines?: DiffLines;
}) {
  const dark = useDark();
  // Which files are folded shut, by item id. Held HERE, not by the library:
  // `collapsed` is a field on each item and `CodeView` is controlled, so the
  // host owns the state and the control that flips it.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  // The handle `focus` steers. NOTE: `scrollTo` is the only way to reach a
  // file virtualization has not rendered yet. An anchor or `scrollIntoView`
  // on the header works for the files on screen and silently does nothing
  // for the rest.
  const view = useRef<CodeViewHandle<Annotation, undefined>>(null);
  // VirtualizedFile's prepared layout and rendered file must share identity,
  // including when a collapsed/offscreen preview is brought back on screen.
  const previewFiles = useRef(new Map<string, FileContents>());
  const pane = useRef<HTMLDivElement>(null);
  const hintId = useId();

  // Called only when somebody expands something, never to draw the diff. A
  // change touching forty files would otherwise be eighty reads for context
  // nobody asked to see.
  const loadDiffFiles = useCallback(
    async (fileDiff: FileDiffMetadata): Promise<FileDiffLoadedFiles> => {
      const newPath = fileDiff.name;
      const oldPath = fileDiff.prevName ?? fileDiff.name;
      const { oldText, newText } = await loadSides(oldPath, newPath);
      return {
        oldFile: { name: oldPath, contents: oldText },
        newFile: { name: newPath, contents: newText },
      };
    },
    [loadSides],
  );

  const picking = lines !== undefined;
  const options = useMemo(
    () => ({
      enableLineSelection: picking,
      enableGutterUtility: picking,
      theme: CODE_THEME,
      themeType: dark ? ("dark" as const) : ("light" as const),
      diffStyle,
      overflow: "scroll" as const,
      stickyHeaders: true,
      // Only previews are `file` items here. Hide the empty source line the
      // library supplies below their file-level annotation, including its gutter.
      unsafeCSS: `[data-file] [data-line], [data-file] [data-gutter] { display: none; }
        [data-file] [data-content] { grid-column: 1 / -1; }`,
      // NOTE: The JS highlighter, not the wasm one. This window's CSP is
      // `script-src 'self'` with no `wasm-unsafe-eval` (see `protocol.ts`), so
      // the wasm engine would be blocked, silently, at highlight time.
      preferredHighlighter: "shiki-js" as const,
      // `gap: 0` so the files read as one list instead of a column of loose
      // cards; the hairline on each header does the separating.
      layout: { paddingTop: 0, paddingBottom: 8, gap: 0 },
      // NOTE: The custom header's real height (`h-9` in `DiffFileHeader`),
      // not the library's 44px default. CodeView lays out a collapsed file
      // from this estimate: left at 44, three folded files reserve 24px more
      // than they draw, and the sticky stack sits that far down from the top
      // as a blank band. Change both together.
      itemMetrics: { diffHeaderHeight: 36 },
      loadDiffFiles,
    }),
    [dark, diffStyle, loadDiffFiles, picking],
  );

  const files = useMemo(() => parsed ?? parsePatch(patch), [parsed, patch]);

  // The lines picked now. NOTE: Dropped in the render that brings another
  // patch: the same numbers are other lines there, and the library throws on
  // a selection in a file that has no hunk left.
  const [selection, setSelection] = useState<{
    id: string;
    range: SelectedLineRange;
  } | null>(null);
  const [selectedIn, setSelectedIn] = useState(files);
  if (selectedIn !== files) {
    setSelectedIn(files);
    setSelection(null);
  }

  // Where the selection was when it was let go, for the arrow keys to go on
  // from. NOTE: Let go on the way back from a note, since the library keeps
  // the line's button at a selection's foot: no other line would show one.
  const left = useRef<typeof selection>(null);
  const latest = useRef(selection);
  useEffect(() => {
    latest.current = selection;
  });
  const focusLines = useCallback(() => {
    left.current = latest.current ?? left.current;
    setSelection(null);
    pane.current?.focus({ preventScroll: true });
  }, []);

  // What each item was last drawn from. NOTE: `version` has to move when the
  // item's value does. CodeView compares items by it alone, so with the same
  // version it ignores a fold, a note, and a file whose diff changed.
  const drawn = useRef(
    new Map<
      string,
      {
        fileDiff: FileDiffMetadata;
        shut: boolean;
        notes: string;
        version: number;
      }
    >(),
  );
  const notes = lines?.notes;
  const items = useMemo<CodeViewItem<Annotation>[]>(() => {
    const versionOf = (
      id: string,
      fileDiff: FileDiffMetadata,
      shut: boolean,
      notes: string,
    ) => {
      const last = drawn.current.get(id);
      if (
        last?.fileDiff === fileDiff &&
        last.shut === shut &&
        last.notes === notes
      )
        return last.version;
      const version = (last?.version ?? -1) + 1;
      drawn.current.set(id, { fileDiff, shut, notes, version });
      return version;
    };
    const paths = new Set(files.map((file) => file.name));
    for (const path of previewFiles.current.keys())
      if (!paths.has(path)) previewFiles.current.delete(path);
    return files.map((fileDiff, index) => {
      // The name is unique within one change; the index rides along so a
      // malformed entry cannot collide with a real one.
      const id = `${index}:${fileDiff.name}`;
      const shut = collapsed[id] === true;
      if (preview?.paths.has(fileDiff.name)) {
        let file = previewFiles.current.get(fileDiff.name);
        if (!file) {
          file = { name: fileDiff.name, contents: "", lang: "text" };
          previewFiles.current.set(fileDiff.name, file);
        }
        return {
          id,
          type: "file" as const,
          file,
          annotations: [
            { lineNumber: 0, metadata: { previousPath: fileDiff.prevName } },
          ],
          collapsed: shut,
          version: versionOf(id, fileDiff, shut, ""),
        };
      }
      const under = notes?.get(fileDiff.name) ?? [];
      return {
        id,
        type: "diff" as const,
        fileDiff,
        annotations: under.map(({ side, lineNumber, ids }) => ({
          side,
          lineNumber,
          metadata: { notes: ids },
        })),
        collapsed: shut,
        version: versionOf(id, fileDiff, shut, JSON.stringify(under)),
      };
    });
  }, [files, collapsed, preview?.paths, notes]);

  const idByPath = useMemo(
    () =>
      new Map(files.map((file, index) => [file.name, `${index}:${file.name}`])),
    [files],
  );

  const renderCustomHeader = useCallback(
    (item: CodeViewItem<Annotation>) => {
      const path = item.type === "diff" ? item.fileDiff.name : item.file.name;
      const previousPath =
        item.type === "diff"
          ? item.fileDiff.prevName
          : item.annotations?.[0]?.metadata.previousPath;
      const file = counts.get(path);
      return (
        <DiffFileHeader
          path={path}
          previousPath={previousPath ?? null}
          additions={file?.additions ?? 0}
          deletions={file?.deletions ?? 0}
          collapsed={collapsed[item.id] === true}
          leading={fileLeading?.(path)}
          actions={fileActions?.(path)}
          onToggle={() =>
            setCollapsed((current) => ({
              ...current,
              [item.id]: current[item.id] !== true,
            }))
          }
        />
      );
    },
    [collapsed, counts, fileActions, fileLeading],
  );

  // Unfolding is part of the answer. Landing on a collapsed header would look
  // exactly like a click that did nothing. NOTE: unfolded in the render that
  // asks (or once its file arrives), so the file is never drawn folded first.
  const focusId = focus ? idByPath.get(focus.path) : undefined;
  const [unfoldedFor, setUnfoldedFor] = useState<{
    focus: typeof focus;
    id: string | undefined;
  } | null>(null);
  if (unfoldedFor?.focus !== focus || unfoldedFor.id !== focusId) {
    setUnfoldedFor({ focus, id: focusId });
    if (focusId !== undefined && collapsed[focusId] === true)
      setCollapsed({ ...collapsed, [focusId]: false });
  }
  // The scroll alone stays an effect: it reaches into the virtualized view.
  // Once per request: a patch read again must not pull the page back to a
  // file somebody has scrolled away from.
  const scrolledFor = useRef<typeof focus>(null);
  useEffect(() => {
    if (!focus || scrolledFor.current === focus) return;
    const id = idByPath.get(focus.path);
    if (id === undefined) return;
    scrolledFor.current = focus;
    view.current?.scrollTo({
      type: "item",
      id,
      align: "start",
      behavior: "instant",
    });
  }, [focus, idByPath]);

  const onPick = lines?.onPick;
  const pick = useCallback(
    (id: string, range: SelectedLineRange) => {
      const item = view.current?.getItem(id);
      if (item?.type !== "diff") return;
      const rows = pickedRows(item.fileDiff, range);
      if (rows.length) onPick?.(item.fileDiff, rows);
    },
    [onPick],
  );

  const label = lines?.label ?? "";
  const renderLineAction = useCallback(
    (
      hovered: () =>
        | { lineNumber: number; side?: SelectedLineRange["side"] }
        | undefined,
      item: CodeViewItem<Annotation>,
    ) => (
      <LineAction
        label={label}
        onClick={() => {
          const picked = view.current?.getSelectedLines();
          if (picked?.id === item.id) return pick(item.id, picked.range);
          const line = hovered();
          if (!line) return;
          const range = {
            start: line.lineNumber,
            side: line.side,
            end: line.lineNumber,
            endSide: line.side,
          };
          setSelection({ id: item.id, range });
          pick(item.id, range);
        }}
      />
    ),
    [label, pick],
  );

  const renderNotes = lines?.render;
  const renderPreview = preview?.render;
  const renderAnnotation = useCallback(
    (
      annotation: { metadata: Annotation },
      // NOTE: `@pierre/diffs` 1.6 passes the file or diff being drawn second
      // and the item third. The item is the one this view built, so its name
      // is the path the preview was asked for.
      _fileOrDiff: unknown,
      item: CodeViewItem<Annotation>,
    ) =>
      item.type === "file"
        ? renderPreview?.(item.file.name, annotation.metadata.previousPath)
        : renderNotes?.(annotation.metadata.notes ?? [], focusLines),
    [renderPreview, renderNotes, focusLines],
  );

  const renderHeader = useCallback(() => header, [header]);

  /** Selects from `start` to `row`, and brings `row` on screen. */
  const goTo = (
    id: string,
    row: DiffRow,
    start: Pick<SelectedLineRange, "start" | "side"> = rangeOf(row, row),
  ) => {
    const to = rangeOf(row, row);
    setSelection({
      id,
      range: { ...to, start: start.start, side: start.side },
    });
    view.current?.scrollTo({
      type: "line",
      id,
      lineNumber: row.line,
      side: to.side,
      align: "nearest",
      behavior: "instant",
    });
  };

  const move = (step: number, extend: boolean) => {
    const open = items.flatMap((item) =>
      item.type === "diff" && !item.collapsed && diffRows(item.fileDiff).length
        ? [{ id: item.id, rows: diffRows(item.fileDiff) }]
        : [],
    );
    const from = selection ?? left.current;
    const at = open.findIndex((item) => item.id === from?.id);
    const current = open[at];
    const { end = 0, side, endSide = side } = from?.range ?? {};
    const head = current ? rowIndex(current.rows, end, endSide) : -1;
    if (head === -1) {
      const shown = view.current && firstLineShown(view.current);
      const file = open.find((item) => item.id === shown?.id) ?? open[0];
      const index = shown
        ? rowIndex(file?.rows ?? [], shown.line, shown.side)
        : 0;
      const row = file?.rows[Math.max(index, 0)];
      if (file && row) goTo(file.id, row);
      return;
    }
    const { id, rows } = current;
    const next = head + step;
    // A selection stays in its file; the line alone goes on to the next one.
    const beyond = next < 0 ? open[at - 1] : open[at + 1];
    if (!extend && beyond && !rows[next]) {
      const first = next < 0 ? beyond.rows.at(-1) : beyond.rows[0];
      if (first) goTo(beyond.id, first);
      return;
    }
    const row = rows[Math.min(Math.max(next, 0), rows.length - 1)];
    if (row)
      goTo(
        id,
        row,
        extend
          ? (selection?.range ?? { start: end, side: endSide })
          : undefined,
      );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Only for the pane itself, never a header's button or a note's field.
    // NOTE: A click or a drag on the lines leaves the keyboard on the scroller.
    const scroller = view.current?.getInstance()?.getContainerElement();
    if (event.target !== event.currentTarget && event.target !== scroller)
      return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const step = STEPS[event.key];
    if (step) move(step, event.shiftKey);
    else if (event.key === "Enter" && selection)
      pick(selection.id, selection.range);
    else if (event.key === "Escape" && selection) setSelection(null);
    else return;
    event.preventDefault();
  };

  if (!items.length)
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {header}
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HugeiconsIcon icon={GitCompareIcon} strokeWidth={1.8} />
            </EmptyMedia>
            <EmptyTitle>Nothing to show</EmptyTitle>
            <EmptyDescription>
              There is no change in this diff.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );

  const code = (
    <CodeView
      ref={view}
      items={items}
      options={options}
      selectedLines={picking ? selection : undefined}
      onSelectedLinesChange={picking ? setSelection : undefined}
      renderGutterUtility={picking ? renderLineAction : undefined}
      renderCustomHeader={renderCustomHeader}
      renderAnnotation={renderAnnotation}
      // NOTE: `overflow-y-auto` HERE, on CodeView's own root. It virtualizes
      // against this element, so it must be the scroller, but it does not set
      // `overflow` itself: without this the root computes `visible` and the
      // nearest `overflow-hidden` ancestor clips it. Nor may it sit inside a
      // second scroller, which would leave it no viewport to measure.
      className="min-h-0 min-w-0 flex-1 overflow-y-auto"
      renderCodeViewHeader={header ? renderHeader : undefined}
    />
  );
  if (!picking) return code;

  const spoken = selection && spokenSelection(items, selection);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is a form's; this groups a diff's lines.
    <div
      ref={pane}
      role="group"
      aria-label="Diff lines"
      aria-describedby={hintId}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the lines are in a shadow root and only partly drawn, so the pane takes the keys for them.
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="focus-visible:after:ring-accent-brand relative flex min-h-0 min-w-0 flex-1 flex-col outline-none focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:z-10 focus-visible:after:ring-2 focus-visible:after:ring-inset"
    >
      <p id={hintId} className="sr-only">
        Up and Down select a line, with Shift several. Enter: {label}.
      </p>
      <p aria-live="polite" className="sr-only">
        {spoken}
      </p>
      {code}
    </div>
  );
}

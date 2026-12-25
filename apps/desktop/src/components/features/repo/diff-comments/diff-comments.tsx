import type { FileDiffMetadata } from "@pierre/diffs";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  DiffLines,
  LineNotes,
  LoadSides,
} from "#/components/shared/diff/patch-view";
import {
  type DiffRow,
  diffRows,
} from "#/components/shared/diff/patch-view.lines";
import {
  clipRows,
  type DiffComment,
  useDiffComments,
  useDiffDrafts,
} from "#/stores/diff-comments";
import { DiffNote } from "./diff-comments.note";
import { needsText, type Place, placeComment } from "./diff-comments.utils";

const NONE: DiffComment[] = [];
type Places = ReadonlyMap<string, Place>;

/**
 * Where each comment stands, for the notes in the diff.
 *
 * A context, not a prop: the diff keeps its notes as drawn, and only the ones
 * that moved are to be drawn again.
 */
const PlacesContext = createContext<Places>(new Map());

export function DiffCommentPlaces({
  places,
  children,
}: {
  places: Places;
  children: ReactNode;
}) {
  return <PlacesContext value={places}>{children}</PlacesContext>;
}

function Notes({
  slug,
  ids,
  focusLines,
}: {
  slug: string;
  ids: readonly string[];
  focusLines: () => void;
}) {
  const places = useContext(PlacesContext);
  return ids.map((id) => (
    <DiffNote
      key={id}
      slug={slug}
      id={id}
      place={places.get(id)}
      focusLines={focusLines}
    />
  ));
}

/** The comments whose file has no change any more, above the diff. */
export function LostDiffComments({
  slug,
  places,
}: {
  slug: string;
  places: Places;
}) {
  const lost = [...places].filter(([, place]) => place.at === null);
  if (!lost.length) return null;
  return (
    <section
      aria-label="Comments on files no longer changed"
      className="py-1.5"
    >
      {lost.map(([id, place]) => (
        <DiffNote
          key={id}
          slug={slug}
          id={id}
          place={place}
          showPath
          focusLines={() => {}}
        />
      ))}
    </section>
  );
}

/**
 * The files' lines on disk, for comments on unchanged lines the patch leaves
 * out: read once per patch, and only for files that have such a comment.
 */
function useFileTexts(
  files: FileDiffMetadata[],
  comments: readonly DiffComment[],
  loadSides: LoadSides,
): Record<string, string[]> {
  const [read, setRead] = useState<{
    files: FileDiffMetadata[];
    texts: Record<string, string[]>;
  }>({ files, texts: {} });
  const asked = useRef<{ files: FileDiffMetadata[]; paths: Set<string> }>({
    files,
    paths: new Set(),
  });
  useEffect(() => {
    if (asked.current.files !== files)
      asked.current = { files, paths: new Set() };
    const { paths } = asked.current;
    for (const comment of comments) {
      const file = files.find((entry) => entry.name === comment.path);
      if (!file || paths.has(file.name) || !needsText(comment, file)) continue;
      paths.add(file.name);
      // A read that fails leaves the comment as it is, not outdated.
      void loadSides(file.prevName ?? file.name, file.name)
        .then(({ newText }) => {
          if (asked.current.files !== files) return;
          setRead((current) => ({
            files,
            texts: {
              ...(current.files === files ? current.texts : {}),
              [file.name]: newText.split("\n"),
            },
          }));
        })
        .catch(() => {});
    }
  }, [files, comments, loadSides]);
  return read.files === files ? read.texts : NO_TEXTS;
}
const NO_TEXTS: Record<string, string[]> = {};

/**
 * The comments of `slug` on its diff: where each stands now, and what
 * {@link PatchView} needs to draw them and to start new ones.
 */
export function useDiffCommentLines(
  slug: string,
  files: FileDiffMetadata[],
  loadSides: LoadSides,
): { lines: DiffLines; places: Places } {
  const comments = useDiffComments((state) => state.bySlug[slug]) ?? NONE;
  const open = useDiffDrafts((state) => state.open[slug]) ?? NONE;
  const start = useDiffDrafts((state) => state.start);
  /** Comments written on lines that show only since the file was expanded. */
  const expanded = useRef(new WeakMap<FileDiffMetadata, Set<string>>());

  const all = useMemo(
    () => [
      ...comments,
      ...open.filter((draft) => !comments.some(({ id }) => id === draft.id)),
    ],
    [comments, open],
  );
  const texts = useFileTexts(files, all, loadSides);

  const places = useMemo(() => {
    const out = new Map<string, Place>();
    if (!all.length) return out;
    const byPath = new Map(
      files.map((file, index) => [file.name, { file, index }]),
    );
    for (const comment of all) {
      const found = byPath.get(comment.path);
      const file = found?.file;
      const { row, ...place } = placeComment(
        comment,
        file,
        file && !file.isPartial ? file.additionLines : texts[comment.path],
        Boolean(file && expanded.current.get(file)?.has(comment.id)),
      );
      out.set(comment.id, {
        ...place,
        order: (found?.index ?? files.length) * 1e7 + row,
      });
    }
    return out;
  }, [all, files, texts]);

  const notes = useMemo(() => {
    const out = new Map<string, LineNotes[]>();
    for (const { id, path } of all) {
      const at = places.get(id)?.at;
      if (!at) continue;
      const list = out.get(path) ?? [];
      const same = list.findIndex(
        (entry) => entry.side === at.side && entry.lineNumber === at.lineNumber,
      );
      if (same === -1) list.push({ ...at, ids: [id] });
      else list[same] = { ...at, ids: [...list[same].ids, id] };
      out.set(path, list);
    }
    return out;
  }, [all, places]);

  const onPick = useCallback(
    (file: FileDiffMetadata, rows: DiffRow[]) => {
      const last = rows.at(-1);
      if (!last) return;
      const id = crypto.randomUUID();
      if (!diffRows(file).includes(last)) {
        const ids = expanded.current.get(file) ?? new Set();
        expanded.current.set(file, ids.add(id));
      }
      start(slug, {
        id,
        path: file.name,
        rows: clipRows(rows),
        count: rows.length,
        end: { kind: last.kind, line: last.line },
        text: "",
      });
    },
    [slug, start],
  );
  const render = useCallback(
    (ids: readonly string[], focusLines: () => void) => (
      <Notes slug={slug} ids={ids} focusLines={focusLines} />
    ),
    [slug],
  );
  const lines = useMemo(
    () => ({ label: "Comment", onPick, notes, render }),
    [onPick, notes, render],
  );
  return { lines, places };
}

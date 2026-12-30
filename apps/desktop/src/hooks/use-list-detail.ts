import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Layout, usePanelRef } from "react-resizable-panels";
import { useNarrow } from "./use-narrow";
import { usePersistedLayout } from "./use-persisted-layout";

/** Under this width a list and what is open beside it cannot both be read. */
const BOTH_PX = 640;

/** The widest a list may be, of the whole. */
export const LIST_MAX = 0.45;

/** How long the width stands still before a drag or a glide has ended. */
const SETTLED_MS = 400;

interface ListDetailState {
  /** One column at a time; null until measured, before the first paint. */
  narrow: boolean | null;
  /** The item last open, for a list that has none marked now. */
  last: string | null;
  /** The page opened this item by itself: nobody pressed it. */
  picked: (key: string) => void;
}

/** For what a page draws in either column (`ListDetail`). */
export const ListDetailContext = createContext<ListDetailState>({
  narrow: false,
  last: null,
  picked: () => {},
});

/** The way back from the one column on screen; null when there is none. */
export const BackContext = createContext<{
  label: string;
  back: () => void;
} | null>(null);

export const useListDetailState = () => useContext(ListDetailContext);

/** An item's row: `data-row`, or the link whose address ends with it. */
function rowOf(list: HTMLElement, key: string): HTMLElement | null {
  for (const row of list.querySelectorAll<HTMLElement>("[data-row], a[href]")) {
    if (row.dataset.row === key) return row;
    if (
      row instanceof HTMLAnchorElement &&
      row.pathname.endsWith(`/${encodeURIComponent(key)}`)
    )
      return row;
  }
  return null;
}

/** Whether the focus is in a field of text: a checkbox is an input too. */
function typesInto(focused: Element | null): boolean {
  let field = focused;
  // The file tree draws its rename field in a shadow root.
  while (field?.shadowRoot?.activeElement)
    field = field.shadowRoot.activeElement;
  return (
    field instanceof HTMLElement &&
    (field.isContentEditable ||
      field.matches(
        "textarea, input:not([type=checkbox], [type=radio], [type=button])",
      ))
  );
}

/** Whether the focus is somewhere a person would lose it from. */
function focusHeld(): boolean {
  const active = document.activeElement;
  return (
    active !== null && active !== document.body && active.checkVisibility()
  );
}

/**
 * A list with one item open beside it, and one of the two at a time where the
 * page is too narrow for both: the list, then what is pressed in it, with a
 * button back (FE-291, FE-313). `ListDetail` draws it.
 *
 * - Both columns stay mounted, so a scroll, a draft or an open comment is
 *   still there across the limit; the one away is not displayed, which keeps
 *   Tab and a screen reader out of it.
 * - The saved width is only written by a drag (`usePersistedLayout`). The list
 *   gives way before the limit is reached, so on the way back it is given the
 *   width it had.
 * - A page that narrows keeps the list while somebody types in it, and the
 *   focus with it. Otherwise what is open is shown, a row just pressed
 *   included, unless the page picked it by itself.
 *
 * @param open What is open, as its row names it; null shows the list.
 * @param asked For a page whose open item has no address: a new value each
 *   time an item is opened, the one already open included.
 * @param onBack Closes it: the list's own address, for a page with one.
 */
export function useListDetail({
  id,
  remembered = true,
  panels = ["list", "detail"],
  size = "340px",
  open,
  asked,
  back: label,
  onBack,
  onRead,
  row = rowOf,
}: {
  /** The panel group's id, under which the widths are saved. */
  id: string;
  /** Off, a dragged width is not saved. */
  remembered?: boolean;
  panels?: [list: string, detail: string];
  /** The list's width until one is dragged. */
  size?: string;
  open: string | null;
  asked?: unknown;
  /** The button's name: "Back to the …". */
  back: string;
  onBack: () => void;
  /**
   * For a page whose open item has no address: it narrowed while the focus was
   * in the detail, which should stay on screen.
   */
  onRead?: () => void;
  row?: (list: HTMLElement, key: string) => HTMLElement | null | undefined;
}) {
  const list = useRef<HTMLElement | null>(null);
  const detail = useRef<HTMLDivElement | null>(null);
  const latest = useRef({ open, onBack, onRead, row });
  useLayoutEffect(() => {
    latest.current = { open, onBack, onRead, row };
  });

  // ── Which column a page that narrows keeps ────────────────────────────────
  /** The list stays, though an item is open; `for` is that opening. */
  const [held, setHeld] = useState<{ for: unknown } | null>(null);
  /** The item the page opened by itself, until somebody is in it. */
  const picked = useRef<string | null>(null);
  const unpick = useRef(false);
  const opening = asked === undefined ? open : asked;
  const [measure, narrow] = useNarrow(BOTH_PX, (narrowed) => {
    if (!narrowed) return;
    const active = document.activeElement;
    const now = latest.current;
    if (detail.current?.contains(active)) {
      picked.current = null;
      if (now.open === null) now.onRead?.();
      return;
    }
    const typing =
      (list.current?.clientWidth ?? 0) > 0 &&
      list.current?.contains(active) &&
      typesInto(active);
    unpick.current = now.open !== null && now.open === picked.current;
    if (now.open !== null && (typing || unpick.current))
      setHeld({ for: opening });
  });
  if (held && (held.for !== opening || narrow === false)) setHeld(null);
  const show = useCallback(() => {
    picked.current = null;
    setHeld(null);
  }, []);
  // Closed too: opened again, it was pressed. The page marks its next pick
  // after this, in an effect that is not a layout one.
  useLayoutEffect(() => {
    if (open !== picked.current) picked.current = null;
  }, [open]);
  // Its address opened again changes nothing else: the row pressed, or ⌘K.
  const router = useRouter();
  const addressed = asked === undefined;
  useEffect(
    () =>
      addressed
        ? router.subscribe("onBeforeNavigate", ({ hrefChanged }) => {
            if (!hrefChanged) show();
          })
        : undefined,
    [router, addressed, show],
  );

  const box = useRef<HTMLElement | null>(null);
  const attach = useCallback(
    (node: HTMLElement | null) => {
      box.current = node;
      measure(node);
    },
    [measure],
  );
  const reading = narrow === true && open !== null && held === null;

  const [last, setLast] = useState(open);
  if (open !== null && open !== last) setLast(open);

  // ── Widths ────────────────────────────────────────────────────────────────
  const [listId] = panels;
  const panelRef = usePanelRef();
  const persisted = usePersistedLayout(id, panels);
  const defaultLayout = remembered ? persisted.defaultLayout : undefined;
  const save = persisted.onLayoutChanged;
  /** The list's px before it gave way; null for a page made narrow. */
  const had = useRef<number | null>(null);
  const owed = useRef(false);
  const settling = useRef<number | undefined>(undefined);
  const saved = defaultLayout?.[listId];

  const giveBack = useCallback(() => {
    const panel = panelRef.current;
    const width = box.current?.clientWidth ?? 0;
    // Dragged shut or in focus mode: shut it stays.
    if (!panel || width < BOTH_PX || panel.isCollapsed()) return;
    // Owed until the page stands still: the panels learn of a new width after
    // this, and then keep the px they had at the one before.
    window.clearTimeout(settling.current);
    settling.current = window.setTimeout(() => {
      const now = box.current?.clientWidth ?? 0;
      if (panelRef.current !== panel || now < BOTH_PX) return;
      // Never wide before: what a page made at this width has.
      had.current ??= panel.getSize().inPixels || null;
      owed.current = had.current === null || had.current > now * LIST_MAX;
    }, SETTLED_MS);
    if (had.current !== null) panel.resize(`${had.current}px`);
    else panel.resize(saved ? `${saved}%` : size);
  }, [panelRef, saved, size]);
  useEffect(() => () => window.clearTimeout(settling.current), []);

  const onLayoutChanged = useCallback(
    (layout: Layout, meta: { isUserInteraction: boolean }) => {
      if (remembered) save(layout, meta);
      const width = box.current?.clientWidth ?? 0;
      // Of what the two columns share, which is all but the handle's 1px.
      const list = ((layout[listId] ?? 0) / 100) * (width - 1);
      if (width < BOTH_PX || list === 0) return;
      if (meta.isUserInteraction) {
        had.current = list;
        owed.current = false;
      } else if (owed.current) giveBack();
      else had.current ??= list;
    },
    [remembered, save, listId, giveBack],
  );

  // ── The focus ─────────────────────────────────────────────────────────────
  /** Where the focus was in the list, for an item with no row of its own. */
  const spot = useRef<HTMLElement | null>(null);
  const was = useRef({ narrow, reading });
  const left = useRef(last);
  useLayoutEffect(() => {
    left.current = last;
  });

  useLayoutEffect(() => {
    const before = was.current;
    was.current = { narrow, reading };
    if (narrow === null) return;
    if (narrow) owed.current = true;
    else if (before.narrow) giveBack();
    // What the page picked is closed, as if it had been narrow from the start.
    if (narrow && unpick.current) latest.current.onBack();
    unpick.current = false;
    // Back on the list: its row takes the focus the button had. Not when the
    // focus is elsewhere, as on the window's own Go back.
    if (!narrow || reading || !before.reading || focusHeld()) return;
    const land = (retry: boolean) => {
      const { current: column } = list;
      if (!column || focusHeld()) return;
      const key = left.current;
      const target = key ? latest.current.row(column, key) : null;
      if (target) target.focus();
      // A windowed list draws its rows again a frame after it has a height.
      else if (retry) requestAnimationFrame(() => land(false));
      else if (spot.current?.isConnected) spot.current.focus();
      else {
        // The column itself, while it holds the focus: one that always took it
        // would take it from every press between two rows.
        column.tabIndex = -1;
        column.addEventListener(
          "blur",
          () => column.removeAttribute("tabindex"),
          { once: true },
        );
        column.focus();
      }
    };
    land(true);
  }, [narrow, reading, giveBack]);

  return {
    id,
    panels,
    size,
    narrow,
    /** The one column on screen is the detail. */
    reading,
    last,
    label,
    onBack,
    attach,
    panelRef,
    list,
    detail,
    /** The open item is asked for again, by a row that opens nothing new. */
    show,
    /** The focus came to something in the list. */
    entered: (target: EventTarget | null) => {
      if (target instanceof HTMLElement) spot.current = target;
    },
    /** The open item was pressed or scrolled: somebody is in it. */
    touched: useCallback(() => {
      picked.current = null;
    }, []),
    picked: useCallback((key: string) => {
      picked.current = key;
    }, []),
    defaultLayout,
    onLayoutChanged,
  };
}

export type ListDetailControl = ReturnType<typeof useListDetail>;

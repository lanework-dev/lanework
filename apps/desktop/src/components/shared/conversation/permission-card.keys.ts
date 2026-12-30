// The question card's keys from anywhere in the window (FE-304): a letter
// chooses its option, Enter continues.
import { type RefObject, useLayoutEffect, useRef } from "react";

/** Where a letter is text, or belongs to a list that searches as one types. */
const TYPING =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm, .cm-editor, [role="menu"], [role="listbox"], [role="combobox"], [role="tree"], [role="grid"], [role="dialog"], [role="alertdialog"]';
/** What Enter presses by itself. */
const PRESSED =
  'button, a[href], summary, [role="button"], [role="link"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="option"], [role="menuitem"]';
/** Anything open over the page. */
const POPUP =
  '[data-slot="select-content"][data-open], [data-slot="popover-content"][data-open], [role="menu"][data-open], [role="listbox"][data-open], [role="dialog"][data-open], [role="alertdialog"][data-open]';

/** How long a card that just came forward takes no key, in ms. */
const SETTLE = 350;
/**
 * The same for a card that came while a field had the focus, counted from the
 * last key: it stands in the composer's place, so the rest of a sentence would
 * land on it.
 */
const PAUSE = 1000;

interface Card {
  root: HTMLElement;
  /** The one in front of its chat, not behind it or above it in the list. */
  front: boolean;
  /** Takes `key` (a letter in lower case, or "Enter"); false to leave it. */
  press: (key: string) => boolean;
  /** Ignores keys until this long after `heard`; 0 once it takes them. */
  wait: number;
  heard: number;
}

/** Every question card drawn, seen or not. */
const cards = new Set<Card>();
/** Whether the last press or focus was in the side panel, not the page. */
let paneLast = false;

const inPane = (node: Element | null) =>
  !!node?.closest('[data-testid="side-pane"]');

const onReach = ({ target }: Event) => {
  if (target instanceof Element) paneLast = inPane(target);
};

const reaches = (event: Event, selector: string) =>
  event
    .composedPath()
    .some((node) => node instanceof Element && node.matches(selector));

/**
 * The one card a key is for: the one the focus is in, else the front card of
 * a chat on screen. With a chat in the page and one in the side panel both
 * asking, the side last pressed or focused has it, the page until then.
 */
function cardFor(target: EventTarget | null): Card | undefined {
  const all = [...cards];
  const own = all.find(
    (card) => target instanceof Node && card.root.contains(target),
  );
  if (own) return own;
  const seen = all.filter(
    ({ front, root }) =>
      front && !root.closest("[inert]") && root.checkVisibility(),
  );
  return (
    seen.find((card) => inPane(card.root) === paneLast) ??
    seen.find((card) => !inPane(card.root)) ??
    seen[0]
  );
}

function onKeyDown(event: KeyboardEvent) {
  const now = performance.now();
  for (const card of cards) {
    if (!card.wait) continue;
    if (now - card.heard >= card.wait) card.wait = 0;
    else if (card.wait === PAUSE) card.heard = now;
  }
  if (event.defaultPrevented || event.repeat || event.isComposing) return;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const key = event.key === "Enter" ? "Enter" : event.key.toLowerCase();
  if (key !== "Enter" && !/^[a-z]$/.test(key)) return;
  if (reaches(event, TYPING)) return;
  if (key === "Enter" && reaches(event, PRESSED)) return;
  if (document.querySelector(POPUP)) return;
  const card = cardFor(event.target);
  if (card && !card.wait && card.press(key)) event.preventDefault();
}

function add(card: Card) {
  if (cards.size === 0) {
    paneLast = inPane(document.activeElement);
    window.addEventListener("pointerdown", onReach, true);
    window.addEventListener("focusin", onReach, true);
    window.addEventListener("keydown", onKeyDown);
  }
  cards.add(card);
}

function remove(card: Card) {
  cards.delete(card);
  if (cards.size > 0) return;
  window.removeEventListener("pointerdown", onReach, true);
  window.removeEventListener("focusin", onReach, true);
  window.removeEventListener("keydown", onKeyDown);
}

/** Gives the card at `root` its keys while it is drawn. */
export function useQuestionKeys(
  root: RefObject<HTMLElement | null>,
  front: boolean,
  press: (key: string) => boolean,
) {
  const card = useRef<Card | null>(null);
  const latest = useRef(press);
  useLayoutEffect(() => {
    latest.current = press;
  });
  useLayoutEffect(() => {
    if (!root.current) return;
    const own: Card = {
      root: root.current,
      front: false,
      press: (key) => latest.current(key),
      wait: 0,
      heard: 0,
    };
    card.current = own;
    add(own);
    return () => remove(own);
  }, [root]);
  useLayoutEffect(() => {
    if (!card.current) return;
    card.current.front = front;
    if (!front) return;
    // NOTE: Read here, before the browser takes the focus off a composer this
    // very commit has hidden.
    card.current.wait = document.activeElement?.matches(TYPING)
      ? PAUSE
      : SETTLE;
    card.current.heard = performance.now();
  }, [front]);
}

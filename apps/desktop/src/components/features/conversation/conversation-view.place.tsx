import { Component, type RefObject } from "react";
import { foldHolding } from "./turn-view.utils";

interface Props {
  /** Where the lines of the chat stand (`placesOf`): measured as it changes. */
  places: string;
  scroller: RefObject<HTMLElement | null>;
  /** Whether something else has the scroll: the end, a glide, an older page. */
  held: () => boolean;
}

/** What the reader had in view, and where from the top of the window. */
interface Seen {
  /** Elements outside the lines, the likeliest to be still drawn first. */
  nodes: { node: Element; top: number }[];
  /** The message being read in an unfolded line, which goes where it goes. */
  message: { id: string; top: number } | null;
  /** A message of the line that has the focus. */
  focused: string | null;
}

const LINE = "[data-exchange]";
/** What of a turn is compared: its words, and its rows of work. */
const PIECES = "[data-find-text], button";

const holds = (line: Element | null | undefined): string | null =>
  line?.getAttribute("data-holds")?.split(" ")[0] ?? null;

/**
 * Keeps the reader's place as an exchange's line moves down to its newest
 * message (FE-301): the text above closes up, which would pull the view along,
 * and the line drawn anew would lose the focus.
 *
 * NOTE: A class for `getSnapshotBeforeUpdate`, the one moment React gives with
 * the old page still laid out. The browser's own scroll anchoring is off here
 * (`overflow-anchor`): the chat follows its end by itself.
 */
export class KeepPlace extends Component<Props, object, Seen | null> {
  override getSnapshotBeforeUpdate(before: Props): Seen | null {
    const box = this.props.scroller.current;
    if (before.places === this.props.places || !box) return null;
    const line = document.activeElement?.closest(LINE);
    const focused = line && box.contains(line) ? holds(line) : null;
    if (this.props.held()) return { nodes: [], message: null, focused };
    const view = box.getBoundingClientRect();
    const middle = (view.top + view.bottom) / 2;
    const inView = (node: Element) => {
      const { top, bottom, height } = node.getBoundingClientRect();
      return height > 0 && bottom > view.top && top < view.bottom
        ? { node, top, bottom }
        : null;
    };
    let message: Seen["message"] = null;
    const nodes: Seen["nodes"] = [];
    for (const turn of box.querySelectorAll("[data-turn]")) {
      const seen = inView(turn);
      if (!seen) continue;
      if (turn.closest(LINE)) {
        if (seen.top <= middle && seen.bottom > middle)
          message = { id: turn.getAttribute("data-turn") ?? "", top: seen.top };
        continue;
      }
      for (const piece of turn.querySelectorAll(PIECES))
        if (!piece.closest(LINE)) {
          const at = inView(piece);
          if (at) nodes.push(at);
        }
      nodes.push(seen);
    }
    // One that starts in view first: it moves with whatever is above it.
    nodes.sort((a, b) => Number(a.top < view.top) - Number(b.top < view.top));
    return { nodes, message, focused };
  }

  override componentDidUpdate(
    _props: Props,
    _state: object,
    seen: Seen | null,
  ): void {
    const box = this.props.scroller.current;
    if (!seen || !box) return;
    const { message, focused } = seen;
    const read =
      message &&
      box.querySelector(`${LINE} [data-turn="${CSS.escape(message.id)}"]`);
    const kept = read
      ? { node: read, top: message.top }
      : seen.nodes.find(({ node }) => node.isConnected);
    if (kept) {
      const moved = kept.node.getBoundingClientRect().top - kept.top;
      if (Math.abs(moved) >= 1) box.scrollTop += moved;
    }
    if (focused && !box.contains(document.activeElement))
      foldHolding(box, focused)
        ?.querySelector("button")
        ?.focus({ preventScroll: true });
  }

  override render() {
    return null;
  }
}

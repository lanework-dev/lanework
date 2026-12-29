import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/**
 * Whether an element is narrower than `limit` px, as it is resized.
 *
 * - By the element's own width, never the window's: the rail, the side panel
 *   and the interface scale all take from it.
 * - `limit` must not change what the element's parent gives it, or the two
 *   layouts would chase each other.
 *
 * @param onCross The answer is about to change while the element is on screen.
 *   The page is still as it was, focus included, and what this sets is drawn
 *   together with the new answer.
 * @returns A ref for the element, and the answer: null until it is measured,
 *   which is before the first paint. No width (a hidden tab) changes nothing.
 */
export function useNarrow(
  limit: number,
  onCross?: (narrow: boolean) => void,
): [ref: (node: HTMLElement | null) => void, narrow: boolean | null] {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [narrow, setNarrow] = useState<boolean | null>(null);
  const crossing = useRef(onCross);
  useLayoutEffect(() => {
    crossing.current = onCross;
  });
  useLayoutEffect(() => {
    if (!node) return;
    let now: boolean | null = null;
    const read = () => {
      if (node.clientWidth > 0) now = node.clientWidth < limit;
      return now;
    };
    setNarrow(read());
    const watch = new ResizeObserver(() => {
      const before = now;
      const after = read();
      if (after === before) return;
      // Before the paint: a frame of the old layout at the new width wraps a
      // column to a few letters a line, and loses the place it scrolled to.
      flushSync(() => {
        if (before !== null && after !== null) crossing.current?.(after);
        setNarrow(after);
      });
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, [node, limit]);
  return [setNode, narrow];
}

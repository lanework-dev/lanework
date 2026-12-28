import { ArrowLeft01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useWorktree } from "#/stores/worktree";

/** Under this width the list and the diff cannot both be read. */
const BOTH_PX = 640;

/**
 * Changes in a side pane too narrow for the list and the diff side by side
 * (FE-291): one at a time, the list first. A file pressed in the list opens
 * the diff on it, and `back` returns to the list.
 *
 * NOTE: By the pane's own width, never the window's, and in script rather
 * than a container query: a split's panels cannot stand in one place.
 *
 * @param embedded Whether it stands in a side pane; the page is never narrow.
 */
export function useGitStack(embedded: boolean): {
  box: RefObject<HTMLDivElement | null>;
  narrow: boolean;
  /** Narrow only: the diff is on screen, not the list. */
  reading: boolean;
  back: () => void;
} {
  const box = useRef<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  const focus = useWorktree((state) => state.focus);
  // The file open when the pane was made is not one pressed in it.
  const [left, setLeft] = useState(focus);

  useLayoutEffect(() => {
    const node = box.current;
    if (!embedded || !node) return;
    const measure = () => {
      if (node.clientWidth > 0) setNarrow(node.clientWidth < BOTH_PX);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [embedded]);

  const back = useCallback(() => {
    const { focus: open } = useWorktree.getState();
    setLeft(open);
    // The list is drawn again by the next frame: its row takes the focus.
    requestAnimationFrame(() => {
      if (!open) return;
      box.current
        ?.querySelector<HTMLElement>(
          `[data-path="${CSS.escape(open.path)}"] button`,
        )
        ?.focus();
    });
  }, []);

  return {
    box,
    narrow,
    reading: narrow && focus !== null && focus !== left,
    back,
  };
}

/** Back from the diff to the list; it takes the focus the list had. */
export function BackToChanges({ onBack }: { onBack: () => void }) {
  const button = useRef<HTMLButtonElement | null>(null);
  useEffect(() => button.current?.focus({ preventScroll: true }), []);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={button}
            variant="ghost"
            size="icon"
            aria-label="Back to the changed files"
            onClick={onBack}
            className="text-muted-foreground -ml-2"
          />
        }
      >
        <HugeiconsIcon
          icon={ArrowLeft01Icon}
          strokeWidth={2}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>Back to the changed files</TooltipContent>
    </Tooltip>
  );
}

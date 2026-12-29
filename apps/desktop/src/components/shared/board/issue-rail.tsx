import { SidebarRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "#/components/ui/button";
import { SOLID_SURFACE } from "#/components/ui/menu-surface";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useCovered } from "#/hooks/use-covered";
import { useNarrow } from "#/hooks/use-narrow";
import { cn } from "#/lib/utils";

/** Below this, an issue and a docked 288px rail no longer both fit. */
const DOCKED_MIN = 760;

/** The rail's id, which its toggle names in `aria-controls`. */
const RAIL_ID = "issue-properties";

/**
 * An issue's properties beside it: docked in a wide pane, a sheet over the
 * issue in a narrow one, shut until asked for. The page of an issue and the
 * one that writes a new issue both hold it.
 *
 * @param docked Whether a wide pane shows it.
 * @param min The pane's width from which it is docked.
 */
export function useIssueRail(docked: boolean, min = DOCKED_MIN) {
  const rail = useRef<HTMLElement | null>(null);
  /** The focus is in the rail, or was in the docked one a narrow pane lost. */
  const focused = useRef(false);
  const [attach, measured] = useNarrow(min, () => {
    focused.current = rail.current?.contains(document.activeElement) ?? false;
  });
  const narrow = measured === true;
  // NOTE: Widening shuts the sheet while rendering, so narrowing again later
  // starts shut rather than reopening the one left from before.
  const [floating, setFloating] = useState(false);
  if (!narrow && floating) setFloating(false);
  const shown = narrow ? floating : docked;

  const shut = useCallback(() => setFloating(false), []);
  const covered = useCovered();
  useEffect(() => {
    if (!floating) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !covered())
        shut();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [floating, covered, shut]);

  // The sheet takes the focus, and the button gets it back. Only a focus that
  // went with the rail: one already moved elsewhere stays there.
  const toggle = useRef<HTMLButtonElement | null>(null);
  const was = useRef(shown);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = shown;
    if (!narrow || before === shown) return;
    if (shown) {
      focused.current = true;
      rail.current?.focus({ preventScroll: true });
    } else if (focused.current && document.activeElement === document.body)
      toggle.current?.focus();
  }, [narrow, shown]);

  return {
    /** Ref for the pane the rail is a part of, which must be `relative`. */
    attach,
    narrow,
    shown,
    /** The sheet is over the issue. */
    floating,
    shut,
    flip: () => setFloating((open) => !open),
    rail,
    toggle,
  };
}

type IssueRailControl = ReturnType<typeof useIssueRail>;

export function IssueRail({
  control,
  children,
}: {
  control: IssueRailControl;
  children: ReactNode;
}) {
  const { narrow, shown, shut, rail } = control;
  if (!shown) return null;
  return (
    <>
      {narrow && (
        // A click beside the sheet puts it away.
        <button
          type="button"
          aria-label="Hide properties"
          tabIndex={-1}
          onClick={shut}
          className="absolute inset-0 z-20 cursor-default bg-transparent"
        />
      )}
      <aside
        key="rail"
        ref={rail}
        id={RAIL_ID}
        aria-label="Issue properties"
        tabIndex={narrow ? -1 : undefined}
        className={cn(
          "flex w-72 shrink-0 flex-col outline-none",
          narrow
            ? cn(
                SOLID_SURFACE,
                "absolute inset-y-0 right-0 z-30 max-w-[calc(100%-2rem)] rounded-none",
              )
            : // surface-ok: docked, it is a column of the pane
              "border-border bg-background border-l",
        )}
      >
        {children}
      </aside>
    </>
  );
}

/** Shows the rail or puts it away, from the window's title row. */
export function IssueRailToggle({
  control,
  name,
  onToggle,
}: {
  control: IssueRailControl;
  /** What the rail is called on this page. */
  name: string;
  onToggle: () => void;
}) {
  const { shown, toggle } = control;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={toggle}
            type="button"
            variant="ghost"
            size="icon"
            className={cn("size-7", shown && "bg-foreground/[0.07]")}
            aria-pressed={shown}
            aria-controls={shown ? RAIL_ID : undefined}
            aria-label={name}
            onClick={onToggle}
          />
        }
      >
        <HugeiconsIcon
          icon={SidebarRight01Icon}
          className="text-muted-foreground size-4"
          strokeWidth={1.8}
        />
      </TooltipTrigger>
      <TooltipContent>
        {shown ? "Hide" : "Show"} {name.toLowerCase()}
      </TooltipContent>
    </Tooltip>
  );
}

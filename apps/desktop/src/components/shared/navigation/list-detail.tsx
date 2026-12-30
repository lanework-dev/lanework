import { ArrowLeft01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useContext, useEffect, useMemo, useRef } from "react";
import { Button } from "#/components/ui/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#/components/ui/resizable";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import {
  BackContext,
  LIST_MAX,
  ListDetailContext,
  type ListDetailControl,
} from "#/hooks/use-list-detail";
import { cn } from "#/lib/utils";

/**
 * A page's two columns: the list, and what is open from it. `useListDetail`
 * says how wide the list is, and which of the two is on screen when there is
 * room for one.
 *
 * NOTE: The narrow page is the same two panels, one of them away (app.css,
 * `[data-stacked]`), not another tree: neither column mounts again when the
 * side panel is dragged across the limit.
 */
export function ListDetail({
  control,
  list,
  detail,
  handle,
  min = "280px",
  collapsible = false,
  windowRow = true,
}: {
  control: ListDetailControl;
  /** The list's column; without one the detail stands alone. */
  list: ReactNode;
  detail: ReactNode;
  /** The name of the handle between the two. */
  handle: string;
  min?: string;
  /** It can be dragged shut, and shut by focus mode. */
  collapsible?: boolean;
  /** The columns start at the window's top row, beside its buttons (app.css). */
  windowRow?: boolean;
}) {
  const { narrow, reading, last, label, onBack, picked, touched } = control;
  const [listId, detailId] = control.panels;
  const both = Boolean(list);
  const stacked = narrow === true && both;
  const state = useMemo(
    () => ({ narrow, last, picked }),
    [narrow, last, picked],
  );
  const away = stacked && reading;
  const back = useMemo(
    () => (away ? { label, back: onBack } : null),
    [away, label, onBack],
  );
  return (
    <ListDetailContext.Provider value={state}>
      <ResizablePanelGroup
        id={control.id}
        elementRef={control.attach}
        data-stacked={stacked ? "" : undefined}
        defaultLayout={both ? control.defaultLayout : undefined}
        onLayoutChanged={both ? control.onLayoutChanged : undefined}
      >
        {both && (
          <>
            <ResizablePanel
              id={listId}
              data-list-column={windowRow ? "" : undefined}
              data-away={away ? "" : undefined}
              // The detail then starts at the card's edge, as beside a list
              // dragged shut. Only then: the panel sets it itself.
              {...(away && { "data-collapsed": "" })}
              panelRef={control.panelRef}
              defaultSize={control.size}
              minSize={min}
              maxSize={`${LIST_MAX * 100}%`}
              collapsible={collapsible}
              collapsedSize={collapsible ? "0px" : undefined}
              groupResizeBehavior="preserve-pixel-size"
              onFocusCapture={(event) => control.entered(event.target)}
            >
              <div
                ref={(node) => {
                  control.list.current = node;
                }}
                className="flex h-full min-h-0 flex-col outline-none"
              >
                {list}
              </div>
            </ResizablePanel>
            <ResizableHandle aria-label={handle} disabled={stacked} />
          </>
        )}
        <ResizablePanel
          id={detailId}
          data-away={stacked && !reading ? "" : undefined}
          minSize="40%"
          elementRef={control.detail}
          onPointerDownCapture={touched}
          onKeyDownCapture={touched}
          onWheelCapture={touched}
        >
          <BackContext.Provider value={back}>{detail}</BackContext.Provider>
        </ResizablePanel>
      </ResizablePanelGroup>
    </ListDetailContext.Provider>
  );
}

/**
 * Back from the detail to the list, first in the detail's header. Nothing
 * where both are on screen, so a header holds it always.
 *
 * It takes the focus the pressed row had; one that is elsewhere, as in the
 * palette the item was opened from, stays there.
 */
export function BackToList({ className }: { className?: string }) {
  const context = useContext(BackContext);
  return context && <BackButton {...context} className={className} />;
}

/** A detail with no header of its own, as a message: one, for the way back. */
export function BackHeader({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {useContext(BackContext) && (
        <header className="window-drag-region border-sidebar-border flex h-11 shrink-0 items-center border-b ps-3">
          <BackToList />
        </header>
      )}
      {children}
    </div>
  );
}

function BackButton({
  label,
  back,
  className,
}: {
  label: string;
  back: () => void;
  className?: string;
}) {
  const button = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (active && active !== document.body) {
      // On a row that went away with its list, it is for that list's button:
      // the page and the side panel may show the same view.
      const lost = active.closest("[data-stacked]");
      if (active.checkVisibility() || lost?.contains(button.current) === false)
        return;
    }
    button.current?.focus({ preventScroll: true });
  }, []);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={button}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={label}
            onClick={back}
            className={cn(
              "window-no-drag text-muted-foreground shrink-0",
              className,
            )}
          />
        }
      >
        <HugeiconsIcon
          icon={ArrowLeft01Icon}
          strokeWidth={2}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

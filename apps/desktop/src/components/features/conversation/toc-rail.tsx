import { Fragment, useState } from "react";
import type { PromptLine } from "#/components/features/conversation/turn-view.utils";
import { cn } from "#/lib/utils";

/** Fewer prompts than this and there is nothing to find: no rail (D5). */
const TOC_MIN = 3;
/** One tick's slot, px — its hit area; the rail shrinks them to fit. */
const TICK = 12;

/**
 * The conversation's table of contents (D5): one short tick per prompt on
 * the left edge, the one in view brighter and longer. Hovering a tick shows
 * the prompt and the first line of its answer; a click scrolls to it.
 */
export function TocRail({
  entries,
  current,
  onJump,
  embedded = false,
}: {
  entries: PromptLine[];
  current: string | null;
  onJump: (id: string) => void;
  /**
   * In a side pane, whose chat has a gutter of 20px and not 40: the rail is
   * drawn small enough to stand in it, and its preview for the narrowest pane.
   */
  embedded?: boolean;
}) {
  const [hover, setHover] = useState<{ index: number; top: number } | null>(
    null,
  );
  if (entries.length < TOC_MIN) return null;
  const shown = hover ? entries[hover.index] : undefined;
  return (
    <nav
      aria-label="Prompts in this conversation"
      onPointerLeave={() => setHover(null)}
      // On the left, clear of the Sessions panel on the right; its preview
      // opens rightwards, over the chat.
      className={cn(
        "absolute top-[calc((100%-var(--chat-foot,0px))/2)] z-30 flex -translate-y-1/2 flex-col",
        embedded ? "left-0.5 w-4" : "left-4 w-7",
      )}
      // Centred in what the foot leaves of the chat.
      style={{
        height: `min(${entries.length * TICK}px, calc((100% - var(--chat-foot, 0px)) * 0.7))`,
      }}
    >
      {entries.map((entry, index) => {
        const active = entry.id === current;
        // Where the latest compaction falls: a small gap marks it.
        const boundary =
          index > 0 && entries[index - 1]?.compacted && !entry.compacted;
        return (
          <Fragment key={entry.id}>
            {boundary && (
              <span
                aria-hidden="true"
                title="Compacted above: out of the model's context"
                className="bg-foreground/30 my-1 ml-[5px] size-1 shrink-0 rounded-full"
              />
            )}
            <button
              type="button"
              aria-label={entry.prompt}
              aria-current={active ? "location" : undefined}
              onClick={() => onJump(entry.id)}
              onPointerEnter={(event) =>
                setHover({
                  index,
                  top:
                    event.currentTarget.offsetTop +
                    event.currentTarget.offsetHeight / 2,
                })
              }
              onFocus={(event) =>
                setHover({
                  index,
                  top:
                    event.currentTarget.offsetTop +
                    event.currentTarget.offsetHeight / 2,
                })
              }
              onBlur={() => setHover(null)}
              className="group/tick flex min-h-0 flex-1 items-center justify-start outline-none"
            >
              <span
                aria-hidden="true"
                className={cn(
                  // Always one width, scaled from the left: `scaleX`
                  // composites where a changing width re-laid out the rail.
                  "h-[1.5px] origin-left rounded-full transition-[transform,background-color] duration-150 motion-reduce:transition-none",
                  embedded ? "ml-0.5 w-3" : "w-[18px]",
                  // Hovered or focused, a tick reads as the current one: long
                  // and in full ink, so the eye knows where a click lands.
                  active
                    ? "bg-foreground"
                    : cn(
                        "group-hover/tick:bg-foreground group-focus-visible/tick:bg-foreground scale-x-[0.667] group-hover/tick:scale-x-100 group-focus-visible/tick:scale-x-100",
                        entry.compacted
                          ? "bg-foreground/12"
                          : "bg-foreground/25",
                      ),
                )}
              />
            </button>
          </Fragment>
        );
      })}
      {shown && hover && (
        // Glass, as the composer's menus: the chat blurred under it.
        <div
          role="tooltip"
          className="text-popover-foreground ring-foreground/12 dark:ring-foreground/15 bg-popover/40 dark:bg-muted/45 pointer-events-none absolute left-9 flex w-80 -translate-y-1/2 flex-col gap-1.5 rounded-2xl px-4 py-3.5 text-[length:calc(13px*var(--lw-font-scale,1))] shadow-[0_12px_40px_-8px_rgb(0_0_0/0.45),inset_0_1px_0_0_rgb(255_255_255/0.06)] ring-1 before:absolute before:inset-0 before:-z-1 before:rounded-[inherit] before:backdrop-blur-xl before:backdrop-saturate-[1.8]"
          style={{
            top: hover.top,
            ...(embedded && { left: 20, width: 248 }),
          }}
        >
          {shown.compacted && (
            <p className="text-muted-foreground text-[length:calc(11.5px*var(--lw-font-scale,1))]">
              Compacted: out of the model's context
              {shown.folded ? ", folded in the chat" : ""}
            </p>
          )}
          <p className="truncate text-[length:calc(14px*var(--lw-font-scale,1))] font-medium">
            {shown.prompt}
          </p>
          {shown.reply && (
            <p className="text-muted-foreground line-clamp-2 leading-relaxed">
              {shown.reply}
            </p>
          )}
          {shown.more && (
            <p className="text-muted-foreground/80 border-foreground/15 mt-0.5 line-clamp-2 border-l-2 ps-3 leading-relaxed">
              {shown.more}
            </p>
          )}
        </div>
      )}
    </nav>
  );
}

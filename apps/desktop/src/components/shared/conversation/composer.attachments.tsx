import { Cancel01Icon, Folder01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useRef, useState } from "react";
import {
  PICK_HINTS,
  type PickHint,
  type PickHints,
  pickLines,
} from "#/../shared/pick";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { Dialog, DialogContent, DialogTitle } from "#/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "#/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { cn } from "#/lib/utils";

/**
 * The remove button on an attachment's top-right corner: a small round ×
 * that shows while the attachment is hovered or holds the focus.
 */
function RemoveCorner({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Remove ${name}`}
      onClick={onRemove}
      className="bg-background text-muted-foreground hover:text-foreground ring-border absolute -top-1.5 -right-1.5 z-10 grid size-5 place-items-center rounded-full opacity-0 shadow-sm ring-1 transition-opacity duration-150 group-focus-within/attachment:opacity-100 group-hover/attachment:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none"
    >
      <HugeiconsIcon icon={Cancel01Icon} className="size-3" strokeWidth={2.2} />
    </button>
  );
}

/** An attached image shown large, over the page. */
export function AttachmentPreview({
  name,
  src,
  open,
  onOpenChange,
}: {
  name: string;
  /** An object or data URL of the image. */
  src: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-auto max-w-[min(90vw,1100px)] gap-2 p-2 sm:max-w-[min(90vw,1100px)]">
        <DialogTitle className="sr-only">{name}</DialogTitle>
        <img
          src={src}
          alt={name}
          className="max-h-[80vh] max-w-full rounded-lg object-contain"
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * One attachment above the prompt, or a picked element's picture in a sent
 * message.
 *
 * - An image with a preview: a square thumbnail; a click opens it large.
 * - Anything else (or an image restored without its bytes): a chip with its
 *   type's icon and its name.
 *
 * Either way the × sits on the top-right corner and shows on hover; without
 * `onRemove` there is none.
 */
export function AttachmentTile({
  file,
  preview,
  compact = false,
  onRemove,
}: {
  file: { name: string; image: boolean; folder?: boolean };
  /** An object or data URL of the image, when there is one. */
  preview: string | undefined;
  /** The smaller picture of a {@link PickCard}, as tall as its two lines. */
  compact?: boolean;
  onRemove?: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (file.image && preview)
    return (
      <span className="group/attachment relative flex shrink-0">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={`Preview ${file.name}`}
                onClick={() => setOpen(true)}
                className={cn(
                  "focus-visible:ring-ring/40 overflow-hidden ring-1 outline-none focus-visible:ring-2",
                  compact
                    ? "ring-foreground/10 size-10 rounded-lg"
                    : "ring-border size-14 rounded-xl",
                )}
              />
            }
          >
            <img
              src={preview}
              alt=""
              draggable={false}
              className="size-full object-cover"
            />
          </TooltipTrigger>
          <TooltipContent className="max-w-md break-all">
            {file.name}
          </TooltipContent>
        </Tooltip>
        {onRemove && <RemoveCorner name={file.name} onRemove={onRemove} />}
        <AttachmentPreview
          name={file.name}
          src={preview}
          open={open}
          onOpenChange={setOpen}
        />
      </span>
    );
  return (
    <span className="group/attachment bg-foreground/[0.06] text-foreground relative flex h-7 max-w-60 items-center gap-1.5 rounded-lg px-2.5 text-xs">
      {file.folder ? (
        <HugeiconsIcon
          icon={Folder01Icon}
          className="text-muted-foreground size-3.5 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      ) : (
        <FileTypeIcon path={file.name} className="size-3.5 shrink-0" />
      )}
      <span className="truncate">{file.name}</span>
      {onRemove && <RemoveCorner name={file.name} onRemove={onRemove} />}
    </span>
  );
}

/** The hints whose value is code: a path, class names, a selector. */
const CODE_HINTS: ReadonlySet<PickHint> = new Set([
  "source",
  "classes",
  "selector",
]);

/**
 * A picked element (FE-280, FE-288): its picture, when it still has one, its
 * name and where it is. A press on the two lines lists every hint. The same
 * card above the prompt and in a sent message, where nothing is removed.
 *
 * NOTE: The hints are text from the clipboard, so from outside: drawn as text
 * only, never linked or parsed.
 */
export function PickCard({
  hints,
  picture,
  onRemove,
  onRemoveHint,
}: {
  hints: PickHints;
  /** Its picture, as a `compact` {@link AttachmentTile}. */
  picture?: ReactNode;
  /** Remove the whole element, picture and hints. */
  onRemove?: () => void;
  /** Remove one hint alone, from the list. */
  onRemoveHint?: (hint: PickHint) => void;
}) {
  const { maskText } = useBroadcast();
  const popup = useRef<HTMLDivElement>(null);
  const { name, where } = pickLines(hints);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a picture and its text, not a form's fieldset.
    <span
      role="group"
      aria-label="Picked element"
      className="group/attachment relative flex max-w-full min-w-0 items-center gap-1"
    >
      {picture}
      <Popover>
        <PopoverTrigger
          className={cn(
            "hover:bg-foreground/[0.06] data-popup-open:bg-foreground/[0.06] focus-visible:ring-ring/40 flex min-h-10 max-w-72 min-w-0 flex-col justify-center rounded-lg px-1.5 text-left transition-colors outline-none focus-visible:ring-2 motion-reduce:transition-none",
            // Alone, its text starts where the picture would.
            !picture && "-ms-1.5",
            // Room for the corner's ×, which would cover a short name's end.
            onRemove && "pe-4",
          )}
        >
          <span
            data-find-text=""
            data-bubble-ink=""
            className="text-foreground block max-w-full truncate text-[length:calc(13px*var(--lw-font-scale,1))] leading-[1.4] font-medium"
          >
            {maskText(name)}
          </span>
          {where && (
            <span
              data-find-text=""
              data-bubble-ink="dim"
              className="text-muted-foreground block max-w-full truncate text-[length:calc(11px*var(--lw-font-scale,1))] leading-[1.4]"
            >
              {maskText(where)}
            </span>
          )}
        </PopoverTrigger>
        <PopoverContent
          ref={popup}
          // The list itself takes the focus: never a × that Enter would press.
          initialFocus={popup}
          align="start"
          side="top"
          className="block max-h-[min(20rem,var(--available-height))] w-80 max-w-(--available-width) overflow-y-auto overscroll-contain p-3"
        >
          <PopoverTitle className="sr-only">Picked element</PopoverTitle>
          <dl
            className={cn(
              "grid gap-x-3 gap-y-1.5 text-xs/relaxed",
              onRemoveHint
                ? "grid-cols-[auto_minmax(0,1fr)_auto]"
                : "grid-cols-[auto_minmax(0,1fr)]",
            )}
          >
            {PICK_HINTS.map(({ key, name: term }) => {
              const value = hints[key];
              if (!value) return null;
              return (
                <div
                  key={key}
                  className="col-span-full grid grid-cols-subgrid items-start"
                >
                  <dt className="text-muted-foreground">{term}</dt>
                  <dd
                    className={cn(
                      "min-w-0 wrap-anywhere select-text",
                      CODE_HINTS.has(key) &&
                        "font-mono text-[length:calc(11px*var(--lw-font-scale,1))]/[1.7]",
                    )}
                  >
                    {maskText(value)}
                  </dd>
                  {onRemoveHint && (
                    <dd className="-my-0.5 -me-1 self-center">
                      <button
                        type="button"
                        aria-label={`Remove ${term.toLowerCase()}`}
                        onClick={(event) => {
                          // The row goes: the focus moves to the next one's ×.
                          const row = event.currentTarget.closest("div");
                          const next =
                            row?.nextElementSibling ??
                            row?.previousElementSibling;
                          next?.querySelector("button")?.focus();
                          onRemoveHint(key);
                        }}
                        className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] focus-visible:ring-ring/40 grid size-6 place-items-center rounded-md transition-colors outline-none focus-visible:ring-2 motion-reduce:transition-none"
                      >
                        <HugeiconsIcon
                          icon={Cancel01Icon}
                          className="size-3"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                      </button>
                    </dd>
                  )}
                </div>
              );
            })}
          </dl>
        </PopoverContent>
      </Popover>
      {onRemove && <RemoveCorner name="picked element" onRemove={onRemove} />}
    </span>
  );
}

import { Collapsible } from "@base-ui/react/collapsible";
import { ArrowRight01Icon, FileDiffIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { lazy, Suspense, useId, useState } from "react";
import type { TurnFile } from "#/../shared/conversation";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { splitPath } from "#/components/shared/diff/patch-view-file-header.utils";
import { DocumentSkeleton } from "#/components/shared/loading/skeletons";
import { Counts } from "#/components/shared/repo/change-counts";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { cn } from "#/lib/utils";
import { spokenEdit, totalOf } from "./turn-view.edits.utils";

// The diff view and its highlighter, only once a row is unfolded.
const EditDiff = lazy(() =>
  import("./turn-view.edits.diff").then((module) => ({
    default: module.EditDiff,
  })),
);

/** Files listed before "Show N more". */
const SHOWN = 3;

const OP_WORD: Record<TurnFile["op"], string | null> = {
  added: "New",
  deleted: "Deleted",
  renamed: "Renamed",
  modified: null,
};

const SMALL = "text-[length:calc(12px*var(--lw-font-scale,1))]";

/**
 * The files a finished turn edited (FE-284), under its reply: how many, the
 * lines they gained and lost, and a row for each that unfolds its diff.
 *
 * By the agent's own recorded edits, so two sessions in one folder each list
 * their own; a file changed through the shell is not here.
 */
export function TurnEdits({
  files,
  turn,
  slug,
  conversation,
}: {
  files: readonly TurnFile[];
  turn: string;
  slug: string;
  conversation: string;
}) {
  const [all, setAll] = useState(false);
  const titleId = useId();
  const shown = all || files.length <= SHOWN ? files : files.slice(0, SHOWN);
  const more = files.length - shown.length;
  const total = totalOf(files);
  return (
    <section
      aria-labelledby={titleId}
      data-turn-edits=""
      className="border-border w-full max-w-2xl min-w-0 self-start overflow-hidden rounded-xl border"
    >
      <div
        className={cn(
          "text-muted-foreground flex h-8 items-center gap-2 px-3",
          SMALL,
        )}
      >
        <HugeiconsIcon
          icon={FileDiffIcon}
          className="size-3.5 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <h3 id={titleId} className="min-w-0 truncate font-medium">
          {files.length === 1
            ? "1 file edited"
            : `${files.length} files edited`}
        </h3>
        {total && (
          <span className="ms-auto flex shrink-0">
            <Counts additions={total.added} deletions={total.removed} />
          </span>
        )}
      </div>
      <ul className="border-border flex min-w-0 flex-col border-t p-1">
        {shown.map((file) => (
          <li key={file.path} className="min-w-0">
            <EditRow
              file={file}
              turn={turn}
              slug={slug}
              conversation={conversation}
            />
          </li>
        ))}
        {more > 0 && (
          <li>
            <button
              type="button"
              onClick={() => setAll(true)}
              className={cn(
                "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04] focus-visible:ring-accent-brand flex h-7 w-full items-center rounded-lg ps-8 pe-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset",
                SMALL,
              )}
            >
              Show {more} more
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

/** One file: a press unfolds what the turn changed in it. */
function EditRow({
  file,
  turn,
  slug,
  conversation,
}: {
  file: TurnFile;
  turn: string;
  slug: string;
  conversation: string;
}) {
  const [open, setOpen] = useState(false);
  const { maskText } = useBroadcast();
  const path = maskText(file.path);
  const from = file.from === undefined ? null : maskText(file.from);
  const { dir, name } = splitPath(path);
  const word = OP_WORD[file.op];
  const { added, removed } = file;
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Collapsible.Trigger
              aria-label={spokenEdit({
                ...file,
                path,
                from: from ?? undefined,
              })}
              className={cn(
                "group/edit hover:bg-foreground/[0.04] focus-visible:ring-accent-brand flex h-7 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset",
                SMALL,
              )}
            />
          }
        >
          <FileTypeIcon path={file.path} className="size-4 shrink-0" />
          <span
            className={cn(
              "text-foreground/85 max-w-[70%] shrink-0 truncate",
              file.op === "deleted" && "line-through",
            )}
          >
            {name}
          </span>
          {/* Cut at its start: the folder nearest the file tells two apart. */}
          <span
            dir="rtl"
            className="text-muted-foreground min-w-0 flex-1 truncate text-left"
          >
            <bdi dir="ltr">{dir.replace(/(.)\/$/, "$1")}</bdi>
          </span>
          {word && (
            <span className="text-muted-foreground shrink-0">{word}</span>
          )}
          {added !== null && removed !== null && (
            <Counts additions={added} deletions={removed} />
          )}
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className={cn(
              "text-muted-foreground size-3.5 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
              open && "rotate-90",
            )}
            strokeWidth={2}
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent className="max-w-md break-all">
          {from ? `${path}, was ${from}` : path}
        </TooltipContent>
      </Tooltip>
      {/* At once: its height is not known until the diff is read. */}
      <Collapsible.Panel className="overflow-hidden">
        <Suspense
          fallback={
            <DocumentSkeleton
              label={`Reading what changed in ${name}`}
              lines={4}
              code
            />
          }
        >
          <EditDiff
            file={file}
            name={name}
            turn={turn}
            slug={slug}
            conversation={conversation}
          />
        </Suspense>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

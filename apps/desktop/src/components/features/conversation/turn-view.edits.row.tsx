import { Collapsible } from "@base-ui/react/collapsible";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { lazy, Suspense, useState } from "react";
import type { SessionFolder, TurnFile } from "#/../shared/conversation";
import { Spinner } from "#/components/shared/common/spinner";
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
import { type ReadDiff, spokenEdit } from "./turn-view.edits.utils";

// The diff view and its highlighter, only once a row is unfolded.
const EditDiff = lazy(() =>
  import("./turn-view.edits.diff").then((module) => ({
    default: module.EditDiff,
  })),
);

const OP_WORD: Record<TurnFile["op"], string | null> = {
  added: "New",
  deleted: "Deleted",
  renamed: "Renamed",
  modified: null,
};

/**
 * One edited file, of a turn's card (`TurnEdits`) or a session's list
 * (`SessionFilesLine`): a press unfolds what was changed in it.
 */
export function EditRow({
  file,
  read,
  slug,
  conversation,
  folder,
  rev,
  busy = false,
}: {
  file: TurnFile;
  /** Reads its diff; null until the project is known. */
  read: ReadDiff | null;
  slug: string;
  conversation: string;
  /** A session's file: the kind of folder it is in. */
  folder?: SessionFolder["kind"];
  /** A session's file: another number after every edit of it. */
  rev?: number;
  /** It is being edited now. */
  busy?: boolean;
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
              aria-label={`${spokenEdit({
                ...file,
                path,
                from: from ?? undefined,
              })}${busy ? ", being edited now" : ""}`}
              className="group/edit hover:bg-foreground/[0.04] focus-visible:ring-accent-brand flex h-7 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[length:calc(12px*var(--lw-font-scale,1))] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset"
            />
          }
        >
          {busy ? (
            <Spinner className="text-foreground" />
          ) : (
            <FileTypeIcon path={file.path} className="size-4 shrink-0" />
          )}
          <span
            className={cn(
              "text-foreground/85 max-w-[70%] min-w-0 truncate",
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
            read={read}
            slug={slug}
            conversation={conversation}
            folder={folder}
            rev={rev}
          />
        </Suspense>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

import {
  ArrowDown01Icon,
  FileDiffIcon,
  Folder01Icon,
  FolderGitTwoIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRef, useState } from "react";
import type {
  SessionFilesSub,
  SessionFolder,
  Turn,
} from "#/../shared/conversation";
import {
  editingNow,
  isFileAt,
  useSessionFiles,
} from "#/components/shared/conversation/use-session-files";
import { Counts } from "#/components/shared/repo/change-counts";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useProjectKey } from "#/hooks/use-project-key";
import { cn } from "#/lib/utils";
import { EditRow } from "./turn-view.edits.row";

/** 12px over a line of 16: 28px rows with 6 above and below. */
const SMALL =
  "text-[length:calc(12px*var(--lw-font-scale,1))] leading-[calc(16px*var(--lw-font-scale,1))]";

/** Files of one folder drawn before "Show N more". */
const SHOWN = 50;

/**
 * What a chat keeps free above its first turn, for {@link SessionFilesLine}:
 * always, so nothing moves when the line comes.
 */
export const SESSION_FILES_ROOM = "pt-10";

const countOf = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;

/** The counted lines of `files`, and how many files are not counted. */
export function sumOf(files: SessionFolder["files"]) {
  let added = 0;
  let removed = 0;
  let uncounted = 0;
  for (const file of files)
    if (file.added === null || file.removed === null) uncounted++;
    else {
      added += file.added;
      removed += file.removed;
    }
  return { added, removed, uncounted };
}

/** A folder by its last part, its whole path on hover. */
function FolderName({
  folder,
  className,
}: {
  folder: SessionFolder;
  className?: string;
}) {
  const { maskText } = useBroadcast();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn("flex min-w-0 items-center gap-1.5", className)}
          />
        }
      >
        <HugeiconsIcon
          icon={folder.kind === "worktree" ? FolderGitTwoIcon : Folder01Icon}
          className="size-3.5 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span className="truncate">{maskText(folder.name)}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-md break-all">
        {maskText(folder.path)}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The files a session edited (FE-309), as a thin line over the top of its
 * chat: how many, their lines and the folder they are in. A press opens the
 * list, by folder, and a file in it its diff: what a finished turn's card has
 * (`TurnEdits`), for all of its turns.
 *
 * Nothing at all for a session that edited none. Its parent is `relative`,
 * and its chat keeps {@link SESSION_FILES_ROOM}.
 */
export function SessionFilesLine({
  slug,
  conversation,
  sub = null,
  turns,
  working,
  className,
}: {
  slug: string;
  conversation: string;
  /** For a sub-agent's chat: its own files only. */
  sub?: SessionFilesSub | null;
  /** The chat's turns, null until read: what says there is news. */
  turns: readonly Turn[] | null;
  working: boolean;
  /** The chat's own gutter. */
  className?: string;
}) {
  const project = useProjectKey(slug);
  const { maskText } = useBroadcast();
  const line = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const found = useSessionFiles({ project, conversation, sub, turns, working });
  const first = found?.folders[0];
  if (!found || !first) return null;
  const { folders } = found;
  const files = folders.flatMap((folder) => folder.files);
  const { added, removed, uncounted } = sumOf(files);
  const others = folders.length - 1;
  const more = others > 0 ? `and ${others} more` : null;
  return (
    <div className="bg-background border-border absolute inset-x-0 top-0 z-20 border-b">
      <Popover open={open} onOpenChange={setOpen}>
        <div
          className={cn(
            "@container/files mx-auto w-full max-w-[920px]",
            className,
          )}
        >
          <PopoverTrigger
            ref={line}
            data-session-files=""
            aria-label={[
              `${countOf(files.length)} edited`,
              added > 0 && `${added} added`,
              removed > 0 && `${removed} removed`,
              `in ${maskText(first.name)}${more ? ` ${more}` : ""}`,
            ]
              .filter(Boolean)
              .join(", ")}
            className={cn(
              "text-muted-foreground hover:text-foreground aria-expanded:text-foreground focus-visible:ring-accent-brand -mx-2 flex h-7 w-[calc(100%+16px)] min-w-0 items-center gap-3 rounded-md px-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset",
              SMALL,
            )}
          >
            <span className="flex shrink-0 items-center gap-2">
              <HugeiconsIcon
                icon={FileDiffIcon}
                className="size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              {countOf(files.length)}
            </span>
            <Counts additions={added} deletions={removed} />
            <FolderName folder={first} />
            {/* In a narrow pane the folder's own name has the room. */}
            {more && (
              <span className="shrink-0 @max-[22rem]/files:hidden">{more}</span>
            )}
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                "ms-auto size-3.5 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
                open && "rotate-180",
              )}
              strokeWidth={2}
              aria-hidden="true"
            />
          </PopoverTrigger>
        </div>
        <PopoverContent
          anchor={line}
          align="start"
          aria-label="Files this session edited"
          // The list, not its first row, whose tooltip would open with it.
          ref={popup}
          initialFocus={popup}
          className="max-h-[min(32rem,var(--available-height))] w-(--anchor-width) gap-0 overflow-hidden p-0"
        >
          <div className="flex min-h-0 flex-col overflow-y-auto p-1">
            {folders.map((folder) => (
              <FolderFiles
                key={folder.path}
                folder={folder}
                titled={folders.length > 1}
                editing={editingNow(turns ?? [], working)}
                read={(file) =>
                  project && window.desktop?.conversation
                    ? window.desktop.conversation.sessionFileDiff(
                        project,
                        conversation,
                        sub,
                        file,
                      )
                    : Promise.reject(new Error("No project."))
                }
                slug={slug}
                conversation={conversation}
              />
            ))}
          </div>
          <p
            className={cn(
              "text-muted-foreground border-border shrink-0 border-t px-3 py-1.5",
              SMALL,
            )}
          >
            Files changed through the shell are not listed.
            {uncounted > 0 &&
              ` The lines of ${countOf(uncounted)} are not recorded.`}
          </p>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** One folder's files, under its name when there are more folders. */
export function FolderFiles({
  folder,
  titled,
  editing,
  read,
  slug,
  conversation,
  first = SHOWN,
}: {
  folder: SessionFolder;
  titled: boolean;
  /** Files drawn before "Show N more". */
  first?: number;
  /** The path of the file the agent edits now. */
  editing: string | null;
  read: (
    file: string,
  ) => ReturnType<
    NonNullable<typeof window.desktop>["conversation"]["sessionFileDiff"]
  >;
  slug: string;
  conversation: string;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? folder.files : folder.files.slice(0, first);
  const more = folder.files.length - shown.length;
  const { added, removed } = sumOf(folder.files);
  return (
    <section aria-label={folder.name} className="[&+&]:mt-2">
      {titled && (
        <h3
          className={cn(
            "text-muted-foreground flex h-7 min-w-0 items-center gap-3 px-2 font-medium",
            SMALL,
          )}
        >
          <FolderName folder={folder} />
          <span className="ms-auto flex shrink-0">
            <Counts additions={added} deletions={removed} />
          </span>
        </h3>
      )}
      <ul className="flex min-w-0 flex-col">
        {shown.map((file) => (
          <li key={file.id} className="min-w-0">
            <EditRow
              file={file}
              read={() => read(file.id)}
              slug={slug}
              conversation={conversation}
              folder={folder.kind}
              rev={file.rev}
              busy={isFileAt(editing, file, folder)}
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

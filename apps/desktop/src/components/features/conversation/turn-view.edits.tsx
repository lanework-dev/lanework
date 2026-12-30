import { FileDiffIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useId, useState } from "react";
import type { TurnFile } from "#/../shared/conversation";
import { Counts } from "#/components/shared/repo/change-counts";
import { useProjectKey } from "#/hooks/use-project-key";
import { cn } from "#/lib/utils";
import { EditRow } from "./turn-view.edits.row";
import { totalOf } from "./turn-view.edits.utils";

/** Files listed before "Show N more". */
const SHOWN = 3;

const SMALL = "text-[length:calc(12px*var(--lw-font-scale,1))] leading-5";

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
  const project = useProjectKey(slug);
  const surface = window.desktop?.conversation;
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
              read={
                project && surface
                  ? () =>
                      surface.turnDiff(project, conversation, turn, file.path)
                  : null
              }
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

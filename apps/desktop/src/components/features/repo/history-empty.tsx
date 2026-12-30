import { GitBranchIcon, GitCommitIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import type { HistoryFile } from "#/lib/history-search";

/**
 * The right pane of the History tab before a commit is chosen, or why there
 * is none to choose: the list beside it is blank then, not a second message.
 */
export function HistoryEmpty({
  none,
  file,
  onChanges,
}: {
  /** The history was read, and holds no commit. */
  none: boolean;
  /** The file History is narrowed to. */
  file: HistoryFile | null;
  /** Shows the Changes tab, where the first commit is made. */
  onChanges: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center justify-center">
      <Empty className="py-16">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HugeiconsIcon icon={GitCommitIcon} strokeWidth={1.8} />
          </EmptyMedia>
          <EmptyTitle>{none ? "No commits yet" : "No commit open"}</EmptyTitle>
          <EmptyDescription>
            {!none
              ? "Pick one from the list to see what it changed."
              : file
                ? "This file is not in a commit of this branch. Commit it from Changes and its history starts here."
                : "Make the first commit from Changes and it appears here."}
          </EmptyDescription>
        </EmptyHeader>
        {none && (
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={onChanges}>
              <HugeiconsIcon
                icon={GitBranchIcon}
                strokeWidth={1.8}
                data-icon="inline-start"
                aria-hidden="true"
              />
              Open Changes
            </Button>
          </EmptyContent>
        )}
      </Empty>
    </div>
  );
}

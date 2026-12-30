import { Add01Icon, ListViewIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { EmptyActionLink } from "#/components/shared/navigation/empty-action-link";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { isEmptyBoard } from "#/lib/board-view";
import { useBoard } from "#/stores/board";

/**
 * The detail pane before an issue is chosen.
 *
 * The app's standard empty state, not a summary of the board (FE-75/D2): the
 * list beside it already is one.
 *
 * On a board with no issue at all it has the whole screen, no list beside it
 * (`IssuesLayout`), and offers the first one.
 */
export function IssuesEmpty() {
  const active = useBoard((state) => state.active);
  const none = useBoard((state) =>
    state.view ? isEmptyBoard(state.view) : false,
  );
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {/* The pane's header while nothing is open; an open one draws its
          own in its place. The empty state is centred under it. */}
      <WindowTitlebar>
        <h1 className={WINDOW_TITLE}>{active?.name ?? "Issues"}</h1>
      </WindowTitlebar>
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HugeiconsIcon icon={ListViewIcon} strokeWidth={1.8} />
            </EmptyMedia>
            <EmptyTitle>
              {none ? "No issues yet" : "No issue selected"}
            </EmptyTitle>
            <EmptyDescription>
              {none
                ? "Work for you and your agents starts as an issue."
                : "Pick an issue from the list, or press J and K to move through it."}
            </EmptyDescription>
          </EmptyHeader>
          {none && active && (
            <EmptyContent>
              <EmptyActionLink
                to="/w/$slug/issues/new"
                params={{ slug: active.slug }}
                icon={Add01Icon}
              >
                New issue
              </EmptyActionLink>
            </EmptyContent>
          )}
        </Empty>
      </div>
    </div>
  );
}

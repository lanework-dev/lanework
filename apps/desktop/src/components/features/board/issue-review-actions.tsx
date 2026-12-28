import { ArrowTurnBackwardIcon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { BoardCard } from "#/../shared/projects";
import { useLaneStatus } from "#/components/shared/board/lane-status";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { reviewLanes } from "#/lib/board-view";

/**
 * The two ways out of a review lane, beside Ship (FE-292): Request changes
 * sends the issue back to the active lane, Approve moves it to done.
 *
 * - Both are the Status menu's own move (`useLaneStatus`): a cloud board asks
 *   for the reason, a refused Done opens the checklist, a conflict is told.
 *   A local board keeps no reason, so there the issue just goes back.
 * - Nothing outside a review lane, and no button for a lane the board lacks.
 * - Request changes is its icon alone where the page is narrow.
 */
export function IssueReviewActions({ card }: { card: BoardCard }) {
  const status = useLaneStatus(card);
  const { done, active } = reviewLanes(status.lanes, card.columnKey);
  return (
    <>
      {active && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                aria-label="Request changes"
                disabled={status.disabled}
                onClick={() => status.move(active.key)}
              />
            }
          >
            <HugeiconsIcon
              icon={ArrowTurnBackwardIcon}
              strokeWidth={1.8}
              data-icon="inline-start"
              aria-hidden="true"
            />
            <span className="hidden @sm:inline">Request changes</span>
          </TooltipTrigger>
          <TooltipContent>
            Request changes: back to {active.name}
          </TooltipContent>
        </Tooltip>
      )}
      {done && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="sm"
                disabled={status.disabled}
                onClick={() => status.move(done.key)}
              />
            }
          >
            <HugeiconsIcon
              icon={Tick02Icon}
              strokeWidth={2}
              data-icon="inline-start"
              aria-hidden="true"
            />
            Approve
          </TooltipTrigger>
          <TooltipContent>Move to {done.name}</TooltipContent>
        </Tooltip>
      )}
    </>
  );
}

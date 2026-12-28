import { IssuePill } from "#/components/shared/conversation/composer.issues";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cardKey } from "#/stores/worktree";
import type { CommitCardRef } from "../../../../shared/worktree";

/** The cards one row names; the rest are counted. */
const SHOWN = 3;
/** Above the row's own link, which covers the row. */
const PILL = "relative mx-0 max-w-full min-w-0";

/**
 * The cards a commit of a file's history is for (FE-282), under its line.
 *
 * - One that is surely the card the commit named has its title, and opens it.
 * - Any other is its id alone and opens nothing: ids are used again when a
 *   board is numbered anew, so the board's card of that id may be another.
 * - The titles come after the commits; until then the ids stand alone.
 */
export function CommitCards({
  slug,
  cards,
  at,
  titles,
}: {
  slug: string;
  cards: CommitCardRef[];
  /** The commit's `at`. */
  at: number;
  titles: Record<string, string | null>;
}) {
  const rest = cards.slice(SHOWN);
  return (
    <div className="pointer-events-none flex min-w-0 flex-col items-start gap-1 text-xs">
      {cards.slice(0, SHOWN).map(({ taskId, sure }) => {
        const title = sure ? titles[cardKey({ taskId, at })] : null;
        return title ? (
          <IssuePill
            key={taskId}
            slug={slug}
            card={{ taskId, title }}
            titled
            className={`${PILL} pointer-events-auto`}
          />
        ) : (
          <PlainId key={taskId} taskId={taskId} other={title === null} />
        );
      })}
      {rest.length > 0 && (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="text-muted-foreground pointer-events-auto relative" />
            }
          >
            {rest.length} more
          </TooltipTrigger>
          <TooltipContent className="max-w-sm">
            {rest.map((card) => card.taskId).join(", ")}
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

function PlainId({
  taskId,
  other,
}: {
  taskId: string;
  /** The board's card of this id may not be the one meant. */
  other: boolean;
}) {
  const id = (
    <span
      className={`${PILL} text-muted-foreground inline-flex font-mono text-[0.86em] font-medium`}
    >
      {taskId}
    </span>
  );
  if (!other) return id;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="pointer-events-auto relative inline-flex" />}
      >
        {id}
      </TooltipTrigger>
      <TooltipContent className="max-w-sm">
        Named an issue that may not be this board's {taskId}.
      </TooltipContent>
    </Tooltip>
  );
}

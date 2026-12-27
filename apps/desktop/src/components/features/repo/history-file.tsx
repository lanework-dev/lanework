import { Cancel01Icon, File01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import type { HistoryFile } from "#/lib/history-search";

/**
 * The file History is narrowed to, under the search box, and the way back to
 * the whole of it (FE-282).
 *
 * The commit on screen stays open, unless it is a second folder's: the whole
 * History is the primary folder's, which does not have it.
 */
export function HistoryFileFilter({
  slug,
  sha,
  file,
}: {
  slug: string;
  sha: string | null;
  file: HistoryFile;
}) {
  const navigate = useNavigate();
  const clear = () =>
    void (sha && file.folder === 0
      ? navigate({ to: "/w/$slug/history/$sha", params: { slug, sha } })
      : navigate({ to: "/w/$slug/history", params: { slug } }));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is a form's; this names the filter in play.
    <div
      role="group"
      aria-label="File shown"
      className="bg-foreground/[0.04] flex h-7 min-w-0 items-center gap-1.5 rounded-md pr-0.5 pl-2 text-xs"
    >
      <HugeiconsIcon
        icon={File01Icon}
        className="text-muted-foreground size-3.5 shrink-0"
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <Tooltip>
        <TooltipTrigger
          render={<span className="min-w-0 flex-1 truncate font-medium" />}
        >
          {file.path.slice(file.path.lastIndexOf("/") + 1)}
        </TooltipTrigger>
        <TooltipContent className="max-w-sm break-all">
          {file.path}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label="Show all commits"
              onClick={clear}
              className="size-6 shrink-0"
            />
          }
        >
          <HugeiconsIcon
            icon={Cancel01Icon}
            className="text-muted-foreground size-3.5"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent>Show all commits</TooltipContent>
      </Tooltip>
    </div>
  );
}

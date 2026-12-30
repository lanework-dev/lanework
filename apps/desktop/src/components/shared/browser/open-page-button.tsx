import { Globe02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { BrowserFile } from "#/../shared/browser";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { openPageFile } from "#/stores/browser";

/** On the view of an .html file's code: the file as a page (FE-290). */
export function OpenPageButton({
  slug,
  file,
}: {
  slug: string;
  file: BrowserFile;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Open in Browser"
            onClick={() => openPageFile(slug, file)}
          />
        }
      >
        <HugeiconsIcon
          icon={Globe02Icon}
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>Open in Browser</TooltipContent>
    </Tooltip>
  );
}

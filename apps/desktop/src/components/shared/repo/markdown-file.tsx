// What the views of a Markdown file share: the switch between its page and
// its source, and its links to the web.
import { FileViewIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { isOpenableUrl } from "#/../shared/conversation";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";

/** Turns a Markdown file between its rendered page and its source. */
export function MarkdownToggle({
  rendered,
  onRendered,
}: {
  rendered: boolean;
  onRendered: (rendered: boolean) => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Preview"
            aria-pressed={rendered}
            onClick={() => onRendered(!rendered)}
            className={cn(rendered && "bg-accent text-accent-foreground")}
          />
        }
      >
        <HugeiconsIcon
          icon={FileViewIcon}
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>
        {rendered ? "Show the source" : "Preview the Markdown"}
      </TooltipContent>
    </Tooltip>
  );
}

/** A link to the web; its text alone when the address is not openable. */
export function WebLink({ text, url }: { text: string; url: string }) {
  if (!isOpenableUrl(url)) return text;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={() =>
              void window.desktop?.conversation.openLink(url).catch(() => {
                // Main refused the address; there is nothing to open.
              })
            }
            className="text-accent-brand decoration-accent-brand/40 hover:decoration-accent-brand cursor-pointer text-left underline underline-offset-2"
          />
        }
      >
        {text}
      </TooltipTrigger>
      <TooltipContent>{url}</TooltipContent>
    </Tooltip>
  );
}

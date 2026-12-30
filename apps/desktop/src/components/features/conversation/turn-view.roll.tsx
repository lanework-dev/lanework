import { Collapsible } from "@base-ui/react/collapsible";
import { useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { clock } from "#/lib/conversation-format";

/** The fold's timing, as the compaction divider's. */
const PANEL =
  "h-(--collapsible-panel-height) w-full overflow-hidden transition-[height,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 motion-reduce:transition-none";

/**
 * Where Lanework moved a conductor's full chat to a fresh session by itself
 * (BE-80): a hairline across the chat with a few quiet words on it, since to
 * the user it is the same chat. Pressing it unfolds the handoff the new
 * session started from.
 */
export function RollDivider({ at, handoff }: { at: string; handoff: string }) {
  const [open, setOpen] = useState(false);
  const time = clock(at);
  return (
    <Collapsible.Root
      open={open}
      onOpenChange={setOpen}
      className="flex min-w-0 flex-col"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Collapsible.Trigger
              aria-label="Handoff to a fresh session"
              className="text-muted-foreground hover:text-foreground data-[panel-open]:text-foreground focus-visible:ring-ring flex h-6 w-full items-center gap-3 rounded-md text-xs transition-colors outline-none focus-visible:ring-2"
            />
          }
        >
          <span aria-hidden="true" className="bg-border h-px flex-1" />
          <span className="shrink-0 tabular-nums">
            {time ? `Fresh session, ${time}` : "Fresh session"}
          </span>
          <span aria-hidden="true" className="bg-border h-px flex-1" />
        </TooltipTrigger>
        <TooltipContent>
          This chat moved to a fresh session by itself. Press to read the
          handoff.
        </TooltipContent>
      </Tooltip>
      <Collapsible.Panel className={PANEL}>
        <p className="text-muted-foreground border-border my-2 border-l ps-4 text-sm break-words whitespace-pre-wrap">
          {handoff}
        </p>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

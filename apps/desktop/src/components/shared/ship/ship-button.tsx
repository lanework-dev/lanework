import { Rocket01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { ShipSheet } from "./ship-button.sheet";

/**
 * Ship, on a card and in Changes: opens the sheet that takes the project's
 * branch from its changes to the merge (FE-279).
 *
 * @param cardId The card it is on, or null in Changes, where the branch's
 *   name says which card it is.
 * @param closed The card is closed, so there is nothing to offer. A sheet that
 *   is open stays: merging is what closes the card.
 */
export function ShipButton({
  slug,
  cardId,
  closed = false,
}: {
  slug: string;
  cardId: string | null;
  closed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (closed && !open) return null;
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button variant="outline" size="sm" onClick={() => setOpen(true)} />
          }
        >
          <HugeiconsIcon
            icon={Rocket01Icon}
            strokeWidth={1.8}
            data-icon="inline-start"
            aria-hidden="true"
          />
          Ship
        </TooltipTrigger>
        <TooltipContent>Commit, push, open a PR and merge</TooltipContent>
      </Tooltip>
      <ShipSheet
        slug={slug}
        cardId={cardId}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

import { type ReactElement, type ReactNode, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";

/**
 * A button that drops its label where its container is narrow, keeping the
 * icon: the label is then its tooltip.
 *
 * The button marks that label with `data-hidden-label`.
 *
 * NOTE: Asked as the tooltip opens, by whether the label is drawn. Its
 * container decides that, and the tooltip itself is outside of it. Where the
 * label stands on the button, no tooltip says it again.
 */
export function HiddenLabelTooltip({
  label,
  render,
  children,
}: {
  label: string;
  /** The button, or the trigger of the menu or popover it opens. */
  render: ReactElement;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      open={open}
      onOpenChange={(next, details) => {
        const drawn = details.trigger?.querySelector<HTMLElement>(
          "[data-hidden-label]",
        );
        // `sr-only` leaves a box of 1px.
        setOpen(next && !!drawn && drawn.offsetWidth <= 1);
      }}
    >
      <TooltipTrigger render={render}>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

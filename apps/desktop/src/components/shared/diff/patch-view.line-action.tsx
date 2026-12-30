import { Add01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Kbd } from "#/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";

/**
 * The button beside a line's number: under the pointer, or at the foot of the
 * lines picked. The diff library moves it from line to line.
 *
 * NOTE: `z-10`, or the line number is drawn over it and takes the click.
 */
export function LineAction({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    // NOTE: A hoverable tooltip takes the pointer from the diff while it is
    // open. The library then sees the pointer leave, and hides the button.
    <Tooltip disableHoverablePopup>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            onClick={onClick}
            className="bg-primary text-primary-foreground focus-visible:ring-accent-brand relative z-10 flex size-[18px] items-center justify-center self-center rounded outline-none hover:brightness-110 focus-visible:ring-2"
          />
        }
      >
        <HugeiconsIcon
          icon={Add01Icon}
          className="size-3"
          strokeWidth={2.2}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent side="right" className="font-sans">
        {label}
        <Kbd>↵</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

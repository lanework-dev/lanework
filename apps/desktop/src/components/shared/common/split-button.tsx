// FE-311: a main action and what stands behind its arrow, as one shape in the
// button's own look, a short divider between the two that reaches no edge.
//
// Each half is a whole `Button`: its own hover, pressed and disabled look,
// focus ring and name. What they share, the variant and the size, is the
// `SplitButton`'s.
import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
} from "react";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";

type ButtonProps = ComponentProps<typeof Button>;
type Look = Pick<ButtonProps, "variant" | "size">;

const LookContext = createContext<Look>({});

/** Two halves of one shape: one that shrinks when pressed would open a gap. */
const HALF =
  "relative focus-visible:z-10 active:not-aria-[haspopup]:scale-100 active:opacity-80";

/** Half as tall as the button, in the colour of the half it stands in. */
const DIVIDER =
  "before:pointer-events-none before:absolute before:inset-y-1/4 before:left-0 before:w-px before:bg-current before:opacity-25";

/**
 * The same divider between the parts of a `ButtonGroup`, whose buttons stand
 * side by side with no main one. Between two colours, so in neither's.
 */
export const GROUP_DIVIDER =
  "[&>[data-slot]:has(~[data-slot])]:border-r-0 [&>[data-slot]~[data-slot]]:relative [&>[data-slot]~[data-slot]]:before:pointer-events-none [&>[data-slot]~[data-slot]]:before:absolute [&>[data-slot]~[data-slot]]:before:inset-y-1/4 [&>[data-slot]~[data-slot]]:before:left-0 [&>[data-slot]~[data-slot]]:before:w-px [&>[data-slot]~[data-slot]]:before:bg-foreground/20";

/** The shape: a `SplitButtonMain`, then a `SplitButtonMenu` or `…Side`. */
export function SplitButton({
  variant = "default",
  size = "sm",
  className,
  ...props
}: Look & ComponentProps<"fieldset">) {
  return (
    <LookContext.Provider value={{ variant, size }}>
      <fieldset
        data-slot="split-button"
        className={cn("flex w-fit shrink-0 items-stretch", className)}
        {...props}
      />
    </LookContext.Provider>
  );
}

/** The main action. */
export function SplitButtonMain({ className, ...props }: ButtonProps) {
  return (
    <Button
      {...useContext(LookContext)}
      className={cn(HALF, className, "rounded-r-none border-r-0")}
      {...props}
    />
  );
}

/** The other half when it is an action of its own, named by its tooltip. */
export function SplitButtonSide({
  label,
  hint = label,
  icon,
  className,
  ...props
}: Omit<ButtonProps, "children"> & {
  label: string;
  /** The tooltip, when it is shorter than the name. */
  hint?: string;
  icon: IconSvgElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            {...useContext(LookContext)}
            aria-label={label}
            className={cn(
              HALF,
              DIVIDER,
              "px-1.5",
              className,
              "rounded-l-none border-l-0",
            )}
            {...props}
          />
        }
      >
        <HugeiconsIcon icon={icon} strokeWidth={2} aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

/** The other half as an arrow, and the menu it opens: `children`. */
export function SplitButtonMenu({
  label,
  disabled,
  className,
  menuClassName,
  open,
  onOpenChange,
  children,
}: Pick<ComponentProps<typeof DropdownMenu>, "open" | "onOpenChange"> & {
  children: ReactNode;
  /** Its name, and its tooltip. */
  label: string;
  disabled?: boolean;
  className?: string;
  menuClassName?: string;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <SplitButtonSide
            label={label}
            icon={ArrowDown01Icon}
            className={className}
          />
        }
      />
      <DropdownMenuContent align="end" className={menuClassName}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

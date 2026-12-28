import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";

/** "Sign in" on a signed-out account's row: Settings › Harness and Usage. */
export function AccountSignInButton({
  disabled = false,
  needs = null,
  onClick,
}: {
  disabled?: boolean;
  /** What is missing before it can sign in; said in the button's tooltip. */
  needs?: string | null;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || needs !== null}
              onClick={onClick}
            >
              Sign in
            </Button>
          </span>
        }
      />
      {needs && <TooltipContent>{needs}</TooltipContent>}
    </Tooltip>
  );
}

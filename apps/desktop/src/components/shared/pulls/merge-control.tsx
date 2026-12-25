import {
  ArrowDown01Icon,
  GitCommitIcon,
  GitMergeIcon,
  Layers01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useId, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { usePulls } from "#/stores/pulls";
import {
  MERGE_METHODS,
  type MergeMethod,
  type PullDetail,
} from "../../../../shared/git";

const methods: Record<
  MergeMethod,
  {
    title: string;
    button: string;
    /** In the pull request's header, where room is short. */
    header: string;
    compact: string;
    description: string;
    /** What the method does to the commits, drawn beside its title. */
    icon: IconSvgElement;
  }
> = {
  merge: {
    title: "Create a merge commit",
    button: "Merge pull request",
    header: "Merge PR",
    compact: "Merge",
    description: "Add all commits to the base branch with a merge commit.",
    icon: GitMergeIcon,
  },
  squash: {
    title: "Squash and merge",
    button: "Squash and merge",
    header: "Squash and merge",
    compact: "Squash",
    description: "Combine all commits into one commit on the base branch.",
    icon: Layers01Icon,
  },
  rebase: {
    title: "Rebase and merge",
    button: "Rebase and merge",
    header: "Rebase and merge",
    compact: "Rebase",
    description: "Rebase each commit and add it to the base branch.",
    icon: GitCommitIcon,
  },
};

function mergeDisabledReason(detail: PullDetail): string | null {
  if (detail.pull.state !== "open")
    return "This pull request is already closed.";
  if (detail.pull.draft)
    return "Mark this pull request ready for review before merging.";
  const merge = detail.merge;
  if (!merge)
    return "Merge information is unavailable. Refresh this pull request.";
  if (!merge.canMerge)
    return "Your GitHub account does not have permission to merge here.";
  if (!merge.methods.length)
    return "This repository has no available merge methods.";
  if (merge.mergeable === null || !merge.state || merge.state === "unknown")
    return "GitHub is still calculating mergeability. Refresh to check again.";
  if (!merge.mergeable || merge.state === "dirty")
    return "Resolve conflicts with the base branch before merging.";
  if (merge.state === "blocked")
    return "GitHub branch rules block merging. Check required checks and reviews on GitHub.";
  if (merge.state === "behind")
    return "Update this branch with the base branch before merging.";
  if (!["clean", "unstable", "has_hooks"].includes(merge.state))
    return "GitHub has not confirmed this pull request can be merged. Refresh or check GitHub.";
  return null;
}

/** What a method does, as a sentence: "Squash and merge". */
export function mergeTitle(method: MergeMethod): string {
  return methods[method].title;
}

/**
 * The merge button and the menu beside it that picks the method.
 *
 * Shared by the pull request screen, which asks once more after the press,
 * and Ship, whose step already says what it will do.
 */
export function MergeButton({
  method,
  available,
  busy,
  disabled,
  choosing = true,
  compact = false,
  reason,
  onMethod,
  onPress,
}: {
  method: MergeMethod;
  /** The methods the repository allows; the others are listed, disabled. */
  available: MergeMethod[];
  busy: boolean;
  disabled: boolean;
  /** Whether a method may be picked now. */
  choosing?: boolean;
  compact?: boolean;
  /**
   * Why it is disabled. The button then still takes the focus, so the
   * keyboard and a screen reader reach the reason too.
   */
  reason?: string;
  onMethod: (method: MergeMethod) => void;
  onPress: () => void;
}) {
  const reasonId = useId();
  return (
    <fieldset aria-label="Merge pull request" className="flex items-center">
      <Tooltip disabled={!reason}>
        <TooltipTrigger
          render={
            <Button
              size="sm"
              className="rounded-e-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              aria-label={busy ? "Merging…" : methods[method].button}
              aria-describedby={reason ? reasonId : undefined}
              disabled={busy || disabled}
              focusableWhenDisabled={!!reason}
              onClick={onPress}
            />
          }
        >
          {busy ? (
            "Merging…"
          ) : compact ? (
            <>
              <span className="@max-[420px]/pull-detail:hidden">
                {methods[method].header}
              </span>
              <span className="hidden @max-[420px]/pull-detail:inline">
                {methods[method].compact}
              </span>
            </>
          ) : (
            methods[method].button
          )}
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      {reason && (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="sm" className="rounded-s-none border-s" />}
          disabled={busy || !choosing || !available.length}
          aria-label="Choose merge method"
        >
          <HugeiconsIcon icon={ArrowDown01Icon} data-icon="inline-end" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80">
          <DropdownMenuGroup>
            <DropdownMenuRadioGroup
              value={method}
              onValueChange={(value) => onMethod(value as MergeMethod)}
            >
              {MERGE_METHODS.map((value) => (
                <DropdownMenuRadioItem
                  key={value}
                  value={value}
                  closeOnClick
                  disabled={!available.includes(value)}
                  className="items-start gap-2.5"
                >
                  <HugeiconsIcon
                    icon={methods[value].icon}
                    className="text-muted-foreground mt-0.5 size-4 shrink-0 self-start"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <div className="flex flex-col gap-1">
                    <span className="text-foreground font-medium">
                      {methods[value].title}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {methods[value].description}
                      {!available.includes(value)
                        ? " Disabled by repository settings."
                        : ""}
                    </span>
                  </div>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </fieldset>
  );
}

export function MergeControl({
  detail,
  compact = false,
}: {
  detail: PullDetail;
  compact?: boolean;
}) {
  const selected = usePulls((state) => state.mergeMethod);
  const select = usePulls((state) => state.selectMergeMethod);
  const busy = usePulls((state) => state.mergeBusy);
  const loading = usePulls((state) => state.detailLoading);
  const error = usePulls((state) => state.mergeError);
  const merge = usePulls((state) => state.mergePull);
  const refresh = usePulls((state) => state.openPull);
  // NOTE: the confirmation names the pull and head it was asked for; a new
  // push or another pull closes it in the same render, before a stale
  // "Confirm merge" can be clicked.
  const [confirming, setConfirming] = useState<{
    pull: number;
    head: string;
  } | null>(null);
  const confirm =
    confirming?.pull === detail.pull.number &&
    confirming.head === detail.headSha;
  const available = detail.merge?.methods ?? [];
  const method = available.includes(selected)
    ? selected
    : (available[0] ?? selected);
  const reason = mergeDisabledReason(detail);
  if (detail.pull.state !== "open") return null;
  return (
    <div className="window-no-drag flex flex-col gap-2">
      {!compact && (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">
            {reason ?? "No conflicts with base branch"}
          </p>
          {!reason && (
            <p className="text-muted-foreground text-xs">
              GitHub will check branch rules and required checks when merging.
            </p>
          )}
        </div>
      )}
      <MergeButton
        method={method}
        available={available}
        busy={busy}
        disabled={loading || !!reason}
        choosing={!loading}
        compact={compact}
        reason={reason ?? undefined}
        onMethod={select}
        onPress={() => {
          select(method);
          setConfirming({ pull: detail.pull.number, head: detail.headSha });
        }}
      />
      {!compact && reason && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy || loading}
          onClick={() => {
            void refresh(detail.pull.number);
          }}
        >
          Refresh merge status
        </Button>
      )}
      {!compact && error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      <AlertDialog
        open={confirm}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Confirm {methods[method].button.toLowerCase()}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Merge {detail.pull.headRef} into {detail.pull.baseRef} using{" "}
              {methods[method].title.toLowerCase()}? This changes the base
              branch.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy || loading || !!reason}
              onClick={() => {
                if (!confirming) return;
                void merge(confirming.pull, confirming.head).then((result) => {
                  if (!result.error) setConfirming(null);
                });
              }}
            >
              {busy ? "Merging…" : "Confirm merge"}
            </AlertDialogAction>
          </AlertDialogFooter>
          {error && (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

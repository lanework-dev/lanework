import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  CircleIcon,
  DashedLineCircleIcon,
  GitBranchIcon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { type ReactNode, useEffect } from "react";
import { Spinner } from "#/components/shared/common/spinner";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  HeldReadAction,
  RepoEmpty,
  RepoMessage,
} from "#/components/shared/repo/repo-empty";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import { Skeleton } from "#/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import { SHIP_STEPS, type ShipStep, useShip } from "#/stores/ship";
import { useWorktree } from "#/stores/worktree";
import { shipTaskId } from "../../../../shared/git";
import {
  ChecksStep,
  CommitStep,
  DoneStep,
  MergeStep,
  PullStep,
  PushStep,
} from "./ship-button.steps";
import { type StepState, type StepView, shipSteps } from "./ship-button.utils";

/** How often an open pull request that cannot merge yet is asked about. */
const POLL_MS = 30_000;

const TITLES: Record<ShipStep, string> = {
  commit: "Commit",
  push: "Push branch",
  pull: "Open PR",
  checks: "Checks",
  merge: "Merge",
  done: "Issue to Done",
};

const MARKS: Record<
  Exclude<StepState, "reading">,
  { icon: IconSvgElement; tone: string; label: string }
> = {
  done: {
    icon: CheckmarkCircle02Icon,
    tone: "text-emerald-600 dark:text-emerald-400",
    label: "Done",
  },
  next: { icon: CircleIcon, tone: "text-foreground", label: "Ready" },
  waiting: {
    icon: DashedLineCircleIcon,
    tone: "text-muted-foreground/60",
    label: "Waiting",
  },
  failed: {
    icon: Alert02Icon,
    tone: "text-rose-600 dark:text-rose-400",
    label: "Blocked",
  },
};

/** One step: its mark, its name, a few words, and what there is to press. */
function Step({
  title,
  view,
  children,
}: {
  title: string;
  view: StepView;
  children: ReactNode;
}) {
  const mark = view.state === "reading" ? null : MARKS[view.state];
  return (
    <li className="flex items-start gap-2.5 py-3" aria-label={title}>
      {mark ? (
        <HugeiconsIcon
          icon={mark.icon}
          role="img"
          aria-label={mark.label}
          className={cn("mt-0.5 size-4 shrink-0", mark.tone)}
          strokeWidth={1.8}
        />
      ) : (
        <Skeleton
          role="status"
          aria-label={`Reading ${title}`}
          className="mt-0.5 size-4 shrink-0 rounded-full"
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div className="flex min-h-5 items-baseline gap-2">
          <h3
            className={cn(
              "shrink-0 text-[length:calc(13px*var(--lw-font-scale,1))] font-medium",
              view.state === "waiting" && "text-muted-foreground",
            )}
          >
            {title}
          </h3>
          <span className="text-muted-foreground min-w-0 truncate text-xs">
            {view.note}
          </span>
        </div>
        {children}
      </div>
    </li>
  );
}

const BODIES: Record<ShipStep, (props: { view: StepView }) => ReactNode> = {
  commit: CommitStep,
  push: PushStep,
  pull: PullStep,
  checks: ChecksStep,
  merge: MergeStep,
  done: DoneStep,
};

function Steps() {
  const tree = useShip((state) => state.tree);
  const branch = useShip((state) => state.branch);
  const github = useShip((state) => state.github);
  const card = useShip((state) => state.card);
  const doneLane = useShip((state) => state.doneLane);
  if (tree?.kind !== "ready" || !branch) return null;
  const steps = shipSteps({
    branch,
    files: tree.files,
    github,
    hasCard: card !== null,
    cardDone: card !== null && card.columnKey === doneLane,
  });
  return (
    <ol className="divide-border divide-y">
      {SHIP_STEPS.map((step) => {
        const Body = BODIES[step];
        return (
          <Step key={step} title={TITLES[step]} view={steps[step]}>
            <Body view={steps[step]} />
          </Step>
        );
      })}
    </ol>
  );
}

/** The sheet's content: the steps, or why there is no repository to ship. */
function Content({ slug }: { slug: string }) {
  const tree = useShip((state) => state.tree);
  const branch = useShip((state) => state.branch);
  const error = useShip((state) => state.localError);
  const card = useShip((state) => state.card);
  const refresh = useShip((state) => state.refresh);
  const askAgain = useWorktree((state) => state.askAgain);

  if (error && !branch)
    return (
      <RepoMessage title="The repository could not be read" description={error}>
        <HeldReadAction
          message={error}
          onRetry={async (refusal) => {
            if (refusal === "refused") await askAgain(slug);
            await refresh();
          }}
        />
      </RepoMessage>
    );
  if (!tree || (tree.kind === "ready" && !branch))
    return <ListSkeleton label="Reading the branch" rows={6} lines={2} />;
  if (tree.kind !== "ready") return <RepoEmpty state={tree} />;
  if (!branch?.name)
    return (
      <RepoMessage
        title="No branch is checked out"
        description="Check out a branch in this project's folder to ship it."
      />
    );
  // The folder may hold another card's work: say so before anything is
  // pressed, as the last step would close this card for it.
  const named = shipTaskId(branch.name);
  const other =
    card?.taskId && named && named !== card.taskId.toUpperCase() ? named : null;
  return (
    <>
      {other && (
        <Alert variant="warning" className="mt-3">
          <AlertDescription>
            This folder is on {branch.name}, the branch of {other}, not of{" "}
            {card?.taskId}. Shipping it would close {card?.taskId}.
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="danger" className="mt-3">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Steps />
    </>
  );
}

/**
 * The sheet: every step from the changes to the card in Done, with its state.
 *
 * - Read on open, on window focus and after each step, so work done in a
 *   terminal or on GitHub shows. While a pull request waits on GitHub it is
 *   asked about every {@link POLL_MS}.
 * - A dialog held to the window's right edge, full height: on a narrow window
 *   it is the whole width.
 */
export function ShipSheet({
  slug,
  cardId,
  open,
  onOpenChange,
}: {
  slug: string;
  cardId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const start = useShip((state) => state.open);
  const refresh = useShip((state) => state.refresh);
  const reading = useShip((state) => state.githubReading);
  const busy = useShip((state) => state.busy);
  const card = useShip((state) => state.card);
  const branch = useShip((state) => state.branch?.name ?? null);
  const waiting = useShip(
    (state) =>
      state.github?.kind === "ready" &&
      state.github.pull?.state === "open" &&
      state.github.pull.refusal !== null,
  );

  useEffect(() => {
    if (open) void start(slug, cardId);
  }, [open, start, slug, cardId]);

  useEffect(() => {
    if (!open) return;
    const again = () => void refresh();
    window.addEventListener("focus", again);
    const timer = waiting ? setInterval(again, POLL_MS) : undefined;
    return () => {
      window.removeEventListener("focus", again);
      clearInterval(timer);
    };
  }, [open, refresh, waiting]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName="bg-black/40 supports-backdrop-filter:backdrop-blur-none"
        className="data-open:slide-in-from-right data-closed:slide-out-to-right data-open:zoom-in-100 data-closed:zoom-out-100 top-0 right-0 bottom-0 left-auto flex h-dvh max-w-md translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0 duration-200 sm:max-w-md"
      >
        <DialogHeader className="border-b px-4 py-3 pr-20">
          <DialogTitle className="truncate">
            {card ? `Ship ${card.taskId ?? card.title}` : "Ship"}
          </DialogTitle>
          <DialogDescription className="flex min-h-5 min-w-0 items-center gap-1.5">
            {branch && (
              <>
                <HugeiconsIcon
                  icon={GitBranchIcon}
                  className="size-3.5 shrink-0"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
                <span className="min-w-0 truncate font-mono">{branch}</span>
              </>
            )}
          </DialogDescription>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="absolute top-2 right-9"
                  aria-label="Refresh"
                  disabled={reading || busy !== null}
                  onClick={() => void refresh()}
                />
              }
            >
              {reading ? (
                <Spinner kind="scanning" className="size-3" />
              ) : (
                <HugeiconsIcon icon={RefreshIcon} strokeWidth={2} />
              )}
            </TooltipTrigger>
            <TooltipContent>Refresh</TooltipContent>
          </Tooltip>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
          <Content slug={slug} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

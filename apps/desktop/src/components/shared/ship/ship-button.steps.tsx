import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { type ReactNode, useState } from "react";
import { MergeButton } from "#/components/shared/pulls/merge-control";
import {
  commitPlan,
  commitScopeLabel,
} from "#/components/shared/repo/commit-plan";
import { MARK } from "#/components/shared/repo/file-tree";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { Textarea } from "#/components/ui/textarea";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { usePulls } from "#/stores/pulls";
import { type ShipStep, useShip } from "#/stores/ship";
import { useWorktree } from "#/stores/worktree";
import {
  SHIP_REMOTE,
  type ShipCheck,
  type ShipCommit,
  shipBranchName,
  shipTaskId,
} from "../../../../shared/git";
import { CommitForm } from "./commit-form";
import {
  plural,
  pullDraft,
  type StepView,
  untickedVerify,
} from "./ship-button.utils";

// One component per step of the sheet: what the step will do, then the one
// button that does it. Nothing here starts a second step.

/** Rows a list in a step shows before it only counts. */
const SHOWN = 8;

function Note({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground text-xs">{children}</p>;
}

/** What went wrong the last time this step ran, in git's or GitHub's words. */
function Failure({ step }: { step: ShipStep }) {
  const error = useShip((state) => state.errors[step]);
  if (!error) return null;
  return (
    <Alert variant="danger">
      <AlertDescription className="break-words whitespace-pre-wrap">
        {error}
      </AlertDescription>
    </Alert>
  );
}

function Commits({ commits, total }: { commits: ShipCommit[]; total: number }) {
  const shown = commits.slice(0, Math.min(SHOWN, total));
  return (
    <ul className="flex flex-col gap-1 text-xs" aria-label="Commits">
      {shown.map((commit) => (
        <li key={commit.sha} className="flex min-w-0 items-baseline gap-2">
          <span className="text-muted-foreground shrink-0 font-mono">
            {commit.sha.slice(0, 7)}
          </span>
          <span className="min-w-0 truncate">{commit.subject}</span>
        </li>
      ))}
      {total > shown.length && (
        <li className="text-muted-foreground">
          and {total - shown.length} more
        </li>
      )}
    </ul>
  );
}

/** The cards somebody is on, for naming a branch made from Changes. */
function CardPicker() {
  const slug = useShip((state) => state.slug);
  const cardId = useShip((state) => state.cardId);
  const choose = useShip((state) => state.chooseCard);
  const busy = useShip((state) => state.busy);
  const view = useBoard((state) => state.view);
  const active = useBoard((state) => state.active);
  if (!view || active?.slug !== slug) return null;
  const lanes = new Set(
    view.columns
      .filter((column) => column.role === "active" || column.role === "review")
      .map((column) => column.key),
  );
  const cards = view.cards.filter((card) => lanes.has(card.columnKey));
  if (!cards.length) return null;
  const items = [
    { value: "", label: "No issue" },
    ...cards.map((card) => ({
      value: card.id,
      label: card.taskId ? `${card.taskId} ${card.title}` : card.title,
    })),
  ];
  return (
    <Select
      items={items}
      value={cardId ?? ""}
      disabled={busy !== null}
      onValueChange={(value) => void choose(value || null)}
    >
      <SelectTrigger className="w-full min-w-0" aria-label="Issue">
        <SelectValue className="min-w-0 truncate" />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The new branch a commit on the default branch goes to, named from the card.
 * In Changes the card is picked here, as nothing else says which one it is.
 */
function NewBranch({
  base,
  name,
  onName,
  pick,
}: {
  base: string;
  name: string;
  onName: (name: string) => void;
  pick: boolean;
}) {
  const busy = useShip((state) => state.busy);
  return (
    <div className="flex flex-col gap-2">
      <Note>
        Ship does not commit to {base}. This work goes to a new branch.
      </Note>
      {pick && <CardPicker />}
      <Input
        value={name}
        onChange={(event) => onName(event.target.value)}
        disabled={busy !== null}
        placeholder="Branch name"
        aria-label="New branch"
        spellCheck={false}
        className="font-mono"
      />
    </div>
  );
}

export function CommitStep({ view }: { view: StepView }) {
  const tree = useShip((state) => state.tree);
  const branch = useShip((state) => state.branch);
  const card = useShip((state) => state.card);
  const busy = useShip((state) => state.busy);
  const error = useShip((state) => state.errors.commit ?? null);
  const clearError = useShip((state) => state.clearError);
  const commit = useShip((state) => state.commit);
  const startBranch = useShip((state) => state.startBranch);
  // The commit box's draft, when it is this repository's.
  const [message, setMessage] = useState(() => {
    const { slug, message: draft } = useWorktree.getState();
    return slug === useShip.getState().slug ? draft : "";
  });
  /** What was typed, or null while the card's own name stands. */
  const [typed, setTyped] = useState<string | null>(null);
  // Whether the sheet came with a card: then there is none to pick.
  const [pick] = useState(() => useShip.getState().cardId === null);
  if (tree?.kind !== "ready" || !branch?.name) return null;

  const files = tree.files;
  const plan = commitPlan(files);
  const { scope, mode, placeholder } = plan;
  const name = (
    typed ?? (card ? shipBranchName(card.taskId, card.title) : "")
  ).trim();
  const newBranch = branch.onDefault && (
    <NewBranch
      base={branch.name}
      name={typed ?? name}
      onName={setTyped}
      pick={pick}
    />
  );
  const untracked = files.filter(
    (file) => file.status === "untracked" && file.staged === "none",
  ).length;
  const leftOut = untracked > 0 && (
    <Note>
      {plural(untracked, "untracked file")} not included. Stage{" "}
      {untracked === 1 ? "it" : "them"} in Changes to commit{" "}
      {untracked === 1 ? "it" : "them"}.
    </Note>
  );

  if (!scope.length) {
    // Commits already made on the default branch move to one of their own.
    if (view.state === "next")
      return (
        <>
          <Commits commits={branch.commits} total={branch.commits.length} />
          {newBranch}
          {leftOut}
          <Failure step="commit" />
          <Button
            size="sm"
            className="self-end"
            disabled={busy !== null || !name}
            onClick={() => void startBranch(name)}
          >
            {busy === "commit" ? "Creating…" : "Create branch"}
          </Button>
        </>
      );
    return (
      <>
        {leftOut}
        <Failure step="commit" />
      </>
    );
  }

  const submit = async () => {
    const landed = await commit({
      message: message.trim() || placeholder,
      mode,
      files: scope.map((file) => file.path),
      newBranch: branch.onDefault ? name : null,
    });
    if (!landed) return;
    setMessage("");
    setTyped(null);
  };
  return (
    <>
      {newBranch}
      <ul
        className="flex max-h-40 flex-col gap-1 overflow-y-auto text-xs"
        aria-label="Files to commit"
      >
        {scope.map((file) => (
          <li key={file.path} className="flex min-w-0 items-baseline gap-2">
            <span
              className={cn(
                "w-3 shrink-0 text-center font-mono",
                MARK[file.status].tone,
              )}
            >
              {MARK[file.status].letter}
            </span>
            <span className="min-w-0 break-all">{file.path}</span>
          </li>
        ))}
      </ul>
      {leftOut}
      <CommitForm
        message={message}
        onMessage={setMessage}
        placeholder={placeholder}
        scope={commitScopeLabel(plan)}
        error={error}
        onDismiss={() => clearError("commit")}
        busy={busy === "commit"}
        disabled={busy !== null || (branch.onDefault && !name)}
        label={branch.onDefault ? "Create branch and commit" : "Commit"}
        onSubmit={() => void submit()}
      />
    </>
  );
}

export function PushStep({ view }: { view: StepView }) {
  const branch = useShip((state) => state.branch);
  const busy = useShip((state) => state.busy);
  const push = useShip((state) => state.push);
  if (!branch?.name) return null;
  if (view.state === "failed")
    return (
      <Alert variant="warning">
        <AlertDescription>
          {branch.hasRemote
            ? `${SHIP_REMOTE}/${branch.name} has commits this folder does not. Pull them in Changes first.`
            : `This repository has no remote named ${SHIP_REMOTE}, so there is nowhere to push.`}
        </AlertDescription>
      </Alert>
    );
  if (view.state !== "next") return <Failure step="push" />;
  return (
    <>
      <p className="text-xs break-words">
        <span className="font-mono">{branch.name}</span>
        <span className="text-muted-foreground"> to </span>
        <span className="font-mono">
          {SHIP_REMOTE}/{branch.name}
        </span>
      </p>
      <Commits commits={branch.commits} total={branch.toPush} />
      <Failure step="push" />
      <Button
        size="sm"
        className="self-end"
        disabled={busy !== null}
        onClick={() => void push()}
      >
        {busy === "push" ? "Pushing…" : "Push branch"}
      </Button>
    </>
  );
}

/** A link that opens in the browser. */
function Outside({ url, children }: { url: string; children: ReactNode }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="min-w-0 break-words underline-offset-3 hover:underline"
    >
      {children}
    </a>
  );
}

export function PullStep({ view }: { view: StepView }) {
  const branch = useShip((state) => state.branch);
  const github = useShip((state) => state.github);
  const card = useShip((state) => state.card);
  const busy = useShip((state) => state.busy);
  const open = useShip((state) => state.openPull);
  const [title, setTitle] = useState<string | null>(null);
  const [body, setBody] = useState<string | null>(null);
  if (!branch || !github) return null;
  if (github.kind === "blocked")
    return (
      <Alert variant="warning">
        <AlertDescription>{github.message}</AlertDescription>
      </Alert>
    );
  if (github.pull)
    return (
      <p className="text-xs">
        <Outside url={github.pull.url}>{github.pull.title}</Outside>
      </p>
    );
  if (view.state !== "next") return <Failure step="pull" />;
  const draft = pullDraft(branch, card);
  const finalTitle = (title ?? draft.title).trim();
  return (
    <>
      <p className="text-xs break-words">
        <span className="font-mono">{branch.name}</span>
        <span className="text-muted-foreground"> into </span>
        <span className="font-mono">{github.base}</span>
        <span className="text-muted-foreground"> on </span>
        {github.repo.owner}/{github.repo.repo}
      </p>
      <Input
        value={title ?? draft.title}
        onChange={(event) => setTitle(event.target.value)}
        disabled={busy !== null}
        maxLength={256}
        placeholder="Title"
        aria-label="Pull request title"
      />
      <Textarea
        value={body ?? draft.body}
        onChange={(event) => setBody(event.target.value)}
        disabled={busy !== null}
        rows={4}
        placeholder="Description"
        aria-label="Pull request description"
        className="max-h-60 min-h-20 resize-none text-xs"
      />
      <Failure step="pull" />
      <Button
        size="sm"
        className="self-end"
        disabled={busy !== null || !finalTitle}
        onClick={() => void open(finalTitle, body ?? draft.body)}
      >
        {busy === "pull" ? "Opening…" : "Open PR"}
      </Button>
    </>
  );
}

const CHECKS: Record<
  ShipCheck["state"],
  { icon: IconSvgElement; tone: string; label: string }
> = {
  passed: {
    icon: CheckmarkCircle02Icon,
    tone: "text-emerald-600 dark:text-emerald-400",
    label: "Passed",
  },
  failed: {
    icon: Alert02Icon,
    tone: "text-rose-600 dark:text-rose-400",
    label: "Failed",
  },
  pending: {
    icon: Clock01Icon,
    tone: "text-amber-600 dark:text-amber-400",
    label: "Running",
  },
  missing: {
    icon: Clock01Icon,
    tone: "text-muted-foreground",
    label: "Not started",
  },
};

export function ChecksStep(_: { view: StepView }) {
  const github = useShip((state) => state.github);
  const pull = github?.kind === "ready" ? github.pull : null;
  if (pull?.state !== "open") return null;
  const required = pull.checks.some((check) => check.required);
  return (
    <>
      {pull.checks.length > 0 && (
        <ul
          className="flex max-h-56 flex-col gap-1.5 overflow-y-auto text-xs"
          aria-label="Checks on the pull request"
        >
          {pull.checks.map((check) => {
            const mark = CHECKS[check.state];
            return (
              <li key={check.name} className="flex items-start gap-2">
                <HugeiconsIcon
                  icon={mark.icon}
                  role="img"
                  aria-label={mark.label}
                  className={cn("mt-0.5 size-3.5 shrink-0", mark.tone)}
                  strokeWidth={1.8}
                />
                <span className="min-w-0 flex-1 break-words">
                  {check.url ? (
                    <Outside url={check.url}>{check.name}</Outside>
                  ) : (
                    check.name
                  )}
                </span>
                {check.required && (
                  <span className="text-muted-foreground shrink-0">
                    Required
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {pull.rulesRead && !required && (
        <Note>{pull.baseRef} requires no checks.</Note>
      )}
    </>
  );
}

export function MergeStep({ view }: { view: StepView }) {
  const github = useShip((state) => state.github);
  const card = useShip((state) => state.card);
  const busy = useShip((state) => state.busy);
  const reading = useShip((state) => state.githubReading);
  const merge = useShip((state) => state.merge);
  const error = useShip((state) => state.errors.merge);
  const selected = usePulls((state) => state.mergeMethod);
  const select = usePulls((state) => state.selectMergeMethod);
  const pull = github?.kind === "ready" ? github.pull : null;
  if (pull?.state !== "open") return <Failure step="merge" />;
  const method = pull.methods.includes(selected)
    ? selected
    : (pull.methods[0] ?? selected);
  const unticked = untickedVerify(card?.checklist ?? null);
  return (
    <>
      <p className="text-xs break-words">
        <span className="font-mono">{pull.headRef}</span>
        <span className="text-muted-foreground"> into </span>
        <span className="font-mono">{pull.baseRef}</span>
        <span className="text-muted-foreground">, #{pull.number}</span>
      </p>
      {unticked.length > 0 && (
        <Alert variant="warning">
          <AlertDescription>
            {card?.taskId ?? "The issue"} still has{" "}
            {plural(unticked.length, "unticked verify item")}:{" "}
            {unticked.map((item) => item.key).join(", ")}. The board may keep it
            out of Done after the merge.
          </AlertDescription>
        </Alert>
      )}
      {pull.refusal && pull.refusal !== error && <Note>{pull.refusal}</Note>}
      <Failure step="merge" />
      <div className="self-end">
        <MergeButton
          method={method}
          available={pull.methods}
          busy={busy === "merge"}
          // A read under way may be about to say no.
          disabled={busy !== null || reading || view.state !== "next"}
          choosing={busy === null}
          onMethod={select}
          onPress={() => void merge(method)}
        />
      </div>
    </>
  );
}

export function DoneStep({ view }: { view: StepView }) {
  const card = useShip((state) => state.card);
  const branch = useShip((state) => state.branch);
  const cardError = useShip((state) => state.cardError);
  const busy = useShip((state) => state.busy);
  const finish = useShip((state) => state.finish);
  if (cardError)
    return (
      <Alert variant="warning">
        <AlertDescription>{cardError}</AlertDescription>
      </Alert>
    );
  if (!card) {
    if (!branch || branch.onDefault) return null;
    const named = shipTaskId(branch.name);
    return (
      <Note>
        {named
          ? `${named} is not on this board, so no issue moves.`
          : "This branch is not named for an issue, so none moves."}
      </Note>
    );
  }
  return (
    <>
      <p className="text-xs break-words">
        {card.taskId && (
          <span className="text-muted-foreground mr-2 font-mono">
            {card.taskId}
          </span>
        )}
        {card.title}
      </p>
      {view.state !== "done" && <Failure step="done" />}
      {view.state === "waiting" && (
        <Note>Moves by itself after the merge.</Note>
      )}
      {view.state === "next" && busy !== "merge" && (
        <Button
          size="sm"
          className="self-end"
          disabled={busy !== null}
          onClick={() => void finish()}
        >
          {busy === "done" ? "Moving…" : "Move to Done"}
        </Button>
      )}
    </>
  );
}

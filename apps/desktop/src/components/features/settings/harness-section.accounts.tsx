import { MoreHorizontalIcon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useState } from "react";
import { AccountSignInButton } from "#/components/shared/accounts/account-sign-in-button";
import {
  InstanceAccountLine,
  InstanceLimits,
  type Limits,
  signInExpired,
} from "#/components/shared/accounts/instance-limits";
import { accountName } from "#/components/shared/accounts/instance-picker.utils";
import { useInstanceDetails } from "#/components/shared/accounts/use-instance-details";
import { HarnessOrgBadge } from "#/components/shared/agents/harness-account";
import { Alert, AlertDescription } from "#/components/ui/alert";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Input } from "#/components/ui/input";
import type { UsageView } from "#/lib/agent-usage";
import { ipcMessage } from "#/lib/ipc-error";
import { useAntigravity } from "#/stores/antigravity";
import {
  instancesSurface,
  useHarnessInstances,
  useInstances,
} from "#/stores/instances";
import {
  type AccountHarness,
  type AccountLabels,
  cleanProfileLabel,
  HARNESS_NAMES,
  type HarnessInstance,
  type InstanceQuota,
  PROFILE_LABEL_MAX,
} from "../../../../shared/accounts";
import type { HarnessAgent } from "../../../../shared/harness";
import { AntigravitySignInDialog } from "./harness-section.antigravity-signin";

/**
 * Where docs/user/multiple-accounts.md is published: the repository's copy on
 * its main branch. The app has no docs site of its own; GitHub links open in
 * the browser (`setWindowOpenHandler` in main).
 */
export const MULTIPLE_ACCOUNTS_DOC_URL =
  "https://github.com/lanework-dev/lanework/blob/main/docs/user/multiple-accounts.md";

type Dialogs =
  | { kind: "add" }
  | { kind: "sign-in"; instance: HarnessInstance }
  | { kind: "rename"; instance: HarnessInstance }
  | { kind: "remove"; instance: HarnessInstance };

/** What the harness card draws for a CLI with instances (FE-197). */
export interface HarnessInstancesCard {
  /** How many instances it has, its default included. */
  count: number;
  /** "Add account": the button in the footer tray under the accounts card. */
  action: ReactNode;
  /** One row per instance, then the problem, if any. */
  body: ReactNode;
}

/**
 * Settings › Harness › Claude Code / Codex: its accounts, drawn inside the
 * CLI's card. Each is a harness instance underneath (FE-197): conversations
 * pick theirs, as "Claude Code - Personal".
 *
 * Returns what the card draws (null when this harness has no instances, or
 * the app has no instances surface) and the dialogs it opens, which the page
 * renders beside its other content.
 *
 * - Each instance: its name and organization, whether it is signed in, its
 *   plan and email, and its own 5-hour and weekly limits. The default's come
 *   from `usage`, the live view the terminal bar shows; the others' are read
 *   for this page with each one's own credential.
 * - There is no active instance: each conversation picks its own (D2a).
 */
export function useHarnessInstancesCard(
  cli: HarnessAgent | undefined,
  usage: UsageView | null,
  now: number,
): { card: HarnessInstancesCard | null; dialogs: ReactNode } {
  const surface = instancesSurface();
  const instances = useHarnessInstances(cli);
  const labels = useInstances((state) => state.labels);
  const quotas = useInstances((state) => state.quotas);
  const signingIn = useInstances((state) => state.signingIn);
  const startLogin = useInstances((state) => state.startLogin);
  const listError = useInstances((state) => state.error);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  // NOTE: each "Add account" click mounts a fresh dialog, so it opens empty
  // instead of showing the last name and error for a frame.
  const [addRound, setAddRound] = useState(0);
  useInstanceDetails(instances, usage !== null);
  const agyPath = useAntigravity((state) => state.state?.path ?? null);
  const agySignIns = useAntigravity((state) => state.signIns);
  const agySignOut = useAntigravity((state) => state.signOut);

  if (!surface || !cli || instances.length === 0)
    return { card: null, dialogs: null };

  async function act(action: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      // Main also pushes the change; reading it here covers a missed push.
      await useInstances.getState().load();
      return true;
    } catch (failure) {
      setError(ipcMessage(failure, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const problem = error ?? listError;
  const body = (
    <>
      {instances.map((instance) => (
        <InstanceRow
          key={instance.id}
          instance={instance}
          who={labels[instance.id]}
          signingIn={signingIn.includes(instance.id)}
          limits={
            instance.isDefault && usage
              ? { kind: "live", view: usage }
              : quotas[instance.id]
                ? { kind: "read", quota: quotas[instance.id] as InstanceQuota }
                : instance.isDefault
                  ? null
                  : "reading"
          }
          agy={
            instance.harness === "antigravity"
              ? {
                  signedIn: !!agySignIns[instance.id]?.signedIn,
                  installed: agyPath !== null,
                  onSignIn: () => setDialog({ kind: "sign-in", instance }),
                  onSignOut: () => void agySignOut(instance.id),
                }
              : undefined
          }
          now={now}
          busy={busy}
          onSignIn={() =>
            void act(
              () => startLogin(instance.id),
              "Could not start signing in.",
            )
          }
          onRename={() => setDialog({ kind: "rename", instance })}
          onRemove={() => setDialog({ kind: "remove", instance })}
        />
      ))}
      {/* A failure sits under the instances, as the page's Problem row does. */}
      {problem && (
        <div className="flex flex-col gap-1 px-4 py-3.5">
          <span className="text-sm font-medium">Problem</span>
          <span
            role="alert"
            className="text-destructive text-[length:calc(13px*var(--lw-font-scale,1))] leading-relaxed"
          >
            {problem}
          </span>
        </div>
      )}
    </>
  );

  const card: HarnessInstancesCard = {
    count: instances.length,
    action: (
      <Button
        variant="outline"
        size="sm"
        // On the tray's muted footer: the page's own surface lifts it off.
        className="bg-background dark:bg-background"
        disabled={busy}
        onClick={() => {
          setAddRound((round) => round + 1);
          setDialog({ kind: "add" });
        }}
      >
        <HugeiconsIcon
          icon={PlusSignIcon}
          className="size-3.5"
          strokeWidth={2}
          aria-hidden="true"
        />
        Add account
      </Button>
    ),
    body,
  };

  const close = () => setDialog(null);
  const renaming = dialog?.kind === "rename" ? dialog.instance : null;
  const removing = dialog?.kind === "remove" ? dialog.instance : null;
  const signingInAgy = dialog?.kind === "sign-in" ? dialog.instance : null;

  const dialogs = (
    <>
      <AddAccountDialog
        key={addRound}
        open={dialog?.kind === "add"}
        harness={cli}
        taken={instances.map((entry) => entry.label.toLocaleLowerCase())}
        onClose={close}
      />

      {signingInAgy && (
        <AntigravitySignInDialog
          key={signingInAgy.id}
          instance={signingInAgy}
          open
          onClose={close}
        />
      )}

      <LabelDialog
        open={renaming !== null}
        title={renaming ? `Rename ${renaming.label}` : ""}
        description="The name is kept in Lanework only."
        action="Save"
        initial={renaming?.label ?? ""}
        harness={cli}
        taken={instances
          .filter((entry) => entry.id !== renaming?.id)
          .map((entry) => entry.label.toLocaleLowerCase())}
        busy={busy}
        onClose={close}
        onSubmit={async (label) => {
          if (!renaming) return;
          const ok = await act(
            () => surface.rename({ id: renaming.id, label }),
            "Could not rename it.",
          );
          if (ok) close();
        }}
      />

      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => !open && close()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {removing ? `Remove the ${removing.label} account?` : ""}
            </AlertDialogTitle>
            <AlertDialogDescription>
              This removes only Lanework's copy of its login; your chats and
              settings stay. What runs on it now restarts on the Default account
              and picks up where it was.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="border-0"
              disabled={busy}
              onClick={async () => {
                if (!removing) return;
                const ok = await act(async () => {
                  const next = await surface.remove({ id: removing.id });
                  useInstances.setState({ list: next });
                }, "Could not remove it.");
                if (ok) close();
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  return { card, dialogs };
}

/**
 * One instance in the card.
 *
 * Its name and organization over its state on the left, its limits beside
 * them, and its "…" menu on the right. In a narrow card the limits go under
 * it, the menu staying on its first line.
 */
function InstanceRow({
  instance,
  who,
  signingIn,
  limits,
  now,
  busy,
  agy,
  onSignIn,
  onRename,
  onRemove,
}: {
  instance: HarnessInstance;
  /** `undefined` until probed; null when the probe failed. */
  who: AccountLabels | null | undefined;
  signingIn: boolean;
  limits: Limits;
  now: number;
  busy: boolean;
  /** Antigravity signs in in a dialog, from its row (BE-25). */
  agy?: {
    signedIn: boolean;
    /** Whether an agy is there to sign in with. */
    installed: boolean;
    onSignIn: () => void;
    onSignOut: () => void;
  };
  onSignIn: () => void;
  onRename: () => void;
  onRemove: () => void;
}) {
  const kind = instance.harness;
  const signedIn = !!who?.signedIn;
  const expired = signedIn && signInExpired(limits);
  const hasMenu = !agy || agy.signedIn || !instance.isDefault;
  return (
    <div
      data-testid={`harness-instance-${instance.id}`}
      className="@container px-4 py-3.5"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-6 gap-y-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto]">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium">
              {accountName(instance)}
            </span>
            {who?.signedIn && <HarnessOrgBadge kind={kind} account={who} />}
          </div>
          <InstanceAccountLine
            kind={kind}
            who={who}
            signingIn={signingIn}
            expired={expired}
          />
        </div>
        <div className="flex shrink-0 items-center gap-2 self-center @2xl:order-last">
          {agy && !agy.signedIn && (
            <AccountSignInButton
              disabled={busy}
              needs={agy.installed ? null : "Install Antigravity first."}
              onClick={agy.onSignIn}
            />
          )}
          {hasMenu && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={`Actions for the ${accountName(instance)} account`}
                    disabled={busy}
                    className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] aria-expanded:bg-foreground/[0.06] grid size-7 shrink-0 place-items-center rounded-md transition-colors"
                  >
                    <HugeiconsIcon
                      icon={MoreHorizontalIcon}
                      className="size-4"
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                  </button>
                }
              />
              <DropdownMenuContent align="end" className="w-max min-w-36">
                {agy ? (
                  agy.signedIn && (
                    <DropdownMenuItem onClick={agy.onSignOut}>
                      Sign out
                    </DropdownMenuItem>
                  )
                ) : (
                  <DropdownMenuItem onClick={onSignIn}>
                    Sign in again
                  </DropdownMenuItem>
                )}
                {/* The default is named after its harness and is its own
                  home: neither renamed nor removed. */}
                {!instance.isDefault && (
                  <>
                    {agy?.signedIn && <DropdownMenuSeparator />}
                    <DropdownMenuItem onClick={onRename}>
                      Rename…
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onClick={onRemove}>
                      Remove…
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {signedIn && !expired && (
          <div className="col-span-2 min-w-0 self-center @2xl:col-span-1">
            <InstanceLimits
              limits={limits}
              name={instance.displayName}
              now={now}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The note in Add account, as t3code's `MultipleAccountsNote` has it:
 * several accounts of one provider may break its terms.
 */
function MultipleAccountsNote() {
  return (
    <Alert variant="warning" role="note" data-testid="multiple-accounts-note">
      <AlertDescription>
        We do not recommend running several accounts of one provider: it may
        break its terms.{" "}
        <a
          href={MULTIPLE_ACCOUNTS_DOC_URL}
          target="_blank"
          rel="noreferrer"
          aria-label="Learn more about running several accounts"
        >
          Learn more
        </a>
      </AlertDescription>
    </Alert>
  );
}

/**
 * Add account: name another login of this harness, then sign in in Terminal.
 * The new row reads "Finish signing in in Terminal." until it is.
 */
function AddAccountDialog({
  open,
  harness,
  taken,
  onClose,
}: {
  open: boolean;
  harness: AccountHarness;
  /** Its accounts' names, lowercased: two may not share one. */
  taken: string[];
  onClose: () => void;
}) {
  const startLogin = useInstances((state) => state.startLogin);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = cleanProfileLabel(value);
  const duplicate = label !== null && taken.includes(label.toLocaleLowerCase());

  const submit = async () => {
    const surface = instancesSurface();
    if (!surface || !label || duplicate) return;
    setBusy(true);
    setError(null);
    try {
      const created = await surface.add({ harness, label });
      await useInstances.getState().load();
      await startLogin(created.id);
      onClose();
    } catch (failure) {
      setError(ipcMessage(failure, "Could not add the account."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Add {HARNESS_NAMES[harness]} account</DialogTitle>
            <DialogDescription>
              Name it, then sign in in Terminal. Its chats and settings are
              shared with your other {HARNESS_NAMES[harness]} accounts.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <label
              className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium"
              htmlFor="add-account-label"
            >
              Name
            </label>
            <Input
              id="add-account-label"
              autoFocus
              value={value}
              maxLength={PROFILE_LABEL_MAX}
              placeholder="Personal"
              onChange={(event) => setValue(event.target.value)}
            />
            {duplicate && (
              <p role="alert" className="text-destructive text-xs">
                Another {HARNESS_NAMES[harness]} account already has that name.
              </p>
            )}
          </div>
          <MultipleAccountsNote />
          {error && (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !label || duplicate}>
              {busy ? "Working…" : "Add and sign in"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A one-field dialog for an account's name. */
function LabelDialog({
  open,
  title,
  description,
  action,
  initial,
  harness,
  taken,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  description: string;
  action: string;
  initial: string;
  harness: HarnessAgent;
  /** Other instances' labels, lowercased: two may not share one. */
  taken: string[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (label: string) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    if (open) setValue(initial);
  }, [open, initial]);

  const label = cleanProfileLabel(value);
  const duplicate = label !== null && taken.includes(label.toLocaleLowerCase());

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (label && !duplicate) void onSubmit(label);
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            aria-label="Name"
            value={value}
            maxLength={PROFILE_LABEL_MAX}
            placeholder="Personal"
            onChange={(event) => setValue(event.target.value)}
          />
          {duplicate && (
            <p role="alert" className="text-destructive text-xs">
              Another {HARNESS_NAMES[harness]} account already has that name.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !label || duplicate}>
              {busy ? "Working…" : action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

import {
  SecurityBlockIcon,
  SecurityCheckIcon,
} from "@hugeicons/core-free-icons";
import { useState } from "react";
import type { TrustAgent } from "#/components/shared/settings/trust-dialog.constants";
import { TRUST_NAME } from "#/components/shared/settings/trust-dialog.constants";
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

/** What trusting the folder lets the repository run, per CLI. */
const LOADS: Record<TrustAgent, React.ReactNode> = {
  claude: (
    <>
      its <code>.claude</code> settings, so their hooks, <code>env</code> and{" "}
      <code>apiKeyHelper</code>
    </>
  ),
  codex: (
    <>
      its <code>.codex</code> config, hooks and rules, and its{" "}
      <code>AGENTS.md</code>, so what they set up
    </>
  ),
};

/** The request the dialog asks about; null keeps it closed. */
export interface TrustAsk {
  agent: TrustAgent;
  on: boolean;
}

/**
 * Confirm a change to a CLI's trust in a project's folder (FE-101).
 *
 * Trusting is never one click: the repository's own config then runs as the
 * user, with no prompt from the CLI, so the dialog says what that means.
 */
export function TrustDialog({
  ask,
  folder,
  onConfirm,
  onClose,
}: {
  ask: TrustAsk | null;
  /** The project's folder, home shortened. */
  folder: string | null;
  onConfirm: (ask: TrustAsk) => void;
  onClose: () => void;
}) {
  // Kept from the last open, so nothing changes while the dialog closes.
  const [shown, setShown] = useState(ask);
  if (ask !== null && ask !== shown) setShown(ask);
  const name = shown ? TRUST_NAME[shown.agent] : "";
  return (
    <AlertDialog
      open={ask !== null}
      onOpenChange={(open) => !open && onClose()}
    >
      <AlertDialogContent
        icon={shown?.on === false ? SecurityBlockIcon : SecurityCheckIcon}
        tone={shown?.on === false ? "destructive" : "default"}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>
            {shown?.on
              ? `Trust this folder for ${name}?`
              : `Stop trusting this folder for ${name}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {shown?.on ? (
              <>
                {name} will load this repository’s own config in{" "}
                <span className="font-mono">{folder}</span>:{" "}
                {LOADS[shown.agent]} run as you, with no prompt. Trust only a
                repository you know.
              </>
            ) : shown ? (
              <>
                {name} stops loading this repository’s own config in{" "}
                <span className="font-mono">{folder}</span>. Your own settings
                still load.
              </>
            ) : null}{" "}
            Open chats in this project restart on their next message.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => ask && onConfirm(ask)}>
            {shown?.on ? "Trust folder" : "Untrust"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

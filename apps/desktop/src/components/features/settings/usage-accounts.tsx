import { useEffect, useState } from "react";
import { AccountSignInButton } from "#/components/shared/accounts/account-sign-in-button";
import {
  InstanceAccountLine,
  InstanceLimits,
  InstanceLimitsSkeleton,
  type Limits,
  signInExpired,
} from "#/components/shared/accounts/instance-limits";
import { useInstanceDetails } from "#/components/shared/accounts/use-instance-details";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { HarnessOrgBadge } from "#/components/shared/agents/harness-account";
import {
  SettingsCard,
  type SettingsSectionSpec,
} from "#/components/shared/settings/settings-page";
import { Skeleton } from "#/components/ui/skeleton";
import { useClock } from "#/hooks/use-clock";
import { ipcMessage } from "#/lib/ipc-error";
import { findDesktopSurface } from "#/server/desktop";
import { useAntigravity, useAntigravityWatch } from "#/stores/antigravity";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import {
  instancesSurface,
  useInstances,
  useInstancesWatch,
} from "#/stores/instances";
import { usePreferences } from "#/stores/preferences";
import type { HarnessInstance } from "../../../../shared/accounts";
import type { UsageHistory } from "../../../../shared/usage-forecast";
import { AntigravitySignInDialog } from "./harness-section.antigravity-signin";
import { forecastLines } from "./usage-accounts.utils";

/** One size with a harness card's second lines. */
const LINE = "text-[length:calc(13px*var(--lw-font-scale,1))]";

/**
 * The Accounts section of Settings → Usage (FE-199); null in a window
 * without the desktop app's instances.
 *
 * One row for every account of every enabled harness: who it is signed in
 * as, what its 5-hour and weekly windows have left, and when one may run out.
 * Read when the page opens and when the window gets the focus again, never on
 * a timer; main keeps each reading for two minutes.
 *
 * It never suggests running on another account (FE-197/D4a).
 */
export function useUsageAccounts(): SettingsSectionSpec | null {
  if (!instancesSurface()) return null;
  return {
    title: "Accounts",
    keywords:
      "accounts account quota usage limit left five hour 5h weekly reset sign in claude codex antigravity",
    content: <UsageAccounts />,
  };
}

function UsageAccounts() {
  useInstancesWatch();
  const now = useClock();
  const enabled = useEnabledHarnesses();
  const list = useInstances((state) => state.list);
  const listError = useInstances((state) => state.error);
  const instances = (list?.instances ?? []).filter(
    (entry) => enabled[entry.harness],
  );
  // Every account's quota is this page's own read, the default's included:
  // the terminal bar's live view of Codex needs an open project.
  useInstanceDetails(instances, false);
  useAntigravityWatch(
    instances
      .filter((entry) => entry.harness === "antigravity")
      .map((entry) => entry.id),
  );
  const history = useReadHistory();
  const [signingIn, setSigningIn] = useState<HarnessInstance | null>(null);

  if (!list && !listError)
    return (
      <SettingsCard>
        <AccountRowSkeleton />
        <AccountRowSkeleton />
      </SettingsCard>
    );
  if (instances.length === 0)
    return (
      <SettingsCard>
        <p
          role={list ? undefined : "alert"}
          className={`px-4 py-3.5 ${LINE} ${list ? "text-muted-foreground" : "text-destructive"}`}
        >
          {list
            ? "None of the harnesses you turned on has accounts here."
            : listError}
        </p>
      </SettingsCard>
    );
  return (
    <>
      <SettingsCard>
        {instances.map((instance) => (
          <AccountRow
            key={instance.id}
            instance={instance}
            history={history}
            now={now}
            onAntigravitySignIn={() => setSigningIn(instance)}
          />
        ))}
      </SettingsCard>
      {signingIn && (
        <AntigravitySignInDialog
          key={signingIn.id}
          instance={signingIn}
          open
          onClose={() => setSigningIn(null)}
        />
      )}
    </>
  );
}

/**
 * The usage samples the forecasts are made from, read again after each quota
 * reading: main records one as it reads it. A local read, and no timer.
 */
function useReadHistory(): UsageHistory | null {
  const quotas = useInstances((state) => state.quotas);
  const [history, setHistory] = useState<UsageHistory | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `quotas` is what tells there are new samples.
  useEffect(() => {
    let current = true;
    findDesktopSurface("terminal")
      ?.usageHistory()
      .then((read) => {
        if (current) setHistory(read);
      })
      // Only the forecast lines are missing without it.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [quotas]);
  return history;
}

const GRID =
  "grid min-w-0 flex-1 gap-x-6 gap-y-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]";

/** One account: its mark, name and state, then its bars or Sign in. */
function AccountRow({
  instance,
  history,
  now,
  onAntigravitySignIn,
}: {
  instance: HarnessInstance;
  history: UsageHistory | null;
  now: number;
  onAntigravitySignIn: () => void;
}) {
  const kind = instance.harness;
  const who = useInstances((state) => state.labels[instance.id]);
  const quota = useInstances((state) => state.quotas[instance.id]);
  const waiting = useInstances((state) =>
    state.signingIn.includes(instance.id),
  );
  const startLogin = useInstances((state) => state.startLogin);
  const agyPath = useAntigravity((state) => state.state?.path ?? null);
  const settings = usePreferences((state) => state.usageForecast);
  const [error, setError] = useState<string | null>(null);

  const signIn = async () => {
    setError(null);
    try {
      await startLogin(instance.id);
    } catch (failure) {
      setError(ipcMessage(failure, "Could not start signing in."));
    }
  };

  const limits: Limits = who && quota ? { kind: "read", quota } : "reading";
  const expired = signInExpired(limits);
  // Nothing to show but its state, and a way back in.
  const needsSignIn = expired || (who !== undefined && !who?.signedIn);
  return (
    <div
      data-testid={`usage-account-${instance.id}`}
      className="@container px-4 py-3.5"
    >
      <div className="flex items-start gap-3">
        <AgentMark kind={kind} className="mt-0.5 size-4 shrink-0" />
        <div className={needsSignIn ? "flex min-w-0 flex-1 gap-6" : GRID}>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium">
                {instance.displayName}
              </span>
              {who?.signedIn && <HarnessOrgBadge kind={kind} account={who} />}
            </div>
            {who === null ? (
              <span className={`text-tone-amber ${LINE}`}>
                Could not check the sign-in.
              </span>
            ) : (
              <InstanceAccountLine
                kind={kind}
                who={who}
                signingIn={waiting}
                expired={expired}
              />
            )}
            {error && (
              <span role="alert" className={`text-destructive ${LINE}`}>
                {error}
              </span>
            )}
          </div>
          {needsSignIn ? (
            <div className="shrink-0 self-center">
              <AccountSignInButton
                needs={
                  kind === "antigravity" && agyPath === null
                    ? "Install Antigravity first."
                    : null
                }
                onClick={
                  kind === "antigravity"
                    ? onAntigravitySignIn
                    : () => void signIn()
                }
              />
            </div>
          ) : (
            <div className="min-w-0 self-center">
              <InstanceLimits
                limits={limits}
                name={instance.displayName}
                now={now}
                forecasts={forecastLines(instance, history, settings, now)}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** A row before the accounts are known. */
function AccountRowSkeleton() {
  return (
    <div className="@container px-4 py-3.5">
      <div className="flex items-start gap-3">
        <Skeleton className="mt-0.5 size-4 shrink-0 rounded" />
        <div className={GRID}>
          <div className="flex flex-col gap-1">
            <div className="flex h-5 items-center">
              <Skeleton className="h-3.5 w-28" />
            </div>
            <div className="flex h-5 items-center">
              <Skeleton className="h-3 w-40" />
            </div>
          </div>
          <InstanceLimitsSkeleton />
        </div>
      </div>
    </div>
  );
}

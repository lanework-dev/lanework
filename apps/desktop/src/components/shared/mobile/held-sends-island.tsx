import { SmartPhone01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import type { MobileHeldSend } from "#/../shared/mobile-settings";
import { useTimeLeft } from "#/components/shared/mobile/held-send";
import { Button } from "#/components/ui/button";
import { useHeldSends } from "#/hooks/use-held-sends";
import {
  announceIsland,
  ISLAND_PRIORITY,
  setIslandOpen,
  useIslandContent,
  useIslandFoldOutside,
  useIslandShowing,
} from "#/stores/island";

export const HELD_SENDS_ISLAND_ID = "heldSends";

/**
 * How long Allow and Deny stay off when a prompt takes the panel: the click
 * that answered the one before it, or was meant for the page when the island
 * opened by itself, must not answer a prompt nobody read.
 */
const ARM_MS = 400;

/**
 * A prompt a paired phone sent, waiting for Allow or Deny, on the island
 * (FE-281).
 *
 * - It arrives open and, unlike the other contents, never folds by itself:
 *   main drops the prompt after 2 minutes, so a pill nobody noticed would
 *   cost it. Escape or a press outside folds it into the pill, which keeps
 *   the time left; another prompt opens it again.
 * - The oldest asks; the rest are counted ("1 of 3"), and the next takes its
 *   place when this one is answered or ends.
 * - Only an open microphone outranks it ({@link ISLAND_PRIORITY}).
 * - NOTE: Opening by itself never takes focus, as the board notice's.
 *
 * Draws nothing itself: an `<IslandHost/>` does.
 */
export function HeldSendsIsland() {
  const { held, answering, failed, answer } = useHeldSends();
  const send = held[0];
  const showing = useIslandShowing(HELD_SENDS_ISLAND_ID);
  useIslandFoldOutside(HELD_SENDS_ISLAND_ID, { escapeAnywhere: true });

  const said =
    showing && send
      ? `${send.deviceName} wants to send a prompt to ${send.projectName}. Allow or deny it.`
      : "";
  useEffect(() => {
    if (said) announceIsland(said);
  }, [said]);

  useIslandContent(
    send
      ? {
          id: HELD_SENDS_ISLAND_ID,
          priority: ISLAND_PRIORITY.heldSends,
          tone: "warning",
          label: "Prompt from a paired phone",
          open: true,
          swapKey: send.id,
          attributes: {
            "data-testid": "held-sends-island",
            "data-count": held.length,
          },
          pill: (context) => (
            <Pill
              send={send}
              count={held.length}
              onOpen={() => context.setOpen(true, true)}
            />
          ),
          panel: () => (
            <Panel
              send={send}
              count={held.length}
              busy={answering !== null}
              failed={failed === send.id}
              onAnswer={answer}
            />
          ),
        }
      : null,
  );

  // A prompt it has not shown yet opens a folded island again. After the
  // content is registered: an id that is not on the island cannot be opened.
  const seen = useRef(new Set<string>());
  useEffect(() => {
    const fresh = held.some((entry) => !seen.current.has(entry.id));
    seen.current = new Set(held.map((entry) => entry.id));
    if (fresh) setIslandOpen(HELD_SENDS_ISLAND_ID, true);
  }, [held]);
  return null;
}

function PhoneIcon({ className }: { className?: string }) {
  return (
    <HugeiconsIcon
      icon={SmartPhone01Icon}
      className={`size-3.5 shrink-0 text-amber-400 ${className ?? ""}`}
      strokeWidth={2}
      aria-hidden="true"
    />
  );
}

/** The folded capsule: who asks, and the time left on the oldest. */
function Pill({
  send,
  count,
  onOpen,
}: {
  send: MobileHeldSend;
  count: number;
  onOpen: () => void;
}) {
  const left = useTimeLeft(send.expiresAt);
  const text =
    count > 1 ? `${count} prompts waiting` : `Prompt from ${send.deviceName}`;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-expanded={false}
      aria-label={`${text}. Show it to allow or deny.`}
      className="flex h-7 max-w-[min(360px,calc(100vw-48px))] items-center gap-1.5 rounded-[inherit] pr-2.5 pl-2 text-[length:calc(12px*var(--lw-font-scale,1))] font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-white/40"
    >
      <PhoneIcon />
      <span className="truncate">{text}</span>
      <span className="shrink-0 ps-1 text-white/60 tabular-nums">{left}</span>
    </button>
  );
}

/**
 * The open island: which phone, to which project, what it says, the time
 * left, and Allow or Deny.
 *
 * The device's name and the message are the phone's own text: plain text,
 * and the name is truncated. Main cuts the message at 200 characters.
 */
function Panel({
  send,
  count,
  busy,
  failed,
  onAnswer,
}: {
  send: MobileHeldSend;
  count: number;
  busy: boolean;
  /** The last answer to this prompt did not reach main. */
  failed: boolean;
  onAnswer: (id: string, decision: "allow" | "deny") => void;
}) {
  const left = useTimeLeft(send.expiresAt);
  // The host mounts a panel afresh for each prompt (`swapKey`).
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), ARM_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const off = busy || !armed;
  return (
    <section
      aria-label="Prompt from a paired phone"
      className="flex w-[min(380px,calc(100vw-32px))] flex-col gap-3 p-4 pt-3.5"
    >
      <div className="flex items-start gap-2">
        <PhoneIcon className="mt-0.5" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="flex min-w-0 items-baseline gap-1 text-[length:calc(13px*var(--lw-font-scale,1))] font-semibold tracking-tight">
            <span className="truncate">{send.deviceName}</span>
            <span className="shrink-0">wants to send a prompt</span>
          </h2>
          <p className="truncate text-[length:calc(11px*var(--lw-font-scale,1))] text-white/50">
            To {send.projectName}
          </p>
        </div>
        {count > 1 && (
          <span className="mt-px shrink-0 text-[length:calc(11px*var(--lw-font-scale,1))] text-white/50 tabular-nums">
            1 of {count}
          </span>
        )}
      </div>
      <p className="max-h-32 overflow-y-auto rounded-xl bg-white/[0.08] px-3 py-2 text-[length:calc(12px*var(--lw-font-scale,1))] [overflow-wrap:anywhere] whitespace-pre-wrap text-white/80">
        {send.preview}
      </p>
      <div className="flex items-center justify-between gap-3">
        <span
          role="timer"
          aria-live="off"
          className="text-[length:calc(11px*var(--lw-font-scale,1))] text-white/50 tabular-nums"
        >
          {left} left
        </span>
        <div className="flex items-center gap-1.5">
          <Button
            disabled={off}
            onClick={() => onAnswer(send.id, "deny")}
            className="h-7 rounded-full bg-white/[0.14] px-3 text-[length:calc(12px*var(--lw-font-scale,1))] text-white hover:bg-white/[0.22] focus-visible:ring-white/40"
          >
            Deny
          </Button>
          <Button
            disabled={off}
            onClick={() => onAnswer(send.id, "allow")}
            className="h-7 rounded-full bg-white px-3 text-[length:calc(12px*var(--lw-font-scale,1))] text-black hover:bg-white/85 focus-visible:ring-white/40"
          >
            Allow
          </Button>
        </div>
      </div>
      {failed && (
        <p
          role="alert"
          className="text-[length:calc(11px*var(--lw-font-scale,1))] text-rose-300"
        >
          Couldn't answer this prompt. Try again.
        </p>
      )}
    </section>
  );
}

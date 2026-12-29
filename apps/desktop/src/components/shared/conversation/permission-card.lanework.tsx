// FE-237: the body of a Lanework tool's permission prompt. Display only: the
// summary comes from `laneworkPrompt`, long text is folded (never dropped),
// and the raw input stays under the card's ⋯ menu.
import { useEffect, useState } from "react";
import { unnamed } from "#/../shared/browser-steps";
import { RecommendedBadge } from "#/components/shared/conversation/recommended-badge";
import { Badge } from "#/components/ui/badge";
import { useBroadcast } from "#/hooks/use-broadcast";
import { cn } from "#/lib/utils";
import { findDesktopSurface } from "#/server/desktop";
import type {
  LanePrompt,
  PromptChecklist,
  PromptItem,
} from "./lanework-prompt";
import { Clamp, LaneworkBody } from "./lanework-row";
import { CopyButton, Risk } from "./permission-card.command";

function Item({ item }: { item: PromptItem }) {
  return (
    <li className="flex min-w-0 items-start gap-2">
      <span
        aria-hidden="true"
        className={cn(
          "mt-[0.4em] size-3 shrink-0 rounded-[4px] border",
          item.checked ? "border-primary bg-primary" : "border-foreground/25",
        )}
      />
      <span className="min-w-0 flex-1 break-words">
        {item.text}
        {item.stream && (
          <span className="text-muted-foreground ms-1.5 font-mono text-[length:calc(11px*var(--lw-font-scale,1))]">
            {item.stream}
          </span>
        )}
        {item.note && (
          <span className="text-muted-foreground block">{item.note}</span>
        )}
      </span>
      {item.recommended && <RecommendedBadge />}
    </li>
  );
}

/** One section's items; a pick-ONE group's options sit under its name. */
function Section({ label, items }: { label: string; items: PromptItem[] }) {
  if (items.length === 0) return null;
  const groups: { name: string | null; items: PromptItem[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (item.group && last?.name === item.group) last.items.push(item);
    else groups.push({ name: item.group, items: [item] });
  }
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="text-muted-foreground flex items-baseline gap-1.5 text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
        {label}
        <span className="tabular-nums">{items.length}</span>
      </h4>
      <ul className="flex flex-col gap-1.5 text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-snug">
        {groups.map((group, at) =>
          group.name ? (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: groups of one fixed call, never reordered.
              key={at}
              className="flex flex-col gap-1"
            >
              <span className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))]">
                Pick one: {group.name}
              </span>
              <ul className="border-border/60 flex flex-col gap-1.5 border-s ps-2.5">
                {group.items.map((item) => (
                  <Item key={item.text} item={item} />
                ))}
              </ul>
            </li>
          ) : (
            group.items.map((item) => <Item key={item.text} item={item} />)
          ),
        )}
      </ul>
    </div>
  );
}

function Checklist({ checklist }: { checklist: PromptChecklist }) {
  return (
    <div className="flex flex-col gap-3">
      <Section label="Decisions" items={checklist.decisions} />
      <Section label="Verify" items={checklist.verify} />
    </div>
  );
}

/** A message, a fact or notes in a muted block, with its own small copy. */
function MessageBlock({ text }: { text: string }) {
  return (
    <div className="bg-foreground/[0.04] flex items-start gap-1 rounded-lg py-1.5 ps-2.5 pe-1.5">
      <div className="text-foreground/90 min-w-0 flex-1 font-sans text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-relaxed">
        <Clamp text={text} />
      </div>
      <CopyButton text={text} label="Copy text" className="size-5" />
    </div>
  );
}

/**
 * The control an act is for, as the page showed it when the card `card` came
 * up: `the button "Save"`. Its ref until main has said, and where no page was
 * read.
 */
export function PageControl({
  conversation,
  card,
  control,
  inline = false,
}: {
  conversation: string | null;
  card: string;
  control: string;
  /** Inside a sentence. */
  inline?: boolean;
}) {
  const { maskText } = useBroadcast();
  const [said, setSaid] = useState<{ of: string; name: string | null }>();
  // Another card in this place never shows the name of the one before it.
  const of = `${card} ${control}`;
  useEffect(() => {
    if (!conversation) return;
    let disposed = false;
    void findDesktopSurface("browser")
      ?.refName(conversation, control, card)
      .then((name) => {
        if (!disposed) setSaid({ of, name });
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [conversation, control, card, of]);
  const words = (said?.of === of && said.name) || unnamed(control);
  return maskText(
    inline ? words : words.charAt(0).toUpperCase() + words.slice(1),
  );
}

/** Every step one Allow is for (BE-81), what is typed whole under its own. */
function Steps({
  steps,
  conversation,
  card,
}: {
  steps: LanePrompt["steps"];
  conversation: string | null;
  card: string;
}) {
  return (
    <ol className="flex flex-col gap-2 text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-snug">
      {steps.map((step, index) => (
        <li
          // biome-ignore lint/suspicious/noArrayIndexKey: steps of one fixed call, never reordered.
          key={index}
          className="flex min-w-0 items-start gap-2"
        >
          <span className="text-muted-foreground min-w-3 shrink-0 text-end tabular-nums">
            {index + 1}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="[overflow-wrap:anywhere]">
              {step.does}
              {step.ref && (
                <>
                  {" "}
                  <PageControl
                    conversation={conversation}
                    card={card}
                    control={step.ref}
                    inline
                  />
                </>
              )}
            </span>
            {step.text && (
              <div className="bg-foreground/[0.04] text-foreground/90 rounded-md px-2 py-1">
                <Clamp text={step.text} />
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function LanePromptBody({
  prompt,
  conversation,
  card,
}: {
  prompt: LanePrompt;
  conversation: string | null;
  /** The request's id. */
  card: string;
}) {
  return (
    <>
      {prompt.warning && (
        <span className="flex">
          <Risk labels={[prompt.warning]} />
        </span>
      )}
      {prompt.headline && (
        <p className="text-[length:calc(13px*var(--lw-font-scale,1))] leading-snug font-medium [overflow-wrap:anywhere]">
          {prompt.headline}
        </p>
      )}
      {prompt.chips.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {prompt.chips.map((chip) => (
            <Badge key={chip} variant="secondary">
              {chip}
            </Badge>
          ))}
        </div>
      )}
      {prompt.prose && (
        <div className="text-muted-foreground text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-relaxed">
          <Clamp text={prompt.prose} />
        </div>
      )}
      {prompt.checklist && <Checklist checklist={prompt.checklist} />}
      {prompt.message && <MessageBlock text={prompt.message} />}
      {prompt.steps.length > 0 && (
        <Steps steps={prompt.steps} conversation={conversation} card={card} />
      )}
      <LaneworkBody row={prompt} clamp />
    </>
  );
}

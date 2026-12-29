// FE-235, FE-298: the Bash permission prompt's command, laid out to read.
// Display only, in the command's order. Nothing that runs goes unsaid: a step
// is its own line, or is told by the card's title and folder, a Files list or
// a commit message. What is left out (a leading `cd` and `set`, plain reads
// beside a git command that writes) is in the ⋯ menu's Show input.
import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useMemo } from "react";
import {
  displayCommand,
  layoutSteps,
  type MessageSpan,
  messageText,
  PARAGRAPH,
  runsOnFailure,
  type SpanKind,
} from "#/../shared/command-display";
import {
  FilesBlock,
  FlagLabels,
  type PreviewSource,
  usePermissionPreview,
} from "#/components/shared/conversation/permission-card.files";
import { Badge } from "#/components/ui/badge";
import { ScrollArea } from "#/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useCopy } from "#/hooks/use-copy";
import { cn } from "#/lib/utils";

/** The same muted surface as the raw Input, uncapped. */
const SURFACE_BASE =
  "bg-foreground/[0.04] rounded-lg p-3 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] leading-relaxed";

/** A surface standing alone: it scrolls inside itself past half the window. */
const SURFACE = `${SURFACE_BASE} max-h-[min(26rem,50vh)] overflow-auto`;

const WRAP = "whitespace-pre-wrap break-all";

/** What a label says, on hover. */
function hint(label: string): string {
  if (label.startsWith("push")) return "Sends commits to a remote.";
  const hints: Record<string, string> = {
    "force push": "Overwrites what the remote holds.",
    tag: "Creates, moves or pushes a tag.",
    release: "Publishes a release.",
    deploy: "Puts a build live.",
    publish: "Publishes a package.",
    "reset --hard": "Throws away uncommitted changes.",
    "clean -f": "Deletes untracked files.",
    "branch delete": "Deletes a branch.",
    "rewrites history": "Changes commits that already exist.",
    "deletes card": "Removes the card from its board.",
    "moves repo link": "Unlinks the repo from the board it is on now.",
    "replaces notes": "The old notes are gone once this runs.",
  };
  return hints[label] ?? label;
}

/** Colour only: the text of every range is drawn as it is. */
const KIND: Record<SpanKind, string> = {
  text: "",
  type: "text-tone-blue font-medium",
  heading: "text-tone-blue font-medium",
  bullet: "text-tone-amber",
  code: "text-tone-teal",
  bold: "text-tone-violet font-medium",
  key: "text-muted-foreground font-medium",
  value: "text-muted-foreground",
};

function Spans({ command, spans }: { command: string; spans: MessageSpan[] }) {
  return spans.map((span) => (
    <span key={span.start} className={KIND[span.kind]}>
      {span.paragraph && PARAGRAPH}
      {command.slice(span.start, span.end)}
    </span>
  ));
}

export function CopyButton({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const [copied, copy] = useCopy();
  const { maskText } = useBroadcast();
  const done = copied === "copy";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={done ? "Copied" : label}
            onClick={() => copy("copy", maskText(text))}
            className={`text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] flex size-6 shrink-0 items-center justify-center rounded-md transition-colors ${className ?? ""}`}
          />
        }
      >
        <HugeiconsIcon
          icon={done ? Tick02Icon : Copy01Icon}
          className="size-3.5"
          strokeWidth={2}
        />
      </TooltipTrigger>
      <TooltipContent>{done ? "Copied" : label}</TooltipContent>
    </Tooltip>
  );
}

export function Risk({ labels }: { labels: string[] }) {
  if (!labels.length) return null;
  return (
    <span className="flex shrink-0 flex-wrap justify-end gap-1 font-sans">
      {labels.map((label) => (
        <Tooltip key={label}>
          <TooltipTrigger
            render={
              <Badge
                variant="secondary"
                className="bg-tone-amber/15 text-tone-amber"
              />
            }
          >
            {label}
          </TooltipTrigger>
          <TooltipContent>{hint(label)}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  );
}

/**
 * A commit's message as a block of its own: its characters between the
 * quotes (or the heredoc's lines), coloured, none hidden. Its copy button
 * copies what is shown.
 */
function MessageBlock({
  command,
  spans,
  flags,
  capped,
}: {
  command: string;
  spans: MessageSpan[];
  /** What the commit does beyond `-m`: amend, no-verify… */
  flags: string[];
  /** Scrolls inside itself: off when the whole command body scrolls. */
  capped: boolean;
}) {
  const text = messageText(command, spans);
  return (
    <div className="bg-foreground/[0.04] rounded-lg">
      <div className="text-muted-foreground flex items-center gap-2 ps-2.5 pe-1 pt-1 font-sans text-[length:calc(11px*var(--lw-font-scale,1))] font-medium">
        Commit message
        <FlagLabels flags={flags} />
        <span className="ml-auto" />
        <CopyButton text={text} label="Copy message" className="size-5" />
      </div>
      {/* A long message scrolls inside its block, so the card's answer
          buttons stay on screen. */}
      <div
        className={cn(
          "px-2.5 pt-0.5 pb-2 font-sans text-[length:calc(12px*var(--lw-font-scale,1))]",
          "whitespace-pre-wrap [overflow-wrap:anywhere]",
          capped && "max-h-[min(16rem,30vh)] overflow-y-auto",
        )}
      >
        <Spans command={command} spans={spans} />
      </div>
    </div>
  );
}

const HEADING =
  "text-muted-foreground font-sans text-[length:calc(11px*var(--lw-font-scale,1))] font-medium";

/** Above a block whose step follows a `||`; a line says it with the `||`. */
function OnFailure() {
  return (
    <p className="text-muted-foreground ps-2.5 pb-1 font-sans text-[length:calc(11px*var(--lw-font-scale,1))]">
      Only if the step before it fails
    </p>
  );
}

/**
 * The command of a Bash request, laid out by `layoutSteps`: an add is a Files
 * tree and a commit a Commit message block (their flags are labels in the
 * header), under a Files tree of the paths it names if any, each add with the commit it leads to as one numbered section when
 * there are several commits. The steps around them are blocks of lines, with
 * their risk labels, headed by when they run. A command it cannot read with
 * confidence is one verbatim block.
 */
export function CommandBlock({
  command,
  titled,
  source,
}: {
  command: string;
  /** The card's title says what runs, and its folder where. */
  titled: boolean;
  /** Where main previews a step's files from; none, no counts. */
  source?: PreviewSource | null;
}) {
  const { maskText } = useBroadcast();
  const maskedCommand = useMemo(() => maskText(command), [maskText, command]);
  const shown = useMemo(() => displayCommand(maskedCommand), [maskedCommand]);
  const items = useMemo(
    () => (shown.ok ? layoutSteps(shown.steps, titled) : []),
    [shown, titled],
  );
  const adds =
    shown.ok &&
    shown.steps.some((step) => (step.add || step.only) && step.flags);
  const preview = usePermissionPreview(source ?? null, adds);
  if (!shown.ok)
    return (
      <div className={SURFACE}>
        <pre className={WRAP}>
          <code>{maskedCommand}</code>
        </pre>
      </div>
    );
  const steps = shown.steps;
  // Several blocks (commits, adds, lines): the body scrolls as one, so the
  // card never outgrows the window, and the blocks inside it are not capped
  // again (FE-235). A lone block scrolls inside itself.
  const many = items.length > 1;
  const files = (index: number) => {
    const step = steps[index];
    if (!step.add || !step.flags) return null;
    return (
      <FilesBlock
        key={step.start}
        target={step.add}
        preview={preview?.[step.start] ?? null}
        flags={step.flags}
        capped={!many}
      />
    );
  };
  const message = (index: number) => {
    const step = steps[index];
    if (!step.spans || !step.flags) return null;
    const block = (
      <MessageBlock
        command={maskedCommand}
        spans={step.spans}
        flags={step.flags}
        capped={!many}
      />
    );
    if (!step.only) return block;
    return (
      <div className="flex flex-col gap-2">
        <FilesBlock
          target={step.only}
          preview={preview?.[step.start] ?? null}
          flags={[]}
          only
          capped={!many}
        />
        {block}
      </div>
    );
  };
  const out = items.map((item, at): ReactNode => {
    if (item.kind === "lines")
      return (
        <div
          key={`lines-${steps[item.steps[0]].start}`}
          // In line with the text of the blocks above it.
          className={many ? cn(SURFACE_BASE, "px-2.5 py-2") : SURFACE}
        >
          {item.place && (
            <h4 className={`${HEADING} pb-1.5`}>
              {item.place === "first" ? "First runs" : "Then runs"}
            </h4>
          )}
          <div className="flex flex-col gap-1.5">
            {item.steps.map((index) => (
              <div
                key={steps[index].start}
                className="flex min-h-5 items-start gap-2"
              >
                <div className={`min-w-0 flex-1 ${WRAP}`}>
                  {runsOnFailure(steps, index) && (
                    <span className="text-tone-amber">|| </span>
                  )}
                  {steps[index].text}
                </div>
                <Risk labels={steps[index].risk} />
              </div>
            ))}
          </div>
        </div>
      );
    if (item.kind === "section") {
      const commit = steps[item.commit];
      const risk = [...item.adds, item.commit].flatMap((i) => steps[i].risk);
      return (
        <section
          key={`section-${commit.start}`}
          className={cn(
            "flex flex-col gap-2",
            items[at - 1]?.kind === "section" &&
              "border-border/60 border-t pt-3",
          )}
        >
          {item.of > 1 && (
            <h4 className={`${HEADING} ps-2.5`}>
              Commit {item.n} of {item.of}
            </h4>
          )}
          {item.adds.map(files)}
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              {runsOnFailure(steps, item.commit) && <OnFailure />}
              {message(item.commit)}
            </div>
            <Risk labels={risk} />
          </div>
        </section>
      );
    }
    const step = steps[item.step];
    return (
      <div key={`block-${step.start}`} className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {runsOnFailure(steps, item.step) && <OnFailure />}
          {item.kind === "files" ? files(item.step) : message(item.step)}
        </div>
        <Risk labels={step.risk} />
      </div>
    );
  });
  const body = <div className="flex flex-col gap-2">{out}</div>;
  if (!many) return body;
  return (
    <ScrollArea viewportClassName="h-auto max-h-[min(36rem,50vh)]">
      {body}
    </ScrollArea>
  );
}

import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  CodeIcon,
  Copy01Icon,
  Delete02Icon,
  GitCommitIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  SquareUnlock02Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type CommandTitle,
  commandTitle,
  displayCommand,
  shownFolder,
} from "#/../shared/command-display";
import {
  ANSWER_MAX,
  type AskQuestion,
  PERMISSION_COPY,
  type Permission,
  type PermissionAnswer,
  type PermissionRequest,
} from "#/../shared/conversation";
import { bashCommand, isJsonLine } from "#/../shared/permission-words";
import { maskToolNames } from "#/../shared/tool-names";
import { PermissionAlwaysAllow } from "#/components/features/conversation/permission-always-allow";
import logo from "#/components/shared/common/lanework-logo.png";
import { PermissionIcon } from "#/components/shared/conversation/composer.menus";
import {
  type BoardNames,
  hasContent,
  laneworkPrompt,
  mapPrompt,
} from "#/components/shared/conversation/lanework-prompt";
import { CommandBlock } from "#/components/shared/conversation/permission-card.command";
import {
  EditBlock,
  EditCounts,
  EditFolder,
  isEditTool,
  useEditPreview,
} from "#/components/shared/conversation/permission-card.edit";
import { JsonCode } from "#/components/shared/conversation/permission-card.json-code";
import {
  LanePromptBody,
  PageControl,
} from "#/components/shared/conversation/permission-card.lanework";
import { FileTypeIcon } from "#/components/shared/diff/diff-icons";
import { splitPath } from "#/components/shared/diff/patch-view-file-header.utils";
import { Button } from "#/components/ui/button";
import { ButtonGroup } from "#/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useCopy } from "#/hooks/use-copy";
import { readProjectRoots, useProjectRoots } from "#/hooks/use-project-folders";
import { canBeRule, seededAskFor, seededReason } from "#/lib/permission-rules";
import { cn } from "#/lib/utils";
import { useBoard } from "#/stores/board";
import { useBroadcastStore } from "#/stores/broadcast";
import { ToolName } from "./tool-name";

/** Both cards' shell: a white card lifted by a soft, wide shadow. */
export const PERMISSION_CARD =
  "bg-card border-border/70 flex flex-col gap-3 rounded-2xl border px-4 pt-3.5 pb-3 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-6px_rgb(0_0_0/0.10)]";

/** Both cards' answers: round pills. */
export const PERMISSION_PILL =
  "h-8 min-w-20 rounded-full px-5 text-[length:calc(13px*var(--lw-font-scale,1))]";

/**
 * What the stack says beside the title (its first line): how many wait, and
 * its Show all. Nothing for a lone request.
 */
function Pending({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs leading-[19.25px] font-normal whitespace-nowrap tabular-nums">
      {children}
    </span>
  );
}

/**
 * The CLI asked to use a tool and is waiting for an answer.
 *
 * Shows what it would do and the two answers, Allow and Deny. The wider ways
 * to allow (with the session's mode switched when the CLI offers it, Always
 * allow…) are behind Allow's arrow; the raw input and its copy in a ⋯ menu.
 */
export function PermissionCard({
  request,
  agent = "Claude",
  onAnswer,
  front = true,
  pending,
  project = null,
  conductor = null,
  conversation = null,
}: {
  request: PermissionRequest;
  /** Who asks, by name: Claude, Codex or OpenCode. */
  agent?: string;
  onAnswer: (id: string, answer: PermissionAnswer) => Promise<void>;
  /** False behind another card in a stack: out of reach, its menu closed. */
  front?: boolean;
  /** The stack's count and Show all, by the title; none for one request. */
  pending?: ReactNode;
  /** The project's key: "Always allow…" saves its rule there (FE-165). */
  project?: string | null;
  /** The conductor whose conversation this is, for "Only for this conductor". */
  conductor?: string | null;
  /** The conversation this card belongs to: where its request is previewed. */
  conversation?: string | null;
}) {
  if (request.questions)
    return (
      <QuestionCard
        id={request.id}
        agent={agent}
        questions={request.questions}
        onAnswer={onAnswer}
        pending={pending}
      />
    );
  return (
    <ToolPermissionCard
      request={request}
      agent={agent}
      onAnswer={onAnswer}
      front={front}
      pending={pending}
      project={project}
      conductor={conductor}
      conversation={conversation}
    />
  );
}

/** What the open board says of a call's card and lane; no request is made. */
export function useBoardNames(): BoardNames {
  const view = useBoard((state) => state.view);
  return useMemo(() => {
    const on = (board: string) =>
      view && view.projectId === board ? view : null;
    return {
      card: (board, card) => {
        const found = on(board)?.cards.filter(
          (entry) => entry.id === card || entry.taskId === card,
        );
        return found?.length === 1 && found[0] ? found[0] : null;
      },
      lane: (board, key) =>
        on(board)?.columns.find((column) => column.key === key)?.name || null,
    };
  }, [view]);
}

/** Beside the title of a command that uses git or changes files (FE-300). */
const TITLE_ICONS: Record<CommandTitle["about"], typeof GitCommitIcon> = {
  git: GitCommitIcon,
  delete: Delete02Icon,
  files: PencilEdit02Icon,
};

/** Under a command's title: the folder its leading `cd` runs it in. */
function CommandFolder({
  path,
  project,
}: {
  path: string;
  project: string | null;
}) {
  const { maskText } = useBroadcast();
  const home = useBroadcastStore((state) => state.context.homeDir);
  const roots = useProjectRoots(project);
  const { text, full } = shownFolder(path, roots?.primary ?? null, home);
  return (
    <p
      className={cn(
        "text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] leading-[1.4] [overflow-wrap:anywhere]",
        // Its room is kept: the words wait for the project's folder.
        project !== null && !roots && "invisible",
      )}
    >
      in{" "}
      <Tooltip>
        <TooltipTrigger render={<span />}>{maskText(text)}</TooltipTrigger>
        <TooltipContent className="[overflow-wrap:anywhere]">
          {full === null
            ? "From the folder the command starts in"
            : maskText(full)}
        </TooltipContent>
      </Tooltip>
    </p>
  );
}

/** The card's ⋯: what is not the answer itself. */
function MoreMenu({
  front,
  open,
  onOpen,
  copyLabel,
  copyText,
}: {
  front: boolean;
  /** Whether the raw input shows. */
  open: boolean;
  onOpen: (open: boolean) => void;
  copyLabel: string;
  /** Copied exactly as it will run. */
  copyText: string;
}) {
  const [shown, setShown] = useState(false);
  const [copied, copy] = useCopy();
  return (
    <DropdownMenu open={shown && front} onOpenChange={setShown}>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="More options"
                  className="text-muted-foreground -my-1 self-center"
                />
              }
            />
          }
        >
          <HugeiconsIcon
            icon={copied ? Tick02Icon : MoreHorizontalIcon}
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span role="status" className="sr-only">
            {copied ? "Copied" : ""}
          </span>
        </TooltipTrigger>
        <TooltipContent>{copied ? "Copied" : "More options"}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        <DropdownMenuItem onClick={() => onOpen(!open)}>
          <HugeiconsIcon icon={CodeIcon} strokeWidth={1.8} />
          {open ? "Hide input" : "Show input"}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => copy("input", copyText)}>
          <HugeiconsIcon icon={Copy01Icon} strokeWidth={1.8} />
          {copyLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Allow, and behind its arrow the wider ways to: with the session's mode
 * switched, or with a rule. A lone Allow where there is neither.
 */
function AllowButton({
  front,
  busy,
  onAllow,
  suggested,
  onAlways,
  blocked,
}: {
  front: boolean;
  busy: boolean;
  onAllow: (mode?: Permission) => void;
  /** The mode the CLI offers to switch to, or null. */
  suggested: Permission | null;
  /** Opens the rule editor; null where no rule can be made. */
  onAlways: (() => void) | null;
  /** Why a built-in rule refuses "Always allow" here, or null. */
  blocked: string | null;
}) {
  const [shown, setShown] = useState(false);
  const more = suggested !== null || onAlways !== null || blocked !== null;
  const allow = (
    <Button
      size="sm"
      className={cn(PERMISSION_PILL, more && "min-w-0 border-r-0 pr-2.5")}
      disabled={busy}
      onClick={() => onAllow()}
    >
      Allow
    </Button>
  );
  if (!more) return allow;
  return (
    // One pill in two parts, a hairline between them.
    <ButtonGroup className="[&>[data-slot]:not(:has(~[data-slot]))]:rounded-r-full!">
      {allow}
      <DropdownMenu open={shown && front} onOpenChange={setShown}>
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <Button
                    size="sm"
                    aria-label="More ways to allow"
                    className="h-8 rounded-full pr-2 pl-1.5 shadow-[inset_1px_0_0_color-mix(in_srgb,currentColor_30%,transparent)]"
                    disabled={busy}
                  />
                }
              />
            }
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              strokeWidth={2}
              aria-hidden="true"
            />
          </TooltipTrigger>
          <TooltipContent>More ways to allow</TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          className={
            blocked && !suggested ? "w-64" : "w-auto max-w-72 min-w-40"
          }
        >
          {suggested && (
            <DropdownMenuItem onClick={() => onAllow(suggested)}>
              <PermissionIcon permission={suggested} className="size-3.5" />
              Allow and switch to {PERMISSION_COPY[suggested].label}
            </DropdownMenuItem>
          )}
          {onAlways && (
            <DropdownMenuItem onClick={onAlways}>
              <HugeiconsIcon icon={SquareUnlock02Icon} strokeWidth={1.8} />
              Always allow…
            </DropdownMenuItem>
          )}
          {blocked && (
            // Where Always allow would be, why it is not: read, never pressed.
            <DropdownMenuItem
              disabled
              className="text-muted-foreground items-start data-disabled:opacity-100"
            >
              <HugeiconsIcon
                icon={SquareUnlock02Icon}
                strokeWidth={1.8}
                className="mt-[0.2em]"
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {blocked}
              </span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

function ToolPermissionCard({
  request,
  agent,
  onAnswer,
  front,
  pending,
  project,
  conductor,
  conversation,
}: {
  request: PermissionRequest;
  agent: string;
  onAnswer: (id: string, answer: PermissionAnswer) => Promise<void>;
  front: boolean;
  pending: ReactNode;
  project: string | null;
  conductor: string | null;
  conversation: string | null;
}) {
  // The raw input shows until the user opens or closes it when it is all that
  // says what will happen; one shown readably (FE-235, FE-237) starts closed.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const { maskText } = useBroadcast();
  // FE-176: an agent may call a tool before loading its schema (a deferred
  // MCP tool, same turn as its ToolSearch), so the CLI asks with an empty
  // input. Said in words, not as a bare `{}`.
  const bare = /^\s*(\{\s*\})?\s*$/.test(request.input);
  const [busy, setBusy] = useState(false);
  const answer = (value: PermissionAnswer) => {
    setBusy(true);
    void onAnswer(request.id, value).finally(() => setBusy(false));
  };

  // "Always allow…" (FE-165): offered for the tools a rule can name, and
  // refused, with its reason, when a built-in Ask rule covers this request.
  const [always, setAlways] = useState(false);
  const ruleable = project !== null && canBeRule(request.tool);
  // Only the rule about paths outside the checkout needs the checkout: read
  // once, for Edit and Write, never on a timer.
  const [checkout, setCheckout] = useState<string | null>(null);
  const needsCheckout =
    ruleable && (request.tool === "Edit" || request.tool === "Write");
  useEffect(() => {
    if (!needsCheckout) return;
    let gone = false;
    void readProjectRoots(project).then((roots) => {
      if (!gone) setCheckout(roots.primary);
    });
    return () => {
      gone = true;
    };
  }, [needsCheckout, project]);
  const blocked = useMemo(
    () =>
      ruleable ? seededAskFor(request.tool, request.input, checkout) : null,
    [ruleable, request.tool, request.input, checkout],
  );
  // A line cut from the JSON (an MCP tool's first argument) says nothing the
  // raw input does not: only a readable summary shows under the title.
  const summary = isJsonLine(request.summary) ? null : request.summary;
  // FE-235: Claude Code's Bash command, readable. Display only: the raw
  // input stays as it was.
  const command = useMemo(
    () =>
      agent === "Claude" && request.tool === "Bash"
        ? bashCommand(request.input)
        : null,
    [agent, request.tool, request.input],
  );
  // A command that uses git or changes files reads as what it does ("Add,
  // commit and push", "Edit README.md with perl"), under an icon of its own;
  // the full command is in the block below, so no subtitle repeats it.
  const { does, folder } = useMemo(() => {
    const shown = command === null ? null : displayCommand(command);
    const does = shown?.ok ? commandTitle(shown.steps) : null;
    return { does, folder: does === null ? undefined : shown?.folder };
  }, [command]);
  // FE-237: one of Lanework's own tools, readable; same rules as the command.
  const names = useBoardNames();
  const lane = useMemo(() => {
    const prompt =
      agent === "Claude"
        ? laneworkPrompt(request.tool, request.input, names)
        : null;
    return prompt && mapPrompt(prompt, maskText);
  }, [agent, request.tool, request.input, names, maskText]);
  // FE-293: a file tool's change as a diff, which main makes; with none, the
  // raw input is what shows.
  const card = useRef<HTMLElement>(null);
  const edits =
    isEditTool(agent, request.tool) &&
    project !== null &&
    conversation !== null;
  const edit = useEditPreview(
    edits ? { project, conversation, requestId: request.id } : null,
    card,
    front,
  );
  const editing = edits && edit !== null;
  // One file's change has the file's own icon, as a file tool's has.
  const file = edit?.path ?? does?.path;
  const open = chosen ?? !(command !== null || lane || editing || bare);
  // FE-289: with nothing to show but its title, the card is one block with
  // the answers beside it; anything more puts them under it.
  const short =
    command === null &&
    !editing &&
    !(lane && hasContent(lane)) &&
    !open &&
    !always;
  const said = bare ? "Called with no arguments." : maskText(summary ?? "");
  return (
    <section
      ref={card}
      aria-label={`Permission for ${request.tool}`}
      className={cn(PERMISSION_CARD, "@container")}
    >
      {/* By the card's own width, never the window's: it also stands in the
          side pane. A stack's count needs more room beside the answers. */}
      <div
        className={cn(
          "flex min-w-0 flex-col gap-3",
          short &&
            (pending
              ? "@xl:flex-row @xl:items-center"
              : "@md:flex-row @md:items-center"),
        )}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-2 gap-y-1.5 @md:flex-nowrap">
          {lane ? (
            <img
              src={logo}
              alt=""
              className="mt-[0.1em] size-4 shrink-0 rounded-[4px]"
            />
          ) : file !== undefined ? (
            <FileTypeIcon path={file} className="mt-[0.1em] size-4 shrink-0" />
          ) : (
            <HugeiconsIcon
              icon={does ? TITLE_ICONS[does.about] : SquareUnlock02Icon}
              className="text-tone-amber mt-[0.1em] size-4 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          )}
          {/* Two lines in a picked element's sizes (`PickCard`); a file's
              change is one, where its folder fits. */}
          <div
            className={cn(
              "min-w-0 flex-1",
              edit && "flex flex-wrap items-baseline gap-x-2",
            )}
          >
            <h3 className="text-[length:calc(13px*var(--lw-font-scale,1))] leading-[1.4] font-medium text-pretty [overflow-wrap:anywhere]">
              {lane?.title ??
                (does ? (
                  maskText(does.text)
                ) : edit ? (
                  <>
                    {/* Seen, the diff and its counts say it. */}
                    <span className="sr-only">
                      {agent} wants to {edit.verb}{" "}
                    </span>
                    {maskText(splitPath(edit.path).name)}
                  </>
                ) : (
                  <>
                    {agent} wants to use <ToolName tool={request.tool} />
                  </>
                ))}
            </h3>
            {edit && <EditFolder preview={edit} />}
            {folder !== undefined && (
              <CommandFolder path={folder} project={project} />
            )}
            {lane ? (
              <>
                {lane.subtitle && (
                  <p className="text-muted-foreground truncate text-[length:calc(11px*var(--lw-font-scale,1))] leading-[1.4]">
                    {lane.subtitle}
                  </p>
                )}
                {lane.control && (
                  <p className="text-[length:calc(12.5px*var(--lw-font-scale,1))] leading-snug [overflow-wrap:anywhere]">
                    <PageControl
                      conversation={conversation}
                      card={request.id}
                      control={lane.control}
                    />
                  </p>
                )}
              </>
            ) : (
              said &&
              !does &&
              // The CLI's own words of an edit are its path, said above.
              !edit && (
                <p className="text-muted-foreground text-[length:calc(11px*var(--lw-font-scale,1))] leading-[1.4] [overflow-wrap:anywhere]">
                  {said}
                </p>
              )
            )}
          </div>
          {pending && (
            // On a line of its own where the title needs the width.
            <span className="order-first flex w-full @md:order-none @md:-my-1 @md:w-auto @md:self-center">
              <Pending>{pending}</Pending>
            </span>
          )}
          {edit && <EditCounts preview={edit} />}
          <MoreMenu
            front={front}
            open={open}
            onOpen={setChosen}
            copyLabel={command === null ? "Copy input" : "Copy command"}
            copyText={command ?? request.input}
          />
        </div>
        {!short && (
          // The card's whole width: the same room on both sides.
          <div className="flex min-w-0 flex-col gap-3 empty:hidden">
            {command !== null && (
              <CommandBlock
                command={command}
                titled={does !== null}
                source={
                  project && conversation
                    ? { project, conversation, requestId: request.id }
                    : null
                }
              />
            )}
            {lane && (
              <LanePromptBody
                prompt={lane}
                conversation={conversation}
                card={request.id}
              />
            )}
            {editing && <EditBlock preview={edit} />}
            {open && (
              <pre className="bg-foreground/[0.04] max-h-64 overflow-auto rounded-lg p-3 font-mono text-[length:calc(11px*var(--lw-font-scale,1))] leading-relaxed whitespace-pre-wrap break-all">
                <code>
                  {bare ? (
                    "No arguments."
                  ) : (
                    <JsonCode text={maskText(request.input)} />
                  )}
                </code>
              </pre>
            )}
            {always && project && (
              <PermissionAlwaysAllow
                project={project}
                tool={request.tool}
                input={request.input}
                conductor={conductor}
                onAllow={() => onAnswer(request.id, { behavior: "allow" })}
                onCancel={() => setAlways(false)}
              />
            )}
          </div>
        )}
        <div className="flex shrink-0 items-center justify-end gap-1.5">
          <Button
            size="sm"
            // Muted: the quiet answer beside Allow.
            variant="secondary"
            className={PERMISSION_PILL}
            disabled={busy}
            onClick={() => answer({ behavior: "deny" })}
          >
            Deny
          </Button>
          <AllowButton
            front={front}
            busy={busy}
            onAllow={(mode) =>
              answer({ behavior: "allow", ...(mode && { mode }) })
            }
            suggested={request.suggestMode}
            onAlways={
              ruleable && blocked === null ? () => setAlways(true) : null
            }
            blocked={
              blocked &&
              `Always allow is unavailable here. ${maskToolNames(seededReason(blocked))}`
            }
          />
        </div>
      </div>
    </section>
  );
}

interface Picked {
  options: string[];
  other: string;
}

const NOTHING: Picked = { options: [], other: "" };

/** What a question's pick says back to Claude, or "" for none. */
function said(picked: Picked): string {
  const other = picked.other.trim();
  return [...picked.options, ...(other ? [other] : [])].join(", ");
}

/**
 * `AskUserQuestion`: Claude asks before acting.
 *
 * One question at a time: its options, "Something else…", and Skip or
 * Continue. The last Continue sends every answer at once; × (or skipping them
 * all) says no.
 */
function QuestionCard({
  id,
  agent,
  questions,
  onAnswer,
  pending,
}: {
  id: string;
  agent: string;
  questions: AskQuestion[];
  onAnswer: (id: string, answer: PermissionAnswer) => Promise<void>;
  pending: ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const [picks, setPicks] = useState<Picked[]>(() =>
    questions.map(() => NOTHING),
  );
  const [busy, setBusy] = useState(false);
  const question = questions[index] ?? questions[0];
  const picked = picks[index] ?? NOTHING;
  const last = index === questions.length - 1;

  const set = (next: Picked) =>
    setPicks((previous) =>
      previous.map((entry, at) => (at === index ? next : entry)),
    );
  const toggle = (label: string) => {
    if (!question.multiSelect) {
      set({ options: [label], other: "" });
      return;
    }
    set({
      ...picked,
      options: picked.options.includes(label)
        ? picked.options.filter((entry) => entry !== label)
        : [...picked.options, label],
    });
  };

  const submit = (final: Picked[]) => {
    const answers: Record<string, string> = {};
    questions.forEach((entry, at) => {
      const text = said(final[at] ?? NOTHING);
      if (text) answers[entry.question] = text;
    });
    setBusy(true);
    void onAnswer(
      id,
      Object.keys(answers).length
        ? { behavior: "allow", answers }
        : { behavior: "deny", message: "The user skipped the questions." },
    ).finally(() => setBusy(false));
  };
  const next = (final: Picked[]) => {
    if (last) submit(final);
    else setIndex(index + 1);
  };

  return (
    <section
      aria-label={`${agent} asks: ${question.question}`}
      className={PERMISSION_CARD}
    >
      <div className="flex min-w-0 items-start gap-3">
        <h3 className="min-w-0 flex-1 text-[length:calc(14px*var(--lw-font-scale,1))] leading-snug font-medium text-pretty">
          {question.question}
        </h3>
        <Pending>{pending}</Pending>
        <button
          type="button"
          aria-label="Dismiss the questions"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onAnswer(id, {
              behavior: "deny",
              message: "The user dismissed the questions.",
            }).finally(() => setBusy(false));
          }}
          className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] -mt-0.5 -mr-1 flex size-6 shrink-0 items-center justify-center rounded-md transition-colors"
        >
          <HugeiconsIcon
            icon={Cancel01Icon}
            className="size-3.5"
            strokeWidth={2}
          />
        </button>
      </div>

      {/* Toggle buttons in a fieldset: a pick is one press, and a question
          that takes several takes several presses. */}
      <fieldset
        aria-label={question.header || question.question}
        className="-mx-1.5 flex min-w-0 flex-col gap-0.5"
      >
        {question.options.map((option) => {
          const on = picked.options.includes(option.label);
          return (
            <button
              key={option.label}
              type="button"
              aria-pressed={on}
              disabled={busy}
              onClick={() => toggle(option.label)}
              className="hover:bg-foreground/[0.05] flex min-w-0 items-start gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center border transition-colors",
                  question.multiSelect ? "rounded-[5px]" : "rounded-full",
                  // `primary`, like the app's own radio and checkbox fill
                  // (components/ui): a board tone reads as a second accent
                  // beside the neutral Continue.
                  on
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-foreground/25",
                )}
              >
                {on &&
                  (question.multiSelect ? (
                    <HugeiconsIcon
                      icon={Tick02Icon}
                      className="size-3"
                      strokeWidth={2.5}
                    />
                  ) : (
                    <span className="bg-primary-foreground size-1.5 rounded-full" />
                  ))}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[length:calc(13px*var(--lw-font-scale,1))]">
                  {option.label}
                </span>
                {option.description && (
                  <span className="text-muted-foreground text-xs leading-snug">
                    {option.description}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </fieldset>

      <input
        value={picked.other}
        disabled={busy}
        onChange={(event) =>
          set({
            options: question.multiSelect ? picked.options : [],
            other: event.target.value,
          })
        }
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (said(picked)) next(picks);
          }
        }}
        maxLength={ANSWER_MAX}
        placeholder="Something else…"
        aria-label="Something else"
        className="placeholder:text-muted-foreground bg-transparent px-0 text-[length:calc(13px*var(--lw-font-scale,1))] outline-none"
      />

      <div className="flex items-center gap-1.5">
        {questions.length > 1 && (
          <div className="text-muted-foreground flex items-center gap-0.5 text-xs tabular-nums">
            <button
              type="button"
              aria-label="Previous question"
              disabled={index === 0}
              onClick={() => setIndex(index - 1)}
              className="hover:text-foreground flex size-5 items-center justify-center rounded transition-colors disabled:opacity-40"
            >
              <HugeiconsIcon
                icon={ArrowUp01Icon}
                className="size-3.5"
                strokeWidth={2}
              />
            </button>
            <span>
              {index + 1}/{questions.length}
            </span>
            <button
              type="button"
              aria-label="Next question"
              disabled={last}
              onClick={() => setIndex(index + 1)}
              className="hover:text-foreground flex size-5 items-center justify-center rounded transition-colors disabled:opacity-40"
            >
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className="size-3.5"
                strokeWidth={2}
              />
            </button>
          </div>
        )}
        <span className="ml-auto" />
        <Button
          size="sm"
          variant="secondary"
          className={PERMISSION_PILL}
          disabled={busy}
          onClick={() => {
            const final = picks.map((entry, at) =>
              at === index ? NOTHING : entry,
            );
            setPicks(final);
            next(final);
          }}
        >
          Skip
        </Button>
        <Button
          size="sm"
          className={PERMISSION_PILL}
          disabled={busy || !said(picked)}
          onClick={() => next(picks)}
        >
          Continue
        </Button>
      </div>
    </section>
  );
}

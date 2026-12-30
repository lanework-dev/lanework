// FE-304: the card an agent's `AskUserQuestion` shows.
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type KeyboardEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ANSWER_MAX,
  type AskQuestion,
  type PermissionAnswer,
} from "#/../shared/conversation";
import { useQuestionKeys } from "#/components/shared/conversation/permission-card.keys";
import {
  PERMISSION_CARD,
  PERMISSION_PILL,
  Pending,
} from "#/components/shared/conversation/permission-card.shell";
import { RecommendedBadge } from "#/components/shared/conversation/recommended-badge";
import { Button } from "#/components/ui/button";
import { splitRecommended } from "#/lib/recommended";
import { cn } from "#/lib/utils";

interface Picked {
  /** The agent's own labels, `(Recommended)` and all: they are sent back. */
  options: string[];
  other: string;
  /** "Something else" is chosen: its row is the text field. */
  writing: boolean;
}

const NOTHING: Picked = { options: [], other: "", writing: false };

/** What a question's pick says back to the agent, or "" for none. */
function said(picked: Picked): string {
  const other = picked.writing ? picked.other.trim() : "";
  return [...picked.options, ...(other ? [other] : [])].join(", ");
}

/** The height of the header's first line, which its controls centre on. */
const FIRST_LINE = "h-[calc(20px*var(--lw-font-scale,1))]";
const ROW =
  "group/row flex w-full min-w-0 items-start gap-2.5 rounded-xl px-2 py-2 text-left outline-none";
/** An option's label, and the field in the place of one. */
const LABEL =
  "text-[length:calc(13px*var(--lw-font-scale,1))] leading-[calc(18px*var(--lw-font-scale,1))]";
/**
 * Puts a label's first line in the middle of its letter, when nothing stands
 * under it. A label over a description starts at the letter's top instead.
 */
const ALONE = "pt-[calc(5px*var(--lw-font-scale,1))]";
const HEADER_BUTTON =
  "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] flex size-6 shrink-0 items-center justify-center rounded-md transition-colors disabled:pointer-events-none disabled:opacity-40";

/** An option's letter, or its tick where several may be chosen. */
function Letter({ at, on, many }: { at: number; on: boolean; many: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-[calc(28px*var(--lw-font-scale,1))] shrink-0 items-center justify-center rounded-lg text-[length:calc(13px*var(--lw-font-scale,1))] leading-none font-medium transition-colors",
        on
          ? "bg-primary text-primary-foreground"
          : "bg-foreground/[0.06] text-muted-foreground",
      )}
    >
      {on && many ? (
        <HugeiconsIcon
          icon={Tick02Icon}
          className="size-[calc(16px*var(--lw-font-scale,1))]"
          strokeWidth={2.5}
        />
      ) : (
        String.fromCharCode(65 + at)
      )}
    </span>
  );
}

/**
 * The agent asks before acting.
 *
 * One question at a time: its options by letter, "Something else" as the last
 * of them, and Skip or Continue. The last Continue sends every answer at once;
 * × (or skipping them all) says no.
 */
export function QuestionCard({
  id,
  agent,
  questions,
  onAnswer,
  front,
  pending,
}: {
  id: string;
  agent: string;
  questions: AskQuestion[];
  onAnswer: (id: string, answer: PermissionAnswer) => Promise<void>;
  /** The one its chat's keys are for. */
  front: boolean;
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
  const many = question.multiSelect;
  /** Where "Something else" stands: after the agent's options. */
  const other = question.options.length;

  const uid = useId();
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  /** What takes the focus once drawn: a row by its place, or one of these. */
  const wanted = useRef<number | "question" | "field" | null>(null);
  /** The row a letter just chose or cleared: Enter there goes on. */
  const lettered = useRef<number | null>(null);

  const row = (at: number) =>
    root.current?.querySelector<HTMLElement>(`[data-option="${at}"]`);
  useLayoutEffect(() => {
    const target = wanted.current;
    if (target === null) return;
    wanted.current = null;
    const node =
      target === "question"
        ? heading.current
        : target === "field"
          ? field.current
          : row(target);
    node?.focus({ preventScroll: true });
    if (typeof target === "number") lettered.current = target;
  });

  const set = (next: Picked) =>
    setPicks((previous) =>
      previous.map((entry, at) => (at === index ? next : entry)),
    );
  const toggle = (label: string) => {
    if (!many) {
      set({ options: [label], other: "", writing: false });
      return;
    }
    set({
      ...picked,
      options: picked.options.includes(label)
        ? picked.options.filter((entry) => entry !== label)
        : [...picked.options, label],
    });
  };
  const write = () => {
    wanted.current = "field";
    set({ ...picked, options: many ? picked.options : [], writing: true });
  };
  /** Off again, where several may be chosen; what was typed waits there. */
  const toggleOther = () => {
    if (!picked.writing || !many) return write();
    wanted.current = other;
    set({ ...picked, writing: false });
  };
  const isOn = (at: number) =>
    at === other
      ? picked.writing
      : picked.options.includes(question.options[at]?.label ?? "");
  const choose = (at: number) => {
    const option = question.options[at];
    if (option) toggle(option.label);
    else toggleOther();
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
  const show = (at: number) => {
    // Read out as it takes the focus, which the pressed button may lose.
    wanted.current = "question";
    setIndex(at);
  };
  const next = (final: Picked[]) => {
    if (last) submit(final);
    else show(index + 1);
  };
  const goOn = () => {
    if (!busy && said(picked)) next(picks);
  };

  useQuestionKeys(root, front, (key) => {
    if (busy) return false;
    if (key === "Enter") {
      goOn();
      return said(picked) !== "";
    }
    const at = key.charCodeAt(0) - 97;
    if (at > other) return false;
    wanted.current = at;
    choose(at);
    return true;
  });

  /** ↑ and ↓ from row `at`: the focus, and a lone answer with it. */
  const move = (at: number, by: number) => {
    const to = (at + by + other + 1) % (other + 1);
    const option = question.options[to];
    if (option && !many) toggle(option.label);
    row(to)?.focus();
  };
  const onRowKey = (event: KeyboardEvent, at: number) => {
    if (event.nativeEvent.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
      return;
    if (event.key === "Enter") {
      // Space alone takes an answer back: Enter on a chosen one goes on.
      event.preventDefault();
      if (event.repeat) return;
      if (isOn(at) || lettered.current === at) goOn();
      else choose(at);
      return;
    }
    const by =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? -1
          : 0;
    if (!by) return;
    event.preventDefault();
    move(at, by);
  };

  /** What a row's button is and does, whichever row it is. */
  const rowButton = (at: number) => {
    const none = !picked.writing && picked.options.length === 0;
    return {
      type: "button",
      role: many ? "checkbox" : "radio",
      "aria-checked": isOn(at),
      // One stop for a lone answer, as for any set of radio buttons.
      tabIndex: many || isOn(at) || (none && at === 0) ? 0 : -1,
      "data-option": at,
      disabled: busy,
      onClick: () => choose(at),
      onKeyDown: (event: KeyboardEvent) => onRowKey(event, at),
      onBlur: () => {
        lettered.current = null;
      },
    } as const;
  };
  const ring = "focus-visible:ring-ring/60 focus-visible:ring-2";
  const ground = (on: boolean) =>
    on ? "bg-foreground/[0.06]" : "hover:bg-foreground/[0.03]";

  return (
    <section
      ref={root}
      aria-label={`${agent} asks: ${question.question}`}
      className={cn(PERMISSION_CARD, "@container")}
    >
      {/* Side by side; in a narrow card the question runs on under the
          controls, which float, rather than down a thin column. */}
      <div className="min-w-0 flex-wrap items-start gap-x-3 gap-y-1.5 @min-[24rem]:flex">
        {pending && (
          // The stack's own count: a line of its own where the card is narrow,
          // behind a hairline elsewhere, so it is not read as this one's.
          <div
            className={cn(
              FIRST_LINE,
              "flex shrink-0 items-center @max-[32rem]:h-6 @max-[32rem]:basis-full @max-[24rem]:mb-1.5",
              questions.length > 1 &&
                "@min-[32rem]:border-border @min-[32rem]:border-e @min-[32rem]:pe-3",
            )}
          >
            <Pending>{pending}</Pending>
          </div>
        )}
        <div
          className={cn(
            FIRST_LINE,
            "-me-1 flex shrink-0 items-center @min-[24rem]:order-last @max-[24rem]:float-end @max-[24rem]:ms-2",
          )}
        >
          {questions.length > 1 && (
            <div className="text-muted-foreground me-1.5 flex items-center text-xs whitespace-nowrap tabular-nums">
              <button
                type="button"
                aria-label="Previous question"
                disabled={busy || index === 0}
                onClick={() => show(index - 1)}
                className={cn(HEADER_BUTTON, ring, "outline-none")}
              >
                <HugeiconsIcon
                  icon={ArrowLeft01Icon}
                  className="size-3.5"
                  strokeWidth={2}
                />
              </button>
              <span id={`${uid}-count`} className="px-0.5">
                {index + 1} of {questions.length}
              </span>
              <button
                type="button"
                aria-label="Next question"
                disabled={busy || last}
                onClick={() => show(index + 1)}
                className={cn(HEADER_BUTTON, ring, "outline-none")}
              >
                <HugeiconsIcon
                  icon={ArrowRight01Icon}
                  className="size-3.5"
                  strokeWidth={2}
                />
              </button>
            </div>
          )}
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
            className={cn(HEADER_BUTTON, ring, "outline-none")}
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              className="size-3.5"
              strokeWidth={2}
            />
          </button>
        </div>
        <div className="min-w-0 flex-1 @min-[32rem]:order-first">
          <h3
            ref={heading}
            tabIndex={-1}
            aria-describedby={
              [questions.length > 1 && `${uid}-count`, many && `${uid}-many`]
                .filter(Boolean)
                .join(" ") || undefined
            }
            className="text-[length:calc(14px*var(--lw-font-scale,1))] leading-[calc(20px*var(--lw-font-scale,1))] font-medium text-pretty [overflow-wrap:anywhere] outline-none"
          >
            {question.question}
          </h3>
          {many && (
            <p
              id={`${uid}-many`}
              className="text-muted-foreground mt-0.5 text-xs"
            >
              Choose one or more
            </p>
          )}
        </div>
      </div>

      <fieldset
        role={many ? undefined : "radiogroup"}
        aria-label={question.header || question.question}
        className="-mx-2 flex min-w-0 flex-col gap-0.5"
      >
        {question.options.map((option, at) => {
          const { text, recommended } = splitRecommended(option.label);
          const on = isOn(at);
          const name = `${uid}-${at}`;
          return (
            <button
              key={option.label}
              {...rowButton(at)}
              aria-labelledby={recommended ? `${name} ${name}-badge` : name}
              aria-describedby={
                option.description ? `${name}-description` : undefined
              }
              className={cn(ROW, ring, "transition-colors", ground(on))}
            >
              <Letter at={at} on={on} many={many} />
              <span
                className={cn(
                  "flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]",
                  !option.description && ALONE,
                )}
              >
                <span className={LABEL}>
                  <span id={name}>{text}</span>
                  {recommended && (
                    <>
                      {/* A space, not a margin: none on a line of its own. */}
                      {"\u2002"}
                      <RecommendedBadge
                        id={`${name}-badge`}
                        className="align-top"
                      />
                    </>
                  )}
                </span>
                {option.description && (
                  <span
                    id={`${name}-description`}
                    className={cn(
                      "text-xs leading-snug",
                      on ? "text-foreground/70" : "text-muted-foreground",
                    )}
                  >
                    {option.description}
                  </span>
                )}
              </span>
            </button>
          );
        })}
        {picked.writing ? (
          <div className={cn(ROW, ground(true))}>
            <button
              {...rowButton(other)}
              aria-label="Something else"
              className={cn("shrink-0 rounded-md outline-none", ring)}
            >
              <Letter at={other} on many={many} />
            </button>
            <input
              ref={field}
              value={picked.other}
              disabled={busy}
              onChange={(event) =>
                set({ ...picked, other: event.target.value })
              }
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  goOn();
                  return;
                }
                if (picked.other) return;
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                  return;
                event.preventDefault();
                move(other, event.key === "ArrowDown" ? 1 : -1);
              }}
              maxLength={ANSWER_MAX}
              placeholder="Something else"
              aria-label="Something else"
              className={cn(
                LABEL,
                "placeholder:text-muted-foreground h-[calc(28px*var(--lw-font-scale,1))] min-w-0 flex-1 bg-transparent p-0 outline-none",
              )}
            />
          </div>
        ) : (
          <button
            {...rowButton(other)}
            aria-label="Something else"
            className={cn(ROW, ring, "transition-colors", ground(false))}
          >
            <Letter at={other} on={false} many={many} />
            <span className={cn(LABEL, ALONE, "text-muted-foreground")}>
              Something else
            </span>
          </button>
        )}
      </fieldset>

      <div className="flex items-center justify-end gap-1.5">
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

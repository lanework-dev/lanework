import {
  Cancel01Icon,
  Comment01Icon,
  PencilEdit02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Kbd } from "#/components/ui/kbd";
import { Textarea } from "#/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import {
  type DiffComment,
  MAX_COMMENT,
  useDiffComments,
  useDiffDrafts,
} from "#/stores/diff-comments";
import { codeOf, linesLabel, type Place } from "./diff-comments.utils";

// NOTE: Font and wrapping are set here: a note is drawn inside the diff, and
// would take on its monospace, unwrapped lines.
const CARD =
  "bg-card text-card-foreground border-border mx-3 my-1.5 max-w-[640px] rounded-lg border font-sans text-sm whitespace-normal";

function NoteAction({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: IconSvgElement;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            onClick={onClick}
            className="text-muted-foreground"
          />
        }
      >
        <HugeiconsIcon icon={icon} strokeWidth={1.8} aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** The field a comment is written in, new or edited. */
function NoteBox({
  slug,
  draft,
  label,
  path,
  isNew,
  focusLines,
}: {
  slug: string;
  draft: DiffComment;
  label: string;
  path?: string;
  isNew: boolean;
  focusLines: () => void;
}) {
  const text = useDiffDrafts((state) => state.texts[draft.id] ?? "");
  const write = useDiffDrafts((state) => state.write);
  const close = useDiffDrafts((state) => state.close);
  const wanted = useDiffDrafts((state) => state.focus === draft.id);
  const save = useDiffComments((state) => state.save);
  const [full, setFull] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  // Only a box just opened takes the caret, never one scrolled back to.
  // A frame later: the diff puts its row in place after this is drawn.
  useEffect(() => {
    if (!wanted) return;
    const frame = requestAnimationFrame(() => {
      const box = field.current;
      if (!box || !useDiffDrafts.getState().takeFocus(draft.id)) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [wanted, draft.id]);

  const leave = () => {
    close(slug, draft.id);
    focusLines();
  };
  const submit = () => {
    const said = text.trim();
    if (!said) return;
    if (save(slug, { ...draft, text: said })) leave();
    else setFull(true);
  };

  return (
    <div className={`${CARD} flex flex-col gap-2 p-2`}>
      <p className="text-muted-foreground px-1 text-xs break-all">
        {path && `${path}, `}
        {label}
      </p>
      <Textarea
        ref={field}
        value={text}
        maxLength={MAX_COMMENT}
        aria-label={`Comment, ${label}`}
        placeholder="Write a comment"
        className="max-h-60"
        onChange={(event) => write(draft.id, event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            // Words typed are kept: Escape then only leaves the field.
            if (text.trim() === draft.text) leave();
            else focusLines();
          }
        }}
      />
      {full && (
        <p role="alert" className="text-destructive px-1 text-xs">
          Too many comments are waiting. Send or clear them first.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={leave}>
          Cancel
        </Button>
        <Button onClick={submit} disabled={!text.trim()}>
          {isNew ? "Comment" : "Save"}
          <Kbd className="text-primary-foreground bg-primary-foreground/15 h-4">
            ⌘↵
          </Kbd>
        </Button>
      </div>
    </div>
  );
}

/** A kept comment, or its box while it is written. */
export function DiffNote({
  slug,
  id,
  place,
  showPath = false,
  focusLines,
}: {
  slug: string;
  id: string;
  place: Place | undefined;
  /** Name its file: it does not stand under one. */
  showPath?: boolean;
  focusLines: () => void;
}) {
  const comment = useDiffComments((state) =>
    state.bySlug[slug]?.find((entry) => entry.id === id),
  );
  const draft = useDiffDrafts((state) =>
    state.open[slug]?.find((entry) => entry.id === id),
  );
  const start = useDiffDrafts((state) => state.start);
  const remove = useDiffComments((state) => state.remove);
  const shown = draft ?? comment;
  if (!shown) return null;
  const label = linesLabel(place ?? shown);
  const path = showPath ? shown.path : undefined;
  if (draft)
    return (
      <NoteBox
        slug={slug}
        draft={draft}
        label={label}
        path={path}
        isNew={!comment}
        focusLines={focusLines}
      />
    );
  return (
    <article
      aria-label={`Comment, ${label}`}
      className={`${CARD} flex items-start gap-2 py-2 ps-3 pe-2`}
    >
      <HugeiconsIcon
        icon={Comment01Icon}
        className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span className="break-all">
            {path && `${path}, `}
            {label}
          </span>
          {place?.outdated && (
            <Tooltip>
              <TooltipTrigger render={<Badge variant="outline" tabIndex={0} />}>
                Outdated
              </TooltipTrigger>
              <TooltipContent>
                These lines changed since. It is sent with the code below.
              </TooltipContent>
            </Tooltip>
          )}
        </div>
        <p className="[overflow-wrap:anywhere] whitespace-pre-wrap">
          {shown.text}
        </p>
        {place?.outdated && (
          <pre className="bg-muted/60 max-h-32 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs">
            {codeOf(shown.rows)}
          </pre>
        )}
      </div>
      <div className="flex shrink-0 self-center">
        <NoteAction
          label="Edit comment"
          icon={PencilEdit02Icon}
          onClick={() => start(slug, shown)}
        />
        <NoteAction
          label="Remove comment"
          icon={Cancel01Icon}
          onClick={() => {
            remove(slug, [id]);
            focusLines();
          }}
        />
      </div>
    </article>
  );
}

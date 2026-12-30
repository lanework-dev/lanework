// FE-293: what a file tool would change, in its permission card: main's diff
// of the whole request against the file on disk. The user allows what this
// shows, so what the lines leave out stands beside them, never inside the box
// that scrolls.
import { Alert02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type RefObject, useEffect, useState } from "react";
import type { EditPreview } from "#/../shared/permission-preview";
import type { PreviewSource } from "#/components/shared/conversation/permission-card.files";
import { EditLines } from "#/components/shared/diff/edit-lines";
import { splitPath } from "#/components/shared/diff/patch-view-file-header.utils";
import { DocumentSkeleton } from "#/components/shared/loading/skeletons";
import { Counts } from "#/components/shared/repo/change-counts";
import { useBroadcast } from "#/hooks/use-broadcast";
import { cn } from "#/lib/utils";
import { findDesktopSurface } from "#/server/desktop";

/** Claude's tools that change one file. */
const EDIT_TOOLS: readonly string[] = [
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
];

export const isEditTool = (agent: string, tool: string): boolean =>
  agent === "Claude" && EDIT_TOOLS.includes(tool);

/**
 * The change main reads for this card: undefined until it answers, null when
 * there is none to show.
 *
 * The file may change while the card waits, so it is read again when the card
 * comes back into view or to the front, and when the window does.
 */
export function useEditPreview(
  source: PreviewSource | null,
  card: RefObject<HTMLElement | null>,
  front: boolean,
): EditPreview | null | undefined {
  const [preview, setPreview] = useState<EditPreview | null | undefined>();
  const project = source?.project;
  const conversation = source?.conversation;
  const requestId = source?.requestId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `front` reads it again as the card comes forward.
  useEffect(() => {
    if (!project || !conversation || !requestId) return;
    let asked = 0;
    const read = () => {
      const own = ++asked;
      const answer = (next: EditPreview | null) => {
        // Only the newest reading: an older one may come in after it.
        if (own !== asked) return;
        setPreview((was) =>
          JSON.stringify(was) === JSON.stringify(next) ? was : next,
        );
      };
      const surface = findDesktopSurface("permissionPreview");
      if (!surface) return answer(null);
      surface
        .edit(project, conversation, requestId)
        .then(answer, () => answer(null));
    };
    read();
    let seen = true;
    const view = new IntersectionObserver(([entry]) => {
      const now = entry?.isIntersecting ?? false;
      if (now && !seen) read();
      seen = now;
    });
    if (card.current) view.observe(card.current);
    window.addEventListener("focus", read);
    return () => {
      asked = -1;
      view.disconnect();
      window.removeEventListener("focus", read);
    };
  }, [project, conversation, requestId, front, card]);
  return preview;
}

/**
 * Beside the title, on its line where it fits: the file's folder. Never cut:
 * it says whether the file is the one the user thinks it is.
 */
export function EditFolder({ preview }: { preview: EditPreview }) {
  const { maskText } = useBroadcast();
  const { dir } = splitPath(preview.path);
  if (!dir) return null;
  return (
    <p className="text-muted-foreground min-w-0 text-[length:calc(11px*var(--lw-font-scale,1))] leading-[1.4] [overflow-wrap:anywhere]">
      in {maskText(dir)}
    </p>
  );
}

/** At the end of the title's row: how much of the file changes. */
export function EditCounts({ preview }: { preview: EditPreview }) {
  if (!preview.added && !preview.removed) return null;
  return (
    <span className="flex shrink-0 self-center">
      <Counts additions={preview.added} deletions={preview.removed} />
    </span>
  );
}

export function EditBlock({
  preview,
}: {
  /** Undefined while it is read. */
  preview: EditPreview | undefined;
}) {
  const { maskText } = useBroadcast();
  if (!preview)
    return (
      <DocumentSkeleton label="Reading what this changes" lines={3} code />
    );
  const { notes, patch, numbered, left } = preview;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {notes.length > 0 && (
        <ul className="flex flex-col gap-1 text-[length:calc(12px*var(--lw-font-scale,1))] leading-[1.4]">
          {notes.map((note) => (
            <li
              key={note.text}
              className={cn(
                "flex min-w-0 items-start gap-1.5",
                !note.warn && "text-muted-foreground",
              )}
            >
              {note.warn && (
                <HugeiconsIcon
                  icon={Alert02Icon}
                  className="text-tone-amber mt-[0.15em] size-3.5 shrink-0"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {maskText(note.text)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {patch && (
        <EditLines
          patch={patch}
          numbered={numbered}
          label="What this changes"
          className="max-h-[min(24rem,40vh)]"
        />
      )}
      {left > 0 && (
        <p className="text-muted-foreground text-[length:calc(12px*var(--lw-font-scale,1))]">
          {left === 1
            ? "1 more changed line is not shown."
            : `${left.toLocaleString()} more changed lines are not shown.`}
        </p>
      )}
    </div>
  );
}

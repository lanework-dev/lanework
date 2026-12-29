import { useNavigate } from "@tanstack/react-router";
import { useContext, useEffect, useState } from "react";
import type {
  SessionFolder,
  TurnFile,
  TurnFileDiff,
} from "#/../shared/conversation";
import { FileOpenerContext } from "#/components/shared/common/markdown-body.context";
import { EditLines } from "#/components/shared/diff/edit-lines";
import { DocumentSkeleton } from "#/components/shared/loading/skeletons";
import { ipcMessage } from "#/lib/ipc-error";
import { useWorktree } from "#/stores/worktree";
import { diffNote, type ReadDiff } from "./turn-view.edits.utils";

const NOTE =
  "text-muted-foreground text-[length:calc(12px*var(--lw-font-scale,1))]";

/** Said of a session's file the app cannot open, by its folder's kind. */
const MISSING: Record<SessionFolder["kind"], string> = {
  project: "Not found in the project",
  worktree: "In a worktree of this project",
  other: "Outside this project",
};

/**
 * What was changed in `file`, by a turn or a whole session, read from the
 * transcripts as this opens.
 */
export function EditDiff({
  file,
  name,
  read,
  slug,
  conversation,
  folder,
  rev,
}: {
  file: TurnFile;
  name: string;
  /** Null until the project is known. */
  read: ReadDiff | null;
  slug: string;
  conversation: string;
  /** A session's file: the kind of folder it is in. */
  folder?: SessionFolder["kind"];
  /** A session's file: another number after every edit of it. */
  rev?: number;
}) {
  const [diff, setDiff] = useState<TurnFileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Edited since, or counted again (a turn's sub-agent went on): read again.
  const version = rev ?? `${file.added} ${file.removed} ${file.op}`;
  const ready = read !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` stands for the file's change; `read` is of this one file, whichever render made it.
  useEffect(() => {
    if (!read) return;
    let live = true;
    read()
      .then((found) => {
        if (!live) return;
        setDiff(found);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (live)
          setError(
            ipcMessage(reason, "Could not read what changed in this file."),
          );
      });
    return () => {
      live = false;
    };
  }, [ready, file.path, version]);

  if (!diff)
    return error ? (
      <p role="alert" className="text-destructive px-2 py-2 text-xs">
        {error}
      </p>
    ) : (
      <DocumentSkeleton
        label={`Reading what changed in ${name}`}
        lines={4}
        code
      />
    );
  const note = diffNote(diff, file.op, folder ? "session" : "turn");
  return (
    <div className="flex min-w-0 flex-col pb-1">
      {diff.patch && (
        <EditLines
          patch={diff.patch}
          numbered={diff.numbered}
          label={`What changed in ${name}`}
          className="mx-1 mt-1"
        />
      )}
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 px-2">
        {note && <p className={NOTE}>{note}</p>}
        <OpenLink
          full={diff.file}
          missing={
            folder
              ? MISSING[folder]
              : /^[~/]/.test(file.path)
                ? "Outside this project"
                : "No longer in the project"
          }
          slug={slug}
          conversation={conversation}
        />
      </div>
    </div>
  );
}

/**
 * Opens the file where it is now: its diff in Changes while it is not
 * committed, else the file in Files; words alone when it is in neither.
 */
function OpenLink({
  full,
  missing,
  slug,
  conversation,
}: {
  /** The file's path on this machine. */
  full: string;
  /** Said when it is in neither. */
  missing: string;
  slug: string;
  conversation: string;
}) {
  const navigate = useNavigate();
  const openInFiles = useContext(FileOpenerContext);
  const peek = useWorktree((state) => state.peek);
  const focusFile = useWorktree((state) => state.focusFile);
  const tree = useWorktree((state) =>
    state.slug === slug && state.state?.kind === "ready" ? state.state : null,
  );
  const [inFiles, setInFiles] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const found = window.desktop?.worktree
      .find(slug, full, conversation)
      // The same file, not another of its name.
      .then(({ matches }) => matches.some((match) => match.full === full))
      .catch(() => false);
    void Promise.all([found ?? false, peek(slug)]).then(([there]) => {
      if (live) setInFiles(there);
    });
    return () => {
      live = false;
    };
  }, [slug, full, conversation, peek]);
  if (inFiles === null) return null;
  const inRepo =
    tree && full.startsWith(`${tree.folder}/`)
      ? full.slice(tree.folder.length + 1)
      : null;
  const changed =
    inRepo === null
      ? undefined
      : tree?.files.find(
          (entry) =>
            entry.path === inRepo ||
            entry.previousPath === inRepo ||
            // A new folder is one row there.
            (entry.path.endsWith("/") && inRepo.startsWith(entry.path)),
        );
  const link =
    "text-muted-foreground hover:text-foreground focus-visible:ring-accent-brand ms-auto rounded-md px-1 text-xs font-medium outline-none transition-colors focus-visible:ring-2";
  if (changed)
    return (
      <button
        type="button"
        className={link}
        onClick={() => {
          focusFile(changed.path);
          void navigate({ to: "/w/$slug/changes", params: { slug } });
        }}
      >
        Open in Changes
      </button>
    );
  if (inFiles && openInFiles)
    return (
      <button
        type="button"
        className={link}
        onClick={() => openInFiles(full, undefined, "code")}
      >
        Open in Files
      </button>
    );
  return <p className={`${NOTE} ms-auto`}>{inFiles ? null : missing}</p>;
}

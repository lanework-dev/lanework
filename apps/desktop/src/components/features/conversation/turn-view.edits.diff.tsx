import { useNavigate } from "@tanstack/react-router";
import { useContext, useEffect, useState } from "react";
import type { TurnFile, TurnFileDiff } from "#/../shared/conversation";
import { FileOpenerContext } from "#/components/shared/common/markdown-body.context";
import { EditLines } from "#/components/shared/diff/edit-lines";
import { DocumentSkeleton } from "#/components/shared/loading/skeletons";
import { useProjectKey } from "#/hooks/use-project-key";
import { ipcMessage } from "#/lib/ipc-error";
import { useWorktree } from "#/stores/worktree";
import { diffNote } from "./turn-view.edits.utils";

const NOTE =
  "text-muted-foreground text-[length:calc(12px*var(--lw-font-scale,1))]";

/** What a turn changed in `file`, read from its transcript as this opens. */
export function EditDiff({
  file,
  name,
  turn,
  slug,
  conversation,
}: {
  file: TurnFile;
  name: string;
  turn: string;
  slug: string;
  conversation: string;
}) {
  const project = useProjectKey(slug);
  const [diff, setDiff] = useState<TurnFileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Counted again since (a sub-agent went on): read again.
  const version = `${file.added} ${file.removed} ${file.op}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` stands for the file's change.
  useEffect(() => {
    const surface = window.desktop?.conversation;
    if (!project || !surface) return;
    let live = true;
    surface
      .turnDiff(project, conversation, turn, file.path)
      .then((read) => {
        if (!live) return;
        setDiff(read);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (live)
          setError(
            ipcMessage(reason, "Could not read what this turn changed."),
          );
      });
    return () => {
      live = false;
    };
  }, [project, conversation, turn, file.path, version]);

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
  const note = diffNote(diff, file.op);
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
          path={file.path}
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
  path,
  slug,
  conversation,
}: {
  /** The file's path on this machine. */
  full: string;
  path: string;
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
  return (
    <p className={`${NOTE} ms-auto`}>
      {inFiles
        ? null
        : /^[~/]/.test(path)
          ? "Outside this project"
          : "No longer in the project"}
    </p>
  );
}

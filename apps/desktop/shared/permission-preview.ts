// What a permission card shows of a request beyond its input: what a Bash
// card's `git add` would stage (FE-235), and what a file tool would change
// (FE-293).
//
// Read-only previews, never a decision: nothing here changes what the
// permission gate allows (`shared/permissions.ts` is untouched). The channel
// takes the same three ids as `permissions.allowCard`: main finds the card
// itself, so the page cannot name a folder, a path or a command.

export const permissionPreviewChannels = {
  adds: "permission-preview:adds",
  edit: "permission-preview:edit",
} as const;

/** One file a `git add` would stage. */
export interface PreviewFile {
  /**
   * Relative to the folder the command adds in, the session's or that of its
   * leading `cd`, with `/` separators.
   */
  path: string;
  /** `new`: untracked; `none`: a named path with no change to stage. */
  state: "modified" | "new" | "binary" | "none";
  /** Lines added and removed against HEAD; 0 for new, binary and none. */
  additions: number;
  deletions: number;
}

/** What one `git add` step stages. */
export interface AddPreview {
  /** True for `.`, `-A` and the like: every change, not named files. */
  all: boolean;
  files: PreviewFile[];
  /** More files than are listed. */
  more: number;
}

/**
 * Previews by the offset of the step in the command, as `displayCommand`
 * reports it: a `git add`, or a `git commit` that names paths. A step with no entry has no preview: the
 * card shows its plain path list.
 */
export type PermissionPreview = Record<number, AddPreview>;

/** One thing the lines of an edit do not say. */
export interface EditNote {
  text: string;
  /** To weigh before allowing it, not only to know. */
  warn: boolean;
}

/** What a Write, Edit, MultiEdit or NotebookEdit would do to its file. */
export interface EditPreview {
  verb: "create" | "overwrite" | "edit";
  /** Relative to the session's folder; outside it, whole, home as `~`. */
  path: string;
  /** Of the whole change, also when `patch` is cut. */
  added: number;
  removed: number;
  /** A unified patch; empty when no line changes, or none can be told. */
  patch: string;
  /** Whether the patch's line numbers are the file's. */
  numbered: boolean;
  /** Changed lines past where `patch` was cut. */
  left: number;
  notes: EditNote[];
}

export interface DesktopPermissionPreviewApi {
  /** Null when the card is gone, or not a Claude Bash card. Never throws for a git failure. */
  adds: (
    project: string,
    conversation: string,
    requestId: string,
  ) => Promise<PermissionPreview | null>;
  /**
   * The change a Claude file tool waits to make, against the file as it is
   * now. Null when the card is gone, is no such tool's, or its input cannot be
   * read as an edit.
   */
  edit: (
    project: string,
    conversation: string,
    requestId: string,
  ) => Promise<EditPreview | null>;
}

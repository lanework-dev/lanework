// The edits each turn of a folded transcript recorded (FE-284), kept beside
// the turns: where each one's lines are in the file, never the lines, once
// its turn is closed. A long conversation's diffs are megabytes; the page
// asks for one when a row is unfolded, and it is read from disk then
// (`turn-files.ts`).
import { homedir } from "node:os";
import type { TurnFile } from "../../../shared/conversation";
import type { LineSpan } from "./transcript";
import { type FileEdit, turnFiles } from "./turn-edits";

/** One recorded edit of one file, and where it is written. */
export interface EditRecord {
  /** Absolute. */
  path: string;
  /** The path it had before, when the edit moved it. */
  from?: string;
  /** When it was written, epoch ms; 0 when not said. */
  at: number;
  /** The call's id, which finds it in its line. */
  id: string;
  /** The line of the call, with what it asked. */
  call: LineSpan | null;
  /** The line of its result, or of the whole item (Codex). */
  result: LineSpan | null;
}

interface Log {
  records: EditRecord[];
  /** Their text, until the turn is closed. */
  edits: FileEdit[] | null;
  /** The files as last counted, and of how many edits. */
  counted: { of: number; files: TurnFile[] } | null;
}

/** The edits of one transcript's turns, by turn id. */
export class TurnEditLog {
  private readonly logs = new Map<string, Log>();

  constructor(private readonly folder: string) {}

  add(turn: string, record: EditRecord, changes: FileEdit["changes"]): void {
    const log = this.logs.get(turn) ?? {
      records: [],
      edits: [],
      counted: null,
    };
    this.logs.set(turn, log);
    log.records.push(record);
    if (log.edits) {
      const { path, from } = record;
      log.edits.push({ path, ...(from ? { from } : {}), changes });
      return;
    }
    // Written after its turn closed: with the others' text gone, its file is
    // listed without counts rather than with only this edit's.
    const [late] = turnFiles(
      [{ path: record.path, changes: [{ kind: "unknown" }] }],
      this.folder,
      homedir(),
    );
    const files = log.counted?.files ?? [];
    if (late)
      log.counted = {
        of: log.records.length,
        files: files.some((file) => file.path === late.path)
          ? files.map((file) =>
              file.path === late.path
                ? { ...file, added: null, removed: null }
                : file,
            )
          : [...files, late],
      };
  }

  /** The files `turn` edited, counted; undefined for none. */
  files(turn: string): TurnFile[] | undefined {
    const log = this.logs.get(turn);
    if (!log) return undefined;
    if (log.edits && log.counted?.of !== log.edits.length)
      log.counted = {
        of: log.edits.length,
        files: turnFiles(log.edits, this.folder, homedir()),
      };
    const files = log.counted?.files;
    return files?.length ? files : undefined;
  }

  /** {@link files} of a turn that is over: its edits' text is let go. */
  close(turn: string): TurnFile[] | undefined {
    const files = this.files(turn);
    const log = this.logs.get(turn);
    if (log) log.edits = null;
    return files;
  }

  /** Where each of `turn`'s edits is written, in order. */
  of(turn: string): readonly EditRecord[] {
    return this.logs.get(turn)?.records ?? [];
  }
}

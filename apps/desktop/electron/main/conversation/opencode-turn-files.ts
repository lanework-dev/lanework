// The files an OpenCode turn edited (FE-284), its sub-agents' with them.
//
// OpenCode keeps each edit's patch beside the call, so a turn read from its
// database already holds its own. Its sub-agents are sessions of their own
// there: a `task` part names the one it ran, and what those edited is read
// before the conversation is, and kept until one of them is written again.
//
// Read-only, and nothing here imports Electron.
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type {
  AssistantTurn,
  Turn,
  TurnFileDiff,
} from "../../../shared/conversation";
import {
  num,
  opencodePartsSql,
  opencodeSessionIn,
  withOpencodeDb,
} from "../terminal/opencode-sessions";
import {
  EDIT_PARTS,
  type EditParts,
  readOpenCodeConversation,
  taskSession,
} from "./opencode-transcript";
import {
  type FileEdit,
  OPENCODE_EDIT_TOOLS,
  opencodeEdits,
  turnFiles,
} from "./turn-edits";
import { diffOf } from "./turn-files";

/** An edit, and when it was made. */
interface Timed {
  at: number;
  edit: FileEdit;
}

/** One sub-agent's edits, and the sub-agent of the conversation it is under. */
interface Child {
  root: string;
  updated: number;
  edits: Timed[];
}

/** Each conversation's sub-agents as last read, by session. */
const children = new Map<string, Map<string, Child>>();
const CONVERSATIONS_MAX = 16;
/** How deep sub-agents of sub-agents are followed. */
const DEPTH_MAX = 8;

const within = (folder: string) => (path: string) =>
  isAbsolute(path) ? path : join(folder, path);

const editPartsOf = (turn: Turn): EditParts | undefined =>
  (turn as Turn & { [EDIT_PARTS]?: EditParts })[EDIT_PARTS];

/**
 * Read what the sub-agents of conversation `id` edited, for
 * {@link withOpenCodeFiles}; those not written since are kept.
 */
export async function readOpenCodeChildren(
  dataDir: string,
  folder: string,
  id: string,
): Promise<void> {
  const before = children.get(id);
  const found = await withOpencodeDb(
    dataDir,
    null as Map<string, Child> | null,
    (db, schema) => {
      const out = new Map<string, Child>();
      if (!schema.v2 || !opencodeSessionIn(db, schema, folder, id)) return out;
      const under = db.prepare(
        `SELECT id, time_updated AS updated FROM ${schema.table}
          WHERE parent_id = ?`,
      );
      const names = [...OPENCODE_EDIT_TOOLS];
      const parts = db.prepare(
        `SELECT m.time_created AS at, m.value AS part
           FROM (${opencodePartsSql(db)}) m
          WHERE m.session_id = ?
            AND json_extract(m.value, '$.type') = 'tool'
            AND json_extract(m.value, '$.name') IN
                (${names.map(() => "?").join(", ")})
          ORDER BY m.time_created`,
      );
      let level: { id: string; root: string | null }[] = [{ id, root: null }];
      for (let depth = 0; level.length && depth < DEPTH_MAX; depth++) {
        const next: typeof level = [];
        for (const parent of level)
          for (const row of under.all(parent.id)) {
            if (typeof row.id !== "string" || out.has(row.id)) continue;
            const root = parent.root ?? row.id;
            next.push({ id: row.id, root });
            const updated = num(row.updated) ?? 0;
            const known = before?.get(row.id);
            if (known && known.updated === updated) {
              out.set(row.id, known);
              continue;
            }
            const edits: Timed[] = [];
            for (const entry of parts.all(row.id, ...names))
              try {
                const at = num(entry.at) ?? 0;
                for (const edit of opencodeEdits(
                  JSON.parse(String(entry.part)),
                  within(folder),
                ))
                  edits.push({ at, edit });
              } catch {
                // A part that is not JSON is skipped.
              }
            out.set(row.id, { root, updated, edits });
          }
        level = next;
      }
      return out;
    },
  );
  if (!found) return;
  children.delete(id);
  children.set(id, found);
  if (children.size > CONVERSATIONS_MAX)
    children.delete(children.keys().next().value as string);
}

/** When each sub-agent was set to work, and by which turn, oldest first. */
function sentBy(turns: readonly Turn[]) {
  const sent = new Map<string, { turn: string; at: number }[]>();
  for (const turn of turns)
    for (const { at, part } of editPartsOf(turn)?.parts ?? []) {
      const session = taskSession(part);
      if (!session) continue;
      const list = sent.get(session) ?? [];
      list.push({ turn: turn.id, at });
      sent.set(session, list);
    }
  return sent;
}

/** What `turn` of conversation `id` edited, its sub-agents too, in order. */
function editsIn(
  turn: Turn,
  id: string,
  sent: ReturnType<typeof sentBy>,
): FileEdit[] {
  const kept = editPartsOf(turn);
  if (!kept) return [];
  const edits: Timed[] = kept.parts.flatMap(({ at, part }) =>
    opencodeEdits(part, within(kept.folder)).map((edit) => ({ at, edit })),
  );
  for (const child of children.get(id)?.values() ?? []) {
    const from = sent.get(child.root);
    if (!from?.some((entry) => entry.turn === turn.id)) continue;
    for (const timed of child.edits) {
      // The one it was last set to work by, when the edit was made.
      let by = from[0];
      for (const entry of from) if (entry.at <= timed.at) by = entry;
      if (by?.turn === turn.id) edits.push(timed);
    }
  }
  return edits.sort((a, b) => a.at - b.at).map(({ edit }) => edit);
}

/**
 * `shown`, some of `turns`, each OpenCode turn that is over with the files it
 * edited.
 *
 * @param id The conversation, for a turn that names no session of its own.
 */
export function withOpenCodeFiles(
  id: string,
  turns: readonly Turn[],
  shown: Turn[],
): Turn[] {
  if (!shown.some(editPartsOf)) return shown;
  const sent = sentBy(turns);
  return shown.map((turn) => {
    const kept = editPartsOf(turn);
    if (turn.role !== "assistant" || turn.open || !kept) return turn;
    const files = turnFiles(
      editsIn(turn, turn.session?.conversation ?? id, sent),
      kept.folder,
      homedir(),
    );
    return files.length ? ({ ...turn, files } satisfies AssistantTurn) : turn;
  });
}

/**
 * What turn `turn` of conversation `id` changed in `path`.
 *
 * @throws When the turn is not the conversation's, or edited no such file.
 */
export async function readOpenCodeTurnDiff(
  dataDir: string,
  folder: string,
  id: string,
  turn: string,
  path: string,
): Promise<TurnFileDiff> {
  await readOpenCodeChildren(dataDir, folder, id);
  const { turns } = await readOpenCodeConversation(dataDir, folder, id);
  const found = turns.find((entry) => entry.id === turn);
  if (!found) throw new Error("That turn is not in the transcript.");
  return diffOf(editsIn(found, id, sentBy(turns)), path, folder);
}

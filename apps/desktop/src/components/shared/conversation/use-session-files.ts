import { useEffect, useMemo, useRef, useState } from "react";
import type {
  SessionFile,
  SessionFiles,
  SessionFilesSub,
  SessionFolder,
  Turn,
} from "#/../shared/conversation";
import { useIsCovered } from "#/hooks/use-covered";

/** The least time between two asks, ms: an agent may edit many times in one. */
const ASK_MS = 1000;
/** After the chat's own first paint, which asks main for much else. */
const FIRST_MS = 150;
/** Claude Code shows an edit before its transcript has it: about 100 ms. */
const FLUSH_MS = 250;
/** A write this long after an edit was shown has the edit in it, ms. */
const WRITTEN_MS = 1000;

/** Asks made, each by its number: main is told of one nobody waits for. */
let asks = 0;

/** The last thing a running turn did, when that is an edit: the file's path. */
export function editingNow(
  turns: readonly Turn[],
  working: boolean,
): string | null {
  const last = working ? turns.at(-1) : undefined;
  if (last?.role !== "assistant" || !last.open) return null;
  const block = last.blocks.at(-1);
  const call = block?.type === "tools" ? block.calls.at(-1) : undefined;
  return call?.kind === "edit" ? call.filePath : null;
}

const short = (path: string) => path.replace(/^\/private(?=\/)/, "");

/** Whether `path`, as the agent wrote it, is `file` of `folder`. */
export function isFileAt(
  path: string | null,
  file: SessionFile,
  folder: SessionFolder,
): boolean {
  if (path === null) return false;
  return path.startsWith("/")
    ? short(path) === short(`${folder.path}/${file.path}`)
    : path === file.id;
}

/** Changes when the newest turn finishes an edit, or the work starts or ends. */
function cueOf(turns: readonly Turn[], working: boolean): string {
  const last = turns.findLast((turn) => turn.role === "assistant");
  const edits = last?.blocks.reduce(
    (sum, block) =>
      block.type === "tools"
        ? sum +
          block.calls.filter(
            (call) => call.kind === "edit" && call.output !== null,
          ).length
        : sum,
    0,
  );
  return `${last?.id} ${edits} ${working}`;
}

/**
 * The files a session edited (FE-309), null until read. An answer the same as
 * the last is the last, so nothing is drawn again for it.
 *
 * NOTE: Never on a timer. Asked again when the chat, which has the turns
 * already, shows one more edit, once more when its transcript is written after
 * that, or when the watcher says one of its sub-agents wrote. A chat nobody
 * sees (the window hidden, its page under the expanded side panel) asks
 * nothing until it is seen again; an idle one, nothing. One closed while main
 * reads its files lets main stop.
 */
export function useSessionFiles({
  project,
  conversation,
  sub,
  turns,
  working,
}: {
  project: string | null;
  conversation: string;
  /** One sub-agent's own files. */
  sub: SessionFilesSub | null;
  /** Null until the chat is read. */
  turns: readonly Turn[] | null;
  working: boolean;
}): SessionFiles | null {
  const covered = useIsCovered();
  const [files, setFiles] = useState<SessionFiles | null>(null);
  const askRef = useRef<(() => void) | null>(null);
  const cue = useMemo(
    () => (turns ? cueOf(turns, working) : null),
    [turns, working],
  );
  /** The thread's native sessions: the watcher names each by its own id. */
  const sessions = useRef(new Set<string>());
  useEffect(() => {
    sessions.current = new Set([
      conversation,
      ...(turns ?? []).flatMap((turn) =>
        turn.session ? [turn.session.conversation] : [],
      ),
    ]);
  }, [turns, conversation]);

  const loaded = cue !== null;
  const { agent, id, run } = sub ?? {};
  useEffect(() => {
    const surface = window.desktop?.conversation;
    if (!project || !surface || !loaded || covered) return;
    let gone = false;
    /** The number of the ask that is out. */
    let out: number | null = null;
    /** News since the last ask, held while it is out or nobody looks. */
    let again = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let next = performance.now() + FIRST_MS;
    /** When the chat last had news that its transcript may not have yet. */
    let owed: number | null = null;
    const which = agent && id ? { agent, id, run: run ?? null } : null;
    const ask = () => {
      if (timer !== null || gone) return;
      if (out !== null || document.visibilityState === "hidden") {
        again = true;
        return;
      }
      const wait = next - performance.now();
      if (wait > 0) {
        timer = setTimeout(() => {
          timer = null;
          ask();
        }, wait);
        return;
      }
      again = false;
      out = ++asks;
      next = performance.now() + ASK_MS;
      surface
        .sessionFiles(project, conversation, which, out)
        .then((read) => {
          if (gone) return;
          setFiles((last) =>
            JSON.stringify(last) === JSON.stringify(read) ? last : read,
          );
        })
        // The chat is whole without it, and the next edit asks again.
        .catch(() => {})
        .finally(() => {
          out = null;
          if (again) ask();
        });
    };
    askRef.current = () => {
      owed = performance.now();
      next = Math.max(next, owed + FLUSH_MS);
      ask();
    };
    ask();
    const seen = () => {
      if (again && document.visibilityState !== "hidden") ask();
    };
    document.addEventListener("visibilitychange", seen);
    const off = window.desktop?.terminal?.onAgentActivity((activity) => {
      if (
        !which &&
        activity.project === project &&
        activity.subagent !== null &&
        sessions.current.has(activity.id)
      )
        ask();
    });
    // The edit the chat showed may have been written after the ask for it.
    const offWritten = window.desktop?.terminal?.onAgentWritten((write) => {
      if (
        owed === null ||
        write.project !== project ||
        !sessions.current.has(write.id)
      )
        return;
      if (performance.now() - owed > WRITTEN_MS) owed = null;
      ask();
    });
    return () => {
      gone = true;
      if (timer !== null) clearTimeout(timer);
      if (out !== null) void surface.dropSessionFiles(out).catch(() => {});
      askRef.current = null;
      document.removeEventListener("visibilitychange", seen);
      off?.();
      offWritten?.();
    };
  }, [project, conversation, agent, id, run, loaded, covered]);

  const told = useRef(cue);
  useEffect(() => {
    // The first is the chat as it was read, asked for above.
    if (told.current !== null && told.current !== cue) askRef.current?.();
    told.current = cue;
  }, [cue]);

  return files;
}

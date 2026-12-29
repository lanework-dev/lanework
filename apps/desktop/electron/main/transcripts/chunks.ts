// A long transcript read from one place to another, a piece at a time: hundreds
// of MB cost the memory of one piece, and main answers others in between.
//
// Read-only, and nothing here imports Electron.
import type { FileHandle } from "node:fs/promises";

/** One piece, in bytes. */
const CHUNK = 4 * 1024 * 1024;
/** The longest line read; a longer one is passed over. */
const LINE_MAX = 64 * 1024 * 1024;
/** The longest main works before it lets others go. */
const SLICE_MS = 8;

/** A pause to call inside a long loop: it waits once {@link SLICE_MS} is up. */
export function breather(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < SLICE_MS) return;
    await new Promise((go) => setImmediate(go));
    since = performance.now();
  };
}

/** Runs what is asked for one key one at a time, in the order asked. */
export function inTurn(): <T>(
  key: string,
  run: () => Promise<T>,
) => Promise<T> {
  const last = new Map<string, Promise<unknown>>();
  return async (key, run) => {
    const before = last.get(key) ?? Promise.resolve();
    const mine = before.catch(() => {}).then(run);
    last.set(key, mine);
    try {
      return await mine;
    } finally {
      if (last.get(key) === mine) last.delete(key);
    }
  };
}

/** Whole lines of a file, the last one's newline included. */
export interface Lines {
  /** Their bytes: only until the next piece is asked for. */
  chunk: Buffer;
  /** Where in the file they start. */
  at: number;
}

/** How much of what was read last is kept, to tell growth from a rewrite. */
const SEEN_TAIL = 4 * 1024;

/** How far a file was read, to read on from there. */
export interface ReadTo {
  /** As it was when read to its end; 0 before. */
  size: number;
  mtimeMs: number;
  /** Where the whole lines read end. */
  end: number;
  /** The last bytes read, up to `end`. */
  seen: Buffer;
}

/** `lines` were read whole: a read goes on after them. */
export function readPast(known: ReadTo, { chunk, at }: Lines): void {
  known.end = at + chunk.length;
  known.seen = Buffer.from(chunk.subarray(-SEEN_TAIL));
}

/**
 * Whether `handle`'s file is the one `known` was read from, as it was or
 * longer; else it was written again, and is read from the start.
 *
 * NOTE: As a chat's own read tells it (`foldNew`): the last bytes read must
 * still be there, as another file in its place may be longer.
 */
export async function isReadOn(
  handle: FileHandle,
  info: { size: number; mtimeMs: number },
  { size, mtimeMs, end, seen }: ReadTo,
): Promise<boolean> {
  if (info.size === size) return info.mtimeMs === mtimeMs;
  if (info.size < Math.max(size, end)) return false;
  const buffer = Buffer.alloc(seen.length);
  const { bytesRead } = await handle.read(
    buffer,
    0,
    seen.length,
    end - seen.length,
  );
  return bytesRead === seen.length && buffer.equals(seen);
}

/**
 * The whole lines of `handle`'s file from byte `from` to `to`, a piece at a
 * time. A last line with no newline yet is left out: it is still being written.
 */
export async function* wholeLines(
  handle: FileHandle,
  from: number,
  to: number,
): AsyncGenerator<Lines> {
  let size = CHUNK;
  let buffer = Buffer.allocUnsafe(Math.min(size, Math.max(0, to - from)));
  for (let at = from; at < to; ) {
    const want = Math.min(size, to - at);
    if (buffer.length < want) buffer = Buffer.allocUnsafe(want);
    const { bytesRead } = await handle.read(buffer, 0, want, at);
    if (!bytesRead) return;
    const read = buffer.subarray(0, bytesRead);
    const end = read.lastIndexOf(0x0a) + 1;
    if (end) {
      yield { chunk: read.subarray(0, end), at };
      at += end;
      size = CHUNK;
    } else if (at + bytesRead >= to) return;
    // One line longer than the piece: a longer piece, or past it. What is
    // left of a line passed over is no JSON, which nobody takes for one.
    else if (size >= LINE_MAX) at += bytesRead;
    else size *= 2;
  }
}

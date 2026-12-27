// What the composer knew of the attachments it sent, for the chat to draw
// them in place: an image's thumbnail and a file's size. The transcript keeps
// an image's bytes but not its name or a file's size, so this is the only
// place they are, and only for messages sent since the app started.

export interface SentAttachment {
  name: string;
  /** Bytes, when the composer read them. */
  size?: number;
  /** An image's object or data URL. */
  preview?: string;
  /** When it was sent, in epoch ms. */
  at?: number;
}

/** The newest last; the oldest go past {@link KEEP}. */
const sent = new Map<string, SentAttachment>();
const KEEP = 200;

/**
 * An image is told by its name and size (a pasted screenshot is always
 * `image.png`); a file by its name alone.
 */
const keyOf = (name: string, size?: number) =>
  size === undefined ? name : `${name}\u0000${size}`;

export function rememberSent(files: readonly SentAttachment[]) {
  const at = Date.now();
  for (const one of files) {
    const file = { ...one, at };
    for (const key of [keyOf(file.name, file.size), keyOf(file.name)]) {
      sent.delete(key);
      sent.set(key, file);
    }
  }
  while (sent.size > KEEP) {
    const oldest = sent.keys().next().value;
    if (oldest === undefined) break;
    sent.delete(oldest);
  }
}

/** What was sent as `name` (of `size` bytes, when known), if anything. */
export function sentAttachment(
  name: string,
  size?: number,
): SentAttachment | undefined {
  return sent.get(keyOf(name, size));
}

/**
 * The image sent as `name` in the message of `since` (null: still sending).
 *
 * NOTE: A picked element's picture is `element-1.png` again in each run of
 * the app (FE-288). Without its size, one sent after the message was written
 * is another picture under the same name, and is not taken for it.
 */
export function sentPicture(
  name: string,
  size: number | undefined,
  since: string | null,
): string | undefined {
  const found = sentAttachment(name, size);
  if (!found?.preview) return undefined;
  if (size !== undefined || since === null) return found.preview;
  // The two clocks are one machine's, the transcript's a little behind.
  return Date.parse(since) >= (found.at ?? Number.POSITIVE_INFINITY) - 2000
    ? found.preview
    : undefined;
}

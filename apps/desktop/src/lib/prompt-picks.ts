import type { Attachment } from "#/../shared/conversation";
import { type PickHints, splitPicks } from "#/../shared/pick";
import { outsideCode, placeAttachments } from "#/lib/prompt-markdown";

/** A picked element of a sent message, with the picture it was sent with. */
export interface PlacedPick {
  hints: PickHints;
  /** Its picture's name; null when it was sent without one. */
  name: string | null;
  /** The attachment that is its picture, and where it is among them. */
  picture: { file: Attachment; index: number } | null;
}

/** A prompt's text and attachments, apart from its picked elements. */
export interface PromptPicks {
  words: string;
  picks: readonly PlacedPick[];
  /** The attachments that are no pick's picture. */
  attachments: readonly Attachment[];
}

const NONE: readonly PlacedPick[] = [];

/** `[name]` as the composer wrote it, for one of `names`. */
function marksOf(text: string, names: readonly string[]): RegExpExecArray[] {
  return outsideCode(text, /\[([^\]\n]{1,200})\](?!\()/g).filter((match) =>
    names.includes(match[1] ?? ""),
  );
}

/**
 * `text` without the `[element-1.png]` its pictures' chips became: the tile
 * shows them. Only a run of them alone at one end goes; anywhere else they
 * are part of the sentence, and the name stays in it.
 */
function withoutPictures(text: string, names: readonly string[]): string {
  const marks = marksOf(text, names);
  const [first] = marks;
  const last = marks.at(-1);
  if (!first || !last) return text;
  const from = first.index;
  const to = last.index + last[0].length;
  const together = !marks
    .reduce((run, mark) => run.replace(mark[0], ""), text.slice(from, to))
    .trim();
  const before = text.slice(0, from);
  const after = text.slice(to);
  if (together && !before.trim()) return after.trim();
  if (together && !after.trim()) return before.trim();
  let out = "";
  let at = 0;
  for (const mark of marks) {
    out += text.slice(at, mark.index) + (mark[1] ?? "");
    at = mark.index + mark[0].length;
  }
  return out + text.slice(at);
}

/**
 * The picked elements of a sent prompt, each with its picture.
 *
 * A CLI's transcript keeps an image but not its name ("Image #2"), so a
 * picture is looked for by the place its `[name]` has in the text (the n-th
 * image named is the n-th sent), then by its name, then by order when just as
 * many images are left as pictures. Otherwise none is guessed: the pick shows
 * its hints alone, and the image stays an attachment.
 */
export function placePicks(
  body: string,
  attachments: readonly Attachment[],
): PromptPicks {
  const { text, picks } = splitPicks(body);
  if (!picks.length) return { words: body, picks: NONE, attachments };
  const names = picks.flatMap(({ picture }) => (picture ? [picture] : []));
  const byName = new Map<string, number>();
  const taken = new Set<number>();
  for (const { file, index } of placeAttachments(
    text,
    attachments,
  ).at.values()) {
    if (index === null) continue;
    taken.add(index);
    if (names.includes(file.name) && !byName.has(file.name))
      byName.set(file.name, index);
  }
  for (const name of names) {
    if (byName.has(name)) continue;
    const index = attachments.findIndex(
      (file, at) => !taken.has(at) && file.name === name,
    );
    if (index === -1) continue;
    taken.add(index);
    byName.set(name, index);
  }
  const wanted = names.filter((name) => !byName.has(name));
  const left = attachments.flatMap((file, index) =>
    !taken.has(index) && file.mediaType.startsWith("image/") ? [index] : [],
  );
  if (wanted.length === left.length)
    for (const [at, name] of wanted.entries())
      byName.set(name, left[at] as number);
  const pictures = new Set(byName.values());
  return {
    words: withoutPictures(text, names),
    picks: picks.map(({ hints, picture }) => {
      const index = picture === null ? undefined : byName.get(picture);
      const file = index === undefined ? undefined : attachments[index];
      return {
        hints,
        name: picture,
        picture: file && index !== undefined ? { file, index } : null,
      };
    }),
    attachments: attachments.filter((_, index) => !pictures.has(index)),
  };
}

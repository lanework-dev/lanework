/** `text` in place of what is between two offsets. */
export interface TextChange {
  start: number;
  end: number;
  text: string;
}

/** Whether `at` is inside a `\r\n`, or between a character's two halves. */
function splits(text: string, at: number): boolean {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  if (before === 13 && after === 10) return true;
  return (
    before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
  );
}

/**
 * The one change that makes `from` into `to`, as small as it can be: what
 * they start and end with alike is left out. Null when they are the same.
 */
export function textChange(from: string, to: string): TextChange | null {
  if (from === to) return null;
  const shorter = Math.min(from.length, to.length);
  let head = 0;
  while (head < shorter && from.charCodeAt(head) === to.charCodeAt(head))
    head++;
  while (head > 0 && (splits(from, head) || splits(to, head))) head--;
  let tail = 0;
  while (
    tail < shorter - head &&
    from.charCodeAt(from.length - 1 - tail) ===
      to.charCodeAt(to.length - 1 - tail)
  )
    tail++;
  while (
    tail > 0 &&
    (splits(from, from.length - tail) || splits(to, to.length - tail))
  )
    tail--;
  return {
    start: head,
    end: from.length - tail,
    text: to.slice(head, to.length - tail),
  };
}

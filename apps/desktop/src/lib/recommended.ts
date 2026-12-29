// The word an agent marks the option it recommends with: `(Recommended)`, at
// the start (the MCP's review flow) or the end (AskUserQuestion), and as
// `*(Recommended)*` in the old markdown cards. No contract has a field for it.

const ANYWHERE = /\(recommended\)/i;
const AT_START = /^\s*(\*{0,2})\(recommended\)\1\s*/i;
const AT_END = /\s*(\*{0,2})\(recommended\)\1\s*$/i;

/** Whether `text` carries the mark, wherever it stands. */
export function isRecommended(text: string): boolean {
  return ANYWHERE.test(text);
}

/**
 * A label as it is shown: without a mark at its start or end, which a badge
 * says instead.
 *
 * NOTE: For the screen only. What goes back to the agent is its own label.
 */
export function splitRecommended(label: string): {
  text: string;
  recommended: boolean;
} {
  const text = label.replace(AT_START, "").replace(AT_END, "");
  // Nothing but the mark: there is no other name to show.
  if (text === label || !text.trim())
    return { text: label, recommended: false };
  return { text, recommended: true };
}

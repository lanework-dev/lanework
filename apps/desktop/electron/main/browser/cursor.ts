// Where an agent's cursor stands (FE-287). The numbers come from inside a
// page, so main reads them here before the window hears of them.
import type { AgentCursor } from "../../../shared/browser-agent";

/** How long the cursor takes to a control, which the act waits for. */
export const GLIDE_MS = 250;

/**
 * A point the page's script measured, as shares of the page's own size, so
 * that neither the page's zoom nor the window's matters where it is drawn.
 *
 * @returns null for anything that is not a point inside the page.
 */
export function cursorAt(value: unknown): Omit<AgentCursor, "pressed"> | null {
  const { x, y, width, height } = (value ?? {}) as Record<string, unknown>;
  const all = [x, y, width, height];
  if (!all.every((n): n is number => Number.isFinite(n))) return null;
  const [left, top, across, down] = all as number[];
  if (across <= 0 || down <= 0) return null;
  if (left < 0 || top < 0 || left > across || top > down) return null;
  return { x: left / across, y: top / down };
}

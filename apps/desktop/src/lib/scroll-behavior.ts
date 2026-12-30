/**
 * How a scroll asked for moves: smooth, or at once when the system asks for
 * less motion. A `behavior` passed to a scroll beats the stylesheet's
 * reduced-motion rule, so each call has to ask.
 */
export function scrollBehavior(): ScrollBehavior {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
}

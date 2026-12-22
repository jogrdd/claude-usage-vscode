// How the bars of the Claude Usage view move from one position to the next. Pure: no DOM, so it
// is unit-tested in plain Node; src/webview.ts plays the glides.

/** The timing of the glides, as `Element.animate` takes it: slow at both ends. */
export const GLIDE_TIMING = { duration: 2000, easing: 'cubic-bezier(.65, 0, .35, 1)' };

/** A glide under way: where it left from, in % of the bar, and how long ago, in ms. */
export interface Glide {
  from: number;
  elapsed: number;
}

/** A position on a bar as drawn so far, in % of its length. */
export interface DrawnPosition {
  /** Where it was going, or is when no glide is under way. */
  target: number;
  /** Where it is on screen. */
  current: number;
  glide: Glide | null;
}

/**
 * The glide that takes a position to `target`, or null when it has nowhere to go. A target that
 * moved by less than 1 %, as the elapsed time does on every draw, keeps the glide under way
 * instead of starting it over.
 */
export function nextGlide(drawn: DrawnPosition, target: number): Glide | null {
  if (drawn.glide && Math.abs(target - drawn.target) < 1) return drawn.glide;
  return drawn.current === target ? null : { from: drawn.current, elapsed: 0 };
}

/** How much a window's reset time may move between two readings, which cut it to the minute. */
const RESET_JITTER_MS = 5 * 60_000;

/**
 * Whether a window ended between two draws, from its reset time (epoch ms, null when unknown) in
 * each: it has none any more, or a later one. A window that starts after none ended nothing.
 */
export const windowEnded = (before: number | null, now: number | null): boolean =>
  before != null && (now == null || now - before > RESET_JITTER_MS);

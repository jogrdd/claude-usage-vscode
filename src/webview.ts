// Script of the Claude Usage view, bundled into dist/webview.js: draws each message the extension
// posts, its bars gliding from their former positions, and asks the extension to open the error
// report when its link is clicked. On load, it reports the time zone the VS Code UI shows times
// in, which the extension host cannot read.
import { GLIDE_TIMING, nextGlide, windowEnded } from './glide';
import type { DrawnPosition } from './glide';
import { viewHtml } from './view';
import type { ViewMessage } from './view';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();
const root = document.getElementById('root')!;

/** The positions a track carries, as custom properties its parts are drawn from. */
const POSITIONS = ['--used', '--time'] as const;

/** A position on a track now in the page, with its last glide, over or not. */
interface PagePosition {
  track: HTMLElement;
  property: (typeof POSITIONS)[number];
  target: number;
  glide?: { from: number; animation: Animation };
}

/** The positions in the page, by window and property. */
let positions = new Map<string, PagePosition>();

/** The reset time of each window in the page, epoch ms, or null when unknown. */
let resets = new Map<string, number | null>();

/** Where a position is on screen, wherever its glide has taken it. */
function drawnPosition({ track, property, target, glide }: PagePosition): DrawnPosition {
  const running = glide?.animation.playState === 'running';
  return {
    target,
    current: running ? parseFloat(getComputedStyle(track).getPropertyValue(property)) : target,
    glide: running ? { from: glide.from, elapsed: Number(glide.animation.currentTime) } : null,
  };
}

/**
 * Draws a message. It replaces the whole page, so each glide under way goes on, on the new track,
 * from where it was. A window that was not shown appears in place, as does one that follows a
 * window that ended, and every bar when VS Code reduces motion.
 */
function draw(data: ViewMessage): void {
  const drawn = new Map([...positions].map(([id, p]) => [id, drawnPosition(p)]));
  root.innerHTML = viewHtml(data, (ms) => new Date(ms).toLocaleTimeString());
  positions = new Map();
  const still = document.body.classList.contains('vscode-reduce-motion');
  const shown = data.states.filter((st) => st != null);
  const before = resets;
  // From the time left rather than the reset time, which the preview keeps through its resets.
  resets = new Map(
    shown.map((st) => [st.key, st.remain == null ? null : Date.now() + st.remain * 1000]),
  );
  // One track per window shown, in the same order.
  root.querySelectorAll<HTMLElement>('.track').forEach((track, i) => {
    const { key } = shown[i];
    const inPlace = still || windowEnded(before.get(key) ?? null, resets.get(key) ?? null);
    for (const property of POSITIONS) {
      const target = parseFloat(track.style.getPropertyValue(property));
      if (Number.isNaN(target)) continue; // Unknown elapsed time: no line.
      const position: PagePosition = { track, property, target };
      const id = `${key} ${property}`;
      positions.set(id, position);
      const from = drawn.get(id);
      const glide = from && !inPlace && nextGlide(from, target);
      if (!glide) continue;
      const animation = track.animate(
        { [property]: [`${glide.from}%`, `${target}%`] },
        GLIDE_TIMING,
      );
      animation.currentTime = glide.elapsed;
      position.glide = { from: glide.from, animation };
    }
  });
}

vscode.postMessage({
  command: 'timeZone',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

document.addEventListener('click', (e) => {
  if (!(e.target instanceof Element) || e.target.id !== 'details') return;
  e.preventDefault();
  vscode.postMessage({ command: 'showLastError' });
});

window.addEventListener('message', ({ data }: MessageEvent<ViewMessage>) => draw(data));

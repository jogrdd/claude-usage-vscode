// Pure display logic: no `vscode` import, so it can be unit-tested with plain Node.
import { weightWindow } from './weekDays.ts';
import type { DaySegment, WeekCalendar } from './weekDays.ts';

export interface WindowDef {
  key: 'five_hour' | 'seven_day';
  label: string;
  seconds: number;
  /** Its elapsed time is weighted by day of the week, and its bar shows the days. */
  byDay: boolean;
}

export const WINDOWS: readonly WindowDef[] = [
  { key: 'five_hour', label: '5h', seconds: 5 * 3600, byDay: false },
  { key: 'seven_day', label: '7d', seconds: 7 * 86400, byDay: true },
];

/** One window of the usage, as Claude Code's /usage reports it (see cliUsage.ts). */
export interface UsageWindowData {
  utilization?: number | null;
  resets_at?: string | null;
}

/** Usage of each window, keyed by WindowDef.key. */
export type UsageData = Partial<Record<string, UsageWindowData | null>>;

/** under: usage at or below elapsed time; ok/warn/bad: above it, by how far. */
export type Level = 'under' | 'ok' | 'warn' | 'bad';

/** How far usage may run ahead of elapsed time before the bar turns yellow, then red. */
export interface Thresholds {
  /** Above this, yellow. */
  yellow: number;
  /** Above this, red. */
  red: number;
  /**
   * remaining: thresholds are a % of the time left in the window (default).
   * total: thresholds are points of the whole window.
   */
  base: 'remaining' | 'total';
}

export const DEFAULT_THRESHOLDS: Thresholds = { yellow: 15, red: 50, base: 'remaining' };

/** Level for a given usage and elapsed time (both 0–100). */
export function levelFor(used: number, time: number | null, t: Thresholds): Level {
  if (time == null || used <= time) return 'under';
  const scale = t.base === 'remaining' ? (100 - time) / 100 : 1;
  const ahead = used - time;
  return ahead <= t.yellow * scale ? 'ok' : ahead <= t.red * scale ? 'warn' : 'bad';
}

export interface WindowState extends WindowDef {
  /** Usage of the window, 0–100. */
  used: number;
  /**
   * Elapsed time of the window, 0–100, or null when the reset time is unknown. Weighted by day of
   * the week for a window `byDay`.
   */
  time: number | null;
  /** Seconds until reset, or null when unknown. */
  remain: number | null;
  level: Level;
  /** The days of a window `byDay` on its bar; null for another window or an unknown reset time. */
  days: DaySegment[] | null;
}

/** Build the display model for one window; `calendar` weights the days of a window `byDay`. */
export function windowState(
  w: WindowDef,
  data: UsageData | null,
  thresholds: Thresholds = DEFAULT_THRESHOLDS,
  calendar: WeekCalendar,
  now = Date.now(),
): WindowState | null {
  const d = data?.[w.key];
  if (!d || d.utilization == null) return null;
  const used = Math.max(0, Math.min(100, Number(d.utilization)));
  let time: number | null = null;
  let remain: number | null = null;
  let days: DaySegment[] | null = null;
  if (d.resets_at) {
    const reset = Date.parse(d.resets_at);
    remain = Math.max(0, (reset - now) / 1000);
    if (w.byDay) ({ time, days } = weightWindow(reset, w.seconds, calendar, now));
    else time = Math.max(0, Math.min(100, (1 - remain / w.seconds) * 100));
  }
  return { ...w, used, time, remain, level: levelFor(used, time, thresholds), days };
}

/**
 * A window that has not started: 0% used and no reset time, as /usage reports the 5-hour session
 * while none is running. Any usage above 0% counts as started, even without a reset time.
 */
export function isUnstarted(st: WindowState): boolean {
  return st.used === 0 && st.remain == null;
}

/** What the status bar and the view show of the window states. */
export interface ShownStates {
  /** One entry per window, as in WINDOWS: null when it has no data or is hidden. */
  states: (WindowState | null)[];
  /** The status bar shows its loading or warning item in place of the 5-hour one. */
  placeholder: boolean;
}

/**
 * Hides the 5-hour session while it has not started, when `hideUnstarted` is set and another
 * window has data, so the display is never left empty; the weekly window always shows. The
 * status bar shows its placeholder when the 5-hour session has no data.
 */
export function shownStates(
  states: readonly (WindowState | null)[],
  hideUnstarted: boolean,
): ShownStates {
  const i = WINDOWS.findIndex((w) => w.key === 'five_hour');
  const five = states[i];
  const hidden =
    hideUnstarted &&
    five != null &&
    isUnstarted(five) &&
    states.some((st, j) => j !== i && st != null);
  const shown = states.map((st, j) => (hidden && j === i ? null : st));
  return { states: shown, placeholder: five == null };
}

/** A duration in seconds: "3h05" under a day, then in days to a tenth, "6.2 days". */
export function fmtRemain(s: number | null): string {
  if (s == null) return '—';
  if (s >= 86400) return `${(s / 86400).toFixed(1)} days`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
}

/**
 * A wait in ms, rounded up to the minute: "4 min", then as fmtRemain from an hour up. Relative,
 * so that it reads right whatever the time zone of the extension host (UTC in most containers).
 */
export function fmtWait(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  return min < 60 ? `${min} min` : fmtRemain(min * 60);
}

/** Time since an event, in ms: "just now", "4 min ago", then as fmtRemain from an hour up. */
export function fmtAgo(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  return min < 60 ? `${min} min ago` : `${fmtRemain(min * 60)} ago`;
}

/**
 * When the usage was fetched, as the status bar's tooltip shows it; `fetchedAt` is 0 if never.
 * Unconfirmed, `fetchedAt` is the latest time it may have been read: the age is a lower bound,
 * "≥ 0 min ago" rather than "just now".
 */
export function fetchedSource(fetchedAt: number, unconfirmed: boolean, now = Date.now()): string {
  if (!fetchedAt) return 'fetched never';
  if (!unconfirmed) return `fetched ${fmtAgo(now - fetchedAt)}`;
  return `fetched ≥ ${now - fetchedAt < 60_000 ? '0 min ago' : fmtAgo(now - fetchedAt)}`;
}

/** Glyphs of a text bar; the time marker takes a different glyph over the usage fill. */
export interface BarStyle {
  fill: string;
  empty: string;
  markOnFill: string;
  markOnEmpty: string;
  /** Closes the bar, for styles whose empty part is blank. */
  end?: string;
  /** Opens the bar, for symmetry with the end. */
  start?: string;
}

const style = (fill: string, empty: string, markOnFill: string, markOnEmpty: string): BarStyle => ({
  fill,
  empty,
  markOnFill,
  markOnEmpty,
});

/**
 * Bar styles offered in the settings, from the heaviest to the lightest. Glyphs of one style
 * come from the same Unicode block where possible, so that fonts draw them at the same width.
 */
export const BAR_STYLES = {
  blocks: style('█', '░', '│', '│'),
  'blocks-medium-shade': style('█', '▒', '│', '│'),
  parallelograms: style('▰', '▱', '│', '│'),
  circles: style('●', '○', '│', '│'),
  diamonds: style('◆', '◇', '│', '│'),
  'double-line-cross': style('═', '─', '╪', '┼'),
  'double-line-tee': style('═', '─', '╤', '┬'),
  'heavy-dashed': style('━', '╌', '╋', '│'),
  'small-squares': style('▪', '▫', '│', '│'),
  'braille-line': { ...style('⠒', '⠀', '⡗', '⡇'), start: '▕', end: '▏' },
  operators: style('=', '−', '|', '|'),
} satisfies Record<string, BarStyle>;

export type BarStyleId = keyof typeof BAR_STYLES;

export const DEFAULT_BAR_STYLE: BarStyleId = 'blocks';

export function barStyle(id: string | undefined): BarStyle {
  return Object.hasOwn(BAR_STYLES, id ?? '')
    ? BAR_STYLES[id as BarStyleId]
    : BAR_STYLES[DEFAULT_BAR_STYLE];
}

export function textBar(
  st: Pick<WindowState, 'used' | 'time'>,
  style: BarStyle = BAR_STYLES[DEFAULT_BAR_STYLE],
  width = 10,
): string {
  const fill = Math.round((st.used / 100) * width);
  const mark = st.time == null ? -1 : Math.min(width - 1, Math.floor((st.time / 100) * width));
  let s = '';
  for (let i = 0; i < width; i++) {
    if (i === mark) s += i < fill ? style.markOnFill : style.markOnEmpty;
    else s += i < fill ? style.fill : style.empty;
  }
  return (style.start ?? '') + s + (style.end ?? '');
}

/** Which parts of a window the status bar shows after its label. */
export interface StatusParts {
  bar: boolean;
  used: boolean;
  time: boolean;
}

export const DEFAULT_STATUS_PARTS: StatusParts = { bar: true, used: true, time: true };

/** Status bar text for one window, e.g. `5h ████┃█░░░░ 62% ⏱40%`. */
export function statusText(
  st: Pick<WindowState, 'label' | 'used' | 'time'>,
  parts: StatusParts = DEFAULT_STATUS_PARTS,
  style?: BarStyle,
): string {
  const out = [st.label];
  if (parts.bar) out.push(textBar(st, style));
  if (parts.used) out.push(`${Math.round(st.used)}%`);
  if (parts.time) out.push(`⏱${st.time == null ? '—' : `${Math.round(st.time)}%`}`);
  return out.join(' ');
}

// ---------- simulation (development only) ----------

/** Usage % against elapsed time % over one simulated window: passes through every level. */
export const SIM_CURVE: readonly (readonly [time: number, used: number])[] = [
  [0, 0],
  [20, 10], // under
  [35, 48], // burst: ok, then warn
  [45, 90], // bad
  [90, 90], // pause: back through warn and ok to under
  [95, 100], // Reach 100% usage before the window ends
  [100, 100],
];

function interpolate(curve: typeof SIM_CURVE, x: number): number {
  for (let i = 1; i < curve.length; i++) {
    const [x0, y0] = curve[i - 1];
    const [x1, y1] = curve[i];
    if (x <= x1) return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
  }
  return curve[curve.length - 1][1];
}

interface SimulatedWindow {
  data: UsageWindowData;
  /** The simulated time (epoch ms) at which to evaluate the window. */
  clock: number;
}

/**
 * A simulated window `phase` (0–1) of the way through SIM_CURVE. Its reset is fixed for the
 * whole run, `w.seconds` after `start`, as a real reset is; the run's clock moves towards it.
 */
function simulatedWindow(w: WindowDef, phase: number, start: number): SimulatedWindow {
  return {
    data: {
      utilization: interpolate(SIM_CURVE, phase * 100),
      resets_at: new Date(start + w.seconds * 1000).toISOString(),
    },
    clock: start + phase * w.seconds * 1000,
  };
}

/** What the simulation shows at one moment; `retryInMs` is set while reading the usage fails. */
export interface SimulationStep {
  data: UsageData;
  /**
   * The simulated time (epoch ms) at which to evaluate each window, keyed by WindowDef.key: each
   * window runs at its own speed towards its fixed reset time.
   */
  clock: Record<WindowDef['key'], number>;
  retryInMs: number | null;
}

/**
 * One moment of a simulation that loops: every window runs through SIM_CURVE in `periodMs` of
 * real time, the weekly one at half speed, both from reset at elapsedMs 0. Once the weekly
 * window has reset, reading the usage fails for `failMs` and the automatic retry starts the
 * next loop. The failure keeps showing the last usage, as a real one does. With `failMs` 0 it
 * never fails.
 *
 * A window that resets within the loop (the 5-hour one) then stays unstarted, at 0% with no
 * reset time, for `unstartedMs` before it runs through SIM_CURVE again; it may stay so until
 * the loop ends. With `unstartedMs` 0 it starts again at once.
 *
 * Every run of a window starts at `start` (epoch ms), the real time the simulation began, and
 * resets one window length later.
 */
export function simulationStep(
  elapsedMs: number,
  periodMs: number,
  failMs: number,
  unstartedMs: number,
  start: number,
): SimulationStep {
  // Window i takes (i + 1) periods: a cycle lasts until the slowest one has reset.
  const cycleMs = periodMs * WINDOWS.length;
  const t = elapsedMs % (cycleMs + failMs);
  const failing = t >= cycleMs;
  const at = failing ? cycleMs - 1 : t;
  const data: UsageData = {};
  const clock = {} as SimulationStep['clock'];
  WINDOWS.forEach((w, i) => {
    const runMs = periodMs * (i + 1);
    const sinceReset = at % runMs;
    const sw =
      at < runMs
        ? simulatedWindow(w, sinceReset / runMs, start)
        : sinceReset < unstartedMs
          ? { data: { utilization: 0, resets_at: null }, clock: start }
          : simulatedWindow(w, (sinceReset - unstartedMs) / runMs, start);
    data[w.key] = sw.data;
    clock[w.key] = sw.clock;
  });
  return { data, clock, retryInMs: failing ? cycleMs + failMs - t : null };
}

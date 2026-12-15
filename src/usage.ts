// Pure display logic: no `vscode` import, so it can be unit-tested with plain Node.
import { hourSegments, localDate, outsideHours, weightWindow } from './weekDays.ts';
import type { BarSegment, BarSpan, WeekCalendar } from './weekDays.ts';
import { withoutPast } from './dateExceptions.ts';

export interface WindowDef {
  key: 'five_hour' | 'seven_day';
  label: string;
  seconds: number;
  /** Its elapsed time is weighted by day of the week, and its bar shows the days, not the hours. */
  byDay: boolean;
}

export type WindowKey = WindowDef['key'];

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

/** When a window's usage was read. */
export interface WindowFetch {
  /** Epoch ms; unconfirmed, the latest time it may have been read. */
  at: number;
  /** Whether Claude Code's debug log did not tell if the usage was read just now. */
  unconfirmed: boolean;
}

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
  /** Usage of the window, 0–100; null when its reset passed before any usage was kept. */
  used: number | null;
  /**
   * Elapsed time of the window, 0–100, or null when the reset time is unknown. Weighted by day of
   * the week for a window `byDay`.
   */
  time: number | null;
  /** Seconds until reset, or null when unknown. */
  remain: number | null;
  level: Level;
  /**
   * The days of a window `byDay` on its bar, the clock hours of another window; null for an
   * unknown reset time.
   */
  segments: BarSegment[] | null;
  /**
   * The parts of the bar of a window not `byDay` that do not count, outside the work hours or on a
   * day that weighs 0; empty for a window `byDay` or an unknown reset time.
   */
  offHours: BarSpan[];
  /** When its usage was read; null if never, or in the preview. */
  fetch: WindowFetch | null;
  /** Its reset time had passed in Claude Code's answer, so its usage was not updated. */
  resetPassed: boolean;
}

/**
 * Build the display model for one window from the usage, when the window's usage was read and
 * whether its reset time had passed in the answer; `calendar` weights the days of a window
 * `byDay`, and gives the time zone of the days and hours. Null when the window has no usage, unless its reset time had passed: it then shows
 * without usage.
 */
export function windowState(
  w: WindowDef,
  data: UsageData | null,
  fetch: WindowFetch | null,
  resetPassed: boolean,
  thresholds: Thresholds = DEFAULT_THRESHOLDS,
  calendar: WeekCalendar,
  now = Date.now(),
): WindowState | null {
  const d = data?.[w.key];
  if (!d || d.utilization == null)
    return resetPassed
      ? {
          ...w,
          used: null,
          time: null,
          remain: null,
          level: 'under',
          segments: null,
          offHours: [],
          fetch,
          resetPassed,
        }
      : null;
  const used = Math.max(0, Math.min(100, Number(d.utilization)));
  let time: number | null = null;
  let remain: number | null = null;
  let segments: BarSegment[] | null = null;
  let offHours: BarSpan[] = [];
  if (d.resets_at) {
    const reset = Date.parse(d.resets_at);
    remain = Math.max(0, (reset - now) / 1000);
    if (w.byDay) ({ time, days: segments } = weightWindow(reset, w.seconds, calendar, now));
    else {
      time = Math.max(0, Math.min(100, (1 - remain / w.seconds) * 100));
      const start = reset - w.seconds * 1000;
      segments = hourSegments(start, reset, calendar.timeZone);
      offHours = outsideHours(start, reset, calendar);
    }
  }
  const level = levelFor(used, time, thresholds);
  return { ...w, used, time, remain, level, segments, offHours, fetch, resetPassed };
}

/**
 * The earliest instant the current windows still use, epoch ms: the start of the weekly window,
 * or of the 5-hour session while it runs, if earlier; never after `now`. Null unless the weekly
 * window's reset is known and still to come.
 */
function currentSince(data: UsageData | null, now: number): number | null {
  /** The start of a window whose reset is still to come, else null. */
  const start = (w: WindowDef): number | null => {
    const at = data?.[w.key]?.resets_at;
    const reset = at ? Date.parse(at) : NaN;
    return reset > now ? reset - w.seconds * 1000 : null;
  };
  const starts = Object.fromEntries(WINDOWS.map((w) => [w.key, start(w)])) as Record<
    WindowKey,
    number | null
  >;
  if (starts.seven_day == null) return null;
  return Math.min(now, starts.seven_day, starts.five_hour ?? now);
}

/**
 * The date exceptions setting `raw` without its rows whose dates are all before the current
 * weekly window and 5-hour session, dates read in `timeZone`; null when nothing is to be removed,
 * including while the weekly window is unknown.
 */
export function withoutPastExceptions(
  raw: unknown,
  data: UsageData | null,
  now: number,
  timeZone: string,
): Record<string, unknown> | null {
  const since = currentSince(data, now);
  return since == null ? null : withoutPast(raw, localDate(since, timeZone));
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
 * When a window's usage was fetched, as the status bar's tooltip shows it. Unconfirmed, the
 * time is the latest it may have been read: the age is a lower bound, "≥ 0 min ago" rather
 * than "just now".
 */
export function fetchedSource(fetch: WindowFetch | null, now = Date.now()): string {
  if (!fetch) return 'fetched never';
  const age = now - fetch.at;
  if (!fetch.unconfirmed) return `fetched ${fmtAgo(age)}`;
  return `fetched ≥ ${age < 60_000 ? '0 min ago' : fmtAgo(age)}`;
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
  st: { used: number; time: number | null },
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

/**
 * Status bar text for one window, e.g. `5h ████┃█░░░░ 62% ⏱40%`; `5h —` for a window without
 * usage.
 */
export function statusText(
  st: Pick<WindowState, 'label' | 'used' | 'time'>,
  parts: StatusParts = DEFAULT_STATUS_PARTS,
  style?: BarStyle,
): string {
  if (st.used == null) return `${st.label} —`;
  const out = [st.label];
  if (parts.bar) out.push(textBar({ used: st.used, time: st.time }, style));
  if (parts.used) out.push(`${Math.round(st.used)}%`);
  if (parts.time) out.push(`⏱${st.time == null ? '—' : `${Math.round(st.time)}%`}`);
  return out.join(' ');
}

// ---------- preview ----------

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

/** What the preview shows at one moment. */
export interface SimulationStep {
  data: UsageData;
  /**
   * The simulated time (epoch ms) at which to evaluate each window, keyed by WindowDef.key: each
   * window runs at its own speed towards its fixed reset time.
   */
  clock: Record<WindowDef['key'], number>;
}

/**
 * One moment of a simulation that loops: every window runs through SIM_CURVE in `periodMs` of
 * real time, the weekly one at half speed, both from reset at elapsedMs 0. A window that resets
 * within the loop (the 5-hour one) starts again at once.
 *
 * Every run of a window starts at `start` (epoch ms), the real time the simulation began, and
 * resets one window length later: its reset is fixed, as a real one is, and its clock moves
 * towards it.
 */
export function simulationStep(elapsedMs: number, periodMs: number, start: number): SimulationStep {
  // Window i takes (i + 1) periods: a cycle lasts until the slowest one has reset.
  const at = elapsedMs % (periodMs * WINDOWS.length);
  const data: UsageData = {};
  const clock = {} as SimulationStep['clock'];
  WINDOWS.forEach((w, i) => {
    const runMs = periodMs * (i + 1);
    const phase = (at % runMs) / runMs;
    data[w.key] = {
      utilization: interpolate(SIM_CURVE, phase * 100),
      resets_at: new Date(start + w.seconds * 1000).toISOString(),
    };
    clock[w.key] = start + phase * w.seconds * 1000;
  });
  return { data, clock };
}

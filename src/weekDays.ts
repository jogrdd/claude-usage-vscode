// Days of the week in a window: their weights and calendar, in a time zone. Pure: no `vscode`
// import, so it can be unit-tested with plain Node.

/** The days of the week, Monday first, as the `claudeUsage.dayWeights` setting names them. */
export const DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

/** The label of each day of the week, Monday first. */
const LABELS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const;

/** What the days of a window are weighted with. */
export interface WeekCalendar {
  /** Effective weight of each day of the week, Monday first (see effectiveWeights). */
  weights: readonly number[];
  /** Time zone the days start and end in, a name Intl.DateTimeFormat accepts. */
  timeZone: string;
}

/** One day of a window, as the view draws it on the window's bar. */
export interface DaySegment {
  label: (typeof LABELS)[number];
  /** Where the day starts on the bar, in % of its length. */
  start: number;
  /** The day's share of the bar, in %. */
  width: number;
}

/**
 * The weight of each day of the week, Monday first, from the setting's value: a day whose value
 * is missing, not a finite number or negative weighs 1. When every day weighs 0, every day
 * weighs 1.
 */
export function effectiveWeights(raw: unknown): number[] {
  const value = (day: string): unknown =>
    typeof raw === 'object' && raw ? (raw as Record<string, unknown>)[day] : undefined;
  const weights = DAYS.map((day) => {
    const v = value(day);
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 1;
  });
  return weights.some((w) => w > 0) ? weights : weights.map(() => 1);
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** A formatter that gives the local date and time in `timeZone`; throws for an unknown zone. */
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/**
 * Whether `name` is a time zone Intl knows: an IANA name in any case, such as `Europe/Paris`,
 * `UTC`, or a fixed offset such as `+01:00`.
 */
export function isTimeZone(name: unknown): name is string {
  if (typeof name !== 'string' || !name) return false;
  try {
    formatter(name);
    return true;
  } catch {
    return false;
  }
}

/**
 * The time zone of the days: the first known zone among the setting, the zone the view reported
 * (the VS Code UI's) and the extension host's, else `UTC`. The host's can be unknown, such as
 * `Etc/Unknown` when `TZ` is empty.
 */
export function daysTimeZone(setting: unknown, reported: unknown, host: unknown): string {
  if (isTimeZone(setting)) return setting;
  if (isTimeZone(reported)) return reported;
  if (isTimeZone(host)) return host;
  return 'UTC';
}

/** A local date and time, read as if it were UTC: epoch ms of the same wall-clock reading. */
function wallClock(t: number, timeZone: string): number {
  const p: Record<string, number> = {};
  for (const { type, value } of formatter(timeZone).formatToParts(t)) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** The local date of `t`, as epoch ms of that date's midnight in UTC. */
const localDate = (t: number, timeZone: string): number => {
  const w = wallClock(t, timeZone);
  return w - (((w % 86_400_000) + 86_400_000) % 86_400_000);
};

/** The zone's offset from UTC at `t`, in ms. */
const offset = (t: number, timeZone: string): number =>
  wallClock(t, timeZone) - Math.floor(t / 1000) * 1000;

/**
 * The first instant of a local date (given as epoch ms of its midnight in UTC): local midnight,
 * or, where clocks jump over midnight, the instant they jump.
 */
function dayStart(date: number, timeZone: string): number {
  const first = date - offset(date, timeZone);
  const second = date - offset(first, timeZone);
  if (wallClock(second, timeZone) === date) return second;
  // Midnight does not exist: the day starts at the jump, between the two guesses.
  let lo = Math.min(first, second); // still the day before
  let hi = Math.max(first, second); // already the date
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDate(mid, timeZone) < date) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** A calendar day's part of a window. */
interface DayPart {
  /** Day of the week, 0 = Monday. */
  weekday: number;
  /** Where the day's part starts and ends, epoch ms, within the window. */
  from: number;
  to: number;
  /** The day's full length, ms: 23 or 25 hours on a change of summer time. */
  length: number;
}

/** The calendar days the window [start, end) overlaps, in time order, each cut to the window. */
function dayParts(start: number, end: number, timeZone: string): DayPart[] {
  const parts: DayPart[] = [];
  let date = localDate(start, timeZone);
  let from = dayStart(date, timeZone);
  while (from < end) {
    const next = date + 86_400_000;
    const to = dayStart(next, timeZone);
    parts.push({
      weekday: (new Date(date).getUTCDay() + 6) % 7,
      from: Math.max(from, start),
      to: Math.min(to, end),
      length: to - from,
    });
    date = next;
    from = to;
  }
  return parts;
}

/** How the days weigh a window and the time elapsed in it. */
export interface WeightedWindow {
  /** Weighted elapsed time, 0–100. */
  time: number;
  /** One segment per day that weighs more than 0, in time order. */
  days: DaySegment[];
}

/**
 * Weights the window that ends at `reset` (epoch ms) and lasts `seconds`: each calendar day it
 * overlaps contributes its weight times the share of the day inside the window. The elapsed
 * time is the share of all contributions that lies before `now`, so it stands still during a
 * day that weighs 0; with equal weights it is the plain elapsed time.
 */
export function weightWindow(
  reset: number,
  seconds: number,
  calendar: WeekCalendar,
  now: number,
): WeightedWindow {
  const parts = dayParts(reset - seconds * 1000, reset, calendar.timeZone);
  const contribution = (p: DayPart, to = p.to) =>
    (calendar.weights[p.weekday] * Math.max(0, Math.min(to, p.to) - p.from)) / p.length;
  // Every day of the week overlaps a 7-day window and one at least weighs more than 0.
  const total = parts.reduce((sum, p) => sum + contribution(p), 0);
  const before = parts.reduce((sum, p) => sum + contribution(p, now), 0);
  const days: DaySegment[] = [];
  let start = 0;
  for (const p of parts) {
    const width = (contribution(p) / total) * 100;
    if (width > 0) days.push({ label: LABELS[p.weekday], start, width });
    start += width;
  }
  return { time: Math.max(0, Math.min(100, (before / total) * 100)), days };
}

// Days of the week in a window: their weights, work hours, date exceptions and calendar, in a
// time zone; and the clock hours of a window. Pure: no `vscode` import, so it can be unit-tested
// with plain Node.
import { OTHER_DAYS, WHOLE_DAY, parseDayHours } from './dayHours.ts';
import type { Block } from './dayHours.ts';
import { dateExceptions, exceptionOn } from './dateExceptions.ts';
import type { DateException } from './dateExceptions.ts';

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

/**
 * What the days of a window are weighted with, every fallback of the settings applied (see
 * weekCalendar): every day has a weight and work hours.
 */
export interface WeekCalendar {
  /** Weight of each day of the week, Monday first. */
  weights: readonly number[];
  /** Work hours of each day of the week, Monday first: merged blocks, in time order, never none. */
  hours: readonly (readonly Block[])[];
  /** Dates whose weight or hours replace those of their day of the week, in order of precedence. */
  exceptions: readonly DateException[];
  /** Time zone the days start and end in, a name Intl.DateTimeFormat accepts. */
  timeZone: string;
}

/** One day or hour of a window, as the view draws it on the window's bar: its share of the bar. */
export interface BarSegment extends BarSpan {
  label: string;
  /** Where the gaps between two blocks of work hours of a day are on the bar, in %. */
  gaps: number[];
}

/** One day of a window. */
export interface DaySegment extends BarSegment {
  label: (typeof LABELS)[number];
}

/** A part of a window's bar. */
export interface BarSpan {
  /** Where it starts on the bar, in % of its length. */
  start: number;
  /** Its length, in %. */
  width: number;
}

/** The value of a key of a setting, if the setting is an object. */
const entry = (raw: unknown, key: string): unknown =>
  typeof raw === 'object' && raw ? (raw as Record<string, unknown>)[key] : undefined;

/** The weight of each day, Monday first: 1 for a value missing, not finite or negative. */
const dayWeights = (raw: unknown): number[] =>
  DAYS.map((day) => {
    const v = entry(raw, day);
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 1;
  });

/** The hours of a value: its blocks if valid, else the whole day. */
const hoursOf = (value: unknown): readonly Block[] => parseDayHours(value) ?? WHOLE_DAY;

/**
 * The work hours of each day, Monday first: those of its own key, or of `Other days` for a day
 * without one. A key's invalid value gives the whole day, never another key's hours.
 */
const dayHours = (raw: unknown): (readonly Block[])[] => {
  const other = hoursOf(entry(raw, OTHER_DAYS));
  return DAYS.map((day) => {
    const own = entry(raw, day);
    // Settings JSON cannot hold `undefined`: only a day without a key reads it.
    return own === undefined ? other : hoursOf(own);
  });
};

/**
 * The calendar of the settings `claudeUsage.dayWeights` (`rawWeights`), `claudeUsage.dayHours`
 * (`rawHours`) and `claudeUsage.dateExceptions` (`rawExceptions`), in `timeZone`.
 */
export function weekCalendar(
  rawWeights: unknown,
  rawHours: unknown,
  rawExceptions: unknown,
  timeZone: string,
): WeekCalendar {
  return {
    weights: dayWeights(rawWeights),
    hours: dayHours(rawHours),
    exceptions: dateExceptions(rawExceptions),
    timeZone,
  };
}

const DAY_MS = 86_400_000;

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
export function localDate(t: number, timeZone: string): number {
  const w = wallClock(t, timeZone);
  return w - (((w % DAY_MS) + DAY_MS) % DAY_MS);
}

/** The zone's offset from UTC at `t`, in ms. */
const offset = (t: number, timeZone: string): number =>
  wallClock(t, timeZone) - Math.floor(t / 1000) * 1000;

/**
 * The first instant of a wall-clock time, `minute` minutes after the 00:00 of a local date (given
 * as epoch ms of its midnight in UTC): 1440 is the next date's 00:00. In an hour the clocks skip,
 * the instant they jump; in an hour they repeat, its first occurrence.
 */
function localInstant(date: number, minute: number, timeZone: string): number {
  const target = date + minute * 60_000;
  // The offsets a day before and after: the two the time can have around a change of clocks.
  const guesses = [DAY_MS, -DAY_MS].map((d) => target - offset(target + d, timeZone));
  const found = guesses.filter((t) => wallClock(t, timeZone) === target);
  if (found.length) return Math.min(...found);
  // The time does not exist: the clocks jump over it, between the two guesses.
  let lo = Math.min(...guesses); // still before the time
  let hi = Math.max(...guesses); // already after it
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (wallClock(mid, timeZone) < target) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** A block of work hours of a calendar day, at real instants. */
interface Piece {
  /** Its first instant and the first instant after it, epoch ms; equal where the clocks jump. */
  from: number;
  to: number;
  /** What it contributes in full: its day's weight times its wall-clock length, in days. */
  value: number;
}

/** A calendar day a window overlaps, with all its blocks of work hours, even those outside it. */
interface CalendarDay {
  /** Day of the week, 0 = Monday. */
  weekday: number;
  /** Its weight: that of the date exceptions that cover it, else of its day of the week. */
  weight: number;
  pieces: Piece[];
}

/**
 * The calendar days the window [start, end) overlaps, in time order, each with the weight and
 * hours of its date: those the date exceptions give it, else those of its day of the week.
 */
function calendarDays(start: number, end: number, calendar: WeekCalendar): CalendarDay[] {
  const { timeZone } = calendar;
  const days: CalendarDay[] = [];
  for (
    let date = localDate(start, timeZone);
    localInstant(date, 0, timeZone) < end;
    date += DAY_MS
  ) {
    const weekday = (new Date(date).getUTCDay() + 6) % 7;
    const own = exceptionOn(calendar.exceptions, date);
    const weight = own.weight ?? calendar.weights[weekday];
    days.push({
      weekday,
      weight,
      pieces: (own.hours ?? calendar.hours[weekday]).map((b) => ({
        from: localInstant(date, b.from, timeZone),
        to: localInstant(date, b.to, timeZone),
        value: weight * ((b.to - b.from) / 1440),
      })),
    });
  }
  return days;
}

/** How the days weigh a window and the time elapsed in it. */
export interface WeightedWindow {
  /** Weighted elapsed time, 0–100. */
  time: number;
  /** One segment per day that counts in the window, in time order. */
  days: DaySegment[];
}

/**
 * Weights the window that ends at `reset` (epoch ms) and lasts `seconds`: each block of work hours
 * contributes its day's weight times its wall-clock length, spread evenly over its real instants.
 * The elapsed time is the share of all contributions that lies before `now`, so it stands still
 * between blocks and during a day that weighs 0; with every day whole and of equal weight, it is
 * the plain elapsed time. When nothing in the window counts, it is 100 % from the start, with no
 * segment: the usage can never be ahead of it.
 */
export function weightWindow(
  reset: number,
  seconds: number,
  calendar: WeekCalendar,
  now: number,
): WeightedWindow {
  const start = reset - seconds * 1000;
  const days = calendarDays(start, reset, calendar);
  /** What a piece contributes from the window's start until `t`. */
  const share = (p: Piece, t: number): number => {
    const until = Math.min(t, reset);
    if (p.to === p.from) return p.from >= start && p.from < until ? p.value : 0;
    return (
      (p.value * Math.max(0, Math.min(p.to, until) - Math.max(p.from, start))) / (p.to - p.from)
    );
  };
  const sum = (pieces: Piece[], t: number) => pieces.reduce((s, p) => s + share(p, t), 0);
  // Nothing counts when every day weighs 0, or when all the hours of the week fall in the hour
  // a window loses to the end of summer time: that hour comes after the reset's.
  const total = days.reduce((s, d) => s + sum(d.pieces, reset), 0);
  if (total === 0) return { time: 100, days: [] };
  const before = days.reduce((s, d) => s + sum(d.pieces, now), 0);
  const segments: DaySegment[] = [];
  let at = 0;
  for (const d of days) {
    const shares = d.pieces.map((p) => share(p, reset)).filter((s) => s > 0);
    const width = (shares.reduce((s, x) => s + x, 0) / total) * 100;
    if (width > 0) {
      let gap = at;
      const gaps = shares.slice(0, -1).map((s) => (gap += (s / total) * 100));
      segments.push({ label: LABELS[d.weekday], start: at, width, gaps });
    }
    at += width;
  }
  return { time: Math.max(0, Math.min(100, (before / total) * 100)), days: segments };
}

const HOUR_MS = 3_600_000;

/**
 * The clock hours of `timeZone` the window [start, end) (epoch ms) overlaps, in time order, each
 * labeled with the hour it starts at, such as "14h"; the first and last are cut to the window.
 */
export function hourSegments(start: number, end: number, timeZone: string): BarSegment[] {
  const segments: BarSegment[] = [];
  for (let t = start; t < end;) {
    const local = t + offset(t, timeZone);
    const next = Math.min(end, t + HOUR_MS - (local % HOUR_MS));
    segments.push({
      label: `${String(new Date(local).getUTCHours()).padStart(2, '0')}h`,
      start: ((t - start) / (end - start)) * 100,
      width: ((next - t) / (end - start)) * 100,
      gaps: [],
    });
    t = next;
  }
  return segments;
}

/**
 * The parts of the window [start, end) (epoch ms) that do not count: outside the work hours of
 * the calendar, or on a day that weighs 0, in time order; one span across midnight when both
 * days leave it out. Other weights play no part.
 */
export function outsideHours(start: number, end: number, calendar: WeekCalendar): BarSpan[] {
  const spans: BarSpan[] = [];
  const add = (from: number, to: number) => {
    if (to > from)
      spans.push({
        start: ((from - start) / (end - start)) * 100,
        width: ((to - from) / (end - start)) * 100,
      });
  };
  let at = start;
  for (const { weight, pieces } of calendarDays(start, end, calendar)) {
    if (weight === 0) continue;
    for (const p of pieces) {
      // A block with no real instants, where the clocks jump, leaves no time out.
      if (p.to === p.from || p.to <= at || p.from >= end) continue;
      add(at, p.from);
      at = Math.max(at, p.to);
    }
  }
  add(at, end);
  return spans;
}

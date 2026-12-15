// Dates and date ranges with their own weight and work hours, as the `claudeUsage.dateExceptions`
// setting writes them: `2026-12-24` or `2026-12-24..2026-12-26` for the item, `0`,
// `09:00-12:00` or `0.5 | 09:00-12:00` for the value. Pure: no `vscode` import, so it can be
// unit-tested with plain Node.
import { hoursListPattern, parseDayHours } from './dayHours.ts';
import type { Block } from './dayHours.ts';

/** A valid row of the setting. */
export interface DateException {
  /** Its first and last dates, both included, as epoch ms of their midnight in UTC. */
  first: number;
  last: number;
  /** Its weight, when the value gives one. */
  weight?: number;
  /** Its work hours, when the value gives them: merged blocks, in time order, never none. */
  hours?: readonly Block[];
}

/** What the rows that cover a date give it; a part they leave out keeps the usual one. */
export interface DateOverride {
  weight?: number;
  hours?: readonly Block[];
}

const DATE = '\\d{4}-\\d{2}-\\d{2}';
const RANGE = ' *\\.\\. *';
/** A weight: a decimal number with a point. */
const WEIGHT = '\\d+(?:\\.\\d+)?';
const BAR = ' *\\| *';

const ITEM = new RegExp(`^(${DATE})(?:${RANGE}(${DATE}))?$`);
/** A weight, a weight and hours, or hours; the hours' own format is parseDayHours's. */
const VALUE = new RegExp(`^(?:(${WEIGHT})(?:${BAR}(.*))?|(.*))$`);

/** The pattern the Settings editor checks an item with. */
export function dateExceptionItemPattern(): string {
  return `^${DATE}(?:${RANGE}${DATE})?$`;
}

/**
 * The pattern the Settings editor checks a value with: a weight, hours, or both, with the hours
 * checked as `claudeUsage.dayHours` checks them.
 */
export function dateExceptionValuePattern(): string {
  return `^(?:${WEIGHT}$|(?:${WEIGHT}${BAR})?${hoursListPattern()})`;
}

/** Epoch ms of the midnight in UTC of a date `YYYY-MM-DD`, or NaN for one the calendar lacks. */
function dateOf(text: string): number {
  const t = Date.parse(`${text}T00:00Z`);
  // Date.parse rolls an impossible date over, such as 30 February to 2 March.
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(text) ? t : NaN;
}

/** The dates of an item; null when it is not a date or a range that ends at or after its start. */
function datesOf(item: string): { first: number; last: number } | null {
  const m = ITEM.exec(item);
  if (!m) return null;
  const first = dateOf(m[1]);
  const last = m[2] === undefined ? first : dateOf(m[2]);
  return last >= first ? { first, last } : null;
}

/** The weight and hours of a value, or null when it does not follow the format or gives no time. */
function overrideOf(value: unknown): DateOverride | null {
  const m = typeof value === 'string' ? VALUE.exec(value) : null;
  if (!m) return null;
  const [, weightText, withWeight, alone] = m;
  const hoursText = withWeight ?? alone;
  const weight = weightText === undefined ? undefined : Number(weightText);
  const hours = hoursText === undefined ? undefined : parseDayHours(hoursText);
  // A weight of hundreds of digits reads as Infinity.
  if (hours === null || (weight !== undefined && !Number.isFinite(weight))) return null;
  return { weight, hours };
}

/**
 * The valid rows of the setting's value, in order of precedence: the row that starts last first;
 * among those, the one that ends first; among rows with the same dates, the lowest in the table.
 * A row whose item or value is invalid is left out.
 */
export function dateExceptions(raw: unknown): DateException[] {
  if (typeof raw !== 'object' || !raw) return [];
  const rows: { row: DateException; index: number }[] = [];
  Object.entries(raw).forEach(([item, value], index) => {
    const dates = datesOf(item);
    const override = overrideOf(value);
    if (dates && override) rows.push({ row: { ...dates, ...override }, index });
  });
  rows.sort((a, b) => b.row.first - a.row.first || a.row.last - b.row.last || b.index - a.index);
  return rows.map(({ row }) => row);
}

/**
 * What the rows give a date (epoch ms of its midnight in UTC): its weight from the first row
 * covering it that gives one, its hours likewise, each missing when no such row gives it.
 */
export function exceptionOn(rows: readonly DateException[], date: number): DateOverride {
  const covering = rows.filter((r) => r.first <= date && date <= r.last);
  return {
    weight: covering.find((r) => r.weight !== undefined)?.weight,
    hours: covering.find((r) => r.hours)?.hours,
  };
}

/**
 * The setting's value without its valid rows whose last date is before `date` (epoch ms of its
 * midnight in UTC), the other rows kept as they are and in their order; null when no row is past.
 */
export function withoutPast(raw: unknown, date: number): Record<string, unknown> | null {
  if (typeof raw !== 'object' || !raw) return null;
  const entries = Object.entries(raw);
  const kept = entries.filter(([item, value]) => {
    const dates = datesOf(item);
    return !(dates && overrideOf(value) && dates.last < date);
  });
  return kept.length < entries.length ? Object.fromEntries(kept) : null;
}

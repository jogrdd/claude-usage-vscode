// The work hours of one day, as the `claudeUsage.dayHours` setting writes them: a list of blocks
// such as `08:00-12:00, 13:30-18:00`. Pure: no `vscode` import, so it can be unit-tested with
// plain Node.

/** The key of `claudeUsage.dayHours` whose value applies to the days that have none. */
export const OTHER_DAYS = 'Other days';

/** A block of work hours, in minutes since the day's 00:00: `0 ≤ from < to ≤ 1440`. */
export interface Block {
  from: number;
  to: number;
}

/** The hours of a whole day. */
export const WHOLE_DAY: readonly Block[] = [{ from: 0, to: 1440 }];

/**
 * A regular expression for the hours `lo` to `hi` (0–23), the single-digit ones with an optional
 * leading zero, as character classes: `hours(8, 23)` is `0?[89]|1\d|2[0-3]`.
 */
function hours(lo: number, hi: number): string {
  const digits = (a: number, b: number) =>
    a === b ? `${a}` : a === 0 && b === 9 ? '\\d' : `[${a}${b - a > 1 ? '-' : ''}${b}]`;
  const parts: string[] = [];
  for (const [tens, prefix] of [
    [0, '0?'],
    [10, '1'],
    [20, '2'],
  ] as const) {
    const a = Math.max(lo, tens);
    const b = Math.min(hi, tens + 9);
    if (a <= b) parts.push(prefix + digits(a - tens, b - tens));
  }
  return parts.join('|').replace('0?\\d|1\\d', '[01]?\\d');
}

const MINUTES = '(?::[0-5]\\d)?';
/** A start time: `8`, `08`, `8:30`, `08:30`. */
const START = `(?:${hours(0, 23)})${MINUTES}`;
/** An end time: a start time, or `24` or `24:00`. */
const END = `(?:${START}|24(?::00)?)`;

/**
 * One block or more separated by commas, up to the end of the value, each block written once in
 * the expression; not anchored at the start. The lookahead after a comma keeps a trailing comma
 * out.
 */
const list = (block: string): string => `(?:${block}(?: *, *(?=\\d)|$))+$`;

const FORMAT = new RegExp(`^${list(`${START} *- *${END}`)}`);
const TIME = /(\d+)(?::(\d+))?/g;

/**
 * The blocks of a valid value, merged and sorted, never none; null when the value is not a string
 * of blocks `H[:MM]-H[:MM]` separated by commas, or gives no time. A block that ends before it
 * starts ends at 24:00; one that ends when it starts is empty.
 */
export function parseDayHours(value: unknown): Block[] | null {
  if (typeof value !== 'string' || !FORMAT.test(value)) return null;
  const minutes = [...value.matchAll(TIME)].map(([, h, m]) => Number(h) * 60 + Number(m ?? 0));
  const blocks: Block[] = [];
  for (let i = 0; i < minutes.length; i += 2) {
    const from = minutes[i];
    const to = minutes[i + 1] < from ? 1440 : minutes[i + 1];
    if (to > from) blocks.push({ from, to });
  }
  blocks.sort((a, b) => a.from - b.from);
  const merged: Block[] = [];
  for (const b of blocks) {
    const last = merged.at(-1);
    if (last && b.from <= last.to) last.to = Math.max(last.to, b.to);
    else merged.push({ ...b });
  }
  return merged.length ? merged : null;
}

/**
 * The pattern the Settings editor checks the hours that end a value with, not anchored at their
 * start: the format `parseDayHours` accepts, with no block whose end hour is before its start
 * hour. Minutes play no part in that check: `08:40-08:10` passes.
 */
export function hoursListPattern(): string {
  const ordered = Array.from(
    { length: 24 },
    (_, h) => `${hours(h, h)}${MINUTES} *- *(?:${hours(h, 23)})`,
  ).join('|');
  return list(`(?:(?:${ordered})${MINUTES}|${START} *- *24(?::00)?)`);
}

/** The pattern the Settings editor checks a whole value of `claudeUsage.dayHours` with. */
export function dayHoursPattern(): string {
  return `^${hoursListPattern()}`;
}

// Reads the plan usage from the output of `claude -p /usage`: no `vscode` import, so it can be
// unit-tested with plain Node.
import type { UsageData } from './usage';

/**
 * Arguments that make Claude Code print its /usage report and exit. /usage is a local command:
 * it sends nothing to the model and costs no usage.
 * - `--no-session-persistence`: no session is added to the user's history at each poll.
 * - `--strict-mcp-config`: the user's MCP servers are not started.
 * - `disableAllHooks`: the user's SessionStart and SessionEnd hooks do not run at each poll.
 */
export const USAGE_ARGS: readonly string[] = [
  '-p',
  '/usage',
  '--output-format',
  'json',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--settings',
  '{"disableAllHooks":true}',
];

/** Why no usage could be read. `rateLimited`: the server refused because of too many requests. */
export class UsageError extends Error {
  readonly rateLimited: boolean;

  constructor(message: string, rateLimited = false) {
    super(message);
    this.name = 'UsageError';
    this.rateLimited = rateLimited;
  }
}

const RATE_LIMITED = /rate.?limit|too many requests|\b429\b/i;

/** The final JSON message of `--output-format json`, which may follow other lines. */
interface ResultMessage {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: unknown;
}

function firstLine(s: string): string {
  return (
    s
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? ''
  );
}

/** Parses the whole standard output of `claude` run with USAGE_ARGS. Throws a UsageError. */
export function parseUsageOutput(stdout: string, now = Date.now()): UsageData {
  const json = stdout
    .split('\n')
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith('{'));
  let msg: ResultMessage;
  try {
    msg = JSON.parse(json ?? '') as ResultMessage;
  } catch {
    throw new UsageError(`Unexpected output from Claude Code: ${firstLine(stdout) || '(empty)'}`);
  }
  const text = typeof msg.result === 'string' ? msg.result : '';
  if (msg.is_error || msg.subtype !== 'success') {
    const why = firstLine(text) || msg.subtype || 'unknown error';
    throw new UsageError(`Claude Code /usage failed: ${why}`, RATE_LIMITED.test(text));
  }
  return parseUsageText(text, now);
}

/** A window's line, e.g. `Current session: 4% used · resets Dec 4, 7:10pm (UTC)`. */
function windowLine(text: string, label: RegExp): { used: number; resets: string | null } | null {
  const re = new RegExp(
    String.raw`^\s*${label.source}\s*:\s*(\d+(?:\.\d+)?)\s*%\s*used(?:.*?\bresets\s+(.+?))?\s*$`,
    'im',
  );
  const m = re.exec(text);
  return m ? { used: Number(m[1]), resets: m[2] ?? null } : null;
}

/** Parses the text of the /usage report into the shape the display reads. Throws a UsageError. */
export function parseUsageText(text: string, now = Date.now()): UsageData {
  const lines = {
    five_hour: windowLine(text, /Current session/),
    // The weekly limit for all models; a plan may list per-model weekly limits after it.
    seven_day: windowLine(text, /Current week \(all models\)/) ?? windowLine(text, /Current week/),
  };
  if (!lines.five_hour && !lines.seven_day) {
    const why = firstLine(text) || '(empty)';
    throw new UsageError(`No plan usage in Claude Code's /usage: ${why}`, RATE_LIMITED.test(text));
  }
  const data: UsageData = {};
  for (const [key, line] of Object.entries(lines)) {
    if (!line) continue;
    const reset = line.resets ? parseReset(line.resets, now) : null;
    data[key] = {
      utilization: line.used,
      resets_at: reset == null ? null : new Date(reset).toISOString(),
    };
  }
  return data;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * A reset time as /usage prints it, e.g. `Dec 4, 7:10pm (Europe/Paris)` or `Dec 10, 11pm (UTC)`,
 * in epoch ms; null if unreadable. The year is not printed: it is the one that puts the time
 * closest to `now`. Without a date, the time is the next one to come. Without a time zone, or
 * with one that is not an IANA name, the time is read in this process's zone: `claude` runs with
 * the extension host's environment, so it prints its times in that zone too.
 */
export function parseReset(s: string, now = Date.now()): number | null {
  const m =
    /^(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\s*(?:\(([^)]+)\))?$/i.exec(
      s.trim(),
    );
  if (!m) return null;
  const [, mon, day, hour, minute, ampm, zone] = m;
  const min = minute ? Number(minute) : 0;
  if (Number(hour) < 1 || Number(hour) > 12 || min > 59) return null;
  const h = (Number(hour) % 12) + (ampm.toLowerCase() === 'p' ? 12 : 0);
  const toEpoch = (y: number, mo: number, d: number) => zonedTime(y, mo, d, h, min, zone?.trim());
  const today = calendarDate(now, zone?.trim());

  if (mon == null) {
    const t = toEpoch(today.year, today.month, today.day);
    return t >= now ? t : toEpoch(today.year, today.month, today.day + 1);
  }
  const mo = MONTHS.indexOf(mon.toLowerCase());
  if (mo < 0) return null;
  const candidates = [today.year - 1, today.year, today.year + 1].map((y) =>
    toEpoch(y, mo, Number(day)),
  );
  return candidates.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a));
}

/** Calendar date of `epoch` in `zone` (month 0–11), or in this process's zone. */
function calendarDate(epoch: number, zone?: string): { year: number; month: number; day: number } {
  const p = zoneParts(epoch, zone);
  if (p) return { year: p.year, month: p.month, day: p.day };
  const d = new Date(epoch);
  return { year: d.getFullYear(), month: d.getMonth(), day: d.getDate() };
}

/** Wall-clock fields of `epoch` in an IANA zone; null if the zone is missing or unknown. */
function zoneParts(epoch: number, zone?: string) {
  if (!zone) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    }).formatToParts(new Date(epoch));
  } catch {
    return null; // not an IANA name
  }
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month') - 1,
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/** Epoch ms of a wall-clock time in an IANA zone, or in this process's zone. */
function zonedTime(
  y: number,
  mo: number,
  d: number,
  h: number,
  min: number,
  zone?: string,
): number {
  const wall = Date.UTC(y, mo, d, h, min);
  const offset = (epoch: number): number | null => {
    const p = zoneParts(epoch, zone);
    if (!p) return null;
    const asUtc = Date.UTC(p.year, p.month, p.day, p.hour, p.minute, p.second);
    return asUtc - (epoch - (((epoch % 1000) + 1000) % 1000));
  };
  const first = offset(wall);
  if (first == null) return new Date(y, mo, d, h, min).getTime();
  // A second pass gets the offset right when the first guess fell on the other side of a
  // daylight saving change.
  return wall - (offset(wall - first) ?? first);
}

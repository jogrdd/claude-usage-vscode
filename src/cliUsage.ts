// Reads the plan usage from the output of `claude -p /usage`: no `vscode` import, so it can be
// unit-tested with plain Node.
import type { FormatCheck } from './formatCheck';
import type { UsageData, WindowKey } from './usage';

/**
 * Arguments that make Claude Code print its /usage report and exit. /usage is a local command:
 * it sends nothing to the model and costs no usage. A request adds DEBUG_LOG_ARG after them,
 * until Claude Code refuses it.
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

/**
 * The debug log tells whether the report holds usage read just now or the last usage Claude Code
 * saved, which it prints the same way when it cannot reach the endpoint. A Claude Code that does
 * not know this option refuses to run: the request is made again without it, and the usage it
 * reads is unconfirmed.
 */
export const DEBUG_LOG_ARG = '--debug-to-stderr';

/** The arguments of a request for the usage, with or without the debug log. */
export function usageArgs(debugLog: boolean): string[] {
  return debugLog ? [...USAGE_ARGS, DEBUG_LOG_ARG] : [...USAGE_ARGS];
}

/** What `claude` run for the usage printed, and how it ended. */
export interface ClaudeRun {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  /** When the process ended (epoch ms). */
  endedAt: number;
}

/** The command line that runs `bin` with `args`, arguments quoted as a shell needs them. */
export function commandLine(bin: string, args: readonly string[]): string {
  const quote = (a: string) => (/[\s"'{}]/.test(a) ? `'${a}'` : a);
  return [bin, ...args].map(quote).join(' ');
}

/**
 * Whether Claude Code refused to run because it does not know DEBUG_LOG_ARG: it stops while
 * reading its arguments, so it fails without any output and names the option on its standard
 * error, on whichever line. A run killed by a signal is not a refusal.
 */
export function refusesDebugLog(run: Omit<ClaudeRun, 'endedAt'>): boolean {
  return (
    run.code !== null && run.code !== 0 && !run.stdout.trim() && run.stderr.includes(DEBUG_LOG_ARG)
  );
}

/** The lines that show how a run ended and everything it printed. */
export function runLines(run: Omit<ClaudeRun, 'endedAt'>): string[] {
  const lines = [`Exit:    ${run.signal ? `signal ${run.signal}` : `code ${run.code}`}`];
  // The report's text, with its line breaks, which the JSON escapes.
  const result = resultMessage(run.stdout)?.result;
  if (typeof result === 'string') lines.push('', '--- Report ---', result.trimEnd());
  lines.push('', '--- Standard output ---', run.stdout.trimEnd() || '(empty)');
  lines.push('', '--- Standard error ---', run.stderr.trimEnd() || '(empty)');
  return lines;
}

/**
 * The report of a request that read no usage: the error, the command and, when it ran,
 * everything it printed.
 */
export function errorReport(command: string, error: string, at: number, run?: ClaudeRun): string {
  const lines = [
    'Claude Usage could not read the usage from Claude Code.',
    '',
    `Time:    ${new Date(at).toISOString()}`,
    `Command: ${command}`,
    `Error:   ${error}`,
  ];
  if (run) lines.push(...runLines(run));
  return lines.join('\n') + '\n';
}

/** A line of Claude Code's debug log, e.g. `2026-12-06T15:55:08.692Z [DEBUG] …`. */
const DEBUG_LINE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z \[[A-Z]+\] /;

/** Whether a line of the standard error is part of the debug log. */
export const isDebugLine = (line: string): boolean => DEBUG_LINE.test(line);

/** The first line of the standard error that is not part of the debug log; empty if none. */
export function stderrMessage(stderr: string): string {
  return (
    stderr
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !isDebugLine(l)) ?? ''
  );
}

/**
 * What the debug log says about the usage in the report:
 * - `failed`: the endpoint failed or answered without usage, so the report holds the last usage
 *   Claude Code saved;
 * - `fresh`: the endpoint answered during this run;
 * - `snapshot`: another Claude Code process read the endpoint `ageSeconds` before, when known;
 * - `unconfirmed`: the log does not tell.
 */
export type LogKind = 'failed' | 'fresh' | 'snapshot' | 'unconfirmed';

/**
 * Classifies the debug log on fragments of its lines rather than their whole wording, which
 * Claude Code may change. A failure wins over a success line in the same log.
 */
export function classifyLog(stderr: string): { kind: LogKind; ageSeconds: number | null } {
  const has = (fragment: string) => stderr.includes(fragment);
  if (has('Failed to load usage data') || has('fieldless or non-object body'))
    return { kind: 'failed', ageSeconds: null };
  if (has('fetchUtilization: 200')) return { kind: 'fresh', ageSeconds: null };
  if (has('answered from a snapshot')) {
    const age = /answered from a snapshot (\d+)s old/.exec(stderr);
    return { kind: 'snapshot', ageSeconds: age ? Number(age[1]) : null };
  }
  return { kind: 'unconfirmed', ageSeconds: null };
}

/**
 * What a failed refresh's debug log says of the endpoint's rate limit: null when that is not why
 * it failed, else for how long Claude Code will not ask the endpoint again (null when not said),
 * e.g. `fetchUtilization: 429 remembered for this bearer; not asking again for 300s`.
 */
export function rateLimit(stderr: string): { waitSeconds: number | null } | null {
  const lines = stderr
    .split('\n')
    .filter((l) => /fetchUtilization|Failed to load usage data/.test(l) && /\b429\b/.test(l));
  if (!lines.length) return null;
  const wait = /not ask(?:ing|ed) again for (\d+)s/.exec(lines.join('\n'));
  return { waitSeconds: wait ? Number(wait[1]) : null };
}

/** The final JSON message of `--output-format json`, which may follow other lines. */
export interface ResultMessage {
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

/** The result message in the standard output of `claude` run for the usage; null if none. */
export function resultMessage(stdout: string): ResultMessage | null {
  const json = stdout
    .split('\n')
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith('{'));
  try {
    const msg: unknown = JSON.parse(json ?? '');
    return typeof msg === 'object' && msg !== null ? msg : null;
  } catch {
    return null;
  }
}

/** The usage read by one run of `claude`. */
export interface Reading {
  data: UsageData;
  /** When the usage was read from the endpoint, at the latest (epoch ms). */
  fetchedAt: number;
  /** What the debug log says about where the usage comes from (see LogKind). */
  kind: Exclude<LogKind, 'failed'>;
  /** Age of a snapshot when the log gives it, else null. */
  ageSeconds: number | null;
  /**
   * The window whose reset time has passed in the report, when another window's has not: its
   * usage in `data` is out of date. Null when no reset has passed.
   */
  resetPassed: WindowKey | null;
}

/**
 * Why a request gave no usage. `resetPassed` names the windows whose reset time had passed when
 * that is why: every window of the report. `rateLimited` is set when the endpoint refused the
 * request as one too many, with the time (epoch ms) before which Claude Code will not ask it
 * again, null when unknown.
 */
export interface Failure {
  error: string;
  resetPassed?: WindowKey[];
  rateLimited?: { retryAt: number | null };
}

/** A run that refused DEBUG_LOG_ARG, before the request ran again without it. */
export interface RefusedRun {
  command: string;
  run: Omit<ClaudeRun, 'endedAt'>;
}

/**
 * One request for the usage: when it ran, what it ran and what came of it. The command, run and
 * outcome are those of its last run.
 */
export interface Attempt {
  startedAt: number;
  endedAt: number;
  /** The command line, as the error report shows it. */
  command: string;
  /** What the command printed; absent when it could not be started. */
  run?: ClaudeRun;
  outcome: Reading | Failure;
  /** The first run, when it refused DEBUG_LOG_ARG. */
  refused?: RefusedRun;
  /** Whether what it printed has the formats the extension reads, once checked. */
  format?: FormatCheck;
}

/** Runs `bin` with `args`; rejects only if it cannot be started. */
export type UsageRunner = (bin: string, args: readonly string[]) => Promise<ClaudeRun>;

/**
 * Makes the requests for the usage. Once Claude Code has refused DEBUG_LOG_ARG, every later
 * request runs without it: this lasts as long as the object, which the extension builds once per
 * window, so a reload or a restart tries the option again.
 */
export class UsageRequester {
  private debugLogRefused = false;
  private readonly runner: UsageRunner;
  private readonly now: () => number;

  constructor(runner: UsageRunner, now: () => number = Date.now) {
    this.runner = runner;
    this.now = now;
  }

  /** Asks `bin` for the usage, with the debug log unless it was refused, and without it then. */
  async attempt(bin: string): Promise<Attempt> {
    const startedAt = this.now();
    let refused: RefusedRun | undefined;
    if (!this.debugLogRefused) {
      const first = await this.runOnce(bin, true);
      if (!first.run || !refusesDebugLog(first.run)) return { startedAt, ...first };
      this.debugLogRefused = true;
      const { code, signal, stdout, stderr } = first.run;
      refused = { command: first.command, run: { code, signal, stdout, stderr } };
    }
    return { startedAt, ...(await this.runOnce(bin, false)), ...(refused && { refused }) };
  }

  /** One run and what came of it; never rejects. */
  private async runOnce(
    bin: string,
    debugLog: boolean,
  ): Promise<Omit<Attempt, 'startedAt' | 'refused'>> {
    const args = usageArgs(debugLog);
    const command = commandLine(bin, args);
    let run: ClaudeRun | undefined;
    try {
      run = await this.runner(bin, args);
      return { endedAt: run.endedAt, command, run, outcome: usageFrom(run) };
    } catch (e) {
      return { endedAt: run?.endedAt ?? this.now(), command, run, outcome: failureFrom(e) };
    }
  }
}

/**
 * Past its reset time by more than this, a window's usage is out of date. The report cuts its
 * times to the minute, and the server's resets fall a fraction of a second around the hour.
 */
export const STALE_RESET_MARGIN_MS = 2 * 60_000;

/** The windows checked for a passed reset, in order, with the name the error gives them. */
const WINDOW_NAMES: readonly [WindowKey, string][] = [
  ['five_hour', 'the 5-hour session'],
  ['seven_day', 'the weekly limit'],
];

/** The usage printed is out of date: every window it holds is past its reset time. */
export class ResetPassedError extends Error {
  /** Those windows, in order. */
  readonly windows: WindowKey[];

  constructor(windows: WindowKey[]) {
    const names = WINDOW_NAMES.filter(([key]) => windows.includes(key)).map(([, name]) => name);
    super(
      names.length > 1
        ? "Claude Code's usage is out of date: both reset times have passed."
        : `Claude Code's usage is out of date: ${names[0]}'s reset time has passed.`,
    );
    this.windows = windows;
  }
}

/** The endpoint refused the request as one too many: the report holds the last usage saved. */
export class RateLimitedError extends Error {
  /** When Claude Code may ask the endpoint again (epoch ms); null when unknown. */
  readonly retryAt: number | null;

  constructor(retryAt: number | null) {
    super('Usage requests are rate limited.');
    this.retryAt = retryAt;
  }
}

/** The failure an error thrown while reading the usage gives, with what its class adds. */
export function failureFrom(e: unknown): Failure {
  const { message } = e as Error;
  if (e instanceof ResetPassedError) return { error: message, resetPassed: e.windows };
  if (e instanceof RateLimitedError) return { error: message, rateLimited: { retryAt: e.retryAt } };
  return { error: message };
}

/**
 * Reads the usage from what `claude` run for the usage printed and when it ended. Throws an
 * Error whose message says why no usage could be read: a RateLimitedError when the endpoint
 * refused the request as one too many, a ResetPassedError when every window it holds is past its
 * reset time. A single window past it is named in the reading.
 */
export function readUsage(stdout: string, stderr: string, endedAt: number): Reading {
  const msg = resultMessage(stdout);
  if (!msg)
    throw new Error(`Unexpected output from Claude Code: ${firstLine(stdout) || '(empty)'}`);
  const text = typeof msg.result === 'string' ? msg.result : '';
  if (msg.is_error || msg.subtype !== 'success') {
    const why = firstLine(text) || msg.subtype || 'unknown error';
    throw new Error(`Claude Code /usage failed: ${why}`);
  }
  const log = classifyLog(stderr);
  if (log.kind === 'failed') {
    const limit = rateLimit(stderr);
    if (!limit) throw new Error('Claude Code could not refresh the usage.');
    const { waitSeconds } = limit;
    throw new RateLimitedError(waitSeconds == null ? null : endedAt + waitSeconds * 1000);
  }
  const data = parseUsageText(text, endedAt);
  const present = WINDOW_NAMES.filter(([key]) => data[key]);
  const passed = present.filter(([key]) => {
    const reset = data[key]?.resets_at;
    return reset != null && Date.parse(reset) < endedAt - STALE_RESET_MARGIN_MS;
  });
  if (passed.length && passed.length === present.length)
    throw new ResetPassedError(passed.map(([key]) => key));
  return {
    data,
    fetchedAt: endedAt - (log.ageSeconds ?? 0) * 1000,
    kind: log.kind,
    ageSeconds: log.ageSeconds,
    resetPassed: passed[0]?.[0] ?? null,
  };
}

/** The usage in what a run of `claude` printed. Throws an Error that says why there is none. */
export function usageFrom(run: ClaudeRun): Reading {
  // The timeout kills the process with SIGTERM.
  if (run.signal === 'SIGTERM') throw new Error('Claude Code /usage timed out.');
  // A failure still prints its JSON result when it can: then the parser reports it.
  if (run.code !== 0 && !run.stdout.trim()) {
    // The debug log fills the standard error: the reason is the first line outside it.
    const why = stderrMessage(run.stderr) || 'no output';
    throw new Error(`Claude Code exited with ${run.signal ?? `code ${run.code}`}: ${why}`);
  }
  return readUsage(run.stdout, run.stderr, run.endedAt);
}

/** What a window's line says: its usage %, and its reset time as printed, null if none is. */
export interface WindowLine {
  used: number;
  resets: string | null;
}

/** A window's line, e.g. `Current session: 4% used · resets Dec 4, 7:10pm (UTC)`. */
function windowLine(text: string, label: RegExp): WindowLine | null {
  const re = new RegExp(
    String.raw`^\s*${label.source}\s*:\s*(\d+(?:\.\d+)?)\s*%\s*used(?:.*?\bresets\s+(.+?))?\s*$`,
    'im',
  );
  const m = re.exec(text);
  return m ? { used: Number(m[1]), resets: m[2] ?? null } : null;
}

/** The line of each window in the text of the /usage report; null for one it does not give. */
export function windowLines(text: string): Record<WindowKey, WindowLine | null> {
  return {
    five_hour: windowLine(text, /Current session/),
    // The weekly limit for all models; a plan may list per-model weekly limits after it.
    seven_day: windowLine(text, /Current week \(all models\)/) ?? windowLine(text, /Current week/),
  };
}

/** Parses the text of the /usage report into the shape the display reads. Throws an Error. */
export function parseUsageText(text: string, now = Date.now()): UsageData {
  const lines = windowLines(text);
  if (!lines.five_hour && !lines.seven_day) {
    const why = firstLine(text) || '(empty)';
    throw new Error(`No plan usage in Claude Code's /usage: ${why}`);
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
 * in epoch ms; null if unreadable. The year is printed only when it is not the current one, e.g.
 * `Jan 1, 2027, 12am (Europe/Paris)`: without it, it is the one that puts the time closest to
 * `now`. Without a date, the time is the next one to come. Without a time zone, or with one that
 * is not an IANA name, the time is read in this process's zone: `claude` runs with the extension
 * host's environment, so it prints its times in that zone too.
 */
export function parseReset(s: string, now = Date.now()): number | null {
  const m =
    /^(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?,?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\s*(?:\(([^)]+)\))?$/i.exec(
      s.trim(),
    );
  if (!m) return null;
  const [, mon, day, year, hour, minute, ampm, zone] = m;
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
  if (year != null) return toEpoch(Number(year), mo, Number(day));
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

/** Epoch ms of a wall-clock time (month 0–11) in an IANA zone, or in this process's zone. */
export function zonedTime(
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

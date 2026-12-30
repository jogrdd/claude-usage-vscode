// Asks Claude Code for the plan usage, as JSON or else as the text of `/usage`, and reads its
// answer: no `vscode` import, so it can be unit-tested with plain Node.
import type { FormatCheck } from './formatCheck';
import type { UsageData, UsageWindowData, WindowKey } from './usage';

/**
 * What every request passes to Claude Code. It adds DEBUG_LOG_ARG after its arguments, until Claude
 * Code refuses it.
 * - `--no-session-persistence`: no session is added to the user's history at each poll.
 * - `--strict-mcp-config`: the user's MCP servers are not started.
 * - `disableAllHooks`: the user's SessionStart and SessionEnd hooks do not run at each poll.
 */
const COMMON_ARGS: readonly string[] = [
  '--no-session-persistence',
  '--strict-mcp-config',
  '--settings',
  '{"disableAllHooks":true}',
];

/**
 * Arguments that make Claude Code print its /usage report and exit. /usage is a local command:
 * it sends nothing to the model and costs no usage.
 */
export const USAGE_ARGS: readonly string[] = [
  '-p',
  '/usage',
  '--output-format',
  'json',
  ...COMMON_ARGS,
];

/**
 * Arguments that make Claude Code answer JSON_REQUEST, given on its standard input, and exit. Like
 * /usage, it sends nothing to the model. This is how the Agent SDK and the Claude Code extension
 * read the usage, through a method the SDK calls experimental: the text stays the fallback.
 */
export const JSON_ARGS: readonly string[] = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  ...COMMON_ARGS,
];

/** The request for the usage; `skip_behaviors` spares the scan of the user's past sessions. */
export const JSON_REQUEST =
  '{"type":"control_request","request_id":"usage","request":{"subtype":"get_usage","skip_behaviors":true}}';

/**
 * The debug log tells whether the report holds usage read just now or the last usage Claude Code
 * saved, which it prints the same way when it cannot reach the endpoint. A Claude Code that does
 * not know this option refuses to run: the request is made again without it, and the usage it
 * reads is unconfirmed.
 */
export const DEBUG_LOG_ARG = '--debug-to-stderr';

/** The arguments of a request for the usage, with or without the debug log, as JSON or text. */
export function usageArgs(debugLog: boolean, json = false): string[] {
  return [...(json ? JSON_ARGS : USAGE_ARGS), ...(debugLog ? [DEBUG_LOG_ARG] : [])];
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
  // The usage in the JSON answer, among much that the extension does not read.
  const usage = usageAnswer(run.stdout);
  if (usage) lines.push('', '--- Usage ---', ...shownUsage(usage));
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

/** The answer to JSON_REQUEST, in the parts the extension reads. */
interface UsageAnswer {
  rate_limits_available?: unknown;
  rate_limits?: unknown;
}

/** The message that answers JSON_REQUEST in the standard output; null if there is none. */
function controlResponse(
  stdout: string,
): { subtype?: string; error?: unknown; response?: unknown } | null {
  for (const line of stdout.split('\n')) {
    if (!line.trimStart().startsWith('{')) continue;
    try {
      const msg = JSON.parse(line) as { type?: string; response?: object } | null;
      if (msg?.type === 'control_response' && msg.response) return msg.response;
    } catch {
      /* not a message */
    }
  }
  return null;
}

/** The usage Claude Code gave as JSON; null if it gave none, such as when it printed text. */
export function usageAnswer(stdout: string): UsageAnswer | null {
  const answer = controlResponse(stdout);
  return answer?.subtype === 'success' && isObject(answer.response) ? answer.response : null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const WINDOW_KEYS: readonly WindowKey[] = ['five_hour', 'seven_day'];

/** The parts of an answer that the extension reads, one line each, as they were given. */
export function shownUsage({ rate_limits: limits }: UsageAnswer): string[] {
  if (!isObject(limits)) return [`rate_limits: ${JSON.stringify(limits)}`];
  return [
    ...WINDOW_KEYS.map((key) => {
      const w = limits[key];
      const shown = isObject(w) ? { utilization: w.utilization, resets_at: w.resets_at } : w;
      return `${key}: ${JSON.stringify(shown)}`;
    }),
    `read at: ${JSON.stringify(readAt(limits)?.toISOString())}`,
  ];
}

/** When the server gave the usage, which an answer may hold; null if it does not. */
function readAt(limits: Record<string, unknown>): Date | null {
  const breakdown = limits.seven_day_breakdown;
  const at = isObject(breakdown) && typeof breakdown.as_of === 'string' ? breakdown.as_of : '';
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The JSON answer gives no usage the extension can read: the text may. `unsupported` says that
 * Claude Code does not know the request.
 */
export class JsonUnreadableError extends Error {
  readonly unsupported: boolean;

  constructor(message: string, unsupported = false) {
    super(message);
    this.unsupported = unsupported;
  }
}

/**
 * The usage in the `rate_limits` of an answer. Throws a JsonUnreadableError when a window is not
 * as expected, unlike one the plan lacks, which is null.
 */
export function parseUsageJson(limits: unknown): UsageData {
  if (!isObject(limits)) throw new JsonUnreadableError('no rate_limits');
  const data: UsageData = {};
  for (const key of WINDOW_KEYS) {
    const w = limits[key];
    if (w === null) continue;
    if (!isObject(w) || typeof w.utilization !== 'number' || !('resets_at' in w))
      throw new JsonUnreadableError(`${key} not readable`);
    const read: UsageWindowData = { utilization: w.utilization, resets_at: null };
    if (w.resets_at !== null) {
      const reset = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN;
      if (Number.isNaN(reset)) throw new JsonUnreadableError(`reset of ${key} not readable`);
      // To the minute, as in the text: the server's resets may fall a fraction of a second off.
      read.resets_at = new Date(Math.round(reset / 60_000) * 60_000).toISOString();
    }
    data[key] = read;
  }
  if (!Object.keys(data).length) throw new JsonUnreadableError('no window');
  return data;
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

/** A run whose JSON gave no usage, before the request ran again for the text. */
export interface UnreadRun extends RefusedRun {
  /** Why it gave none. */
  error: string;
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
  /** The run that asked for JSON, when it gave no usage. */
  unread?: UnreadRun;
  /** Whether what it printed has the formats the extension reads, once checked. */
  format?: FormatCheck;
}

/** Runs `bin` with `args`, `input` on its standard input; rejects only if it cannot be started. */
export type UsageRunner = (
  bin: string,
  args: readonly string[],
  input?: string,
) => Promise<ClaudeRun>;

/** What one run gave. */
type RunResult = Omit<Attempt, 'startedAt' | 'refused' | 'unread' | 'format'>;

const withoutEnd = ({ code, signal, stdout, stderr }: ClaudeRun): Omit<ClaudeRun, 'endedAt'> => ({
  code,
  signal,
  stdout,
  stderr,
});

/**
 * Makes the requests for the usage: as JSON, then as text when the JSON gives none. Once Claude
 * Code has refused DEBUG_LOG_ARG or said that it does not know the JSON request, every later
 * request goes without: this lasts as long as the object, which the extension builds once per
 * window, so a reload or a restart tries them again.
 */
export class UsageRequester {
  private debugLogRefused = false;
  private readonly runner: UsageRunner;
  private readonly now: () => number;
  private json: boolean;

  /** `json` false asks for the text only. */
  constructor(runner: UsageRunner, now: () => number = Date.now, json = true) {
    this.runner = runner;
    this.now = now;
    this.json = json;
  }

  /** Asks `bin` for the usage. */
  async attempt(bin: string): Promise<Attempt> {
    const startedAt = this.now();
    const earlier: Pick<Attempt, 'refused' | 'unread'> = {};
    if (this.json) {
      const { unreadable, ...result } = await this.runWithLog(bin, true, earlier);
      if (!unreadable || !result.run) return { startedAt, ...result, ...earlier };
      if (unreadable.unsupported) this.json = false;
      const { command, run } = result;
      earlier.unread = { command, run: withoutEnd(run), error: unreadable.message };
    }
    // The runs before it are known once it ends.
    const text = await this.runWithLog(bin, false, earlier);
    return { startedAt, ...text, ...earlier };
  }

  /** Runs `bin` with the debug log unless it was refused, and without it then. */
  private async runWithLog(
    bin: string,
    json: boolean,
    earlier: Pick<Attempt, 'refused'>,
  ): Promise<RunResult & { unreadable?: JsonUnreadableError }> {
    if (!this.debugLogRefused) {
      const first = await this.runOnce(bin, true, json);
      if (!first.run || !refusesDebugLog(first.run)) return first;
      this.debugLogRefused = true;
      earlier.refused = { command: first.command, run: withoutEnd(first.run) };
    }
    return this.runOnce(bin, false, json);
  }

  /** One run and what came of it; never rejects. */
  private async runOnce(
    bin: string,
    debugLog: boolean,
    json: boolean,
  ): Promise<RunResult & { unreadable?: JsonUnreadableError }> {
    const args = usageArgs(debugLog, json);
    const input = json ? JSON_REQUEST : undefined;
    const command = (input ? `echo '${input}' | ` : '') + commandLine(bin, args);
    let run: ClaudeRun | undefined;
    try {
      run = await this.runner(bin, args, input);
      return { endedAt: run.endedAt, command, run, outcome: usageFrom(run, json) };
    } catch (e) {
      const failed = { endedAt: run?.endedAt ?? this.now(), command, run, outcome: failureFrom(e) };
      return e instanceof JsonUnreadableError ? { ...failed, unreadable: e } : failed;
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
  const log = refreshedLog(stderr, endedAt);
  return reading(parseUsageText(text, endedAt), log, endedAt);
}

/**
 * Reads the usage from the JSON answer of `claude` and when it ended. Throws as readUsage() does,
 * or a JsonUnreadableError when the text is to be asked for instead.
 */
export function readUsageJson(stdout: string, stderr: string, endedAt: number): Reading {
  const answer = usageAnswer(stdout);
  if (!answer) {
    const error = controlResponse(stdout)?.error;
    if (typeof error !== 'string') throw new JsonUnreadableError('no answer');
    throw new JsonUnreadableError(error, /unsupported/i.test(error));
  }
  // Signed out, or an API key login: the text says which.
  if (answer.rate_limits_available !== true) throw new JsonUnreadableError('no plan limits');
  const log = refreshedLog(stderr, endedAt);
  const data = parseUsageJson(answer.rate_limits);
  const at = isObject(answer.rate_limits) ? readAt(answer.rate_limits) : null;
  // When the log does not tell, the answer may: like a snapshot, it was read some time before.
  if (log.kind !== 'unconfirmed' || !at) return reading(data, log, endedAt);
  const ageSeconds = Math.max(0, Math.round((endedAt - at.getTime()) / 1000));
  return reading(data, { kind: 'snapshot', ageSeconds }, endedAt);
}

/** What the debug log says of a usage that was refreshed. Throws an Error when it was not. */
function refreshedLog(stderr: string, endedAt: number): Pick<Reading, 'kind' | 'ageSeconds'> {
  const { kind, ageSeconds } = classifyLog(stderr);
  if (kind !== 'failed') return { kind, ageSeconds };
  const limit = rateLimit(stderr);
  if (!limit) throw new Error('Claude Code could not refresh the usage.');
  const { waitSeconds } = limit;
  throw new RateLimitedError(waitSeconds == null ? null : endedAt + waitSeconds * 1000);
}

/** The reading of `data`. Throws a ResetPassedError when every window is past its reset time. */
function reading(
  data: UsageData,
  { kind, ageSeconds }: Pick<Reading, 'kind' | 'ageSeconds'>,
  endedAt: number,
): Reading {
  const present = WINDOW_NAMES.filter(([key]) => data[key]);
  const passed = present.filter(([key]) => {
    const reset = data[key]?.resets_at;
    return reset != null && Date.parse(reset) < endedAt - STALE_RESET_MARGIN_MS;
  });
  if (passed.length && passed.length === present.length)
    throw new ResetPassedError(passed.map(([key]) => key));
  return {
    data,
    fetchedAt: endedAt - (ageSeconds ?? 0) * 1000,
    kind,
    ageSeconds,
    resetPassed: passed[0]?.[0] ?? null,
  };
}

/**
 * The usage in what a run of `claude` printed, asked for as JSON or as text. Throws an Error that
 * says why there is none.
 */
export function usageFrom(run: ClaudeRun, json = false): Reading {
  // The timeout kills the process with SIGTERM.
  if (run.signal === 'SIGTERM') throw new Error('Claude Code /usage timed out.');
  if (json) return readUsageJson(run.stdout, run.stderr, run.endedAt);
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

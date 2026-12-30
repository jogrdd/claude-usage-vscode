// The test proxy of the Extension Development Host: it answers the extension's /usage requests
// with a chosen scenario instead of running `claude`. No `vscode` import, so it can be
// unit-tested with plain Node.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { zonedTime } from './cliUsage.ts';
import type { ClaudeRun } from './cliUsage.ts';
import { writeAtomic } from './atomicFile.ts';

/** The scenarios the proxy can answer with, in the order they are offered. */
export const SCENARIOS = [
  { id: 'success', label: 'Simulated success', detail: 'A report the endpoint answered just now' },
  { id: 'passthrough', label: 'Passthrough', detail: 'The real claude, as without the proxy' },
  {
    id: 'snapshot',
    label: 'Snapshot',
    detail: 'A report another Claude Code process read 37 s before',
  },
  {
    id: 'snapshotNoAge',
    label: 'Snapshot without age',
    detail: 'A report read by another process, its age not given',
  },
  {
    id: 'endpointFailed',
    label: 'Endpoint failed',
    detail: 'A success result with the last usage saved: the endpoint could not be reached',
  },
  {
    id: 'rateLimited',
    label: 'Rate limited',
    detail:
      'The endpoint refused the request, not to be asked again for 60 s: the last usage saved',
  },
  {
    id: 'noUsage',
    label: 'Answer without usage',
    detail: 'The endpoint answered, without usage: the last usage saved',
  },
  {
    id: 'silentLog',
    label: 'Silent log',
    detail: 'A report whose debug log does not tell whether it is fresh',
  },
  {
    id: 'formatChanged',
    label: 'Format changed',
    detail:
      'JSON with other names, then a report with reset times and a log worded in an unknown way',
  },
  {
    id: 'textOnly',
    label: 'Text only',
    detail: 'Does not know the request for JSON; asked for the text, a report read just now',
  },
  {
    id: 'oldClaude',
    label: 'Old Claude Code',
    detail:
      'Refuses --debug-to-stderr and the request for JSON; without them, a report with no log',
  },
  { id: 'signedOut', label: 'Signed out', detail: 'An error result: Invalid API key' },
  { id: 'timedOut', label: 'Timed out', detail: 'Killed by the timeout' },
  { id: 'notFound', label: 'Not found', detail: 'Fails as when claude is missing' },
  { id: 'custom', label: 'Custom', detail: 'The output read from two files at each call' },
] as const;

export type ScenarioId = (typeof SCENARIOS)[number]['id'];

/** The label of a scenario, as the quick pick and the tooltip show it. */
export function scenarioLabel(id: ScenarioId): string {
  return SCENARIOS.find((s) => s.id === id)?.label ?? id;
}

/** What the proxy answers with, shared by the windows of the development host. */
export interface ProxySettings {
  scenario: ScenarioId;
  /** Usage % of each window; null for the weekly default. */
  sessionUsed: number;
  weeklyUsed: number | null;
  /**
   * Reset time of each window (epoch ms); `none` for a session that has not started, null for the
   * weekly default.
   */
  sessionReset: number | 'none';
  weeklyReset: number | null;
  /** Seconds between usage requests, except in passthrough; null for the default. */
  pollSeconds: number | null;
  /** When the testing environment was last reset: every window starts over when it changes. */
  resetAt: string | null;
}

export const DEFAULT_SETTINGS: ProxySettings = {
  scenario: 'success',
  sessionUsed: 0,
  weeklyUsed: null,
  sessionReset: 'none',
  weeklyReset: null,
  pollSeconds: null,
  resetAt: null,
};

const DEFAULT_POLL_SECONDS = 20;
const MIN_POLL_SECONDS = 10;

/** The files the proxy reads, in the development host's shared folder. */
export const SETTINGS_FILE = 'test-proxy.json';
export const CUSTOM_STDOUT = 'custom-scenario.stdout';
export const CUSTOM_STDERR = 'custom-scenario.stderr';

export const settingsFile = (dir: string): string => path.join(dir, SETTINGS_FILE);

/** The settings in `dir`; the default of each one missing or invalid. */
export function readSettings(dir: string): ProxySettings {
  let f: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(fs.readFileSync(settingsFile(dir), 'utf8'));
    if (typeof v !== 'object' || v === null) return { ...DEFAULT_SETTINGS };
    f = v as Record<string, unknown>;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
  const percent = (v: unknown) =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100 ? v : null;
  const time = (v: unknown) =>
    typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null;
  const scenario = SCENARIOS.find((s) => s.id === f.scenario)?.id;
  return {
    scenario: scenario ?? DEFAULT_SETTINGS.scenario,
    sessionUsed: percent(f.sessionUsed) ?? DEFAULT_SETTINGS.sessionUsed,
    weeklyUsed: percent(f.weeklyUsed),
    sessionReset: time(f.sessionReset) ?? DEFAULT_SETTINGS.sessionReset,
    weeklyReset: time(f.weeklyReset),
    pollSeconds:
      typeof f.pollSeconds === 'number' &&
      Number.isInteger(f.pollSeconds) &&
      f.pollSeconds >= MIN_POLL_SECONDS
        ? f.pollSeconds
        : null,
    resetAt: typeof f.resetAt === 'string' ? f.resetAt : null,
  };
}

/** Writes the settings in `dir`, times as ISO 8601 in UTC. */
export function writeSettings(dir: string, s: ProxySettings): void {
  const iso = (t: number | null) => (t == null ? null : new Date(t).toISOString());
  const file = {
    ...s,
    sessionReset: s.sessionReset === 'none' ? 'none' : iso(s.sessionReset),
    weeklyReset: iso(s.weeklyReset),
  };
  writeAtomic(settingsFile(dir), JSON.stringify(file, null, 2));
}

const SESSION_MS = 5 * 3600_000;

/**
 * The settings after a command's `change` at `now`, keeping the session coherent: a session that
 * has not started has used 0 %, and setting its usage starts it, its reset 5 hours later.
 */
export function changeSettings(
  s: ProxySettings,
  change: Partial<ProxySettings>,
  now: number,
): ProxySettings {
  const next = { ...s, ...change };
  if (change.sessionReset === 'none') next.sessionUsed = 0;
  else if ('sessionUsed' in change && next.sessionReset === 'none')
    next.sessionReset = now + SESSION_MS;
  return next;
}

/**
 * The seconds between usage requests the proxy sets; null in passthrough, where the extension's
 * own setting applies as in use.
 */
export function proxyPollSeconds(s: ProxySettings): number | null {
  return s.scenario === 'passthrough' ? null : (s.pollSeconds ?? DEFAULT_POLL_SECONDS);
}

/** Each answer but passthrough comes this long after the call, `random` being 0–1. */
export function answerDelay(random: number): number {
  return 500 + random * 1000;
}

const DEFAULT_WEEKLY_USED = 6;
const DEFAULT_WEEKLY_RESET_MS = 4 * 86400_000;

/**
 * A time as /usage prints it at `now`, cut to the minute: `Dec 4, 7:10pm (UTC)`,
 * `Dec 10, 11pm (UTC)`, or `Jan 1, 2027, 12am (UTC)` when its year is not the current one.
 */
export function printedTime(epoch: number, zone: string, now: number): string {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const read = (at: number) => {
    const parts = format.formatToParts(new Date(at));
    return (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  };
  const get = read(epoch);
  const year = get('year') === read(now)('year') ? '' : `, ${get('year')}`;
  const minute = get('minute') === '00' ? '' : `:${get('minute')}`;
  return `${get('month')} ${get('day')}${year}, ${get('hour')}${minute}${get('dayPeriod').toLowerCase()} (${zone})`;
}

/**
 * The /usage report for a call at `callAt`, its times printed in `zone`. A session without a
 * reset, one that has not started, prints none.
 */
export function simulatedReport(s: ProxySettings, callAt: number, zone: string): string {
  const weeklyReset = s.weeklyReset ?? callAt + DEFAULT_WEEKLY_RESET_MS;
  const resets = (t: number | 'none') =>
    t === 'none' ? '' : ` · resets ${printedTime(t, zone, callAt)}`;
  return [
    'You are currently using your subscription to power your Claude Code usage',
    '',
    `Current session: ${s.sessionUsed}% used${resets(s.sessionReset)}`,
    `Current week (all models): ${s.weeklyUsed ?? DEFAULT_WEEKLY_USED}% used${resets(weeklyReset)}`,
  ].join('\n');
}

const answer = (response: object) =>
  JSON.stringify({ type: 'control_response', response: { request_id: 'usage', ...response } }) +
  '\n';

/** The answer to the request for JSON, with the usage of the report. */
export function simulatedAnswer(s: ProxySettings, callAt: number): string {
  const at = (t: number | 'none') => (t === 'none' ? null : new Date(t).toISOString());
  const rate_limits = {
    five_hour: { utilization: s.sessionUsed, resets_at: at(s.sessionReset) },
    seven_day: {
      utilization: s.weeklyUsed ?? DEFAULT_WEEKLY_USED,
      resets_at: at(s.weeklyReset ?? callAt + DEFAULT_WEEKLY_RESET_MS),
    },
  };
  return answer({
    subtype: 'success',
    response: { subscription_type: 'pro', rate_limits_available: true, rate_limits },
  });
}

const UNKNOWN_REQUEST = answer({
  subtype: 'error',
  error: 'Unsupported control request subtype: get_usage',
});

const NO_LIMITS = answer({
  subtype: 'success',
  response: { subscription_type: null, rate_limits_available: false, rate_limits: null },
});

/** What a scenario prints and how it ends; the caller adds when it ends. */
export type ProxyRun = Omit<ClaudeRun, 'endedAt'>;

/** The scenarios the proxy answers itself: passthrough runs `claude`, not found fails to. */
export type SimulatedScenario = Exclude<ScenarioId, 'passthrough' | 'notFound'>;

const FRESH_LINE = 'fetchUtilization: 200 after 1 attempt(s)';

/** Debug lines as Claude Code prints them on standard error, timed at the call. */
function debugLog(callAt: number, lines: readonly string[]): string {
  const at = new Date(callAt).toISOString();
  return ['Loaded settings', 'Running local command /usage', ...lines]
    .map((l) => `${at} [DEBUG] ${l}\n`)
    .join('');
}

const result = (text: string, isError = false) =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: isError, result: text }) + '\n';

/** The output of the custom scenario: each file as is; both are needed for exit code 0. */
export function customRun(dir: string): ProxyRun {
  const read = (name: string) => {
    try {
      return fs.readFileSync(path.join(dir, name), 'utf8');
    } catch {
      return null;
    }
  };
  const stdout = read(CUSTOM_STDOUT);
  const stderr = read(CUSTOM_STDERR);
  return {
    code: stdout != null && stderr != null ? 0 : 1,
    signal: null,
    stdout: stdout ?? '',
    stderr: stderr ?? '',
  };
}

/**
 * What `claude` would print for a call at `callAt` in `scenario`, with the values of `s` and
 * report times printed in `zone`; the custom scenario reads its files in `dir`. `withDebugLog`
 * says whether the call asked for the debug log: without it, as Claude Code, the answer has
 * nothing on standard error. `json` says whether it asked for JSON rather than the report.
 */
export function scenarioRun(
  scenario: SimulatedScenario,
  s: ProxySettings,
  callAt: number,
  zone: string,
  dir: string,
  withDebugLog: boolean,
  json = false,
): ProxyRun {
  const run = loggedRun(scenario, s, callAt, zone, dir, withDebugLog, json);
  return withDebugLog ? run : { ...run, stderr: '' };
}

/** What `claude` would print for the call, as scenarioRun() says, debug log included. */
function loggedRun(
  scenario: SimulatedScenario,
  s: ProxySettings,
  callAt: number,
  zone: string,
  dir: string,
  withDebugLog: boolean,
  json: boolean,
): ProxyRun {
  const print = (stdout: string, ...lines: string[]): ProxyRun => ({
    code: 0,
    signal: null,
    stdout,
    stderr: debugLog(callAt, lines),
  });
  const report = (...lines: string[]): ProxyRun =>
    print(json ? simulatedAnswer(s, callAt) : result(simulatedReport(s, callAt, zone)), ...lines);
  switch (scenario) {
    case 'success':
      return report(FRESH_LINE);
    case 'snapshot':
      return report('Usage read answered from a snapshot 37s old; endpoint not asked');
    case 'snapshotNoAge':
      return report('Usage read answered from a snapshot; endpoint not asked');
    case 'endpointFailed':
      return report('Failed to load usage data: connect ECONNREFUSED 127.0.0.1:9');
    case 'rateLimited':
      return report(
        'fetchUtilization: 429 remembered for this bearer; not asking again for 60s',
        'Failed to load usage data: Request failed with status code 429',
      );
    case 'noUsage':
      return report(
        FRESH_LINE,
        'Usage fetch returned a fieldless or non-object body (in-band error)',
      );
    case 'silentLog':
      return report();
    case 'formatChanged': {
      const run = report('Plan usage loaded from /api/oauth/usage');
      const stdout = json
        ? run.stdout.replaceAll('utilization', 'used')
        : run.stdout.replaceAll(/\bresets [^\\"]+/g, 'resets in 3 h 12 min');
      return { ...run, stdout };
    }
    case 'textOnly':
      return json ? print(UNKNOWN_REQUEST) : report(FRESH_LINE);
    case 'oldClaude':
      // It stops while reading its arguments, before writing any debug line.
      if (withDebugLog)
        return {
          code: 1,
          signal: null,
          stdout: '',
          stderr: "error: unknown option '--debug-to-stderr'\n",
        };
      return json ? print(UNKNOWN_REQUEST) : report();
    case 'signedOut':
      if (json) return print(NO_LIMITS);
      return {
        code: 1,
        signal: null,
        stdout: result('Invalid API key · Please run /login', true),
        stderr: debugLog(callAt, []),
      };
    case 'timedOut':
      return { code: null, signal: 'SIGTERM', stdout: '', stderr: debugLog(callAt, []) };
    case 'custom':
      return customRun(dir);
  }
}

/** A value typed in an input box: what it means, or why it is refused. */
export type Parsed<T> = { value: T } | { error: string };

/** A usage % typed by the user: a whole number from 0 to 100; empty for the default (null). */
export function parsePercent(text: string): Parsed<number | null> {
  const t = text.trim();
  if (!t) return { value: null };
  if (!/^\d+$/.test(t) || Number(t) > 100)
    return { error: 'A whole number from 0 to 100, or empty for the default.' };
  return { value: Number(t) };
}

/** A poll interval typed by the user: whole seconds, 10 or more; empty for the default (null). */
export function parsePollSeconds(text: string): Parsed<number | null> {
  const t = text.trim();
  if (!t) return { value: null };
  if (!/^\d+$/.test(t) || Number(t) < MIN_POLL_SECONDS)
    return { error: `Whole seconds, ${MIN_POLL_SECONDS} or more, or empty for the default.` };
  return { value: Number(t) };
}

/**
 * A reset time typed by the user, as epoch ms: a date and time `YYYY-MM-DD HH:MM` in `zone`, or
 * an offset from `now` such as `+2h10` (a bare number after the hours means minutes), `-10m` or
 * `+1d`; `none` when `allowNone`; empty for the default (null).
 */
export function parseResetInput(
  text: string,
  now: number,
  zone: string,
  allowNone: boolean,
): Parsed<number | 'none' | null> {
  const t = text.trim();
  if (!t) return { value: null };
  if (allowNone && t.toLowerCase() === 'none') return { value: 'none' };

  const off = /^([+-])(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)(m)?)?$/i.exec(t);
  if (off) {
    const [, sign, d, h, m, unit] = off;
    // A bare number is minutes only after the hours.
    if ((d ?? h ?? m) != null && (m == null || unit != null || h != null)) {
      const ms = ((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(m ?? 0)) * 60_000;
      return { value: now + (sign === '-' ? -ms : ms) };
    }
  }

  const date = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(t);
  if (date) {
    const [y, mo, d, h, min] = date.slice(1).map(Number);
    const dayExists = new Date(Date.UTC(y, mo - 1, d)).getUTCDate() === d;
    if (mo >= 1 && mo <= 12 && dayExists && h <= 23 && min <= 59)
      return { value: zonedTime(y, mo - 1, d, h, min, zone) };
  }

  return {
    error: `A date and time (YYYY-MM-DD HH:MM), an offset such as +2h10 or -10m${allowNone ? ', none' : ''}, or empty for the default.`,
  };
}

/** A reset time as the input box shows it back: `YYYY-MM-DD HH:MM` in `zone`, `none`, or empty. */
export function resetInputText(v: number | 'none' | null, zone: string): string {
  if (v == null || v === 'none') return v ?? '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(v));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

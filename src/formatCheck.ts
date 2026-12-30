// Detects that Claude Code changed the texts the extension reads, which are meant for people and
// documented nowhere, and writes the bug report about it. No `vscode` import: unit-tested in
// plain Node.
import {
  DEBUG_LOG_ARG,
  classifyLog,
  isDebugLine,
  parseReset,
  parseUsageJson,
  readUsageJson,
  resultMessage,
  shownUsage,
  stderrMessage,
  usageAnswer,
  windowLines,
} from './cliUsage.ts';
import type { Attempt } from './cliUsage.ts';
import { WINDOWS } from './usage.ts';
import type { UsageData, WindowKey } from './usage.ts';

/** What can no longer be read, with the words that name it in the alert and the report. */
export const FORMAT_CODES = {
  'session-line': '5-hour session usage not readable',
  'week-line': 'weekly usage not readable',
  'session-reset': '5-hour reset time not readable',
  'week-reset': 'weekly reset time not readable',
  freshness: 'debug log no longer tells how fresh the usage is',
  'debug-option': 'debug log option refused',
  output: 'answer not readable as JSON',
  options: 'an option of the command refused',
  binary: 'claude missing from the Claude Code extension',
} as const;

export type FormatCode = keyof typeof FORMAT_CODES;

/**
 * Something the extension could not read. When it is not `certain`, another cause is possible,
 * so it takes several requests in a row to raise the alert.
 */
export interface FormatIssue {
  code: FormatCode;
  certain: boolean;
}

/** What one request tells of the formats. */
export interface FormatCheck {
  /** The version of Claude Code; null when unknown. */
  version: string | null;
  issues: FormatIssue[];
  /** Claude Code answered: what is not in `issues` was readable. */
  answered: boolean;
}

/** What the last requests tell of the formats, shared by the windows. */
export interface FormatState {
  version: string | null;
  /** Requests in a row that could not read each thing; a certain issue counts for enough. */
  counts: Partial<Record<FormatCode, number>>;
}

/** Requests in a row with an uncertain issue before the alert shows. */
export const ALERT_AFTER = 3;

/** The oldest Claude Code whose debug log and options are known to be the ones expected. */
const KNOWN_SINCE = [2, 1, 337];

/** Whether `version` is older than KNOWN_SINCE; false when it is unknown. */
export function isOldVersion(version: string | null): boolean {
  const parts = version
    ?.match(/^(\d+)\.(\d+)\.(\d+)/)
    ?.slice(1)
    .map(Number);
  if (!parts) return false;
  const i = parts.findIndex((n, j) => n !== KNOWN_SINCE[j]);
  return i >= 0 && parts[i] < KNOWN_SINCE[i];
}

/** The part of the report about the plan's limits, before what contributes to the usage. */
const limitsPart = (text: string): string => text.split(/^\s*What's contributing/im)[0];

/**
 * The lines of a report that give a limit, whatever their wording: a % and the name of a period.
 * The lists of what contributes to the usage start with their % or with "Top", and name the
 * user's skills and MCP servers: they are left out even when their heading is not recognized.
 */
export function limitLines(text: string): string[] {
  return limitsPart(text)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /%/.test(l) && /session|week|hour|day|\b5\s?h\b/i.test(l))
    .filter((l) => !/^(?:\d+(?:\.\d+)?\s*%|top\b)/i.test(l));
}

const CODES: Record<WindowKey, { line: FormatCode; reset: FormatCode }> = {
  five_hour: { line: 'session-line', reset: 'session-reset' },
  seven_day: { line: 'week-line', reset: 'week-reset' },
};

/** A reset time further than its window's length by more than this was misread. */
const RESET_MARGIN_MS = 60 * 60_000;

const isTooFar = (reset: number, seconds: number, now: number): boolean =>
  reset - now > seconds * 1000 + RESET_MARGIN_MS;

/**
 * What the report's text no longer gives. A plan may lack a limit, so a missing window is an
 * issue only when a line that gives a limit is not one of those known.
 */
function textIssues(text: string, now: number): FormatIssue[] {
  const lines = windowLines(text);
  const known = /^(?:Current session|Current week(?: \([^)]*\))?)\s*:\s*\d+(?:\.\d+)?\s*%\s*used/i;
  const others = limitLines(text).filter((l) => !known.test(l) || !/used\s*$|\bresets\s/i.test(l));
  const issues: FormatIssue[] = [];
  for (const { key, seconds } of WINDOWS) {
    const line = lines[key];
    if (!line) {
      // An unknown line that names the other window is not about this one.
      const session = /session|hour|\b5\s?h\b/i;
      const about = others.filter((l) =>
        key === 'five_hour' ? session.test(l) : !session.test(l),
      );
      if (about.length) issues.push({ code: CODES[key].line, certain: true });
    } else if (line.resets) {
      const reset = parseReset(line.resets, now);
      if (reset == null) issues.push({ code: CODES[key].reset, certain: true });
      else if (isTooFar(reset, seconds, now))
        issues.push({ code: CODES[key].reset, certain: false });
    } else if (line.used > 0) issues.push({ code: CODES[key].reset, certain: false });
  }
  return issues;
}

/** What the usage read from JSON says that cannot be right: its other formats fail its reading. */
function jsonIssues(limits: unknown, now: number): FormatIssue[] {
  let data: UsageData;
  try {
    data = parseUsageJson(limits);
  } catch {
    // The text is then asked for, unless the usage could not be refreshed.
    return [];
  }
  return WINDOWS.filter(({ key, seconds }) => {
    const w = data[key];
    if (!w) return false;
    return w.resets_at
      ? isTooFar(Date.parse(w.resets_at), seconds, now)
      : Number(w.utilization) > 0;
  }).map(({ key }) => ({ code: CODES[key].reset, certain: false }));
}

/** Whether neither the debug log nor the answer tells how fresh the usage given as JSON is. */
function isUndated(run: { stdout: string; stderr: string }, endedAt: number): boolean {
  try {
    return readUsageJson(run.stdout, run.stderr, endedAt).kind === 'unconfirmed';
  } catch {
    return false;
  }
}

/** What a request's own run tells: an attempt, or its entry in the request log. */
export type CheckedRun = Pick<Attempt, 'command' | 'unread'> & {
  endedAt: number;
  run?: { code: number | null; signal: string | null; stdout: string; stderr: string };
};

/**
 * Checks what a request printed against the formats the extension reads. A failure that has
 * another cause (signed out, timed out, no network, rate limited) gives no issue.
 * `binaryMissing` says that the Claude Code extension is installed without its `claude`.
 */
export function checkFormat(
  { command, run, endedAt }: CheckedRun,
  version: string | null,
  binaryMissing = false,
): FormatCheck {
  const check = (issues: FormatIssue[], answered = false) => ({ version, issues, answered });
  if (!run) return check(binaryMissing ? [{ code: 'binary', certain: false }] : []);
  if (run.signal) return check([]);
  const old = isOldVersion(version);
  const answer = usageAnswer(run.stdout);
  if (answer) {
    const issues = jsonIssues(answer.rate_limits, endedAt);
    if (!old && isUndated(run, endedAt)) issues.push({ code: 'freshness', certain: false });
    return check(issues, true);
  }
  const msg = resultMessage(run.stdout);
  if (!msg) {
    if (run.code === 0) return check([{ code: 'output', certain: false }]);
    const refused = /unknown (?:option|argument|command)|unexpected argument/i.test(run.stderr);
    return check(refused && !old && !run.stdout.trim() ? [{ code: 'options', certain: true }] : []);
  }
  if (msg.is_error) return check([]);
  if (msg.subtype !== 'success' || typeof msg.result !== 'string')
    return check(run.code === 0 ? [{ code: 'output', certain: false }] : []);
  const issues = textIssues(msg.result, endedAt);
  if (!old) {
    if (!command.includes(DEBUG_LOG_ARG)) {
      // An unknown version may be an old one, which never had the option.
      if (version) issues.push({ code: 'debug-option', certain: false });
    } else if (classifyLog(run.stderr).kind === 'unconfirmed')
      issues.push({ code: 'freshness', certain: false });
  }
  return check(issues, true);
}

/**
 * The state after a request, from the one before it. An answer clears what it made readable; a
 * request without an answer tells nothing of it. Another version starts over. Undefined when
 * there is nothing to keep.
 */
export function nextFormat(
  prev: FormatState | undefined,
  { version, issues, answered }: FormatCheck,
): FormatState | undefined {
  // Its version may not even be known: it was not asked.
  if (!answered && !issues.length) return prev;
  const before = prev?.version === version ? prev.counts : {};
  const counts = answered ? {} : { ...before };
  for (const { code, certain } of issues)
    counts[code] = certain ? ALERT_AFTER : Math.min((before[code] ?? 0) + 1, ALERT_AFTER);
  return Object.keys(counts).length ? { version, counts } : undefined;
}

/** The `format` of a state file; undefined if there is none, or nothing in it is known. */
export function formatFromFile(v: unknown): FormatState | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const { version, counts } = v as { version?: unknown; counts?: unknown };
  if (typeof counts !== 'object' || counts === null) return undefined;
  const known = Object.entries(counts as Record<string, unknown>).filter(
    ([code, n]) => Object.hasOwn(FORMAT_CODES, code) && typeof n === 'number',
  );
  if (!known.length) return undefined;
  return {
    version: typeof version === 'string' ? version : null,
    counts: Object.fromEntries(known),
  };
}

/** What the alert is about, in the order of FORMAT_CODES; empty when there is none to show. */
export function alertCodes(state: FormatState | undefined): FormatCode[] {
  return (Object.keys(FORMAT_CODES) as FormatCode[]).filter(
    (code) => (state?.counts[code] ?? 0) >= ALERT_AFTER,
  );
}

/** What the report says of where the extension runs. */
export interface ReportContext {
  extensionVersion: string;
  claudeVersion: string | null;
  vscodeVersion: string;
  /** Such as `linux x64`, with the kind of remote window if any. */
  system: string;
  /** Names the user's folder and account, which the report hides. */
  home: string;
  userName: string;
}

const escapeRegExp = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** `s` without what may identify the user: their folder, name, addresses, identifiers, tokens. */
export function anonymize(s: string, { home, userName }: Pick<ReportContext, 'home' | 'userName'>) {
  let t = s
    .replace(/(?:\/var)?\/(?:home|Users)\/[^/\s'":]+/g, '~')
    .replace(/[a-z]:\\+Users\\+[^\\\s'":]+/gi, '~')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, '<id>')
    .replace(/[\w-]{32,}/g, '<id>');
  // A home elsewhere, after the usual ones, which it may be the end of (/var/home).
  if (home.length > 1) t = t.replaceAll(home, '~');
  // A shorter name would hide parts of ordinary words.
  if (userName.length >= 3)
    t = t.replace(new RegExp(`(?<!\\w)${escapeRegExp(userName)}(?!\\w)`, 'gi'), '<user>');
  return t;
}

const LINE_MAX = 240;
const LINES_MAX = 8;

/**
 * The lines of a run that the extension reads, and no others: Claude Code's output also names
 * folders, plugins, skills and MCP servers.
 */
function evidence({ run, unread }: CheckedRun): string[] {
  if (!run) return ['(Claude Code could not be started)'];
  const lines = [`Exit: ${run.signal ? `signal ${run.signal}` : `code ${run.code}`}`];
  if (unread) lines.push(`Usage as JSON: ${unread.error}`);
  const asked = usageAnswer((unread?.run ?? run).stdout);
  if (asked) lines.push(...shownUsage(asked));
  const msg = resultMessage(run.stdout);
  if (asked && !unread) lines.push('(no text asked for)');
  else if (!msg) lines.push(`Output: ${run.stdout.trim().split('\n')[0] || '(empty)'}`);
  else if (typeof msg.result !== 'string')
    lines.push(`Output keys: ${Object.keys(msg).join(', ')}`);
  else {
    const limits = limitLines(msg.result).slice(0, LINES_MAX);
    lines.push(...(limits.length ? limits : ['(no line gives a limit)']));
  }
  const message = stderrMessage(run.stderr);
  if (message) lines.push(`Error: ${message}`);
  const log = run.stderr
    .split('\n')
    .filter((l) => isDebugLine(l) && /utilization|usage (?:data|read|fetch)|\/usage\b/i.test(l));
  lines.push(...(log.length ? log.slice(0, LINES_MAX) : ['(no debug line about the usage)']));
  return lines;
}

/** The bug report: its title, and its text in Markdown. */
export interface FormatReport {
  title: string;
  body: string;
}

/** The start of every title, by which the reports already made are found. */
const TITLE_PREFIX = 'Format change';

/** The report about `codes`, empty when the user reports what was not detected, seen in `run`. */
export function formatReport(
  codes: readonly FormatCode[],
  run: CheckedRun | null,
  ctx: ReportContext,
): FormatReport {
  const claude = ctx.claudeVersion ? `Claude Code ${ctx.claudeVersion}` : 'Claude Code';
  const what = codes.length ? codes.map((c) => FORMAT_CODES[c]) : ['usage not read correctly'];
  const more = what.length > 1 ? ` (+${what.length - 1})` : '';
  const lines = (run ? evidence(run) : ['(no request recorded)'])
    .map((l) => anonymize(l, ctx))
    .map((l) => (l.length > LINE_MAX ? `${l.slice(0, LINE_MAX)}…` : l))
    // A fence in the output would end the block.
    .map((l) => l.replaceAll('```', "'''"));
  const body = [
    'Claude Usage can no longer read part of what Claude Code prints:',
    '',
    ...what.map((w) => `- ${w}`),
    '',
    `- Claude Usage: ${ctx.extensionVersion}`,
    `- Claude Code: ${ctx.claudeVersion ?? 'unknown'}`,
    `- VS Code: ${ctx.vscodeVersion}`,
    `- System: ${ctx.system}`,
    '',
    'What Claude Code printed about the usage:',
    '',
    '```text',
    ...lines,
    '```',
    '',
  ].join('\n');
  return { title: `${TITLE_PREFIX}, ${claude}: ${what[0]}${more}`, body };
}

/** GitHub refuses addresses that are too long, at a length it does not document. */
export const URL_MAX = 6000;

/**
 * The address of GitHub's new issue page, filled with the report; `issues` is the address of the
 * project's issues. A report too long loses the last lines Claude Code printed.
 */
export function newIssueUrl(issues: string, { title, body }: FormatReport): string {
  const url = (b: string) =>
    `${issues}/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(b)}`;
  const lines = body.split('\n');
  while (url(lines.join('\n')).length > URL_MAX) {
    const end = lines.lastIndexOf('```');
    if (end < 1 || lines[end - 1] === '```text') break;
    lines.splice(end - 1, 1);
  }
  return url(lines.join('\n'));
}

/** The address of the reports already made. */
export function reportedUrl(issues: string): string {
  return `${issues}?q=${encodeURIComponent(`is:issue in:title "${TITLE_PREFIX}"`)}`;
}

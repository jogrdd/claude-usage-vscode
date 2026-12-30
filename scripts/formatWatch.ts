// What the Format watch workflow looks for in a new version of Claude Code, and what it does with
// the one issue it keeps about it. No I/O, so it can be unit-tested.
import { isDebugLine, resultMessage, usageAnswer } from '../src/cliUsage.ts';

/** Something the extension reads that Claude Code may no longer give. */
export interface Finding {
  /** Stable: the issue is about a set of ids, whatever the version and the details. */
  id: string;
  summary: string;
  details?: string;
}

/**
 * The texts the extension looks for that Claude Code holds as they are. Their presence does not
 * prove that they are still printed, nor in the same place.
 */
export const TEXTS: readonly { id: string; text: string; use: string }[] = [
  { id: 'text-fresh', text: 'fetchUtilization: 200', use: 'debug log: usage read just now' },
  { id: 'text-snapshot', text: 'answered from a snapshot ', use: 'debug log: usage read before' },
  {
    id: 'text-snapshot-age',
    text: 's old; endpoint not asked',
    use: 'debug log: age of that usage',
  },
  { id: 'text-failed', text: 'Failed to load usage data', use: 'debug log: refresh failed' },
  {
    id: 'text-empty',
    text: 'fieldless or non-object body',
    use: 'debug log: answer without usage',
  },
  { id: 'text-wait', text: 'not asking again for ', use: 'debug log: wait after a rate limit' },
  { id: 'text-session', text: 'Current session', use: '/usage report: 5-hour session' },
  { id: 'text-week', text: 'Current week (all models)', use: '/usage report: weekly limit' },
];

/** The texts that `binary` no longer holds, in either encoding JavaScript engines store them. */
export function textFindings(binary: Buffer): Finding[] {
  const missing = TEXTS.filter(
    ({ text }) => !binary.includes(text) && !binary.includes(Buffer.from(text, 'utf16le')),
  );
  // Rather than all reworded at once, they are then stored in another way.
  if (missing.length === TEXTS.length)
    return [
      {
        id: 'texts-hidden',
        summary: 'None of the texts looked for is in the binary: this check may no longer work',
      },
    ];
  return missing.map(({ id, text, use }) => ({
    id,
    summary: `\`${text.trim()}\` not found (${use})`,
  }));
}

/** How a run of `claude` without any login ended and what it printed. */
export interface WatchedRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

const LINE_MAX = 300;

function runDetails({ code, stdout, stderr }: WatchedRun): string {
  const first = (s: string) => s.trim().split('\n')[0].slice(0, LINE_MAX) || '(empty)';
  const error = stderr.split('\n').find((l) => l.trim() && !isDebugLine(l)) ?? '';
  return [`Exit: code ${code}`, `Output: ${first(stdout)}`, `Error: ${first(error)}`].join('\n');
}

/**
 * What the answers to the extension's two requests lack. Without a login they hold no usage, but
 * show that Claude Code knows the options and the request, and how it wraps its answers.
 */
export function runFindings(json: WatchedRun, text: WatchedRun): Finding[] {
  const findings: Finding[] = [];
  if (typeof usageAnswer(json.stdout)?.rate_limits_available !== 'boolean')
    findings.push({
      id: 'json-request',
      summary: 'The request for the usage as JSON is not answered as expected',
      details: runDetails(json),
    });
  const report = resultMessage(text.stdout);
  if (report?.subtype !== 'success' || typeof report.result !== 'string')
    findings.push({
      id: 'text-request',
      summary: '`claude -p /usage` is not answered as expected',
      details: runDetails(text),
    });
  if (![json, text].every(({ stderr }) => stderr.split('\n').some(isDebugLine)))
    findings.push({ id: 'debug-log', summary: 'The debug log is missing or has another format' });
  return findings;
}

/**
 * A program that compiles only if the type the Agent SDK declares for the JSON answer, in `sdk`,
 * has what the extension reads.
 */
export const typeProbe = (sdk: string): string => `
import type { SDKControlGetUsageResponse as Answer } from ${JSON.stringify(sdk)};
type Limits = NonNullable<Answer['rate_limits']>;
type Window = { utilization: number | null; resets_at: string | null };
type IsAny<T> = 0 extends 1 & T ? true : false;
declare const answer: Answer;
declare const limits: Limits;
export const known: IsAny<Limits> = false;
export const available: boolean = answer.rate_limits_available;
export const session: Window | null | undefined = limits.five_hour;
export const week: Window | null | undefined = limits.seven_day;
`;

/** The errors of the compiler on the probe, which name its file, as a finding. */
export function typeFindings(errors: string): Finding[] {
  if (!errors.trim()) return [];
  return [
    {
      id: 'json-type',
      summary: 'The Agent SDK declares another type for the usage as JSON',
      details: errors.trim().split('\n').slice(0, 10).join('\n'),
    },
  ];
}

/** The label of the issue, by which it is found again. */
export const LABEL = 'format-watch';

const MARK = /<!-- format-watch: ([\w ,-]*) -->/;

/** The ids an issue is about, from the comment its text holds. */
export function issueIds(body: string): string[] {
  return MARK.exec(body)?.[1].split(', ').filter(Boolean) ?? [];
}

export interface IssueText {
  title: string;
  body: string;
}

export function issueText(version: string, findings: readonly Finding[]): IssueText {
  const more = findings.length > 1 ? ` (+${findings.length - 1})` : '';
  const ids = findings.map((f) => f.id).sort();
  const items = findings.map(({ summary, details }) =>
    details
      ? `- ${summary}\n\n  \`\`\`text\n${details.replace(/^/gm, '  ')}\n  \`\`\``
      : `- ${summary}`,
  );
  return {
    title: `Claude Code ${version}: ${findings[0]?.summary.replaceAll('`', '')}${more}`,
    body: [
      `The extension may no longer read part of what Claude Code ${version} gives:`,
      '',
      ...items,
      '',
      'This issue is updated when the list changes, and closed when nothing is left in it. Close it',
      'to ignore this list: another issue is opened only for something else.',
      '',
      `<!-- format-watch: ${ids.join(', ')} -->`,
      '',
    ].join('\n'),
  };
}

/** The last issue the workflow opened. */
export interface WatchIssue {
  body: string;
  open: boolean;
  /** Closed by the workflow itself, which found nothing any more, rather than by someone. */
  closedByWatch: boolean;
}

export type IssueAction = 'none' | 'create' | 'update' | 'reopen' | 'close';

/**
 * What to do with the last issue: there is never more than one open, and nothing is written while
 * the findings stay the same. Closed by someone, an issue covers its findings for good.
 */
export function issueAction(last: WatchIssue | null, findings: readonly Finding[]): IssueAction {
  if (!findings.length) return last?.open ? 'close' : 'none';
  if (!last) return 'create';
  const ids = findings.map((f) => f.id);
  const before = issueIds(last.body);
  const covered = ids.every((id) => before.includes(id));
  if (last.open) return covered && ids.length === before.length ? 'none' : 'update';
  if (!covered) return 'create';
  return last.closedByWatch ? 'reopen' : 'none';
}

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RequestLog, entryLine, entryText, runEntry } from '../src/requestLog.ts';
import type { LogEntry, RunEntry } from '../src/requestLog.ts';

const T = Date.parse('2026-12-06T15:18:07.400Z');
const report = 'Current session: 4% used · resets 6:18pm (UTC)\nCurrent week (all models): 6% used';
const stdout = JSON.stringify({ type: 'result', subtype: 'success', result: report });
const stderr = '2026-12-06T15:18:07.900Z [DEBUG] fetchUtilization: 200 after 1 attempt(s)\n';

const usage = {
  five_hour: { utilization: 4, resets_at: '2026-12-06T18:18:00.000Z' },
  seven_day: { utilization: 6, resets_at: null },
};

const success: RunEntry = {
  type: 'run',
  startedAt: T,
  endedAt: T + 900,
  command: 'claude -p /usage',
  outcome: {
    kind: 'fresh',
    ageSeconds: null,
    data: usage,
  },
  run: { code: 0, signal: null, stdout, stderr },
};

const failure: RunEntry = {
  type: 'run',
  startedAt: T,
  endedAt: T + 900,
  command: 'claude -p /usage',
  outcome: {
    kind: 'failed',
    error: "Claude Code exited with code 1: error: unknown option '--debug-to-stderr'",
  },
  run: { code: 1, signal: null, stdout: '', stderr: "error: unknown option '--debug-to-stderr'\n" },
};

/** The usage of a fresh answer whose 5-hour reset time has passed. */
const passedUsage = {
  five_hour: { utilization: 55, resets_at: '2026-12-06T15:00:00.000Z' },
  seven_day: { utilization: 33, resets_at: null },
};

const sessionPassed: RunEntry = {
  ...success,
  outcome: { kind: 'fresh', ageSeconds: null, data: passedUsage, resetPassed: 'five_hour' },
};

/** A request whose first run refused the debug log, and whose second read the usage without it. */
const UNKNOWN_OPTION = "error: unknown option '--debug-to-stderr'\n";
const retried: RunEntry = {
  type: 'run',
  startedAt: T,
  endedAt: T + 1500,
  command: 'claude -p /usage',
  outcome: { kind: 'unconfirmed', ageSeconds: null, data: usage },
  run: { code: 0, signal: null, stdout, stderr: '' },
  refused: {
    command: 'claude -p /usage --debug-to-stderr',
    run: { code: 1, signal: null, stdout: '', stderr: UNKNOWN_OPTION },
  },
};

const notFound: RunEntry = {
  type: 'run',
  startedAt: T,
  endedAt: T + 5,
  command: 'claude -p /usage',
  outcome: { kind: 'failed', error: 'Claude Code not found on the PATH.' },
};

describe('entryLine', () => {
  it('gives the time, outcome and usage of a request that read usage', () => {
    assert.equal(entryLine(success), '2026-12-06T15:18:07.400Z  fresh: 5h 4% · 7d 6%');
  });

  it('gives the age of a snapshot when known, and the windows the report has', () => {
    const outcome = {
      kind: 'snapshot' as const,
      ageSeconds: 37,
      data: { seven_day: { utilization: 6, resets_at: null } },
    };
    assert.equal(
      entryLine({ ...success, outcome }),
      '2026-12-06T15:18:07.400Z  snapshot 37 s old: 7d 6%',
    );
    assert.equal(
      entryLine({ ...success, outcome: { ...outcome, ageSeconds: null } }),
      '2026-12-06T15:18:07.400Z  snapshot: 7d 6%',
    );
    assert.equal(
      entryLine({ ...success, outcome: { ...outcome, kind: 'unconfirmed', ageSeconds: null } }),
      '2026-12-06T15:18:07.400Z  unconfirmed: 7d 6%',
    );
  });

  it('names the window whose reset time had passed after the usage', () => {
    assert.equal(
      entryLine(sessionPassed),
      '2026-12-06T15:18:07.400Z  fresh: 5h 55% · 7d 33% · 5-hour reset passed',
    );
    const weekly = { ...sessionPassed.outcome, resetPassed: 'seven_day' as const };
    assert.equal(
      entryLine({ ...sessionPassed, outcome: weekly }),
      '2026-12-06T15:18:07.400Z  fresh: 5h 55% · 7d 33% · weekly reset passed',
    );
  });

  it('gives the error of a failed request', () => {
    assert.equal(
      entryLine(notFound),
      '2026-12-06T15:18:07.400Z  failed: Claude Code not found on the PATH.',
    );
  });

  it('gives the reason a request was ignored', () => {
    assert.equal(
      entryLine({ type: 'ignored', at: T, reason: 'running' }),
      '2026-12-06T15:18:07.400Z  ignored: request already running',
    );
    assert.equal(
      entryLine({ type: 'ignored', at: T, reason: 'recent', requestAt: T - 5000 }),
      '2026-12-06T15:18:07.400Z  ignored: usage requested at 2026-12-06T15:18:02.400Z',
    );
  });
});

describe('entryText', () => {
  it('holds the times, command, usage, exit, report and both outputs of a success', () => {
    assert.equal(
      entryText(success),
      `Claude Usage asked Claude Code for the usage.

Started: 2026-12-06T15:18:07.400Z
Ended:   2026-12-06T15:18:08.300Z
Command: claude -p /usage
Outcome: fresh
Source:  text
5h:      4% used, resets 2026-12-06T18:18:00.000Z
7d:      6% used
Exit:    code 0

--- Report ---
${report}

--- Standard output ---
${stdout}

--- Standard error ---
${stderr}`,
    );
  });

  it('names the window whose reset time had passed on its own line, after the usage', () => {
    const text = entryText({ ...sessionPassed, run: undefined });
    assert.ok(
      text.endsWith(
        'Outcome: fresh\n' +
          '5h:      55% used, resets 2026-12-06T15:00:00.000Z\n' +
          '7d:      33% used\n' +
          'Note:    5-hour reset passed\n',
      ),
    );
  });

  it('holds the error and the outputs of a failure', () => {
    assert.equal(
      entryText(failure),
      `Claude Usage asked Claude Code for the usage.

Started: 2026-12-06T15:18:07.400Z
Ended:   2026-12-06T15:18:08.300Z
Command: claude -p /usage
Outcome: failed
Error:   Claude Code exited with code 1: error: unknown option '--debug-to-stderr'
Exit:    code 1

--- Standard output ---
(empty)

--- Standard error ---
error: unknown option '--debug-to-stderr'
`,
    );
  });

  it('has neither exit nor output when the command could not be started', () => {
    assert.equal(
      entryText(notFound),
      `Claude Usage asked Claude Code for the usage.

Started: 2026-12-06T15:18:07.400Z
Ended:   2026-12-06T15:18:07.405Z
Command: claude -p /usage
Outcome: failed
Error:   Claude Code not found on the PATH.
`,
    );
  });

  it('holds both runs of a request whose first run refused the debug log, in order', () => {
    assert.equal(
      entryText(retried),
      `Claude Usage asked Claude Code for the usage.

Started: 2026-12-06T15:18:07.400Z
Ended:   2026-12-06T15:18:08.900Z

Run 1, refused --debug-to-stderr
Command: claude -p /usage --debug-to-stderr
Exit:    code 1

--- Standard output ---
(empty)

--- Standard error ---
${UNKNOWN_OPTION}
Run 2, without --debug-to-stderr
Command: claude -p /usage
Outcome: unconfirmed
Source:  text
5h:      4% used, resets 2026-12-06T18:18:00.000Z
7d:      6% used
Exit:    code 0

--- Report ---
${report}

--- Standard output ---
${stdout}

--- Standard error ---
(empty)
`,
    );
  });

  it('names each run of a request asked for JSON then for the text', () => {
    const run = { code: 0, signal: null, stdout: '{}', stderr: '' };
    const unread = { command: 'claude -p --verbose', run, error: 'no answer' };
    const headings = (e: RunEntry) => entryText(e).match(/^Run .*/gm);
    assert.deepEqual(headings({ ...success, unread }), [
      'Run 1, no usage as JSON: no answer',
      'Run 2, as text',
    ]);
    assert.deepEqual(headings({ ...retried, unread }), [
      'Run 1, refused --debug-to-stderr',
      'Run 2, no usage as JSON: no answer',
      'Run 3, as text, without --debug-to-stderr',
    ]);
  });

  it('tells an answer as JSON from the text, and names none without an answer', () => {
    const json = JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', response: { rate_limits_available: true, rate_limits: {} } },
    });
    const source = (stdout: string) =>
      /^Source: .*/m.exec(
        entryText({ ...success, run: { code: 0, signal: null, stdout, stderr: '' } }),
      )?.[0];
    assert.equal(source(json), 'Source:  JSON');
    assert.equal(source(stdout), 'Source:  text');
    assert.equal(source(''), undefined);
  });

  it('holds the time and reason of an ignored request', () => {
    assert.equal(
      entryText({ type: 'ignored', at: T, reason: 'recent', requestAt: T - 5000 }),
      `Claude Usage made no request for the usage.

Time:    2026-12-06T15:18:07.400Z
Reason:  usage requested at 2026-12-06T15:18:02.400Z
`,
    );
  });
});

describe('runEntry', () => {
  it('keeps what the attempt read, ran and printed', () => {
    const run = { code: 0, signal: null, stdout, stderr, endedAt: T + 900 };
    assert.deepEqual(
      runEntry({
        startedAt: T,
        endedAt: T + 900,
        command: 'claude -p /usage',
        run,
        outcome: {
          data: usage,
          fetchedAt: T + 900,
          kind: 'fresh',
          ageSeconds: null,
          resetPassed: null,
        },
      }),
      success,
    );
  });

  it('keeps the window whose reset time had passed', () => {
    const run = { code: 0, signal: null, stdout, stderr, endedAt: T + 900 };
    const entry = runEntry({
      startedAt: T,
      endedAt: T + 900,
      command: 'claude -p /usage',
      run,
      outcome: {
        data: passedUsage,
        fetchedAt: T + 900,
        kind: 'fresh',
        ageSeconds: null,
        resetPassed: 'five_hour',
      },
    });
    assert.deepEqual(entry, sessionPassed);
  });

  it('keeps the run that refused the debug log', () => {
    const entry = runEntry({
      startedAt: T,
      endedAt: T + 1500,
      command: 'claude -p /usage',
      run: { code: 0, signal: null, stdout, stderr: '', endedAt: T + 1500 },
      outcome: {
        data: usage,
        fetchedAt: T + 1500,
        kind: 'unconfirmed',
        ageSeconds: null,
        resetPassed: null,
      },
      refused: {
        command: 'claude -p /usage --debug-to-stderr',
        run: { code: 1, signal: null, stdout: '', stderr: UNKNOWN_OPTION },
      },
    });
    assert.deepEqual(entry, retried);
  });

  it('keeps the error, and no run when the command could not be started', () => {
    const attempt = {
      startedAt: T,
      endedAt: T + 5,
      command: 'claude -p /usage',
      outcome: { error: 'Claude Code not found on the PATH.' },
    };
    assert.deepEqual(runEntry(attempt), notFound);
  });
});

describe('RequestLog', () => {
  let dir: string;
  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), 'claude-usage-')), 'request-log');
  });
  afterEach(() => rmSync(join(dir, '..'), { recursive: true, force: true }));

  const ignoredAt = (s: number): LogEntry => ({
    type: 'ignored',
    at: T + s * 1000,
    reason: 'running',
  });

  it('is empty before any entry, its folder missing', () => {
    assert.deepEqual(new RequestLog(dir).list(), []);
  });

  it('reads back each kind of entry, from another instance on the same folder', () => {
    const recent: LogEntry = { type: 'ignored', at: T + 3000, reason: 'recent', requestAt: T };
    const retriedLater = { ...retried, startedAt: T + 500, endedAt: T + 2000 };
    const log = new RequestLog(dir);
    log.add(success);
    log.add(retriedLater);
    log.add({ ...notFound, startedAt: T + 1000, endedAt: T + 1005 });
    log.add(recent);
    assert.deepEqual(new RequestLog(dir).list(), [
      recent,
      { ...notFound, startedAt: T + 1000, endedAt: T + 1005 },
      retriedLater,
      success,
    ]);
  });

  it('keeps the 10 newest entries, newest first, whatever the order they were added in', () => {
    const log = new RequestLog(dir);
    for (const s of [3, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12]) log.add(ignoredAt(s));
    assert.deepEqual(log.list(), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map(ignoredAt));
    assert.equal(readdirSync(dir).length, 10);
  });

  it('keeps entries of the same time apart', () => {
    const log = new RequestLog(dir);
    log.add(ignoredAt(0));
    log.add({ type: 'ignored', at: T, reason: 'recent', requestAt: T - 1000 });
    assert.equal(log.list().length, 2);
  });

  it('skips unreadable entries and temporary files', () => {
    const log = new RequestLog(dir);
    log.add(ignoredAt(1));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '2026-12-06T15-18-09.000Z-aaaa.json'), '{"type":');
    writeFileSync(
      join(dir, '2026-12-06T15-18-10.000Z-bbbb.json'),
      '{"type":"ignored","at":"later"}',
    );
    writeFileSync(join(dir, '2026-12-06T15-18-11.000Z-cccc.json.1a2b.tmp'), '{}');
    assert.deepEqual(log.list(), [ignoredAt(1)]);
  });

  it('writes its times as ISO 8601 in UTC', () => {
    new RequestLog(dir).add({ type: 'ignored', at: T, reason: 'recent', requestAt: T - 5000 });
    const [name] = readdirSync(dir);
    assert.match(name, /^2026-12-06T15-18-07\.400Z-[0-9a-f]+\.json$/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, name), 'utf8')), {
      type: 'ignored',
      at: '2026-12-06T15:18:07.400Z',
      reason: 'recent',
      requestAt: '2026-12-06T15:18:02.400Z',
    });
  });

  it('is empty once cleared', () => {
    const log = new RequestLog(dir);
    log.add(success);
    log.clear();
    assert.deepEqual(new RequestLog(dir).list(), []);
  });
});

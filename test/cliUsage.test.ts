import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  USAGE_ARGS,
  commandLine,
  errorReport,
  failureFrom,
  parseReset,
  parseUsageText,
  readUsage,
  resultMessage,
  stderrMessage,
} from '../src/cliUsage.ts';

const NOW = Date.parse('2026-12-04T15:00:00Z');
const iso = (s: string) => new Date(s).toISOString();

/** The report as `claude -p /usage` printed it (Claude Code 2.1.336), in a given zone. */
const report = (session: string, week: string) =>
  `You are currently using your subscription to power your Claude Code usage

Current session: 4% used · resets ${session}
Current week (all models): 6% used · resets ${week}

What's contributing to your usage?
Approximate · sessions on this machine only · shares overlap

Last 24h · 760 requests · 27 sessions
  37%  Run /feature on a cheaper model`;

const output = (result: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, ...over });

describe('parseUsageText', () => {
  it('reads both windows, whatever the time zone of the reset times', () => {
    const expected = {
      five_hour: { utilization: 4, resets_at: iso('2026-12-04T19:10:00Z') },
      seven_day: { utilization: 6, resets_at: iso('2026-12-10T23:00:00Z') },
    };
    for (const [session, week] of [
      ['Dec 4, 7:10pm (UTC)', 'Dec 10, 11pm (UTC)'],
      ['Dec 4, 8:10pm (Europe/Paris)', 'Dec 11, 12am (Europe/Paris)'],
      ['Dec 4, 11:10am (America/Los_Angeles)', 'Dec 10, 3pm (America/Los_Angeles)'],
    ])
      assert.deepEqual(parseUsageText(report(session, week), NOW), expected);
  });

  it('takes the weekly limit for all models, not a per-model one', () => {
    const text = `Current session: 10% used · resets Dec 4, 7:10pm (UTC)
Current week (Sonnet only): 2% used · resets Dec 10, 11pm (UTC)
Current week (all models): 30% used · resets Dec 10, 11pm (UTC)`;
    assert.equal(parseUsageText(text, NOW).seven_day?.utilization, 30);
  });

  it('keeps the usage of a window whose reset time is missing or unreadable', () => {
    const text = `Current session: 0% used
Current week (all models): 12.5% used · resets someday`;
    assert.deepEqual(parseUsageText(text, NOW), {
      five_hour: { utilization: 0, resets_at: null },
      seven_day: { utilization: 12.5, resets_at: null },
    });
  });

  it('reports the first line when there is no usage, e.g. an API key login', () => {
    assert.throws(
      () => parseUsageText('\n/usage is only available for subscription plans.\n', NOW),
      {
        message:
          "No plan usage in Claude Code's /usage: /usage is only available for subscription plans.",
      },
    );
  });
});

describe('parseReset', () => {
  it('reads 12am as midnight and 12pm as noon', () => {
    assert.equal(parseReset('Dec 5, 12am (UTC)', NOW), Date.parse('2026-12-05T00:00:00Z'));
    assert.equal(parseReset('Dec 5, 12pm (UTC)', NOW), Date.parse('2026-12-05T12:00:00Z'));
  });

  it('follows daylight saving changes', () => {
    const march = Date.parse('2026-03-28T12:00:00Z');
    // Paris moves from UTC+1 to UTC+2 on 29 March 2026 at 2am.
    assert.equal(
      parseReset('Mar 29, 1:30am (Europe/Paris)', march),
      Date.parse('2026-03-29T00:30:00Z'),
    );
    assert.equal(
      parseReset('Mar 29, 3:30am (Europe/Paris)', march),
      Date.parse('2026-03-29T01:30:00Z'),
    );
    const october = Date.parse('2026-10-24T12:00:00Z');
    // And back on 25 October at 3am.
    assert.equal(
      parseReset('Oct 24, 11pm (Europe/Paris)', october),
      Date.parse('2026-10-24T21:00:00Z'),
    );
    assert.equal(
      parseReset('Oct 26, 9am (Europe/Paris)', october),
      Date.parse('2026-10-26T08:00:00Z'),
    );
  });

  it('picks the year that puts the time closest to now', () => {
    const lateDecember = Date.parse('2026-12-30T12:00:00Z');
    assert.equal(parseReset('Jan 2, 5am (UTC)', lateDecember), Date.parse('2027-01-02T05:00:00Z'));
    const newYear = Date.parse('2027-01-01T00:30:00Z');
    assert.equal(parseReset('Dec 31, 11pm (UTC)', newYear), Date.parse('2026-12-31T23:00:00Z'));
  });

  it('reads a time without a date as the next one to come', () => {
    assert.equal(parseReset('7:10pm (UTC)', NOW), Date.parse('2026-12-04T19:10:00Z'));
    assert.equal(parseReset('2pm (UTC)', NOW), Date.parse('2026-12-05T14:00:00Z'));
  });

  it("reads a time without a zone, or with a zone that is not an IANA name, in this process's zone", () => {
    const local = new Date(2026, 11, 4, 19, 10).getTime();
    assert.equal(parseReset('Dec 4, 7:10pm', NOW), local);
    assert.equal(parseReset('Dec 4, 7:10pm (Not/A_Zone)', NOW), local);
  });

  it('returns null for what it cannot read', () => {
    for (const s of [
      'soon',
      'in 3h',
      'Foo 4, 7pm (UTC)',
      'Dec 4, 13pm (UTC)',
      'Dec 4, 7:61pm (UTC)',
    ])
      assert.equal(parseReset(s, NOW), null, s);
  });
});

/** A debug log as Claude Code 2.1.337 printed it, around the given lines. */
const log = (...lines: string[]) =>
  [
    '2026-12-04T15:18:05.022Z [DEBUG] MDM settings load completed in 1ms',
    "2026-12-04T15:18:05.225Z [DEBUG] Failed to stat directory /etc/claude-code/.claude/agents: ENOENT: no such file or directory, stat '/etc/claude-code/.claude/agents'",
    ...lines.map((l) => `2026-12-04T15:18:06.692Z [DEBUG] ${l}`),
    '2026-12-04T15:18:06.712Z [INFO] Fast mode unavailable: Fast mode requires usage credits',
  ].join('\n') + '\n';

const FRESH = log('fetchUtilization: 200 after 1 attempt(s)');
const SUCCESS = output(report('Dec 4, 7:10pm (UTC)', 'Dec 10, 11pm (UTC)'));
const at = (s: string) => Date.parse(`2026-12-04T${s}Z`);

describe('readUsage', () => {
  it('asks Claude Code for its debug log', () => {
    assert.ok(USAGE_ARGS.includes('--debug-to-stderr'));
  });

  it('reads the result message, after any other line', () => {
    const stdout = `Warning: something\n${SUCCESS}\n`;
    assert.equal(readUsage(stdout, FRESH, at('15:18:07')).data.five_hour?.utilization, 4);
  });

  it('dates usage the endpoint answered during the run at the end of the run', () => {
    assert.deepEqual(readUsage(SUCCESS, FRESH, at('15:18:07')), {
      data: {
        five_hour: { utilization: 4, resets_at: iso('2026-12-04T19:10:00Z') },
        seven_day: { utilization: 6, resets_at: iso('2026-12-10T23:00:00Z') },
      },
      fetchedAt: at('15:18:07'),
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: null,
    });
  });

  it('dates usage from another process back by the age of its snapshot', () => {
    const r = readUsage(
      SUCCESS,
      log('Usage read answered from a snapshot 37s old; endpoint not asked'),
      at('14:53:01'),
    );
    assert.equal(r.fetchedAt, at('14:52:24'));
    assert.equal(r.kind, 'snapshot');
    assert.equal(r.ageSeconds, 37);
  });

  it('dates a snapshot without a readable age at the end of the run', () => {
    for (const line of [
      'Usage read answered from a snapshot; endpoint not asked',
      'Usage read answered from a snapshot about a minute old',
    ]) {
      const r = readUsage(SUCCESS, log(line), at('14:53:01'));
      assert.equal(r.fetchedAt, at('14:53:01'), line);
      assert.equal(r.kind, 'snapshot', line);
      assert.equal(r.ageSeconds, null, line);
    }
  });

  it('marks usage as unconfirmed when the log does not tell where it comes from', () => {
    for (const stderr of ['', log('Org fast mode: disabled')]) {
      const r = readUsage(SUCCESS, stderr, at('15:18:07'));
      assert.equal(r.fetchedAt, at('15:18:07'));
      assert.equal(r.kind, 'unconfirmed');
    }
  });

  it('matches the log lines on a fragment, whatever words surround it', () => {
    const r = readUsage(
      SUCCESS,
      log('[usage] fetchUtilization: 200 (cached=false) after 2 attempts'),
      at('15:18:07'),
    );
    assert.equal(r.kind, 'fresh');
  });

  it('fails with a fixed message when the endpoint failed and the report holds saved usage', () => {
    assert.throws(
      () =>
        readUsage(
          SUCCESS,
          log('Failed to load usage data: connect ECONNREFUSED 127.0.0.1:9'),
          at('15:18:07'),
        ),
      (e: Error) => e.message === 'Claude Code could not refresh the usage.',
    );
  });

  it('fails when the endpoint answered without usage, even after a success line', () => {
    assert.throws(
      () =>
        readUsage(
          SUCCESS,
          log(
            'fetchUtilization: 200 after 1 attempt(s)',
            'Usage fetch returned a fieldless or non-object body (in-band error)',
          ),
          at('15:18:07'),
        ),
      { message: 'Claude Code could not refresh the usage.' },
    );
  });

  it('names the one window that reset more than 2 minutes before the end of the run', () => {
    const ended = at('15:10:00');
    const session = readUsage(
      output(report('Dec 4, 3pm (UTC)', 'Dec 10, 11pm (UTC)')),
      FRESH,
      ended,
    );
    assert.deepEqual(session, {
      data: {
        five_hour: { utilization: 4, resets_at: iso('2026-12-04T15:00:00Z') },
        seven_day: { utilization: 6, resets_at: iso('2026-12-10T23:00:00Z') },
      },
      fetchedAt: ended,
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: 'five_hour',
    });
    const weekly = readUsage(
      output(report('Dec 4, 7:10pm (UTC)', 'Dec 4, 3pm (UTC)')),
      FRESH,
      ended,
    );
    assert.equal(weekly.resetPassed, 'seven_day');
    assert.equal(weekly.data.five_hour?.utilization, 4);
  });

  it('fails naming both windows when both reset more than 2 minutes before the end of the run', () => {
    assert.throws(
      () =>
        readUsage(output(report('Dec 4, 3pm (UTC)', 'Dec 4, 3pm (UTC)')), FRESH, at('15:10:00')),
      {
        message: "Claude Code's usage is out of date: both reset times have passed.",
        windows: ['five_hour', 'seven_day'],
      },
    );
  });

  it('fails naming the only window of the report when it reset more than 2 minutes before its end', () => {
    const weeklyOnly = 'Current week (all models): 6% used · resets Dec 4, 3pm (UTC)';
    assert.throws(() => readUsage(output(weeklyOnly), FRESH, at('15:10:00')), {
      message: "Claude Code's usage is out of date: the weekly limit's reset time has passed.",
      windows: ['seven_day'],
    });
  });

  it('fails when the endpoint failed, whether a reset time has passed or not', () => {
    const failed = log('Failed to load usage data: connect ECONNREFUSED 127.0.0.1:9');
    for (const session of ['Dec 4, 3pm (UTC)', 'Dec 4, 7:10pm (UTC)'])
      assert.throws(
        () => readUsage(output(report(session, 'Dec 10, 11pm (UTC)')), failed, at('15:10:00')),
        { message: 'Claude Code could not refresh the usage.' },
        session,
      );
  });

  it('adopts a window that reset 1 minute before the end of the run', () => {
    const stdout = output(report('Dec 4, 3pm (UTC)', 'Dec 4, 3pm (UTC)'));
    assert.equal(readUsage(stdout, FRESH, at('15:01:00')).data.five_hour?.utilization, 4);
  });

  it('reports output that is not JSON', () => {
    assert.throws(
      () => readUsage('\nError: not logged in\n', FRESH, NOW),
      /^Error: Unexpected output from Claude Code: Error: not logged in$/,
    );
    assert.throws(() => readUsage('', FRESH, NOW), /Unexpected output from Claude Code: \(empty\)/);
  });

  it('reports a failed result, whatever the log says', () => {
    const failed = log('Failed to load usage data: HTTP 401');
    assert.throws(
      () =>
        readUsage(output('Invalid API key · Please run /login', { is_error: true }), failed, NOW),
      /^Error: Claude Code \/usage failed: Invalid API key · Please run \/login$/,
    );
    assert.throws(
      () => readUsage(output('', { subtype: 'error_during_execution' }), FRESH, NOW),
      /Claude Code \/usage failed: error_during_execution/,
    );
  });

  it('reports a report without plan usage', () => {
    assert.throws(
      () => readUsage(output('/usage is only available for subscription plans.'), FRESH, NOW),
      {
        message:
          "No plan usage in Claude Code's /usage: /usage is only available for subscription plans.",
      },
    );
  });
});

describe('stderrMessage', () => {
  it('skips the debug log', () => {
    assert.equal(
      stderrMessage(log('Failed to load usage data') + "error: unknown option '--foo'\n"),
      "error: unknown option '--foo'",
    );
    assert.equal(stderrMessage(FRESH), '');
    assert.equal(stderrMessage(''), '');
  });
});

describe('resultMessage', () => {
  it('returns the last JSON line, or null', () => {
    assert.deepEqual(resultMessage('{"result":"a"}\nWarning\n{"result":"b"}\n'), { result: 'b' });
    assert.equal(resultMessage('no json here'), null);
    assert.equal(resultMessage('{"result":'), null);
    assert.equal(resultMessage('{} trailing'), null);
  });
});

describe('commandLine', () => {
  it('quotes the arguments that hold spaces, quotes or braces', () => {
    assert.equal(
      commandLine('/opt/claude code/claude'),
      `'/opt/claude code/claude' -p /usage --output-format json --no-session-persistence ` +
        `--strict-mcp-config --settings '{"disableAllHooks":true}' --debug-to-stderr`,
    );
  });
});

describe('errorReport', () => {
  const AT = Date.parse('2026-12-04T15:18:05.000Z');

  it('holds the time, command, error, exit, report and both outputs of a run', () => {
    const stdout = output('Current session: 4% used\nCurrent week: 6% used\n');
    const run = { code: 0, signal: null, stdout, stderr: 'debug line\n', endedAt: AT + 900 };
    assert.equal(
      errorReport('claude -p /usage', 'Claude Code could not refresh the usage.', AT, run),
      `Claude Usage could not read the usage from Claude Code.

Time:    2026-12-04T15:18:05.000Z
Command: claude -p /usage
Error:   Claude Code could not refresh the usage.
Exit:    code 0

--- Report ---
Current session: 4% used
Current week: 6% used

--- Standard output ---
${stdout}

--- Standard error ---
debug line
`,
    );
  });

  it('names the signal of a killed run and marks empty outputs', () => {
    const run = { code: null, signal: 'SIGTERM' as const, stdout: '', stderr: '', endedAt: AT };
    assert.equal(
      errorReport('claude', 'Claude Code /usage timed out.', AT, run),
      `Claude Usage could not read the usage from Claude Code.

Time:    2026-12-04T15:18:05.000Z
Command: claude
Error:   Claude Code /usage timed out.
Exit:    signal SIGTERM

--- Standard output ---
(empty)

--- Standard error ---
(empty)
`,
    );
  });

  it('has neither exit nor output when the command could not be started', () => {
    assert.equal(
      errorReport('claude', 'Claude Code not found on the PATH.', AT),
      `Claude Usage could not read the usage from Claude Code.

Time:    2026-12-04T15:18:05.000Z
Command: claude
Error:   Claude Code not found on the PATH.
`,
    );
  });
});

describe('failureFrom', () => {
  it('keeps the windows past their reset', () => {
    let passed: unknown;
    try {
      readUsage(output(report('Dec 4, 3pm (UTC)', 'Dec 4, 3pm (UTC)')), FRESH, at('15:10:00'));
    } catch (e) {
      passed = e;
    }
    assert.deepEqual(failureFrom(passed), {
      error: "Claude Code's usage is out of date: both reset times have passed.",
      resetPassed: ['five_hour', 'seven_day'],
    });
  });

  it('gives no window for any other error', () => {
    assert.deepEqual(failureFrom(new Error('Claude Code /usage timed out.')), {
      error: 'Claude Code /usage timed out.',
    });
  });
});

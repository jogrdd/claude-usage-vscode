import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  JSON_REQUEST,
  JsonUnreadableError,
  UsageRequester,
  commandLine,
  errorReport,
  failureFrom,
  parseReset,
  parseUsageJson,
  parseUsageText,
  readUsage,
  readUsageJson,
  resultMessage,
  stderrMessage,
  usageArgs,
} from '../src/cliUsage.ts';
import type { ClaudeRun, UsageRunner } from '../src/cliUsage.ts';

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

  it('reads the year, printed when it is not the current one', () => {
    const christmas = Date.parse('2026-12-25T23:28:49Z');
    const reset = Date.parse('2026-12-31T23:00:00Z');
    assert.equal(parseReset('Jan 1, 2027, 12am (Europe/Paris)', christmas), reset);
    assert.equal(parseReset('Dec 31, 11pm (UTC)', christmas), reset);
    assert.equal(
      parseReset('Dec 31, 2026, 11:59pm (UTC)', Date.parse('2027-01-01T00:00:30Z')),
      Date.parse('2026-12-31T23:59:00Z'),
    );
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

  it('fails as rate limited, with the time Claude Code asks again when the log says it', () => {
    const REFUSED = 'Failed to load usage data: Request failed with status code 429';
    const ended = at('15:18:07');
    const failure = (...lines: string[]) => {
      try {
        readUsage(SUCCESS, log(...lines), ended);
      } catch (e) {
        return failureFrom(e);
      }
      return null;
    };
    const error = 'Usage requests are rate limited.';
    assert.deepEqual(
      failure(
        'fetchUtilization: 429 remembered for this bearer; not asking again for 300s',
        REFUSED,
      ),
      { error, rateLimited: { retryAt: ended + 300_000 } },
    );
    assert.deepEqual(failure(REFUSED), { error, rateLimited: { retryAt: null } });
    // A 429 of something else than the usage is not why it failed.
    assert.deepEqual(
      failure('[Bootstrap] 429', 'Failed to load usage data: connect ECONNREFUSED 127.0.0.1:9'),
      { error: 'Claude Code could not refresh the usage.' },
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

/** The arguments of a request with the debug log, and without it. */
const WITH_LOG = [
  '-p',
  '/usage',
  '--output-format',
  'json',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--settings',
  '{"disableAllHooks":true}',
  '--debug-to-stderr',
];
const WITHOUT_LOG = WITH_LOG.filter((a) => a !== '--debug-to-stderr');
const COMMAND_WITH_LOG =
  `claude -p /usage --output-format json --no-session-persistence --strict-mcp-config ` +
  `--settings '{"disableAllHooks":true}' --debug-to-stderr`;
const COMMAND_WITHOUT_LOG = COMMAND_WITH_LOG.replace(' --debug-to-stderr', '');

describe('usageArgs', () => {
  it('asks Claude Code for its debug log last, or leaves it out', () => {
    assert.deepEqual(usageArgs(true), WITH_LOG);
    assert.deepEqual(usageArgs(false), WITHOUT_LOG);
  });
});

describe('commandLine', () => {
  it('quotes the arguments that hold spaces, quotes or braces', () => {
    assert.equal(
      commandLine('/opt/claude code/claude', WITH_LOG),
      `'/opt/claude code/claude' -p /usage --output-format json --no-session-persistence ` +
        `--strict-mcp-config --settings '{"disableAllHooks":true}' --debug-to-stderr`,
    );
  });

  it('holds only the arguments given', () => {
    assert.equal(commandLine('claude', WITHOUT_LOG), COMMAND_WITHOUT_LOG);
  });
});

describe('UsageRequester', () => {
  const START = at('15:18:05');
  const UNKNOWN_OPTION = "error: unknown option '--debug-to-stderr'\n";
  const refusal = { code: 1, signal: null, stdout: '', stderr: UNKNOWN_OPTION };
  const silentReport = { code: 0, signal: null, stdout: SUCCESS, stderr: '' };
  const freshReport = { code: 0, signal: null, stdout: SUCCESS, stderr: FRESH };
  const signedOut = {
    code: 1,
    signal: null,
    stdout: output('Invalid API key · Please run /login', { is_error: true }),
    stderr: '',
  };
  const usage = {
    five_hour: { utilization: 4, resets_at: iso('2026-12-04T19:10:00Z') },
    seven_day: { utilization: 6, resets_at: iso('2026-12-10T23:00:00Z') },
  };

  /**
   * A runner that answers the given runs in turn, each ending a second after the previous one,
   * or rejects with the given error; it records the arguments of each call.
   */
  function fake(...runs: (Omit<ClaudeRun, 'endedAt'> | Error)[]) {
    const calls: { bin: string; args: string[] }[] = [];
    let endedAt = START;
    const runner: UsageRunner = (bin, args) => {
      calls.push({ bin, args: [...args] });
      const next = runs.shift();
      assert.ok(next, 'no run left');
      if (next instanceof Error) return Promise.reject(next);
      endedAt += 1000;
      return Promise.resolve({ ...next, endedAt });
    };
    return { calls, requester: new UsageRequester(runner, () => START, false) };
  }

  it('makes a single run, with the debug log, when Claude Code knows it', async () => {
    const { calls, requester } = fake(freshReport);
    assert.deepEqual(await requester.attempt('claude'), {
      startedAt: START,
      endedAt: START + 1000,
      command: COMMAND_WITH_LOG,
      run: { ...freshReport, endedAt: START + 1000 },
      outcome: {
        data: usage,
        fetchedAt: START + 1000,
        kind: 'fresh',
        ageSeconds: null,
        resetPassed: null,
      },
    });
    assert.deepEqual(calls, [{ bin: 'claude', args: WITH_LOG }]);
  });

  it('runs again at once without the debug log when Claude Code refuses it', async () => {
    const { calls, requester } = fake(refusal, silentReport);
    assert.deepEqual(await requester.attempt('claude'), {
      startedAt: START,
      endedAt: START + 2000,
      command: COMMAND_WITHOUT_LOG,
      run: { ...silentReport, endedAt: START + 2000 },
      outcome: {
        data: usage,
        fetchedAt: START + 2000,
        kind: 'unconfirmed',
        ageSeconds: null,
        resetPassed: null,
      },
      refused: { command: COMMAND_WITH_LOG, run: refusal },
    });
    assert.deepEqual(calls, [
      { bin: 'claude', args: WITH_LOG },
      { bin: 'claude', args: WITHOUT_LOG },
    ]);
  });

  it('makes every later request without the debug log, whatever the binary', async () => {
    const { calls, requester } = fake(refusal, silentReport, silentReport);
    await requester.attempt('claude');
    const later = await requester.attempt('/opt/claude/claude');
    assert.deepEqual(calls.slice(2), [{ bin: '/opt/claude/claude', args: WITHOUT_LOG }]);
    assert.equal(later.refused, undefined);
    assert.equal(
      later.command,
      `/opt/claude/claude ${COMMAND_WITHOUT_LOG.slice('claude '.length)}`,
    );
    assert.equal('error' in later.outcome, false);
  });

  it('tries the debug log again in a new requester, as after a reload', async () => {
    const first = fake(refusal, silentReport);
    await first.requester.attempt('claude');
    const { calls, requester } = fake(freshReport);
    await requester.attempt('claude');
    assert.deepEqual(calls, [{ bin: 'claude', args: WITH_LOG }]);
  });

  it('does not run again when another option is refused, and shows that error', async () => {
    const otherOption = {
      code: 1,
      signal: null,
      stdout: '',
      stderr: "error: unknown option '--strict-mcp-config'\n",
    };
    const { calls, requester } = fake(otherOption);
    const attempt = await requester.attempt('claude');
    assert.equal(calls.length, 1);
    assert.deepEqual(attempt.outcome, {
      error: "Claude Code exited with code 1: error: unknown option '--strict-mcp-config'",
    });
    assert.equal(attempt.refused, undefined);
  });

  for (const [failure, run] of [
    [
      'another option is refused',
      { ...refusal, stderr: "error: unknown option '--strict-mcp-config'\n" },
    ],
    [
      'the output holds a result naming the option',
      { ...signedOut, stderr: 'Warning: --debug-to-stderr writes the debug log here\n' },
    ],
    ['the run was killed', { code: null, signal: 'SIGTERM', stdout: '', stderr: '' }],
    ['Claude Code cannot be started', new Error('Claude Code not found on the PATH.')],
  ] as const) {
    it(`keeps the debug log for the next request when ${failure}`, async () => {
      const { calls, requester } = fake(run, freshReport);
      await requester.attempt('claude');
      const next = await requester.attempt('claude');
      assert.deepEqual(
        calls.map((c) => c.args),
        [WITH_LOG, WITH_LOG],
      );
      assert.equal(next.command, COMMAND_WITH_LOG);
    });
  }

  it('gives the failure of the second run when it fails too', async () => {
    const { calls, requester } = fake(refusal, signedOut);
    const attempt = await requester.attempt('claude');
    assert.equal(calls.length, 2);
    assert.deepEqual(attempt.outcome, {
      error: 'Claude Code /usage failed: Invalid API key · Please run /login',
    });
    assert.equal(attempt.command, COMMAND_WITHOUT_LOG);
    assert.deepEqual(attempt.run, { ...signedOut, endedAt: START + 2000 });
    assert.deepEqual(attempt.refused, { command: COMMAND_WITH_LOG, run: refusal });
  });

  it('does not run again when the output holds a result, even if the error names the option', async () => {
    const { calls, requester } = fake({
      ...signedOut,
      stderr: 'Warning: --debug-to-stderr writes the debug log here\n',
    });
    const attempt = await requester.attempt('claude');
    assert.equal(calls.length, 1);
    assert.deepEqual(attempt.outcome, {
      error: 'Claude Code /usage failed: Invalid API key · Please run /login',
    });
  });

  it('runs again when the option is named on a later line of the error', async () => {
    const { calls, requester } = fake(
      { ...refusal, stderr: `Warning: config file not found\n${UNKNOWN_OPTION}` },
      silentReport,
    );
    const attempt = await requester.attempt('claude');
    assert.deepEqual(
      calls.map((c) => c.args),
      [WITH_LOG, WITHOUT_LOG],
    );
    assert.equal('error' in attempt.outcome, false);
  });

  it('does not run again when the run was killed', async () => {
    const { calls, requester } = fake({ code: null, signal: 'SIGTERM', stdout: '', stderr: '' });
    const attempt = await requester.attempt('claude');
    assert.equal(calls.length, 1);
    assert.deepEqual(attempt.outcome, { error: 'Claude Code /usage timed out.' });
  });

  it('fails without a run when Claude Code cannot be started', async () => {
    const { calls, requester } = fake(new Error('Claude Code not found on the PATH.'));
    assert.deepEqual(await requester.attempt('claude'), {
      startedAt: START,
      endedAt: START,
      command: COMMAND_WITH_LOG,
      run: undefined,
      outcome: { error: 'Claude Code not found on the PATH.' },
    });
    assert.equal(calls.length, 1);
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

/** The `rate_limits` of a JSON answer (Claude Code 2.1.358), without what is not read. */
const LIMITS = {
  five_hour: {
    utilization: 4,
    resets_at: '2026-12-04T19:09:59.700+00:00',
    utilization_precise: 3.8,
  },
  seven_day: { utilization: 6, resets_at: '2026-12-10T23:00:00+00:00', utilization_precise: 5.6 },
  seven_day_opus: null,
};
const LIMITS_READ = {
  five_hour: { utilization: 4, resets_at: iso('2026-12-04T19:10:00Z') },
  seven_day: { utilization: 6, resets_at: iso('2026-12-10T23:00:00Z') },
};
const controlResponse = (response: object) =>
  `${JSON.stringify({ type: 'control_response', response })}\n`;
const jsonAnswer = (rate_limits: unknown, rate_limits_available = true) =>
  controlResponse({
    subtype: 'success',
    request_id: 'usage',
    response: { subscription_type: 'pro', rate_limits_available, rate_limits },
  });
const UNSUPPORTED = controlResponse({
  subtype: 'error',
  error: 'Unsupported control request subtype: get_usage',
});

describe('parseUsageJson', () => {
  it('reads both windows as the report shows them, to the minute', () => {
    assert.deepEqual(parseUsageJson(LIMITS), LIMITS_READ);
  });

  it('accepts a window the plan lacks and a session not started', () => {
    const five_hour = { utilization: 0, resets_at: null };
    assert.deepEqual(parseUsageJson({ five_hour, seven_day: null }), { five_hour });
  });

  it('refuses what is not as expected, rather than leave it out', () => {
    const { seven_day } = LIMITS;
    for (const limits of [
      null,
      {},
      { seven_day },
      { five_hour: null, seven_day: null },
      { five_hour: { used: 4, resets_at: null }, seven_day },
      { five_hour: { utilization: '4%', resets_at: null }, seven_day },
      { five_hour: { utilization: 4 }, seven_day },
      { five_hour: { utilization: 4, resets_at: 'soon' }, seven_day },
      { five_hour: { utilization: 4, resets_at: 1796411400 }, seven_day },
    ])
      assert.throws(() => parseUsageJson(limits), JsonUnreadableError, JSON.stringify(limits));
  });
});

describe('readUsageJson', () => {
  const ended = at('15:18:07');

  it('dates the usage from the debug log, as the text', () => {
    assert.deepEqual(readUsageJson(jsonAnswer(LIMITS), FRESH, ended), {
      data: LIMITS_READ,
      fetchedAt: ended,
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: null,
    });
  });

  it('dates the usage from the answer when the debug log does not tell', () => {
    const dated = { ...LIMITS, seven_day_breakdown: { as_of: '2026-12-04T15:15:07.000+00:00' } };
    const read = readUsageJson(jsonAnswer(dated), '', ended);
    assert.equal(read.kind, 'snapshot');
    assert.equal(read.ageSeconds, 180);
    assert.equal(read.fetchedAt, ended - 180_000);
    assert.equal(readUsageJson(jsonAnswer(dated), FRESH, ended).fetchedAt, ended);
    assert.equal(readUsageJson(jsonAnswer(LIMITS), '', ended).kind, 'unconfirmed');
  });

  it('fails when the usage given is the last one saved, or none was', () => {
    const refused = log('Failed to load usage data: Request failed with status code 429');
    for (const limits of [LIMITS, null])
      assert.throws(() => readUsageJson(jsonAnswer(limits), refused, ended), {
        message: 'Usage requests are rate limited.',
      });
  });

  it('says when Claude Code does not know the request, unlike when it gives no usage', () => {
    const unreadable = (stdout: string) => {
      try {
        readUsageJson(stdout, FRESH, ended);
      } catch (e) {
        if (e instanceof JsonUnreadableError) return e.unsupported;
      }
      return null;
    };
    assert.equal(unreadable(UNSUPPORTED), true);
    assert.equal(unreadable(jsonAnswer(null, false)), false);
    assert.equal(unreadable(SUCCESS), false);
    assert.equal(unreadable(''), false);
  });
});

describe('UsageRequester asking for JSON', () => {
  const START = at('15:18:05');
  const ran = (stdout: string, stderr = FRESH) => ({ code: 0, signal: null, stdout, stderr });
  const text = ran(SUCCESS);
  const unknownOption = (option: string) => ({
    code: 1,
    signal: null,
    stdout: '',
    stderr: `error: unknown option '${option}'\n`,
  });

  /** A requester answered by the given runs in turn, and what it asked, e.g. `json+log`. */
  function fake(...runs: (Omit<ClaudeRun, 'endedAt'> | Error)[]) {
    const asked: string[] = [];
    const runner: UsageRunner = (_, args, input) => {
      assert.equal(args.includes('stream-json'), input === JSON_REQUEST);
      asked.push((input ? 'json' : 'text') + (args.includes('--debug-to-stderr') ? '+log' : ''));
      const next = runs.shift();
      assert.ok(next, 'no run left');
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve({ ...next, endedAt: START + 1000 });
    };
    return { asked, requester: new UsageRequester(runner, () => START) };
  }

  it('makes a single run when the JSON gives the usage', async () => {
    const { asked, requester } = fake(ran(jsonAnswer(LIMITS)));
    const attempt = await requester.attempt('claude');
    assert.deepEqual(asked, ['json+log']);
    assert.deepEqual('data' in attempt.outcome && attempt.outcome.data, LIMITS_READ);
    assert.ok(attempt.command.startsWith(`echo '${JSON_REQUEST}' | claude -p --input-format`));
    assert.ok(!('unread' in attempt) && !('refused' in attempt) && !('unreadable' in attempt));
  });

  it('asks for the text when the JSON is not readable, and for JSON again next time', async () => {
    const changed = ran(jsonAnswer({ session: 4 }));
    const { asked, requester } = fake(changed, text, ran(jsonAnswer(LIMITS)));
    const attempt = await requester.attempt('claude');
    assert.equal('data' in attempt.outcome, true);
    assert.deepEqual(attempt.unread?.run, changed);
    assert.equal(attempt.unread?.error, 'five_hour not readable');
    await requester.attempt('claude');
    assert.deepEqual(asked, ['json+log', 'text+log', 'json+log']);
  });

  it('asks only for the text once Claude Code does not know the request', async () => {
    const { asked, requester } = fake(ran(UNSUPPORTED), text, text);
    await requester.attempt('claude');
    const later = await requester.attempt('claude');
    assert.deepEqual(asked, ['json+log', 'text+log', 'text+log']);
    assert.equal(later.unread, undefined);
  });

  it('goes without the debug log, then without JSON, with an old Claude Code', async () => {
    const refusal = unknownOption('--debug-to-stderr');
    const { asked, requester } = fake(refusal, ran(UNSUPPORTED, ''), ran(SUCCESS, ''));
    const attempt = await requester.attempt('claude');
    assert.deepEqual(asked, ['json+log', 'json', 'text']);
    assert.deepEqual(attempt.refused?.run, refusal);
    assert.ok(attempt.unread);
    assert.equal('kind' in attempt.outcome && attempt.outcome.kind, 'unconfirmed');
  });

  it('asks for the text when an option of the JSON request is refused', async () => {
    const { asked, requester } = fake(unknownOption('--input-format'), text);
    assert.equal('data' in (await requester.attempt('claude')).outcome, true);
    assert.deepEqual(asked, ['json+log', 'text+log']);
  });

  it('does not run again when the usage could not be refreshed, nor when the run failed', async () => {
    const refused = log('Failed to load usage data: Request failed with status code 429');
    for (const run of [
      ran(jsonAnswer(LIMITS), refused),
      { code: null, signal: 'SIGTERM' as const, stdout: '', stderr: '' },
      new Error('Claude Code not found on the PATH.'),
    ]) {
      const { asked, requester } = fake(run);
      assert.equal('error' in (await requester.attempt('claude')).outcome, true);
      assert.deepEqual(asked, ['json+log']);
    }
  });
});

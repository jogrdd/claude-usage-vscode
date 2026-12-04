import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseReset, parseUsageOutput, parseUsageText, resultMessage } from '../src/cliUsage.ts';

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

describe('parseUsageOutput', () => {
  it('reads the result message, after any other line', () => {
    const stdout = `Warning: something\n${output(report('Dec 4, 7:10pm (UTC)', 'Dec 10, 11pm (UTC)'))}\n`;
    assert.equal(parseUsageOutput(stdout, NOW).five_hour?.utilization, 4);
  });

  it('reports output that is not JSON', () => {
    assert.throws(
      () => parseUsageOutput('\nError: not logged in\n', NOW),
      /^Error: Unexpected output from Claude Code: Error: not logged in$/,
    );
    assert.throws(() => parseUsageOutput('', NOW), /Unexpected output from Claude Code: \(empty\)/);
  });

  it('reports a failed result', () => {
    assert.throws(
      () =>
        parseUsageOutput(output('Invalid API key · Please run /login', { is_error: true }), NOW),
      /^Error: Claude Code \/usage failed: Invalid API key · Please run \/login$/,
    );
    assert.throws(
      () => parseUsageOutput(output('', { subtype: 'error_during_execution' }), NOW),
      /Claude Code \/usage failed: error_during_execution/,
    );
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

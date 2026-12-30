import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEBUG_LOG_ARG,
  UsageRequester,
  parseUsageText,
  readUsage,
  readUsageJson,
} from '../src/cliUsage.ts';
import { checkFormat } from '../src/formatCheck.ts';
import {
  CUSTOM_STDERR,
  CUSTOM_STDOUT,
  DEFAULT_SETTINGS,
  answerDelay,
  changeSettings,
  customRun,
  parsePercent,
  parsePollSeconds,
  parseResetInput,
  proxyPollSeconds,
  readSettings,
  resetInputText,
  scenarioRun,
  settingsFile,
  simulatedReport,
  writeSettings,
} from '../src/testProxy.ts';
import type { ProxySettings, SimulatedScenario } from '../src/testProxy.ts';

/** A call at 15:18:07.400 UTC, answered a second later. */
const CALL = Date.parse('2026-12-06T15:18:07.400Z');
const END = CALL + 1000;
const MIN = 60_000;
const settings = (over: Partial<ProxySettings> = {}): ProxySettings => ({
  ...DEFAULT_SETTINGS,
  ...over,
});
/** The answer to a call that asks for the debug log, as the extension first does. */
const run = (scenario: SimulatedScenario, over: Partial<ProxySettings> = {}, dir = '/nowhere') =>
  scenarioRun(scenario, settings(over), CALL, 'UTC', dir, true);
const read = (scenario: SimulatedScenario, over: Partial<ProxySettings> = {}) => {
  const r = run(scenario, over);
  return readUsage(r.stdout, r.stderr, END);
};
const CANNOT_REFRESH = /^Error: Claude Code could not refresh the usage\.$/;

describe('scenarioRun', () => {
  it('answers a simulated success as usage read just now', () => {
    const r = run('success');
    assert.equal(r.code, 0);
    assert.deepEqual(read('success'), {
      data: {
        five_hour: { utilization: 0, resets_at: null },
        seven_day: { utilization: 6, resets_at: '2026-12-10T15:18:00.000Z' },
      },
      fetchedAt: END,
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: null,
    });
  });

  it('times its debug lines at the call', () => {
    const lines = run('success').stderr.trimEnd().split('\n');
    assert.ok(lines.length > 0);
    for (const l of lines) assert.match(l, /^2026-12-06T15:18:07\.400Z \[DEBUG\] /);
  });

  it('dates a snapshot 37 s before the end of the run', () => {
    const r = read('snapshot');
    assert.equal(r.fetchedAt, END - 37_000);
    assert.equal(r.kind, 'snapshot');
    assert.equal(r.ageSeconds, 37);
  });

  it('dates a snapshot without age at the end of the run', () => {
    const r = read('snapshotNoAge');
    assert.equal(r.fetchedAt, END);
    assert.equal(r.kind, 'snapshot');
    assert.equal(r.ageSeconds, null);
  });

  it('fails with the fixed sentence when the endpoint failed or answered without usage', () => {
    assert.match(run('endpointFailed').stderr, /Failed to load usage data: connect ECONNREFUSED/);
    assert.throws(() => read('endpointFailed'), CANNOT_REFRESH);
    assert.throws(() => read('noUsage'), CANNOT_REFRESH);
  });

  it('fails as rate limited when the endpoint refused the request, for 60 s', () => {
    assert.throws(() => read('rateLimited'), {
      message: 'Usage requests are rate limited.',
      retryAt: END + 60_000,
    });
  });

  it('reads a silent log as unconfirmed usage', () => {
    const r = read('silentLog');
    assert.equal(r.fetchedAt, END);
    assert.equal(r.kind, 'unconfirmed');
  });

  it('answers with a weekly reset time and a debug log that cannot be read', () => {
    const r = run('formatChanged');
    const check = checkFormat({ command: DEBUG_LOG_ARG, endedAt: END, run: r }, null);
    assert.deepEqual(check.issues, [
      { code: 'week-reset', certain: true },
      { code: 'freshness', certain: false },
    ]);
  });

  it('answers a request for JSON with the usage of the report, and the same log', () => {
    const over = { sessionUsed: 40, sessionReset: Date.parse('2026-12-06T18:18:00Z') };
    for (const scenario of ['success', 'snapshot', 'silentLog'] as const) {
      const json = scenarioRun(scenario, settings(over), CALL, 'UTC', '/nowhere', true, true);
      const { data, ...rest } = readUsageJson(json.stdout, json.stderr, END);
      const text = read(scenario, over);
      assert.deepEqual({ ...rest, data: { ...data } }, text, scenario);
    }
  });

  it('gives what the requester makes of each scenario, asked for JSON then for the text', async () => {
    const outcomes: Partial<Record<SimulatedScenario, string>> = {};
    for (const scenario of [
      'success',
      'rateLimited',
      'formatChanged',
      'textOnly',
      'oldClaude',
      'signedOut',
    ] as const) {
      const asked: string[] = [];
      const requester = new UsageRequester((_, args, input) => {
        asked.push(input ? 'json' : 'text');
        const withLog = args.includes(DEBUG_LOG_ARG);
        const r = scenarioRun(scenario, settings(), CALL, 'UTC', '/nowhere', withLog, !!input);
        return Promise.resolve({ ...r, endedAt: END });
      });
      const { outcome } = await requester.attempt('claude');
      outcomes[scenario] =
        `${asked.join(' ')}: ${'error' in outcome ? outcome.error : outcome.kind}`;
    }
    assert.deepEqual(outcomes, {
      success: 'json: fresh',
      rateLimited: 'json: Usage requests are rate limited.',
      formatChanged: 'json text: unconfirmed',
      textOnly: 'json text: fresh',
      oldClaude: 'json json text: unconfirmed',
      signedOut: 'json text: Claude Code /usage failed: Invalid API key · Please run /login',
    });
  });

  it('refuses the debug log as an old Claude Code does: code 1 and only the error line', () => {
    assert.deepEqual(run('oldClaude'), {
      code: 1,
      signal: null,
      stdout: '',
      stderr: "error: unknown option '--debug-to-stderr'\n",
    });
  });

  it('answers an old Claude Code without the debug log with the report and no log', () => {
    const r = scenarioRun('oldClaude', settings(), CALL, 'UTC', '/nowhere', false);
    assert.equal(r.code, 0);
    assert.equal(r.stderr, '');
    assert.deepEqual(readUsage(r.stdout, r.stderr, END), {
      data: {
        five_hour: { utilization: 0, resets_at: null },
        seven_day: { utilization: 6, resets_at: '2026-12-10T15:18:00.000Z' },
      },
      fetchedAt: END,
      kind: 'unconfirmed',
      ageSeconds: null,
      resetPassed: null,
    });
  });

  it('answers every other scenario without anything on standard error without the debug log', () => {
    const others: SimulatedScenario[] = [
      'success',
      'snapshot',
      'snapshotNoAge',
      'endpointFailed',
      'rateLimited',
      'noUsage',
      'silentLog',
      'formatChanged',
      'textOnly',
      'signedOut',
      'timedOut',
    ];
    for (const scenario of others) {
      const withLog = run(scenario);
      assert.notEqual(withLog.stderr, '', scenario);
      assert.deepEqual(scenarioRun(scenario, settings(), CALL, 'UTC', '/nowhere', false), {
        ...withLog,
        stderr: '',
      });
    }
  });

  it('reads a simulated success without the debug log as unconfirmed usage', () => {
    const r = scenarioRun('success', settings(), CALL, 'UTC', '/nowhere', false);
    assert.equal(readUsage(r.stdout, r.stderr, END).kind, 'unconfirmed');
  });

  it('answers an error result when signed out', () => {
    assert.throws(
      () => read('signedOut'),
      /^Error: Claude Code \/usage failed: Invalid API key · Please run \/login$/,
    );
  });

  it('ends as killed by the timeout', () => {
    const r = run('timedOut');
    assert.equal(r.signal, 'SIGTERM');
    assert.equal(r.code, null);
  });

  it('answers a session reset set in the past as passed', () => {
    assert.equal(read('success', { sessionReset: CALL - 10 * MIN }).resetPassed, 'five_hour');
  });

  it('fails as out of date once both resets set in the past have passed', () => {
    assert.throws(
      () => read('success', { sessionReset: CALL - 10 * MIN, weeklyReset: CALL - 10 * MIN }),
      /both reset times have passed/,
    );
  });
});

describe('simulatedReport', () => {
  const parsed = (over: Partial<ProxySettings>, zone = 'UTC') =>
    parseUsageText(simulatedReport(settings(over), CALL, zone), CALL);

  it('prints the usage and resets that were set, cut to the minute', () => {
    const session = Date.parse('2026-12-06T18:18:59Z');
    const weekly = Date.parse('2026-12-08T18:00:00Z');
    const over = { sessionUsed: 73, sessionReset: session, weeklyUsed: 100, weeklyReset: weekly };
    assert.deepEqual(parsed(over), {
      five_hour: { utilization: 73, resets_at: '2026-12-06T18:18:00.000Z' },
      seven_day: { utilization: 100, resets_at: '2026-12-08T18:00:00.000Z' },
    });
  });

  it('prints the year of a reset when it is not the current one in the zone given', () => {
    const callAt = Date.parse('2026-12-25T23:28:47Z');
    const weeklyReset = Date.parse('2026-12-31T23:00:00Z');
    const report = (zone: string) => simulatedReport(settings({ weeklyReset }), callAt, zone);
    assert.match(report('Europe/Paris'), /% used · resets Jan 1, 2027, 12am \(Europe\/Paris\)$/m);
    assert.match(report('UTC'), /% used · resets Dec 31, 11pm \(UTC\)$/m);
    for (const zone of ['Europe/Paris', 'UTC'])
      assert.equal(
        parseUsageText(report(zone), callAt).seven_day?.resets_at,
        '2026-12-31T23:00:00.000Z',
      );
  });

  it('prints its times as Claude Code does, in the zone given', () => {
    const report = simulatedReport(
      settings({
        sessionUsed: 4,
        sessionReset: Date.parse('2026-12-06T18:18:00Z'),
        weeklyReset: Date.parse('2026-12-10T22:00:00Z'),
      }),
      CALL,
      'Europe/Paris',
    );
    assert.match(report, /^Current session: 4% used · resets Dec 6, 7:18pm \(Europe\/Paris\)$/m);
    assert.match(
      report,
      /^Current week \(all models\): 6% used · resets Dec 10, 11pm \(Europe\/Paris\)$/m,
    );
  });

  it('prints no session reset for a session that has not started', () => {
    assert.deepEqual(parsed({ sessionReset: 'none', sessionUsed: 12 }).five_hour, {
      utilization: 12,
      resets_at: null,
    });
  });

  it('prints a session that has not started by default', () => {
    assert.match(simulatedReport(DEFAULT_SETTINGS, CALL, 'UTC'), /^Current session: 0% used$/m);
  });
});

describe('customRun', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-usage-proxy-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name: string, content: string) => writeFileSync(join(dir, name), content);

  it('prints both files as they are, with exit code 0', () => {
    put(CUSTOM_STDOUT, '{"a":1}\n\n');
    put(CUSTOM_STDERR, '  boom \n');
    assert.deepEqual(customRun(dir), {
      code: 0,
      signal: null,
      stdout: '{"a":1}\n\n',
      stderr: '  boom \n',
    });
  });

  it('reads the files again at each call', () => {
    put(CUSTOM_STDOUT, 'first');
    put(CUSTOM_STDERR, '');
    assert.equal(customRun(dir).stdout, 'first');
    put(CUSTOM_STDOUT, 'second');
    assert.equal(customRun(dir).stdout, 'second');
  });

  it('exits with code 1 when a file is missing, its output empty', () => {
    put(CUSTOM_STDERR, 'error: boom\n');
    assert.deepEqual(customRun(dir), {
      code: 1,
      signal: null,
      stdout: '',
      stderr: 'error: boom\n',
    });
    unlinkSync(join(dir, CUSTOM_STDERR));
    put(CUSTOM_STDOUT, 'report');
    assert.deepEqual(customRun(dir), { code: 1, signal: null, stdout: 'report', stderr: '' });
  });

  it('exits with code 1 and no output without either file', () => {
    assert.deepEqual(customRun(dir), { code: 1, signal: null, stdout: '', stderr: '' });
  });

  it('has nothing on standard error when the call does not ask for the debug log', () => {
    put(CUSTOM_STDOUT, 'out');
    put(CUSTOM_STDERR, 'err');
    assert.deepEqual(scenarioRun('custom', DEFAULT_SETTINGS, CALL, 'UTC', dir, false), {
      code: 0,
      signal: null,
      stdout: 'out',
      stderr: '',
    });
  });

  it('is the custom scenario, read from the folder given', () => {
    put(CUSTOM_STDOUT, 'out');
    put(CUSTOM_STDERR, 'err');
    assert.deepEqual(run('custom', {}, dir), customRun(dir));
  });
});

describe('changeSettings', () => {
  const AT_10 = Date.parse('2026-12-06T10:00:00Z');
  const AT_15 = Date.parse('2026-12-06T15:00:00Z');
  const change = (from: Partial<ProxySettings>, to: Partial<ProxySettings>) =>
    changeSettings(settings(from), to, AT_10);

  it('sets the session usage to 0 % when its reset becomes none', () => {
    assert.deepEqual(
      change({ sessionUsed: 73 }, { sessionReset: 'none' }),
      settings({ sessionUsed: 0, sessionReset: 'none' }),
    );
  });

  it('starts a session that has not started when its usage is set, its reset 5 hours later', () => {
    for (const used of [40, 0])
      assert.deepEqual(
        change({ sessionUsed: 0, sessionReset: 'none' }, { sessionUsed: used }),
        settings({ sessionUsed: used, sessionReset: AT_15 }),
        String(used),
      );
  });

  it('keeps the other session value otherwise', () => {
    const reset = Date.parse('2026-12-06T18:00:00Z');
    assert.deepEqual(
      change({ sessionUsed: 12, sessionReset: reset }, { sessionUsed: 40 }),
      settings({ sessionUsed: 40, sessionReset: reset }),
    );
    assert.deepEqual(
      change({ sessionUsed: 12, sessionReset: AT_15 }, { sessionReset: reset }),
      settings({ sessionUsed: 12, sessionReset: reset }),
    );
    assert.deepEqual(
      change({ sessionUsed: 0, sessionReset: 'none' }, { weeklyUsed: 30 }),
      settings({ sessionUsed: 0, sessionReset: 'none', weeklyUsed: 30 }),
    );
  });
});

describe('answerDelay', () => {
  it('lasts from 0.5 to 1.5 s', () => {
    assert.equal(answerDelay(0), 500);
    assert.equal(answerDelay(1), 1500);
  });
});

describe('parsePercent', () => {
  it('reads a whole number from 0 to 100, and empty as the default', () => {
    assert.deepEqual(parsePercent('73'), { value: 73 });
    assert.deepEqual(parsePercent(' 0 '), { value: 0 });
    assert.deepEqual(parsePercent('100'), { value: 100 });
    assert.deepEqual(parsePercent(''), { value: null });
  });

  it('refuses anything else', () => {
    for (const t of ['101', '-1', '4.5', 'abc', '50%']) assert.ok('error' in parsePercent(t), t);
  });
});

describe('parsePollSeconds', () => {
  it('reads whole seconds, 10 or more, and empty as the default', () => {
    assert.deepEqual(parsePollSeconds(''), { value: null });
    assert.deepEqual(parsePollSeconds('10'), { value: 10 });
    assert.deepEqual(parsePollSeconds(' 60 '), { value: 60 });
  });

  it('refuses anything else', () => {
    for (const t of ['5', '9', '12.5', 'abc', '-20']) assert.ok('error' in parsePollSeconds(t), t);
  });
});

describe('proxyPollSeconds', () => {
  it('requests every 20 s by default', () => {
    assert.equal(proxyPollSeconds(settings()), 20);
  });

  it('requests at the interval set, in every scenario the proxy answers', () => {
    assert.equal(proxyPollSeconds(settings({ pollSeconds: 60 })), 60);
    assert.equal(proxyPollSeconds(settings({ scenario: 'endpointFailed', pollSeconds: 60 })), 60);
    assert.equal(proxyPollSeconds(settings({ scenario: 'custom', pollSeconds: 60 })), 60);
  });

  it('sets no interval in passthrough', () => {
    assert.equal(proxyPollSeconds(settings({ scenario: 'passthrough', pollSeconds: 60 })), null);
  });
});

describe('parseResetInput', () => {
  const NOW = Date.parse('2026-12-06T15:00:00Z');
  const parse = (t: string, allowNone = true, zone = 'UTC') =>
    parseResetInput(t, NOW, zone, allowNone);

  it('reads an offset from now', () => {
    assert.deepEqual(parse('+2h10'), { value: NOW + 130 * MIN });
    assert.deepEqual(parse('+2h10m'), { value: NOW + 130 * MIN });
    assert.deepEqual(parse('-10m'), { value: NOW - 10 * MIN });
    assert.deepEqual(parse('+1d'), { value: NOW + 24 * 60 * MIN });
    assert.deepEqual(parse('+2d3h'), { value: NOW + 51 * 60 * MIN });
  });

  it('reads a date and time in the zone given', () => {
    // 18:00 in Paris in winter is 17:00 UTC.
    assert.deepEqual(parse('2026-12-08 18:00', true, 'Europe/Paris'), {
      value: Date.parse('2026-12-08T17:00:00Z'),
    });
  });

  it('reads none for the session only, and empty as the default', () => {
    assert.deepEqual(parse('none'), { value: 'none' });
    assert.ok('error' in parse('none', false));
    assert.deepEqual(parse(''), { value: null });
  });

  it('refuses invalid and out-of-range values', () => {
    for (const t of ['soon', '+10', '+1d10', '+', '2026-13-01 10:00', '2026-02-30 10:00'])
      assert.ok('error' in parse(t), t);
    for (const t of ['2026-12-08 24:00', '2026-12-08 10:60', '2026-12-08'])
      assert.ok('error' in parse(t), t);
  });

  it('shows a value back as it can be typed again', () => {
    const at = Date.parse('2026-12-08T17:00:00Z');
    assert.equal(resetInputText(at, 'Europe/Paris'), '2026-12-08 18:00');
    assert.deepEqual(parse(resetInputText(at, 'Europe/Paris'), true, 'Europe/Paris'), {
      value: at,
    });
    assert.equal(resetInputText('none', 'UTC'), 'none');
    assert.equal(resetInputText(null, 'UTC'), '');
  });
});

describe('settings', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-usage-proxy-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads back what was written, without leaving temporary files', () => {
    const s = settings({
      scenario: 'custom',
      sessionUsed: 73,
      weeklyUsed: 0,
      sessionReset: 'none',
      weeklyReset: Date.parse('2026-12-08T17:00:00Z'),
      pollSeconds: 60,
      resetAt: '2026-12-06T15:00:00.000Z',
    });
    writeSettings(dir, s);
    assert.deepEqual(readSettings(dir), s);
    assert.deepEqual(readdirSync(dir), ['test-proxy.json']);
  });

  it('reads the defaults from a missing or corrupt file', () => {
    assert.deepEqual(readSettings(dir), DEFAULT_SETTINGS);
    writeFileSync(settingsFile(dir), '{"scenario":');
    assert.deepEqual(readSettings(dir), DEFAULT_SETTINGS);
  });

  it('reads the default of each invalid setting', () => {
    writeFileSync(
      settingsFile(dir),
      JSON.stringify({
        scenario: 'unknown',
        sessionUsed: 101,
        weeklyUsed: 30,
        sessionReset: 'soon',
        weeklyReset: 'none',
        pollSeconds: 5,
      }),
    );
    assert.deepEqual(readSettings(dir), settings({ weeklyUsed: 30 }));
    writeFileSync(settingsFile(dir), JSON.stringify({ pollSeconds: 'x' }));
    assert.deepEqual(readSettings(dir), DEFAULT_SETTINGS);
  });
});

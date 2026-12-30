import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEBUG_LOG_ARG } from '../src/cliUsage.ts';
import {
  ALERT_AFTER,
  URL_MAX,
  alertCodes,
  anonymize,
  checkFormat,
  formatFromFile,
  formatReport,
  isOldVersion,
  newIssueUrl,
  nextFormat,
  reportedUrl,
} from '../src/formatCheck.ts';
import type { CheckedRun, FormatCheck, FormatCode } from '../src/formatCheck.ts';

const END = Date.parse('2026-12-29T09:58:29Z');
const V = '2.1.358';
const SESSION = 'Current session: 5% used · 1h 58m of 5h · resets Dec 29, 2pm (Europe/Paris)';
const WEEK =
  'Current week (all models): 25% used · day 5 of 7 · resets Jan 1, 2027, 12am (Europe/Paris)';
const FRESH = 'fetchUtilization: 200 after 1 attempt(s)';
const REFUSED = [
  'fetchUtilization: 429 remembered for this bearer; not asking again for 300s',
  'Failed to load usage data: Request failed with status code 429',
];

/** The report as Claude Code 2.1.358 prints it, with `limits` as the lines of its limits. */
const report = (...limits: string[]) =>
  [
    'You are currently using your subscription to power your Claude Code usage',
    '',
    ...limits,
    '',
    "What's contributing to your usage?",
    'Approximate · sessions on this machine only · shares overlap',
    '',
    'Last 24h · 207 requests · 3 sessions',
    '  94%  Review sessions active over many hours · whole sessions with requests in 8 or more separate hours',
    '  Top skills: /weekly-session-notes 4%',
  ].join('\n');

const log = (...lines: string[]) =>
  lines.map((l) => `2026-12-29T09:58:28.419Z [DEBUG] ${l}\n`).join('');

const ran = (stdout: string, stderr: string, over: Partial<CheckedRun> = {}): CheckedRun => ({
  command: `claude -p /usage ${DEBUG_LOG_ARG}`,
  endedAt: END,
  run: { code: 0, signal: null, stdout, stderr },
  ...over,
});
const answer = (text: unknown, ...debug: string[]) =>
  ran(
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text }),
    log(...debug),
  );
const issues = (run: CheckedRun, version: string | null = V) =>
  checkFormat(run, version).issues.map((i) => `${i.code}${i.certain ? '!' : ''}`);

describe('checkFormat', () => {
  it('finds nothing in what Claude Code prints today', () => {
    assert.deepEqual(checkFormat(answer(report(SESSION, WEEK), FRESH), V), {
      version: V,
      issues: [],
      answered: true,
    });
    const snapshot = 'Usage read answered from a snapshot 54s old; endpoint not asked';
    assert.deepEqual(issues(answer(report(SESSION, WEEK), snapshot)), []);
    assert.deepEqual(issues(answer(report(SESSION, WEEK), ...REFUSED)), []);
  });

  it('accepts a session not started, a limit the plan lacks and per-model limits', () => {
    const model = 'Current week (Opus): 3% used · resets Jan 1, 2027, 12am (UTC)';
    assert.deepEqual(issues(answer(report('Current session: 0% used', WEEK, model), FRESH)), []);
    assert.deepEqual(issues(answer(report(WEEK), FRESH)), []);
    assert.deepEqual(issues(answer(report(SESSION), FRESH)), []);
    assert.deepEqual(issues(answer(report('Monthly spend limit: 40% used'), FRESH)), []);
  });

  it('finds a reset time it cannot read, that is missing or too far', () => {
    const week = (resets: string) =>
      issues(answer(report(SESSION, `Current week (all models): 25% used${resets}`), FRESH));
    assert.deepEqual(week(' · resets 2027-01-01 00:00'), ['week-reset!']);
    assert.deepEqual(week(' · resets in 2 days'), ['week-reset!']);
    assert.deepEqual(week(''), ['week-reset']);
    assert.deepEqual(week(' · resets Feb 1, 2027, 12am (UTC)'), ['week-reset']);
  });

  it('finds a limit worded in another way, each on its own', () => {
    assert.deepEqual(
      issues(answer(report('5-hour limit: 5% used · resets Dec 29, 2pm (UTC)', WEEK), FRESH)),
      ['session-line!'],
    );
    assert.deepEqual(
      issues(answer(report(SESSION, 'Current week (all models): 75% left'), FRESH)),
      ['week-line!'],
    );
    assert.deepEqual(issues(answer(report('Session 5%', 'Week 25%'), FRESH)), [
      'session-line!',
      'week-line!',
    ]);
    assert.deepEqual(
      issues(answer(report('Current session: 5% used · 1h 58m of 5h', WEEK), FRESH)),
      ['session-line!'],
    );
  });

  it('finds a debug log that no longer tells how fresh the usage is, but not in an old version', () => {
    const run = answer(report(SESSION, WEEK), 'Plan usage loaded');
    assert.deepEqual(issues(run), ['freshness']);
    assert.deepEqual(issues(run, null), ['freshness']);
    assert.deepEqual(issues(run, '2.1.300'), []);
  });

  it('finds the debug log option refused by a version known to have it', () => {
    const run = { ...answer(report(SESSION, WEEK)), command: 'claude -p /usage' };
    assert.deepEqual(issues(run), ['debug-option']);
    assert.deepEqual(issues(run, '2.1.300'), []);
    assert.deepEqual(issues(run, null), []);
  });

  it('finds an answer that is not the expected JSON, or another option refused', () => {
    assert.deepEqual(issues(ran('Usage: 5%', log(FRESH))), ['output']);
    assert.deepEqual(issues(answer({ session: 5 }, FRESH)), ['output']);
    const run = { code: 1, signal: null, stdout: '', stderr: "error: unknown option '--x'\n" };
    assert.deepEqual(issues(ran('', '', { run })), ['options!']);
    assert.deepEqual(issues(ran('', '', { run }), '2.1.300'), []);
  });

  it('finds the binary missing from the extension only when Claude Code could not start', () => {
    const none = { command: 'claude', endedAt: END };
    assert.deepEqual(checkFormat(none, null, true).issues, [{ code: 'binary', certain: false }]);
    assert.deepEqual(checkFormat(none, null).issues, []);
    const run = answer(report(SESSION, WEEK), FRESH);
    assert.deepEqual(checkFormat(run, V, true).issues, []);
  });

  it('finds nothing in failures of another cause, which tell nothing of the formats', () => {
    const signedOut = JSON.stringify({ subtype: 'success', is_error: true, result: 'Log in' });
    const failures: CheckedRun['run'][] = [
      { code: 1, signal: null, stdout: signedOut, stderr: log() },
      { code: null, signal: 'SIGTERM', stdout: '', stderr: log('x') },
      { code: 1, signal: null, stdout: '', stderr: 'Segmentation fault\n' },
    ];
    for (const run of failures)
      assert.deepEqual(checkFormat(ran('', '', { run }), V), {
        version: V,
        issues: [],
        answered: false,
      });
  });
});

describe('checkFormat with JSON', () => {
  const json = (five_hour: object | null, seven_day: object | null, ...debug: string[]) =>
    ran(
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          response: { rate_limits_available: true, rate_limits: { five_hour, seven_day } },
        },
      }),
      log(...debug),
    );
  const five = { utilization: 5, resets_at: '2026-12-29T13:00:00+00:00' };
  const week = { utilization: 25, resets_at: '2026-12-31T23:00:00+00:00' };

  it('finds nothing in what Claude Code answers today, refreshed or not', () => {
    assert.deepEqual(issues(json(five, week, FRESH)), []);
    assert.deepEqual(issues(json({ utilization: 0, resets_at: null }, null, FRESH)), []);
    assert.deepEqual(issues(json(five, week, ...REFUSED)), []);
    assert.equal(checkFormat(json(five, week, FRESH), V).answered, true);
  });

  it('finds a reset time missing or too far, and usage nothing dates', () => {
    assert.deepEqual(issues(json({ ...five, resets_at: null }, week, FRESH)), ['session-reset']);
    const late = { ...week, resets_at: '2027-02-01T00:00:00Z' };
    assert.deepEqual(issues(json(five, late, FRESH)), ['week-reset']);
    assert.deepEqual(issues(json(five, week, 'Plan usage loaded')), ['freshness']);
    assert.deepEqual(issues(json(five, week, 'Plan usage loaded'), '2.1.300'), []);
  });

  it('reports the windows it read, and why the JSON was not enough', () => {
    const ctx = {
      extensionVersion: 'x',
      claudeVersion: V,
      vscodeVersion: 'x',
      system: 'x',
      home: '/home/jane',
      userName: 'jane',
    };
    const read = formatReport([], json(five, { ...week, secret: 1 }, FRESH), ctx).body;
    assert.ok(
      read.includes('five_hour: {"utilization":5,"resets_at":"2026-12-29T13:00:00+00:00"}'),
    );
    assert.ok(!read.includes('secret'));
    const unread = { command: '', error: 'no window', run: json(null, null).run! };
    const text = answer(report(SESSION, WEEK), FRESH);
    const { body } = formatReport([], { ...text, unread: unread as CheckedRun['unread'] }, ctx);
    assert.ok(body.includes('Usage as JSON: no window\nfive_hour: null\n'));
    assert.ok(body.includes(SESSION));
  });
});

describe('isOldVersion', () => {
  it('compares each part as a number', () => {
    for (const v of ['2.1.336', '2.0.999', '1.9.0']) assert.equal(isOldVersion(v), true, v);
    for (const v of ['2.1.337', '2.1.1000', '2.2.0', '3.0.0', null, 'x'])
      assert.equal(isOldVersion(v), false, String(v));
  });
});

describe('nextFormat', () => {
  const check = (codes: FormatCode[], over: Partial<FormatCheck> = {}): FormatCheck => ({
    version: V,
    issues: codes.map((code) => ({ code, certain: false })),
    answered: true,
    ...over,
  });

  it('alerts after several uncertain requests in a row, which a readable one ends', () => {
    let state = nextFormat(undefined, check(['freshness']));
    state = nextFormat(state, check(['freshness']));
    assert.deepEqual(alertCodes(state), []);
    // A request without an answer in between tells nothing.
    state = nextFormat(state, check([], { answered: false, version: null }));
    state = nextFormat(state, check(['freshness']));
    assert.deepEqual(alertCodes(state), ['freshness']);
    assert.equal(nextFormat(state, check([])), undefined);
  });

  it('alerts at once when it is certain', () => {
    const state = nextFormat(undefined, {
      ...check([]),
      issues: [{ code: 'week-reset', certain: true }],
    });
    assert.deepEqual(state, { version: V, counts: { 'week-reset': ALERT_AFTER } });
    assert.deepEqual(alertCodes(state), ['week-reset']);
  });

  it('starts over with another version', () => {
    const state = { version: V, counts: { freshness: ALERT_AFTER } };
    const next = nextFormat(state, check(['freshness'], { version: '2.1.359' }));
    assert.deepEqual(next, { version: '2.1.359', counts: { freshness: 1 } });
  });

  it('reads back what it wrote, without what it does not know', () => {
    const state = { version: V, counts: { freshness: 2 } };
    assert.deepEqual(formatFromFile(JSON.parse(JSON.stringify(state))), state);
    assert.deepEqual(formatFromFile({ ...state, counts: { freshness: 2, other: 1 } }), state);
    for (const v of [undefined, null, 'x', {}, { counts: { other: 1 } }])
      assert.equal(formatFromFile(v), undefined);
  });
});

describe('formatReport', () => {
  const ctx = {
    extensionVersion: '0.10.0',
    claudeVersion: V,
    vscodeVersion: '1.107.0',
    system: 'linux x64',
    home: '/home/jane',
    userName: 'jane',
  };
  const changed = answer(
    report(SESSION, 'Current week (all models): 25% used · resets 2027-01-01'),
    'Reading through symlink: /home/jane/.claude/plugins/secret-plugin/manifest.json',
    FRESH,
  );

  it('gives the versions and only the lines about the usage', () => {
    const { title, body } = formatReport(['week-reset'], changed, ctx);
    assert.equal(title, 'Format change, Claude Code 2.1.358: weekly reset time not readable');
    assert.equal(
      body,
      `Claude Usage can no longer read part of what Claude Code prints:

- weekly reset time not readable

- Claude Usage: 0.10.0
- Claude Code: 2.1.358
- VS Code: 1.107.0
- System: linux x64

What Claude Code printed about the usage:

\`\`\`text
Exit: code 0
${SESSION}
Current week (all models): 25% used · resets 2027-01-01
2026-12-29T09:58:28.419Z [DEBUG] ${FRESH}
\`\`\`
`,
    );
  });

  it('leaves out skills and plugins even when the heading before them is reworded', () => {
    const text = report(SESSION, WEEK).replace("What's contributing", 'What adds');
    const { body } = formatReport([], answer(text, FRESH), ctx);
    assert.ok(!body.includes('weekly-session-notes'));
    assert.ok(!body.includes('many hours'));
  });

  it('works for what was not detected, and without any request', () => {
    const { title, body } = formatReport([], null, { ...ctx, claudeVersion: null });
    assert.equal(title, 'Format change, Claude Code: usage not read correctly');
    assert.ok(body.includes('- Claude Code: unknown\n'));
    assert.ok(body.includes('(no request recorded)'));
  });

  it('hides what may identify the user', () => {
    const hide = (s: string) => anonymize(s, ctx);
    assert.equal(hide('at /home/jane/.claude and /var/home/jane/x'), 'at ~/.claude and ~/x');
    assert.equal(hide('C:\\Users\\Jane\\x /Users/bob/y'), '~\\x ~/y');
    assert.equal(hide('Jane, janet, jane@example.com'), '<user>, janet, <email>');
    assert.equal(hide('org a39d6fa2-cf4a-41ea-abbb-2db9ec9f0505'), 'org <id>');
    assert.equal(hide(`token sk-ant-${'x'.repeat(40)}`), 'token <id>');
    assert.equal(anonymize('/srv/me/x', { home: '/srv/me', userName: 'jane' }), '~/x');
    assert.equal(anonymize('a cat', { home: '/', userName: 'a' }), 'a cat');
  });
});

describe('newIssueUrl', () => {
  const ISSUES = 'https://github.com/o/r/issues';

  it('fills the title and the body, as GitHub decodes them', () => {
    const report = { title: 'a & b #1', body: '- 5% + é\n```text\nx\n```\n' };
    const url = new URL(newIssueUrl(ISSUES, report));
    assert.equal(url.origin + url.pathname, `${ISSUES}/new`);
    assert.equal(url.searchParams.get('title'), report.title);
    assert.equal(url.searchParams.get('body'), report.body);
  });

  it('drops the last lines printed when the address would be too long', () => {
    const lines = Array.from({ length: 100 }, (_, i) => `${i} ${'é'.repeat(50)}`);
    const body = ['Intro', '```text', ...lines, '```', ''].join('\n');
    const url = newIssueUrl(ISSUES, { title: 't', body });
    assert.ok(url.length <= URL_MAX);
    const kept = new URL(url).searchParams.get('body') ?? '';
    assert.ok(kept.startsWith('Intro\n```text\n0 é'));
    assert.ok(kept.endsWith('é\n```\n'));
  });

  it('finds the reports already made by the start of their title', () => {
    const q = new URL(reportedUrl(ISSUES)).searchParams.get('q');
    assert.equal(q, 'is:issue in:title "Format change"');
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLog, rateLimit, windowLines } from '../src/cliUsage.ts';
import {
  TEXTS,
  issueAction,
  issueIds,
  issueText,
  runFindings,
  textFindings,
  typeFindings,
} from '../scripts/formatWatch.ts';
import type { Finding, WatchedRun } from '../scripts/formatWatch.ts';

const text = (id: string) => TEXTS.find((t) => t.id === id)!.text;
const ids = (findings: Finding[]) => findings.map((f) => f.id);
const finding = (id: string): Finding => ({ id, summary: `${id} changed` });

describe('TEXTS', () => {
  it('are the ones the extension reads', () => {
    assert.equal(classifyLog(`${text('text-fresh')} after 1 attempt(s)`).kind, 'fresh');
    const snapshot = `Usage read ${text('text-snapshot')}54${text('text-snapshot-age')}`;
    assert.deepEqual(classifyLog(snapshot), { kind: 'snapshot', ageSeconds: 54 });
    assert.equal(classifyLog(text('text-failed')).kind, 'failed');
    assert.equal(classifyLog(text('text-empty')).kind, 'failed');
    const refused = `fetchUtilization: 429 remembered; ${text('text-wait')}300s`;
    assert.deepEqual(rateLimit(refused), { waitSeconds: 300 });
    const lines = windowLines(`${text('text-session')}: 4% used\n${text('text-week')}: 6% used`);
    assert.deepEqual([lines.five_hour?.used, lines.seven_day?.used], [4, 6]);
  });
});

describe('textFindings', () => {
  const binary = (texts: string[], encoding: BufferEncoding = 'latin1') =>
    Buffer.concat(texts.map((t) => Buffer.from(`\0${t}\0`, encoding)));
  const all = TEXTS.map((t) => t.text);

  it('finds the texts that are missing, in either encoding', () => {
    assert.deepEqual(textFindings(binary(all)), []);
    assert.deepEqual(textFindings(binary(all, 'utf16le')), []);
    const [missing] = textFindings(binary(all.filter((t) => t !== text('text-wait'))));
    assert.equal(missing.id, 'text-wait');
    assert.equal(
      missing.summary,
      '`not asking again for` not found (debug log: wait after a rate limit)',
    );
  });

  it('doubts the check itself when every text is missing', () => {
    assert.deepEqual(ids(textFindings(binary([]))), ['texts-hidden']);
  });
});

describe('runFindings', () => {
  const stderr = '2026-12-30T00:44:31.353Z [DEBUG] Loaded settings\n';
  const answer = { rate_limits_available: false, rate_limits: null };
  const response = { subtype: 'success', response: answer };
  // Claude Code 2.1.358 without a login: another message comes first.
  const json: WatchedRun = {
    code: 0,
    stdout: `{"type":"system","subtype":"ui_invalidate"}\n${JSON.stringify({ type: 'control_response', response })}\n`,
    stderr,
  };
  const report: WatchedRun = {
    code: 0,
    stdout: JSON.stringify({ subtype: 'success', is_error: false, result: 'Estimated cost: $0' }),
    stderr,
  };

  it('finds nothing in what Claude Code answers without a login', () => {
    assert.deepEqual(runFindings(json, report), []);
  });

  it('finds a request or an option it no longer knows, with what it says', () => {
    const refused = { code: 1, stdout: '', stderr: `${stderr}error: unknown option '--verbose'\n` };
    const [found, ...others] = runFindings(refused, report);
    assert.deepEqual(others, []);
    assert.equal(found.id, 'json-request');
    assert.equal(
      found.details,
      "Exit: code 1\nOutput: (empty)\nError: error: unknown option '--verbose'",
    );
    assert.deepEqual(ids(runFindings(json, refused)), ['text-request']);
  });

  it('finds a debug log that is missing or has another format', () => {
    assert.deepEqual(ids(runFindings({ ...json, stderr: '' }, report)), ['debug-log']);
    assert.deepEqual(ids(runFindings(json, { ...report, stderr: 'debug: x\n' })), ['debug-log']);
  });
});

describe('typeFindings', () => {
  it('gives the errors of the compiler, if any', () => {
    assert.deepEqual(typeFindings('\n'), []);
    const [found] = typeFindings("probe.ts(9,1): error TS2339: Property 'five_hour' does not…\n");
    assert.equal(found.id, 'json-type');
    assert.ok(found.details?.includes('five_hour'));
  });
});

describe('issueText', () => {
  it('lists the findings, and holds their ids to compare them later', () => {
    const { title, body } = issueText('2.1.400', [
      { id: 'text-wait', summary: '`a` not found' },
      { id: 'json-type', summary: 'Another type', details: 'x\ny' },
    ]);
    assert.equal(title, 'Claude Code 2.1.400: a not found (+1)');
    assert.ok(
      body.includes('- `a` not found\n- Another type\n\n  ```text\n  x\n  y\n  ```\n'),
      body,
    );
    assert.deepEqual(issueIds(body), ['json-type', 'text-wait']);
    assert.deepEqual(issueIds('written by someone'), []);
  });
});

describe('issueAction', () => {
  const [a, b] = [finding('a'), finding('b')];
  const issue = (findings: Finding[], over = {}) => ({
    body: issueText('2.1.400', findings).body,
    open: true,
    closedByWatch: false,
    ...over,
  });
  const dismissed = { open: false };
  const ended = { open: false, closedByWatch: true };

  it('opens an issue only for the first findings', () => {
    assert.equal(issueAction(null, []), 'none');
    assert.equal(issueAction(null, [a]), 'create');
  });

  it('writes nothing while the findings are the same, whatever their order', () => {
    assert.equal(issueAction(issue([a, b]), [b, a]), 'none');
  });

  it('updates the open issue when they change, and closes it when none is left', () => {
    assert.equal(issueAction(issue([a]), [a, b]), 'update');
    assert.equal(issueAction(issue([a, b]), [a]), 'update');
    assert.equal(issueAction(issue([a]), []), 'close');
  });

  it('respects an issue someone closed, unless there is something else', () => {
    assert.equal(issueAction(issue([a, b], dismissed), [a, b]), 'none');
    assert.equal(issueAction(issue([a, b], dismissed), [a]), 'none');
    assert.equal(issueAction(issue([a], dismissed), [a, b]), 'create');
    assert.equal(issueAction(issue([a], dismissed), []), 'none');
  });

  it('reopens the issue it closed when the same comes back', () => {
    assert.equal(issueAction(issue([a], ended), [a]), 'reopen');
    assert.equal(issueAction(issue([a], ended), [b]), 'create');
    assert.equal(issueAction(issue([a], ended), []), 'none');
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatItem, mdText, statusItem } from '../src/statusBar.ts';
import type { ItemContext } from '../src/statusBar.ts';
import { barStyle } from '../src/usage.ts';
import type { WindowState } from '../src/usage.ts';

const NOW = Date.parse('2026-12-07T11:30:10Z');
const SHOW = '[Show details](command:claudeUsage.showLastError)';
const PASSED = "⚠ Reset time passed in Claude Code's answer: usage not updated\\.";

/** The 5-hour session past its reset: kept at 40 %, fetched at 10:00. */
const session: WindowState = {
  key: 'five_hour',
  label: '5h',
  seconds: 5 * 3600,
  byDay: false,
  used: 40,
  time: 100,
  remain: 0,
  level: 'bad',
  segments: null,
  offHours: [],
  fetch: { at: Date.parse('2026-12-07T10:00:10Z'), unconfirmed: false },
  resetPassed: true,
};
/** The week, updated by the same answer: unconfirmed, 10 s ago. */
const weekly: WindowState = {
  key: 'seven_day',
  label: '7d',
  seconds: 7 * 86400,
  byDay: true,
  used: 33,
  time: 55,
  remain: 354240,
  level: 'under',
  segments: null,
  offHours: [],
  fetch: { at: NOW - 10_000, unconfirmed: true },
  resetPassed: false,
};

const ctx: ItemContext = {
  parts: { bar: false, used: true, time: true },
  style: barStyle(undefined),
  error: null,
  source: null,
  click: 'refresh',
  beaker: false,
  proxyLine: '',
  now: NOW,
};

describe('statusItem', () => {
  it('marks only the window whose reset passed, with the sentence in place of the countdown', () => {
    assert.deepEqual(statusItem(session, ctx), {
      text: '$(warning) 5h 40% ⏱100%',
      tooltip:
        '**Claude 5-hour session limit**\n\n' +
        '- Usage: **40.0%**\n- Elapsed time: **100%**\n- Pace: -60 pts\n\n' +
        `${PASSED}\n\n_Fetched 1h30 ago · click to refresh_`,
    });
    assert.deepEqual(statusItem(weekly, ctx), {
      text: '7d 33% ⏱55%',
      tooltip:
        '**Claude weekly limit**\n\n' +
        '- Usage: **33.0%**\n- Elapsed time: **55%** (resets in 4.1 days)\n- Pace: -22 pts\n\n' +
        '_Fetched ≥ 0 min ago · click to refresh_',
    });
  });

  it('marks every window and adds the error line when every reset passed', () => {
    const error = "Claude Code's usage is out of date: both reset times have passed.";
    const errorLine = `\n\n⚠ Claude Code's usage is out of date: both reset times have passed\\. · ${SHOW}`;
    const both = { ...ctx, error };
    const s = statusItem(session, both);
    assert.equal(s.text, '$(warning) 5h 40% ⏱100%');
    assert.ok(s.tooltip.includes(PASSED));
    assert.ok(s.tooltip.endsWith(`_Fetched 1h30 ago · click to refresh_${errorLine}`));
    const w = statusItem({ ...weekly, resetPassed: true }, both);
    assert.equal(w.text, '$(warning) 7d 33% ⏱55%');
    assert.ok(w.tooltip.includes(PASSED));
    assert.ok(!w.tooltip.includes('resets in'));
    assert.ok(w.tooltip.endsWith(errorLine));
  });

  it('marks a window not past its reset after a failure, and keeps its countdown', () => {
    const w = statusItem(weekly, { ...ctx, error: 'Claude Code /usage timed out.' });
    assert.equal(w.text, '$(warning) 7d 33% ⏱55%');
    assert.ok(w.tooltip.includes('(resets in 4.1 days)'));
    assert.ok(!w.tooltip.includes(PASSED));
    assert.ok(w.tooltip.endsWith(`\n\n⚠ Claude Code /usage timed out\\. · ${SHOW}`));
  });

  it('shows a dash for a window past its reset with no usage kept', () => {
    const first = { ...session, used: null, time: null, remain: null, fetch: null };
    assert.deepEqual(statusItem(first, ctx), {
      text: '$(warning) 5h —',
      tooltip:
        '**Claude 5-hour session limit**\n\n' +
        '- Usage: **—**\n- Elapsed time: **—**\n- Pace: —\n\n' +
        `${PASSED}\n\n_Fetched never · click to refresh_`,
    });
  });

  it('shows no warning when no reset passed and the usage is up to date', () => {
    const s = statusItem({ ...session, resetPassed: false, time: 60, remain: 7200 }, ctx);
    assert.equal(s.text, '5h 40% ⏱60%');
    assert.ok(s.tooltip.includes('- Elapsed time: **60%** (resets in 2h00)\n- Pace: -20 pts'));
    assert.ok(!s.tooltip.includes('⚠'));
  });

  it('shows the preview or the test proxy', () => {
    const proxyLine = '\n\nTest proxy: Simulated success';
    const s = statusItem(weekly, {
      ...ctx,
      source: 'preview, 12 s left',
      click: 'end the preview',
      beaker: true,
      proxyLine,
    });
    assert.equal(s.text, '$(beaker) 7d 33% ⏱55%');
    assert.ok(s.tooltip.endsWith(`_Preview, 12 s left · click to end the preview_${proxyLine}`));
  });

  it('builds the text from the parts and bar style chosen', () => {
    const parts = { bar: true, used: false, time: false };
    const style = barStyle('operators');
    const { text } = statusItem({ ...weekly, used: 50, time: null }, { ...ctx, parts, style });
    assert.equal(text, '7d =====−−−−−');
  });
});

describe('mdText', () => {
  it('shows Markdown characters as they are', () => {
    assert.equal(mdText('C:\\my_dir\\*.json'), 'C:\\\\my\\_dir\\\\\\*\\.json');
  });
});

describe('formatItem', () => {
  it('says what cannot be read, with links to report it', () => {
    const { text, tooltip } = formatItem(
      ['week-reset', 'freshness'],
      '2.1.358',
      'https://github.com/o/r/issues?q=x',
    );
    assert.equal(text, '$(bug) Claude format changed');
    assert.ok(tooltip.startsWith('**Claude Code 2\\.1\\.358 changed what it prints**\n\n'));
    assert.ok(tooltip.includes('- weekly reset time not readable\n- debug log no longer tells'));
    for (const action of ['report', 'view', 'copy', 'ignore'])
      assert.ok(tooltip.includes(`](command:claudeUsage.formatChange.${action})`), action);
    assert.ok(tooltip.includes('[Already reported?](https://github.com/o/r/issues?q=x)'));
  });
});

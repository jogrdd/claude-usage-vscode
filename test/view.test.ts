import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { esc, fmtReset, viewHtml } from '../src/view.ts';
import type { ViewMessage } from '../src/view.ts';
import type { WindowState } from '../src/usage.ts';

const session: WindowState = {
  key: 'five_hour',
  label: '5h',
  seconds: 5 * 3600,
  used: 62.4,
  time: 40.2,
  remain: 2 * 3600 + 13 * 60 + 20,
  level: 'warn',
};
const weekly: WindowState = {
  key: 'seven_day',
  label: '7d',
  seconds: 7 * 86400,
  used: 20,
  time: 55,
  remain: 354240,
  level: 'under',
};
/** Formats any fetch time as a fixed local time. */
const localTime = () => '14:32:05';

const msg = (over: Partial<ViewMessage> = {}): ViewMessage => ({
  states: [session, weekly],
  error: null,
  source: 'fetched 1 min ago',
  fetchedAt: 1_700_000_000_000,
  ...over,
});

describe('fmtReset', () => {
  it('shows hours and zero-padded minutes under a day, days with one decimal from a day', () => {
    assert.equal(fmtReset(2 * 3600 + 5 * 60 + 59), '2h 05m');
    assert.equal(fmtReset(86399), '23h 59m');
    assert.equal(fmtReset(86400), '1.0 days');
    assert.equal(fmtReset(354240), '4.1 days');
  });

  it('shows a dash when the reset time is unknown', () => {
    assert.equal(fmtReset(null), '—');
  });
});

describe('esc', () => {
  it('escapes the characters that would break text or a quoted attribute', () => {
    assert.equal(esc(`a & b <i> "c" 'd'`), `a &amp; b &lt;i&gt; &quot;c&quot; 'd'`);
  });
});

describe('detailed view', () => {
  it('shows each window on three tiers, then the legend and the local fetch time', () => {
    assert.equal(
      viewHtml(msg(), localTime),
      '<div class="row"><div class="head"><span class="title">5-hour session</span>' +
        '<span class="nums">62% used · 40% time</span></div>' +
        '<div class="track"><div class="fill warn" style="width:62.4%"></div>' +
        '<div class="mark" style="left:40.2%"></div></div>' +
        '<div class="sub"><span>resets in 2h 13m</span><span>+22 pts</span></div></div>' +
        '<div class="row"><div class="head"><span class="title">Weekly</span>' +
        '<span class="nums">20% used · 55% time</span></div>' +
        '<div class="track"><div class="fill under" style="width:20%"></div>' +
        '<div class="mark" style="left:55%"></div></div>' +
        '<div class="sub"><span>resets in 4.1 days</span><span>-35 pts</span></div></div>' +
        '<div class="foot">Bar = usage · line = elapsed time · fetched 14:32:05</div>',
    );
  });

  it('puts the error above the windows, with its details link', () => {
    const html = viewHtml(msg({ states: [null, weekly], error: 'Not <read>.' }), localTime);
    assert.ok(
      html.startsWith(
        '<div class="err">⚠ Not &lt;read&gt;. <a href="#" id="details">Show details</a></div>' +
          '<div class="row"><div class="head"><span class="title">Weekly</span>',
      ),
    );
    assert.ok(!html.includes('5-hour session'));
  });

  it('leaves out the elapsed-time line and the pace when the elapsed time is unknown', () => {
    const html = viewHtml(
      msg({ states: [{ ...session, time: null, remain: null }, null] }),
      () => '',
    );
    assert.ok(html.includes('<span class="nums">62% used · — time</span>'));
    assert.ok(!html.includes('class="mark"'));
    assert.ok(html.includes('<span>resets in —</span><span></span>'));
  });

  it('names the data source given by the extension when nothing was fetched', () => {
    const html = viewHtml(msg({ fetchedAt: null, source: 'simulated data' }), localTime);
    assert.ok(html.endsWith('line = elapsed time · simulated data</div>'));
  });
});

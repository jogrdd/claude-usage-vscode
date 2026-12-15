import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RESET_PASSED_TEXT, esc, fmtReset, viewDesign, viewHtml } from '../src/view.ts';
import type { ViewMessage } from '../src/view.ts';
import type { WindowState } from '../src/usage.ts';
import type { DaySegment } from '../src/weekDays.ts';

/** Read at the same moment as the other window, confirmed. */
const FETCH = { at: 1_700_000_000_000, unconfirmed: false };
const session: WindowState = {
  key: 'five_hour',
  label: '5h',
  seconds: 5 * 3600,
  byDay: false,
  used: 62.4,
  time: 40.2,
  remain: 2 * 3600 + 13 * 60 + 20,
  level: 'warn',
  segments: null,
  offHours: [],
  fetch: FETCH,
  resetPassed: false,
};
const weekly: WindowState = {
  key: 'seven_day',
  label: '7d',
  seconds: 7 * 86400,
  byDay: true,
  used: 20,
  time: 55,
  remain: 354240,
  level: 'under',
  segments: null,
  offHours: [],
  fetch: FETCH,
  resetPassed: false,
};
/** Formats any fetch time as a fixed local time. */
const localTime = () => '14:32:05';
/** Formats a fetch time as its UTC time of day, to tell times apart. */
const utcTime = (ms: number) => new Date(ms).toISOString().slice(11, 19);
const at = (time: string) => Date.parse(`2026-12-07T${time}Z`);

const msg = (over: Partial<ViewMessage> = {}): ViewMessage => ({
  design: 'detailed',
  states: [session, weekly],
  error: null,
  source: 'fetched never',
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
  it('shows each window on two lines: name, reset and numbers, then the bar; then the footer', () => {
    assert.equal(
      viewHtml(msg(), localTime),
      '<div class="row"><div class="head"><span class="title">5-hour session</span>' +
        '<span class="when">resets in 2h 13m</span>' +
        '<span class="nums">62% used · 40% time</span></div>' +
        '<div class="track"><div class="fill warn" style="width:62.4%"></div>' +
        '<div class="mark" style="left:40.2%"></div></div></div>' +
        '<div class="row"><div class="head"><span class="title">Weekly</span>' +
        '<span class="when">resets in 4.1 days</span>' +
        '<span class="nums">20% used · 55% time</span></div>' +
        '<div class="track"><div class="fill under" style="width:20%"></div>' +
        '<div class="mark" style="left:55%"></div></div></div>' +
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

  it('leaves out the elapsed-time line and shows dashes when the times are unknown', () => {
    const html = viewHtml(
      msg({ states: [{ ...session, time: null, remain: null }, null] }),
      () => '',
    );
    assert.ok(html.includes('<span class="nums">62% used · — time</span>'));
    assert.ok(!html.includes('class="mark"'));
    assert.ok(html.includes('<span class="when">resets in —</span>'));
  });

  it('names the data source given by the extension when no window shown was fetched', () => {
    const states = [
      { ...session, fetch: null },
      { ...weekly, fetch: null },
    ];
    const html = viewHtml(msg({ states, source: 'preview, 12 s left' }), localTime);
    assert.ok(html.endsWith('line = elapsed time · preview, 12 s left</div>'));
  });

  it('shows an unconfirmed fetch time as an upper bound', () => {
    const fetch = { ...FETCH, unconfirmed: true };
    const states = [
      { ...session, fetch },
      { ...weekly, fetch },
    ];
    const html = viewHtml(msg({ states }), localTime);
    assert.ok(html.endsWith('line = elapsed time · fetched ≤ 14:32:05</div>'));
  });

  /** The footer's text after the legend, for the windows given. */
  const foot = (states: ViewMessage['states']) => {
    const html = viewHtml(msg({ states }), utcTime);
    return html.slice(html.indexOf('line = elapsed time · ') + 22, -'</div>'.length);
  };

  it("gives each window's time in the footer when the windows were not read together", () => {
    assert.equal(
      foot([
        { ...session, fetch: { at: at('10:00:00'), unconfirmed: false } },
        { ...weekly, fetch: { at: at('11:30:05'), unconfirmed: true } },
      ]),
      'fetched 10:00:00 (5h session) / ≤ 11:30:05 (weekly)',
    );
  });

  it('gives each window its time when the times match but only one is unconfirmed', () => {
    assert.equal(
      foot([
        { ...session, fetch: { at: at('10:00:00'), unconfirmed: true } },
        { ...weekly, fetch: { at: at('10:00:00'), unconfirmed: false } },
      ]),
      'fetched ≤ 10:00:00 (5h session) / 10:00:00 (weekly)',
    );
  });

  it('leaves a hidden window out of the footer', () => {
    assert.equal(
      foot([null, { ...weekly, fetch: { at: at('11:30:05'), unconfirmed: true } }]),
      'fetched ≤ 11:30:05',
    );
  });

  it('says never for a window shown that was never read, beside one that was', () => {
    assert.equal(
      foot([
        { ...session, fetch: null },
        { ...weekly, fetch: { at: at('11:30:05'), unconfirmed: true } },
      ]),
      'fetched never (5h session) / ≤ 11:30:05 (weekly)',
    );
  });
});

describe('a window whose reset time had passed', () => {
  const passed = { ...session, resetPassed: true, remain: 0 };
  /** Kept from no earlier answer: no usage to show. */
  const empty: WindowState = {
    ...session,
    used: null,
    time: null,
    remain: null,
    level: 'under',
    fetch: null,
    resetPassed: true,
  };
  const compactLine = (html: string, label: string) =>
    html.split('<div class="line"').find((l) => l.includes(`<span class="label">${label}</span>`));

  it('shows the warning in place of its reset time in the detailed design, not on the other', () => {
    const html = viewHtml(msg({ states: [passed, weekly] }), localTime);
    assert.ok(
      html.includes(
        '<span class="title">5-hour session</span>' +
          '<span class="when">⚠ reset passed · not updated</span>' +
          '<span class="nums">62% used · 40% time</span>',
      ),
    );
    assert.ok(html.includes('<span class="when">resets in 4.1 days</span>'));
    assert.ok(!html.includes('class="err"'));
  });

  it('shows "⚠ stale" in place of its reset cell in the compact design, not on the other', () => {
    const html = viewHtml(msg({ design: 'compact', states: [passed, weekly] }), localTime);
    assert.ok(
      compactLine(html, '5h')?.includes(
        '<span class="pct">62%</span><span class="reset">⚠ stale</span>',
      ),
    );
    assert.ok(compactLine(html, 'Week')?.includes('<span class="reset">4.1 days</span>'));
    assert.ok(!html.includes('class="ecell"'));
  });

  it("says why in its compact line's tooltip, in place of the time to reset", () => {
    const html = viewHtml(msg({ design: 'compact', states: [passed, weekly] }), localTime);
    assert.equal(
      compactLine(html, '5h')?.slice(' title="'.length, compactLine(html, '5h')?.indexOf('">')),
      `5-hour session\nUsage: 62%\nElapsed time: 40%\n${RESET_PASSED_TEXT}\n` +
        'Bar = usage · line = elapsed time · fetched 14:32:05',
    );
  });

  it('shows a dash as usage and an empty bar when no usage was kept', () => {
    const detailed = viewHtml(msg({ states: [empty, weekly] }), localTime);
    assert.ok(
      detailed.includes(
        '<span class="when">⚠ reset passed · not updated</span>' +
          '<span class="nums">— used · — time</span></div>' +
          '<div class="track"><div class="fill under" style="width:0%"></div></div>',
      ),
    );
    const compact = viewHtml(msg({ design: 'compact', states: [empty, weekly] }), localTime);
    const line = compactLine(compact, '5h');
    assert.ok(line?.includes('<span class="pct">—</span><span class="reset">⚠ stale</span>'));
    assert.ok(line?.includes('\nUsage: —\n'));
    assert.ok(line?.includes('<div class="fill under" style="width:0%"></div>'));
  });

  it('shows the warning on both windows without usage under the error', () => {
    const emptyWeekly: WindowState = { ...weekly, ...empty, key: 'seven_day', label: '7d' };
    const error = "Claude Code's usage is out of date: both reset times have passed.";
    const detailed = viewHtml(msg({ states: [empty, emptyWeekly], error }), localTime);
    assert.ok(detailed.startsWith(`<div class="err">⚠ ${esc(error)} `));
    assert.equal(
      detailed.split('<span class="when">⚠ reset passed · not updated</span>').length,
      3,
    );
    const compact = viewHtml(
      msg({ design: 'compact', states: [empty, emptyWeekly], error }),
      localTime,
    );
    assert.ok(compact.includes('<span class="ecell"'));
    for (const label of ['5h', 'Week'])
      assert.ok(
        compactLine(compact, label)?.includes(
          '<span class="pct">—</span><span class="reset">⚠ stale</span>',
        ),
        label,
      );
  });
});

describe('viewDesign', () => {
  it('selects the compact design only for exactly "compact"', () => {
    assert.equal(viewDesign('compact'), 'compact');
    assert.equal(viewDesign('detailed'), 'detailed');
    assert.equal(viewDesign(undefined), 'detailed');
    assert.equal(viewDesign('Compact'), 'detailed');
    assert.equal(viewDesign('foo'), 'detailed');
  });
});

describe('before any data', () => {
  it('shows only "Loading…" in both designs, with no footer', () => {
    for (const design of ['detailed', 'compact'] as const)
      assert.equal(viewHtml(msg({ design, states: [null, null] }), localTime), 'Loading…');
  });

  it('keeps the error and the footer of the detailed design when reading failed', () => {
    const html = viewHtml(msg({ states: [null, null], error: 'Not read.' }), localTime);
    assert.ok(html.startsWith('<div class="err">⚠ Not read. '));
    assert.ok(
      html.endsWith('<div class="foot">Bar = usage · line = elapsed time · fetched never</div>'),
    );
  });
});

describe('compact view', () => {
  const compact = (over: Partial<ViewMessage> = {}) =>
    viewHtml(msg({ design: 'compact', ...over }), localTime);
  /** The opening tag of the line of the window with this label, which carries its tooltip. */
  const lineTitle = (html: string, label: string) => {
    const lines = html.split('<div class="line" title="').slice(1);
    const line = lines.find((l) => l.includes(`<span class="label">${label}</span>`));
    assert.ok(line, `no ${label} line`);
    return line.slice(0, line.indexOf('"'));
  };

  it('shows one line per window: label, colored bar with its elapsed-time line, usage, reset', () => {
    const html = compact();
    assert.equal(
      html.replace(/ title="[^"]*"/g, ''),
      '<div class="compact">' +
        '<div class="line"><span class="label">5h</span>' +
        '<div class="bar"><div class="track"><div class="fill warn" style="width:62.4%"></div>' +
        '<div class="mark" style="left:40.2%"></div></div></div>' +
        '<span class="pct">62%</span><span class="reset">2h 13m</span></div>' +
        '<div class="line"><span class="label">Week</span>' +
        '<div class="bar"><div class="track"><div class="fill under" style="width:20%"></div>' +
        '<div class="mark" style="left:55%"></div></div></div>' +
        '<span class="pct">20%</span><span class="reset">4.1 days</span></div>' +
        '</div>',
    );
    assert.ok(!html.includes('pts'));
    assert.ok(!html.includes('foot'));
  });

  it('colors each bar with the same level classes as the detailed design', () => {
    for (const level of ['under', 'ok', 'warn', 'bad'] as const)
      assert.ok(
        compact({ states: [{ ...session, level }, null] }).includes(
          `<div class="fill ${level}" style="width:62.4%">`,
        ),
      );
  });

  it("puts the window's details, the data source and the legend in the line's tooltip", () => {
    assert.equal(
      lineTitle(compact(), 'Week'),
      'Weekly\nUsage: 20%\nElapsed time: 55%\nResets in 4.1 days\n' +
        'Bar = usage · line = elapsed time · fetched 14:32:05',
    );
    const preview = compact({
      states: [{ ...session, fetch: null }, null],
      source: 'preview, 12 s left',
    });
    assert.equal(
      lineTitle(preview, '5h'),
      '5-hour session\nUsage: 62%\nElapsed time: 40%\nResets in 2h 13m\n' +
        'Bar = usage · line = elapsed time · preview, 12 s left',
    );
  });

  it("gives each line's tooltip its own window's fetch time, unconfirmed as an upper bound", () => {
    const html = viewHtml(
      msg({
        design: 'compact',
        states: [
          { ...session, fetch: { at: at('10:00:00'), unconfirmed: false } },
          { ...weekly, fetch: { at: at('11:30:05'), unconfirmed: true } },
        ],
      }),
      utcTime,
    );
    assert.ok(lineTitle(html, '5h').endsWith('· fetched 10:00:00'));
    assert.ok(lineTitle(html, 'Week').endsWith('· fetched ≤ 11:30:05'));
  });

  it('shows no elapsed-time line and a dash when the elapsed time is unknown', () => {
    const html = compact({ states: [null, { ...weekly, time: null, remain: null }] });
    assert.ok(!html.includes('class="mark"'));
    assert.ok(html.includes('<span class="reset">—</span>'));
    assert.ok(lineTitle(html, 'Week').includes('\nElapsed time: —\nResets in —\n'));
  });

  it('shows only the weekly line when the 5-hour session is hidden', () => {
    const html = compact({ states: [null, weekly] });
    assert.ok(!html.includes('>5h<'));
    assert.equal(html.split('<div class="line"').length, 2);
  });

  const error = 'Claude said "no" <again>. Retrying in 1 min 30 s.';
  const escaped = 'Claude said &quot;no&quot; &lt;again&gt;. Retrying in 1 min 30 s.';

  it('shows an error beside two lines as a column: "⚠ Not read" then the details link', () => {
    const html = compact({ error });
    assert.ok(
      html.startsWith(
        '<div class="compact">' +
          `<span class="ecell" style="grid-row:1" title="${escaped}">⚠ Not read</span>` +
          `<span class="ecell" style="grid-row:2" title="${escaped}">` +
          '<a href="#" id="details">Details</a></span>' +
          '<div class="line" title="5-hour session',
      ),
    );
    assert.equal(html.split('<div class="line"').length, 3);
  });

  it('shows an error beside a single line as "⚠ Details" on that line', () => {
    const html = compact({ states: [null, weekly], error });
    assert.ok(
      html.startsWith(
        '<div class="compact">' +
          `<span class="ecell" style="grid-row:1" title="${escaped}">` +
          '⚠ <a href="#" id="details">Details</a></span>' +
          '<div class="line" title="Weekly',
      ),
    );
    assert.equal(html.split('class="ecell"').length, 2);
  });

  it('shows an error before any data alone, on two lines', () => {
    assert.equal(
      compact({ states: [null, null], error }),
      '<div class="compact">' +
        `<span class="ecell" style="grid-row:1" title="${escaped}">⚠ Not read</span>` +
        `<span class="ecell" style="grid-row:2" title="${escaped}">` +
        '<a href="#" id="details">Details</a></span>' +
        '</div>',
    );
  });
});

describe('day segments of the weekly bar', () => {
  /** Segments end to end from their shares of the week, in %. */
  const segments = (days: [DaySegment['label'], number][]): DaySegment[] => {
    let start = 0;
    return days.map(([label, width]) => {
      const d = { label, start, width, gaps: [] };
      start += width;
      return d;
    });
  };
  // A week ending on a Wednesday at midnight, the weekend at half weight: a total of 6 days.
  const sixth = 100 / 6;
  const weekEndingWednesday = segments([
    ['Th', sixth],
    ['Fr', sixth],
    ['Sa', sixth / 2],
    ['Su', sixth / 2],
    ['Mo', sixth],
    ['Tu', sixth],
    ['We', sixth],
  ]);
  const withDays = (days: DaySegment[] | null) => ({ ...weekly, segments: days });
  const detailed = (days: DaySegment[] | null) =>
    viewHtml(msg({ states: [null, withDays(days)] }), localTime);
  const compact = (days: DaySegment[] | null) =>
    viewHtml(msg({ design: 'compact', states: [null, withDays(days)] }), localTime);
  const labelSpans =
    '<span style="left:0%;width:16.667%"><b>Th</b></span>' +
    '<span style="left:16.667%;width:16.667%"><b>Fr</b></span>' +
    '<span style="left:33.333%;width:8.333%"><b>Sa</b></span>' +
    '<span style="left:41.667%;width:8.333%"><b>Su</b></span>' +
    '<span style="left:50%;width:16.667%"><b>Mo</b></span>' +
    '<span style="left:66.667%;width:16.667%"><b>Tu</b></span>' +
    '<span style="left:83.333%;width:16.667%"><b>We</b></span>';
  const boundaries =
    '<div class="segments">' +
    '<i style="left:16.667%"></i><i style="left:33.333%"></i><i style="left:41.667%"></i>' +
    '<i style="left:50%"></i><i style="left:66.667%"></i><i style="left:83.333%"></i>' +
    '</div>';

  it('draws a boundary where each day starts, and each label over the empty part and the fill', () => {
    assert.ok(
      detailed(weekEndingWednesday).includes(
        '<div class="track"><div class="fill under" style="width:20%"></div>' +
          boundaries +
          `<div class="labels off-fill" style="clip-path:inset(0 0 0 20%)">${labelSpans}</div>` +
          `<div class="labels on-fill" style="clip-path:inset(0 80% 0 0)">${labelSpans}</div>` +
          '<div class="mark" style="left:55%"></div></div>',
      ),
    );
  });

  it('draws the boundaries without labels in the compact design', () => {
    const html = compact(weekEndingWednesday);
    assert.ok(
      html.includes(
        '<div class="track"><div class="fill under" style="width:20%"></div>' +
          boundaries +
          '<div class="mark" style="left:55%"></div></div>',
      ),
    );
    assert.ok(!html.includes('class="labels'));
  });

  it('keeps the width of a day too narrow to show anything', () => {
    // Reset at 01:00: Thursday's last 23 hours, six days, then Thursday's first hour.
    const html = detailed(
      segments([
        ['Th', (sixth * 23) / 24],
        ['Fr', sixth],
        ['Sa', sixth / 2],
        ['Su', sixth / 2],
        ['Mo', sixth],
        ['Tu', sixth],
        ['We', sixth],
        ['Th', sixth / 24],
      ]),
    );
    assert.ok(html.includes('<i style="left:99.306%"></i></div>'));
    assert.ok(html.includes('<span style="left:99.306%;width:0.694%"><b>Th</b></span></div>'));
  });

  it('marks the gaps between blocks of work hours after the day boundaries, under the labels', () => {
    // Workdays of 10 hours and a Saturday of two blocks of 2 hours, its gap after 52 of 54 hours.
    const day = (100 * 10) / 54;
    const days = segments([
      ['Mo', day],
      ['Tu', day],
      ['We', day],
      ['Th', day],
      ['Fr', day],
      ['Sa', (100 * 4) / 54],
    ]);
    days[5].gaps = [(100 * 52) / 54];
    const marks =
      '<div class="segments">' +
      '<i style="left:18.519%"></i><i style="left:37.037%"></i><i style="left:55.556%"></i>' +
      '<i style="left:74.074%"></i><i style="left:92.593%"></i>' +
      '<i class="gap" style="left:96.296%"></i></div>';
    // Over the empty part of the track, from the end of the fill at 20%, a line joins the ticks.
    const line =
      '<div class="gaps off-fill" style="clip-path:inset(0 0 0 20%)">' +
      '<i class="gap" style="left:96.296%"></i></div>';
    assert.ok(detailed(days).includes(`${marks}${line}<div class="labels off-fill"`));
    assert.ok(compact(days).includes(`${marks}${line}<div class="mark"`));
    assert.ok(!detailed(weekEndingWednesday).includes('class="gaps'));
    assert.ok(!detailed(weekEndingWednesday).includes('class="gap"'));
  });

  it('draws no boundaries or labels without segments, as for an unknown reset time', () => {
    for (const html of [detailed(null), compact(null)]) {
      assert.ok(!html.includes('class="segments"'));
      assert.ok(!html.includes('class="labels'));
    }
  });

  it('draws no boundaries or labels for a week where no day counts', () => {
    for (const html of [detailed([]), compact([])]) {
      assert.ok(!html.includes('class="segments"'));
      assert.ok(!html.includes('class="labels'));
    }
  });
});

describe('hour segments of the session bar', () => {
  // A session from 13:30 to 18:30.
  const hours = ['13h', '14h', '15h', '16h', '17h', '18h'].map((label, i) => ({
    label,
    start: i && i * 20 - 10,
    width: i % 5 ? 20 : 10,
    gaps: [],
  }));

  it('draws them as the days of the weekly bar, whatever the window, in both designs', () => {
    const bar = (st: WindowState, design: ViewMessage['design']) =>
      /<div class="track">.*?<div class="mark"/.exec(
        viewHtml(msg({ design, states: [st] }), localTime),
      )?.[0];
    for (const design of ['detailed', 'compact'] as const) {
      const drawn = bar({ ...session, segments: hours }, design);
      assert.ok(drawn?.includes('<div class="segments"><i style="left:10%"></i>'), design);
      const sameWeek = { ...weekly, used: session.used, level: session.level, segments: hours };
      assert.equal(drawn, bar(sameWeek, design), design);
    }
  });

  it('labels each with its hour in the detailed design only', () => {
    const html = (design: ViewMessage['design']) =>
      viewHtml(msg({ design, states: [{ ...session, segments: hours }, null] }), localTime);
    assert.ok(html('detailed').includes('<span style="left:0%;width:10%"><b>13h</b></span>'));
    assert.ok(html('detailed').includes('<span style="left:90%;width:10%"><b>18h</b></span>'));
    assert.ok(!html('compact').includes('class="labels'));
  });
});

describe('session time outside the work hours', () => {
  // A session from 16:00 to 21:00 with work hours until 18:00: its last 3 hours are outside them.
  const outside = { ...session, offHours: [{ start: 40, width: 60 }] };
  // Once over the empty part of the track, from the end of the fill at 62.4%, once over the fill.
  const span = '<i style="left:40%;width:60%"></i>';
  const hatch =
    `<div class="off-hours off-fill" style="clip-path:inset(0 0 0 62.4%)">${span}</div>` +
    `<div class="off-hours on-fill" style="clip-path:inset(0 37.6% 0 0)">${span}</div>`;

  it('hatches it over the empty track and the fill, under the elapsed line, in both designs', () => {
    const fill = '<div class="fill warn" style="width:62.4%"></div>';
    const mark = '<div class="mark" style="left:40.2%"></div>';
    for (const design of ['detailed', 'compact'] as const)
      assert.ok(
        viewHtml(msg({ design, states: [outside, weekly] }), localTime).includes(
          `<div class="track">${fill}${hatch}${mark}</div>`,
        ),
        design,
      );
  });

  it('hatches each part apart, cut to a thousandth of a percent', () => {
    const parts = {
      ...session,
      offHours: [
        { start: 0, width: 100 / 3 },
        { start: 80, width: 20 },
      ],
    };
    assert.ok(
      viewHtml(msg({ states: [parts, null] }), localTime).includes(
        '<div class="off-hours off-fill" style="clip-path:inset(0 0 0 62.4%)">' +
          '<i style="left:0%;width:33.333%"></i>' +
          '<i style="left:80%;width:20%"></i></div>',
      ),
    );
  });

  it('hatches nothing when the whole window is inside the work hours', () => {
    for (const design of ['detailed', 'compact'] as const)
      assert.ok(!viewHtml(msg({ design }), localTime).includes('off-hours'), design);
  });
});

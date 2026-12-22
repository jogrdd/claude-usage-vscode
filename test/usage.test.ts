import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BAR_STYLES,
  DEFAULT_BAR_STYLE,
  DEFAULT_STATUS_PARTS,
  DEFAULT_THRESHOLDS,
  WINDOWS,
  barStyle,
  fetchedSource,
  fmtAgo,
  fmtRemain,
  fmtWait,
  isUnstarted,
  levelFor,
  shownStates,
  simulationStep,
  statusText,
  textBar,
  windowState,
  withoutPastExceptions,
} from '../src/usage.ts';
import { WHOLE_DAY } from '../src/dayHours.ts';
import { daysTimeZone, weekCalendar } from '../src/weekDays.ts';
import type { WeekCalendar } from '../src/weekDays.ts';
import type {
  BarStyle,
  SimulationStep,
  Thresholds,
  UsageData,
  WindowDef,
  WindowState,
} from '../src/usage.ts';

const [FIVE_HOUR, SEVEN_DAY] = WINDOWS;
const NOW = Date.parse('2026-01-01T12:00:00Z');
const inSeconds = (s: number) => new Date(NOW + s * 1000).toISOString();
/** Every day of the week whole. */
function whole() {
  return Array.from({ length: 7 }, () => WHOLE_DAY);
}
/** Every day weighs the same: the weekly elapsed time grows evenly. */
const CAL: WeekCalendar = {
  weights: [1, 1, 1, 1, 1, 1, 1],
  hours: whole(),
  exceptions: [],
  timeZone: 'UTC',
};
/** Weight 1, except Saturday and Sunday 0.5, in Paris. */
const WEEKEND_HALF: WeekCalendar = {
  weights: [1, 1, 1, 1, 1, 0.5, 0.5],
  hours: whole(),
  exceptions: [],
  timeZone: 'Europe/Paris',
};

describe('windowState', () => {
  it('returns null when the window is missing or has no utilization', () => {
    assert.equal(windowState(FIVE_HOUR, null, null, false, undefined, CAL, NOW), null);
    assert.equal(windowState(FIVE_HOUR, {}, null, false, undefined, CAL, NOW), null);
    assert.equal(
      windowState(
        FIVE_HOUR,
        { five_hour: { utilization: null } },
        null,
        false,
        undefined,
        CAL,
        NOW,
      ),
      null,
    );
  });

  it('computes elapsed time from resets_at', () => {
    // 1h left of a 5h window → 80% elapsed.
    const st = windowState(
      FIVE_HOUR,
      { five_hour: { utilization: 50, resets_at: inSeconds(3600) } },
      null,
      false,
      undefined,
      CAL,
      NOW,
    );
    assert.ok(st);
    assert.equal(st.remain, 3600);
    assert.equal(st.time, 80);
    assert.equal(st.level, 'under');
  });

  it('passes the thresholds through to the level', () => {
    const st = windowState(
      SEVEN_DAY,
      { seven_day: { utilization: 60, resets_at: inSeconds(3.5 * 86400) } }, // 50% elapsed
      null,
      false,
      { yellow: 10, red: 25, base: 'total' },
      CAL,
      NOW,
    );
    assert.equal(st?.level, 'ok');
  });

  it('clamps utilization and treats unknown reset time as under', () => {
    const st = windowState(
      FIVE_HOUR,
      { five_hour: { utilization: 140 } },
      null,
      false,
      undefined,
      CAL,
      NOW,
    );
    assert.ok(st);
    assert.equal(st.used, 100);
    assert.equal(st.time, null);
    assert.equal(st.level, 'under');
  });

  it('weighs the weekly elapsed time by day of the week, and the level follows it', () => {
    // A week reset on Monday at midnight in Paris, at the end of Saturday: 5.5 of 6 days.
    const data = { seven_day: { utilization: 95, resets_at: '2026-12-14T00:00+01:00' } };
    const now = Date.parse('2026-12-13T00:00+01:00');
    const weighted = windowState(
      SEVEN_DAY,
      data,
      null,
      false,
      DEFAULT_THRESHOLDS,
      WEEKEND_HALF,
      now,
    );
    assert.equal(Math.round((weighted?.time ?? -1) * 100) / 100, 91.67);
    assert.equal(weighted?.level, 'warn');
    const even = windowState(SEVEN_DAY, data, null, false, DEFAULT_THRESHOLDS, CAL, now);
    assert.equal(Math.round((even?.time ?? -1) * 100) / 100, 85.71);
    assert.equal(even?.level, 'bad');
  });

  it('weighs the weekly elapsed time by the work hours of each day, and the level follows it', () => {
    // Workdays 08:00–18:00, Saturday 10:00–12:00 and 15:00–17:00, Sunday weighs 0: on Friday at
    // 12:00, 44 of 54 hours have elapsed, against 4.5 of 7 days.
    const hours = { 'Other days': '08:00-18:00', Saturday: '10:00-12:00, 15:00-17:00' };
    const data = { seven_day: { utilization: 85, resets_at: '2026-12-14T00:00+01:00' } };
    const now = Date.parse('2026-12-11T12:00+01:00');
    const state = (calendar: WeekCalendar) =>
      windowState(SEVEN_DAY, data, null, false, DEFAULT_THRESHOLDS, calendar, now);
    const worked = state(weekCalendar({ Sunday: 0 }, hours, undefined, 'Europe/Paris'));
    assert.equal(Math.round((worked?.time ?? -1) * 100) / 100, 81.48);
    assert.equal(worked?.level, 'warn');
    assert.equal(
      state(weekCalendar(undefined, undefined, undefined, 'Europe/Paris'))?.level,
      'bad',
    );
  });

  it('gives the 5-hour window its time outside the work hours, leaving its numbers as they are', () => {
    const office = weekCalendar(
      undefined,
      { 'Other days': '08:00-18:00' },
      undefined,
      'Europe/Paris',
    );
    const whole = weekCalendar(undefined, undefined, undefined, 'Europe/Paris');
    const now = Date.parse('2026-12-08T17:00+01:00');
    // A session from 16:00 to 21:00: 18:00 to 21:00 is outside the hours.
    const data = { five_hour: { utilization: 50, resets_at: '2026-12-08T21:00+01:00' } };
    const state = (calendar: WeekCalendar, d: UsageData = data) =>
      windowState(FIVE_HOUR, d, null, false, DEFAULT_THRESHOLDS, calendar, now);
    const st = state(office);
    assert.deepEqual(
      st?.offHours.map(({ start, width }) => [Math.round(start), Math.round(width)]),
      [[40, 60]],
    );
    assert.deepEqual({ ...st, offHours: [] }, state(whole));
    assert.deepEqual(state(whole)?.offHours, []);
    const unstarted = state(office, { five_hour: { utilization: 0, resets_at: null } });
    assert.deepEqual(unstarted?.offHours, []);
    const week = { seven_day: { utilization: 50, resets_at: '2026-12-14T00:00+01:00' } };
    assert.deepEqual(
      windowState(SEVEN_DAY, week, null, false, DEFAULT_THRESHOLDS, office, now)?.offHours,
      [],
    );
  });

  it('gives the 5-hour window its hour segments, in the time zone of the calendar', () => {
    const data = { five_hour: { utilization: 10, resets_at: '2026-12-08T17:30Z' } };
    const labels = (calendar: WeekCalendar) =>
      windowState(FIVE_HOUR, data, null, false, undefined, calendar, NOW)?.segments?.map(
        (s) => s.label,
      );
    assert.deepEqual(labels(CAL), ['12h', '13h', '14h', '15h', '16h', '17h']);
    assert.deepEqual(labels(WEEKEND_HALF), ['13h', '14h', '15h', '16h', '17h', '18h']);
    const unknown = { five_hour: { utilization: 10, resets_at: null } };
    assert.equal(windowState(FIVE_HOUR, unknown, null, false, undefined, CAL, NOW)?.segments, null);
  });

  it('gives the weekly window its day segments', () => {
    const data = { seven_day: { utilization: 10, resets_at: '2026-12-10T00:00+01:00' } };
    const st = windowState(SEVEN_DAY, data, null, false, undefined, WEEKEND_HALF, NOW);
    assert.deepEqual(
      st?.segments?.map((d) => d.label),
      ['Th', 'Fr', 'Sa', 'Su', 'Mo', 'Tu', 'We'],
    );
  });

  it("computes the weekly window in UTC when the extension host's zone is unknown", () => {
    const timeZone = daysTimeZone('', undefined, 'Etc/Unknown');
    // Reset on Monday at midnight UTC: seven whole days, where Paris would split eight.
    const data = { seven_day: { utilization: 10, resets_at: '2026-01-05T00:00:00Z' } };
    const st = windowState(SEVEN_DAY, data, null, false, undefined, { ...CAL, timeZone }, NOW);
    assert.equal(st?.time, 50);
    assert.deepEqual(
      st?.segments?.map((d) => d.label),
      ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'],
    );
  });

  it('gives the weekly window no elapsed time and no days when its reset time is unknown', () => {
    const st = windowState(
      SEVEN_DAY,
      { seven_day: { utilization: 30, resets_at: null } },
      null,
      false,
      undefined,
      WEEKEND_HALF,
      NOW,
    );
    assert.ok(st);
    assert.equal(st.time, null);
    assert.equal(st.remain, null);
    assert.equal(st.segments, null);
  });

  it("carries when the window's usage was read", () => {
    const data = { five_hour: { utilization: 50, resets_at: inSeconds(3600) } };
    const fetch = { at: NOW - 60_000, unconfirmed: true };
    assert.deepEqual(windowState(FIVE_HOUR, data, fetch, false, undefined, CAL, NOW)?.fetch, fetch);
    assert.equal(windowState(FIVE_HOUR, data, null, false, undefined, CAL, NOW)?.fetch, null);
  });

  it('marks a window whose reset time had passed, keeping its usage and reset', () => {
    const data = { five_hour: { utilization: 40, resets_at: inSeconds(-1800) } };
    const st = windowState(FIVE_HOUR, data, null, true, undefined, CAL, NOW);
    assert.ok(st);
    assert.equal(st.resetPassed, true);
    assert.equal(st.used, 40);
    assert.equal(st.remain, 0);
    assert.equal(
      windowState(FIVE_HOUR, data, null, false, undefined, CAL, NOW)?.resetPassed,
      false,
    );
  });

  it('shows a window whose reset time had passed before any usage was kept, without usage', () => {
    const fetch = { at: NOW, unconfirmed: false };
    assert.deepEqual(windowState(FIVE_HOUR, {}, null, true, undefined, CAL, NOW), {
      ...FIVE_HOUR,
      used: null,
      time: null,
      remain: null,
      level: 'under',
      segments: null,
      offHours: [],
      fetch: null,
      resetPassed: true,
    });
    assert.equal(windowState(SEVEN_DAY, null, fetch, true, undefined, CAL, NOW)?.used, null);
  });

  it('shows a week where nothing counts as fully elapsed, never ahead, and hatches the session', () => {
    const zeros = {
      Monday: 0,
      Tuesday: 0,
      Wednesday: 0,
      Thursday: 0,
      Friday: 0,
      Saturday: 0,
      Sunday: 0,
    };
    const calendars = [
      weekCalendar(zeros, undefined, undefined, 'Europe/Paris'),
      weekCalendar(undefined, undefined, { '2026-12-21..2027-01-03': '0' }, 'Europe/Paris'),
    ];
    const now = Date.parse('2026-12-21T10:00+01:00');
    const data = {
      five_hour: { utilization: 40, resets_at: '2026-12-21T14:00+01:00' },
      seven_day: { utilization: 100, resets_at: '2026-12-28T00:00+01:00' },
    };
    for (const calendar of calendars) {
      const week = windowState(SEVEN_DAY, data, null, false, DEFAULT_THRESHOLDS, calendar, now);
      assert.equal(week?.time, 100);
      assert.equal(week?.used, 100);
      assert.equal(week?.level, 'under');
      assert.deepEqual(week?.segments, []);
      const session = windowState(FIVE_HOUR, data, null, false, DEFAULT_THRESHOLDS, calendar, now);
      assert.deepEqual(session?.offHours, [{ start: 0, width: 100 }]);
      assert.equal(Math.round(session?.time ?? -1), 20);
    }
  });

  it('leaves the 5-hour window as it is, whatever the day weights', () => {
    const data = { five_hour: { utilization: 50, resets_at: inSeconds(3600) } };
    const calendar = { ...WEEKEND_HALF, timeZone: CAL.timeZone };
    const weighted = windowState(FIVE_HOUR, data, null, false, undefined, calendar, NOW);
    assert.deepEqual(weighted, windowState(FIVE_HOUR, data, null, false, undefined, CAL, NOW));
    assert.equal(weighted?.time, 80);
  });
});

describe('levelFor', () => {
  it('defaults to the values declared in package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, { default: unknown }> } };
    };
    const props = pkg.contributes.configuration.properties;
    assert.deepEqual(DEFAULT_THRESHOLDS, {
      yellow: props['claudeUsage.yellowThreshold'].default,
      red: props['claudeUsage.redThreshold'].default,
      base: props['claudeUsage.thresholdBase'].default,
    });
  });

  it('is under at or below elapsed time, whatever the base', () => {
    for (const base of ['remaining', 'total'] as const) {
      const t: Thresholds = { yellow: 10, red: 25, base };
      assert.equal(levelFor(30, 50, t), 'under');
      assert.equal(levelFor(50, 50, t), 'under');
      assert.equal(levelFor(80, null, t), 'under');
    }
  });

  it('counts thresholds in points of the whole window with base total', () => {
    const t: Thresholds = { yellow: 10, red: 25, base: 'total' };
    assert.equal(levelFor(60, 50, t), 'ok');
    assert.equal(levelFor(61, 50, t), 'warn');
    assert.equal(levelFor(75, 50, t), 'warn');
    assert.equal(levelFor(76, 50, t), 'bad');
  });

  it('counts thresholds as a share of the time left with base remaining', () => {
    // 60% elapsed, 40 left: yellow above 4 points ahead, red above 10.
    const t: Thresholds = { yellow: 10, red: 25, base: 'remaining' };
    assert.equal(levelFor(64, 60, t), 'ok');
    assert.equal(levelFor(65, 60, t), 'warn');
    assert.equal(levelFor(70, 60, t), 'warn');
    assert.equal(levelFor(71, 60, t), 'bad');
  });

  it('is lenient at the start of the window and strict near its end', () => {
    const t: Thresholds = { yellow: 10, red: 25, base: 'remaining' };
    assert.equal(levelFor(10, 0, t), 'ok');
    assert.equal(levelFor(25, 0, t), 'warn');
    // 1% left: one point ahead is already past 25% of it.
    assert.equal(levelFor(100, 99, t), 'bad');
  });

  it('skips yellow when the red threshold is not above the yellow one', () => {
    const t: Thresholds = { yellow: 20, red: 10, base: 'total' };
    assert.equal(levelFor(65, 50, t), 'ok');
    assert.equal(levelFor(75, 50, t), 'bad');
  });
});

describe('removal of past date exceptions', () => {
  const PARIS = 'Europe/Paris';
  /** Usage whose weekly window resets at `week` and session at `session`, both local to Paris. */
  const usage = (week: string | null, session?: string): UsageData => ({
    five_hour: session
      ? { utilization: 10, resets_at: `${session}+01:00` }
      : { utilization: 0, resets_at: null },
    seven_day: { utilization: 20, resets_at: week && `${week}+01:00` },
  });
  /** The items of `raw` left at `now` (local to Paris) with this usage, dates read in `zone`. */
  const left = (raw: Record<string, string>, data: UsageData | null, now: string, zone = PARIS) =>
    Object.keys(withoutPastExceptions(raw, data, Date.parse(`${now}+01:00`), zone) ?? raw);
  const ROW = { '2026-12-27': '0' };

  it('keeps a row until the next weekly window is known after its date', () => {
    assert.deepEqual(left(ROW, usage('2026-12-28T00:00'), '2026-12-27T23:00'), ['2026-12-27']);
    // The reset has passed, and the usage is not updated yet.
    assert.deepEqual(left(ROW, usage('2026-12-28T00:00'), '2026-12-28T00:30'), ['2026-12-27']);
    assert.deepEqual(left(ROW, usage('2027-01-04T00:00'), '2026-12-28T00:30'), []);
    // The week starts on 27 December at 23:00 in UTC, so the row's date is still in use there.
    assert.deepEqual(left(ROW, usage('2027-01-04T00:00'), '2026-12-28T00:30', 'UTC'), [
      '2026-12-27',
    ]);
  });

  it('keeps a row while the running session started on its date', () => {
    const data = usage('2027-01-04T00:00', '2026-12-28T03:00');
    assert.deepEqual(left(ROW, data, '2026-12-28T01:00'), ['2026-12-27']);
    assert.deepEqual(left(ROW, data, '2026-12-28T02:59'), ['2026-12-27']);
    assert.deepEqual(left(ROW, data, '2026-12-28T03:00'), []);
  });

  it('keeps a row on the date a weekly window starts, during that window', () => {
    const row = { '2026-12-28': '0' };
    assert.deepEqual(left(row, usage('2027-01-04T10:00'), '2026-12-30T12:00'), ['2026-12-28']);
    assert.deepEqual(left(row, usage('2027-01-11T10:00'), '2027-01-05T12:00'), []);
  });

  it('keeps a range whole until the window after its last date', () => {
    const range = { '2026-12-21..2027-01-03': '0' };
    assert.deepEqual(left(range, usage('2027-01-04T00:00'), '2026-12-30T12:00'), [
      '2026-12-21..2027-01-03',
    ]);
    assert.deepEqual(left(range, usage('2027-01-11T00:00'), '2027-01-05T12:00'), []);
  });

  it('removes nothing while the weekly reset is unknown', () => {
    const now = '2026-12-28T01:00';
    assert.deepEqual(left(ROW, null, now), ['2026-12-27']);
    assert.deepEqual(left(ROW, {}, now), ['2026-12-27']);
    assert.deepEqual(left(ROW, usage(null), now), ['2026-12-27']);
    const reset = { seven_day: { utilization: 20, resets_at: 'soon' } };
    assert.deepEqual(left(ROW, reset, now), ['2026-12-27']);
    // The session alone does not tell where the week stands.
    const sessionOnly = { five_hour: { utilization: 10, resets_at: '2026-12-28T03:00+01:00' } };
    assert.deepEqual(left(ROW, sessionOnly, now), ['2026-12-27']);
  });

  it('never removes a row not over yet, even with a weekly reset more than a week ahead', () => {
    const today = { '2026-12-27': '0', '2027-03-01': '0' };
    assert.deepEqual(left(today, usage('2027-01-20T00:00'), '2026-12-27T12:00'), [
      '2026-12-27',
      '2027-03-01',
    ]);
  });
});

describe('isUnstarted', () => {
  const state = (d: UsageData[string]) =>
    windowState(FIVE_HOUR, { five_hour: d }, null, false, undefined, CAL, NOW);

  it('is true at 0% with no reset time, missing or unreadable', () => {
    for (const d of [{ utilization: 0, resets_at: null }, { utilization: 0 }]) {
      const st = state(d);
      assert.ok(st);
      assert.equal(isUnstarted(st), true);
    }
  });

  it('is false for a window without usage, whose reset time had passed', () => {
    const st = windowState(FIVE_HOUR, {}, null, true, undefined, CAL, NOW);
    assert.ok(st);
    assert.equal(isUnstarted(st), false);
  });

  it('is false with any usage, or with a reset time', () => {
    for (const d of [
      { utilization: 4, resets_at: null },
      { utilization: 0.1 },
      { utilization: 0, resets_at: inSeconds(3600) },
    ]) {
      const st = state(d);
      assert.ok(st);
      assert.equal(isUnstarted(st), false);
    }
  });
});

describe('shownStates', () => {
  const st = (w: typeof FIVE_HOUR, used: number, remain: number | null): WindowState => ({
    ...w,
    used,
    time: remain == null ? null : 50,
    remain,
    level: 'under',
    segments: null,
    offHours: [],
    fetch: null,
    resetPassed: false,
  });
  const unstarted = st(FIVE_HOUR, 0, null);
  const week = st(SEVEN_DAY, 30, 86400);

  it('hides an unstarted 5-hour session when asked, and keeps the weekly limit', () => {
    assert.deepEqual(shownStates([unstarted, week], true), {
      states: [null, week],
      placeholder: false,
    });
  });

  it('shows an unstarted 5-hour session when not asked to hide it', () => {
    assert.deepEqual(shownStates([unstarted, week], false), {
      states: [unstarted, week],
      placeholder: false,
    });
  });

  it('shows a started 5-hour session, with usage but no reset time or at 0% with one', () => {
    for (const five of [st(FIVE_HOUR, 4, null), st(FIVE_HOUR, 0, 3600)])
      assert.deepEqual(shownStates([five, week], true), {
        states: [five, week],
        placeholder: false,
      });
  });

  it('shows an unstarted 5-hour session when the weekly limit has no data, without the placeholder', () => {
    assert.deepEqual(shownStates([unstarted, null], true), {
      states: [unstarted, null],
      placeholder: false,
    });
  });

  it('asks for the placeholder when the 5-hour session has no data, as before', () => {
    for (const hide of [true, false]) {
      assert.deepEqual(shownStates([null, week], hide), {
        states: [null, week],
        placeholder: true,
      });
      assert.deepEqual(shownStates([null, null], hide), {
        states: [null, null],
        placeholder: true,
      });
    }
  });

  it('never hides the weekly limit, even at 0% with no reset time', () => {
    const idleWeek = st(SEVEN_DAY, 0, null);
    assert.deepEqual(shownStates([unstarted, idleWeek], true), {
      states: [null, idleWeek],
      placeholder: false,
    });
  });
});

describe('fmtRemain', () => {
  it('formats hours and minutes under a day', () => {
    assert.equal(fmtRemain(3 * 3600 + 5 * 60), '3h05');
  });
  it('formats days to a tenth from a day up', () => {
    assert.equal(fmtRemain(6 * 86400 + 4 * 3600), '6.2 days');
    assert.equal(fmtRemain(86400), '1.0 days');
  });
  it('shows a dash when unknown', () => {
    assert.equal(fmtRemain(null), '—');
  });
});

describe('fmtAgo', () => {
  it('says just now under a minute, then counts whole minutes', () => {
    assert.equal(fmtAgo(0), 'just now');
    assert.equal(fmtAgo(59_999), 'just now');
    assert.equal(fmtAgo(2.9 * 60_000), '2 min ago');
  });
  it('switches to hours, then days', () => {
    assert.equal(fmtAgo(65 * 60_000), '1h05 ago');
    assert.equal(fmtAgo(26 * 3600_000), '1.1 days ago');
  });
});

describe('fetchedSource', () => {
  const AT = Date.parse('2026-12-04T15:18:07Z');

  const confirmed = { at: AT, unconfirmed: false };
  const unconfirmed = { at: AT, unconfirmed: true };

  it('says how long ago the usage was fetched, or never', () => {
    assert.equal(fetchedSource(confirmed, AT), 'fetched just now');
    assert.equal(fetchedSource(confirmed, AT + 3 * 60_000), 'fetched 3 min ago');
    assert.equal(fetchedSource(null, AT), 'fetched never');
  });

  it('gives an unconfirmed age as a lower bound', () => {
    assert.equal(fetchedSource(unconfirmed, AT), 'fetched ≥ 0 min ago');
    assert.equal(fetchedSource(unconfirmed, AT + 59_999), 'fetched ≥ 0 min ago');
    assert.equal(fetchedSource(unconfirmed, AT + 3 * 60_000), 'fetched ≥ 3 min ago');
    assert.equal(fetchedSource(unconfirmed, AT + 65 * 60_000), 'fetched ≥ 1h05 ago');
  });
});

describe('fmtWait', () => {
  it('rounds up to the minute, with at least one', () => {
    assert.equal(fmtWait(1000), '1 min');
    assert.equal(fmtWait(4.5 * 60_000), '5 min');
    assert.equal(fmtWait(3 * 60_000), '3 min');
  });
  it('switches to hours from an hour up', () => {
    assert.equal(fmtWait(59.5 * 60_000), '1h00');
    assert.equal(fmtWait(90 * 60_000), '1h30');
  });
});

describe('textBar', () => {
  it('fills by usage and places the time marker', () => {
    assert.equal(textBar({ used: 60, time: 40 }), '████│█░░░░');
  });
  it('omits the marker when time is unknown', () => {
    assert.equal(textBar({ used: 30, time: null }), '███░░░░░░░');
  });
  it('draws the marker differently over the usage fill', () => {
    const style = BAR_STYLES['double-line-cross'];
    assert.equal(textBar({ used: 60, time: 40 }, style), '════╪═────');
    assert.equal(textBar({ used: 60, time: 70 }, style), '══════─┼──');
    assert.equal(textBar({ used: 100, time: 100 }, style), '═════════╪');
  });
  it('opens and closes the bar when the style asks for it', () => {
    assert.equal(textBar({ used: 40, time: 70 }, BAR_STYLES['braille-line']), '▕⠒⠒⠒⠒⠀⠀⠀⡇⠀⠀▏');
  });
  it('keeps every style one glyph per cell', () => {
    for (const [id, style] of Object.entries(BAR_STYLES) as [string, BarStyle][]) {
      const glyphs = [style.fill, style.empty, style.markOnFill, style.markOnEmpty];
      if (style.start) glyphs.push(style.start);
      if (style.end) glyphs.push(style.end);
      for (const g of glyphs) assert.equal([...g].length, 1, `${id}: ${JSON.stringify(g)}`);
    }
  });
});

describe('barStyle', () => {
  it('falls back to the default style for an unknown id', () => {
    assert.equal(barStyle('circles'), BAR_STYLES.circles);
    assert.equal(barStyle('nope'), BAR_STYLES[DEFAULT_BAR_STYLE]);
    assert.equal(barStyle('toString'), BAR_STYLES[DEFAULT_BAR_STYLE]);
    assert.equal(barStyle(undefined), BAR_STYLES[DEFAULT_BAR_STYLE]);
  });
  it('offers the same styles and default as package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      contributes: {
        configuration: {
          properties: Record<
            string,
            { default: unknown; enum: string[]; enumDescriptions: string[] }
          >;
        };
      };
    };
    const prop = pkg.contributes.configuration.properties['claudeUsage.statusBar.barStyle'];
    assert.deepEqual(prop.enum, Object.keys(BAR_STYLES));
    assert.equal(prop.default, DEFAULT_BAR_STYLE);
    assert.deepEqual(
      prop.enumDescriptions,
      prop.enum.map((id) => {
        const style = barStyle(id);
        return `${textBar({ used: 62, time: 40 }, style)}`;
      }),
    );
  });
});

describe('statusText', () => {
  const st = { label: '5h', used: 61.6, time: 40.2 };

  it('shows the bar, usage and elapsed time by default, as declared in package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, { default: unknown }> } };
    };
    const props = pkg.contributes.configuration.properties;
    assert.deepEqual(DEFAULT_STATUS_PARTS, {
      bar: props['claudeUsage.statusBar.showBar'].default,
      used: props['claudeUsage.statusBar.showUsage'].default,
      time: props['claudeUsage.statusBar.showTime'].default,
    });
    assert.equal(statusText(st), '5h ████│█░░░░ 62% ⏱40%');
  });
  it('leaves out the hidden parts', () => {
    assert.equal(statusText(st, { bar: false, used: true, time: true }), '5h 62% ⏱40%');
    assert.equal(statusText(st, { bar: true, used: false, time: false }), '5h ████│█░░░░');
    assert.equal(statusText(st, { bar: false, used: false, time: false }), '5h');
  });
  it('shows a dash when elapsed time is unknown', () => {
    assert.equal(
      statusText({ ...st, time: null }, { bar: false, used: false, time: true }),
      '5h ⏱—',
    );
  });
  it('shows the label and a dash alone for a window without usage, whatever the parts', () => {
    assert.equal(statusText({ label: '5h', used: null, time: null }), '5h —');
    assert.equal(
      statusText({ label: '7d', used: null, time: null }, { bar: false, used: true, time: false }),
      '7d —',
    );
  });
});

describe('simulationStep', () => {
  const PERIOD = 60_000;
  const CYCLE = PERIOD * WINDOWS.length;
  /** A window of a step, evaluated at its simulated time. */
  const stateOf = (w: WindowDef, step: SimulationStep) =>
    windowState(w, step.data, null, false, undefined, CAL, step.clock[w.key]);
  /** Usage and elapsed time of both windows, rounded to the percent. */
  const shown = (step: SimulationStep) =>
    [FIVE_HOUR, SEVEN_DAY].map((w) => {
      const st = stateOf(w, step);
      assert.ok(st && st.used != null && st.time != null);
      return { used: Math.round(st.used), time: Math.round(st.time) };
    });

  it('starts both windows at reset', () => {
    const step = simulationStep(0, PERIOD, NOW);
    const five = stateOf(FIVE_HOUR, step);
    const week = stateOf(SEVEN_DAY, step);
    assert.ok(five && week);
    assert.equal(five.time, 0);
    assert.equal(five.used, 0);
    assert.equal(five.remain, FIVE_HOUR.seconds);
    assert.equal(week.time, 0);
    assert.equal(week.used, 0);
  });

  it('runs the weekly window at half speed and wraps around', () => {
    const half = simulationStep(PERIOD / 2, PERIOD, NOW);
    assert.equal(stateOf(FIVE_HOUR, half)?.time, 50);
    assert.equal(stateOf(SEVEN_DAY, half)?.time, 25);
    const next = simulationStep(PERIOD * 2 + PERIOD / 2, PERIOD, NOW);
    assert.equal(stateOf(FIVE_HOUR, next)?.time, 50);
    assert.equal(stateOf(SEVEN_DAY, next)?.time, 25);
  });

  it('keeps the reset time of each window fixed from the start of the simulation', () => {
    const steps = [0, PERIOD / 3, PERIOD * 1.5, CYCLE - 1].map((t) =>
      simulationStep(t, PERIOD, NOW),
    );
    for (const w of [FIVE_HOUR, SEVEN_DAY])
      for (const step of steps)
        assert.equal(step.data[w.key]?.resets_at, new Date(NOW + w.seconds * 1000).toISOString());
  });

  it('shows the time until reset of the simulated window', () => {
    // A third of the 5-hour window and a sixth of the weekly one.
    const step = simulationStep(PERIOD / 3, PERIOD, NOW);
    assert.equal(Math.round(stateOf(FIVE_HOUR, step)?.remain ?? -1), (FIVE_HOUR.seconds * 2) / 3);
    assert.equal(Math.round(stateOf(SEVEN_DAY, step)?.remain ?? -1), (SEVEN_DAY.seconds * 5) / 6);
  });

  it('goes through every level over one 5-hour window with the default thresholds', () => {
    const seen = new Set<string>();
    // As the preview does: a window of 30 s, a step every 2 s.
    for (let ms = 0; ms < 30_000; ms += 2000) {
      const st = stateOf(FIVE_HOUR, simulationStep(ms, 30_000, NOW));
      assert.ok(st);
      seen.add(st.level);
    }
    assert.deepEqual([...seen].sort(), ['bad', 'ok', 'under', 'warn']);
  });

  it('runs the 5-hour window twice while the weekly one runs once', () => {
    const at = (t: number) => shown(simulationStep(t, PERIOD, NOW));
    assert.deepEqual(at(0), [
      { used: 0, time: 0 },
      { used: 0, time: 0 },
    ]);
    // 90 % of the 5-hour window and 45 % of the weekly one: both on the curve's 90 % plateau.
    assert.deepEqual(at(PERIOD * 0.9), [
      { used: 90, time: 90 },
      { used: 90, time: 45 },
    ]);
    // The 5-hour window has reset and is halfway through its second run.
    assert.deepEqual(at(PERIOD * 1.5), [
      { used: 90, time: 50 },
      { used: 90, time: 75 },
    ]);
    assert.deepEqual(at(CYCLE - 1), [
      { used: 100, time: 100 },
      { used: 100, time: 100 },
    ]);
  });
});

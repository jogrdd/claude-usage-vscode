import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DAYS,
  daysTimeZone,
  hourSegments,
  isTimeZone,
  outsideHours,
  weekCalendar,
  weightWindow,
} from '../src/weekDays.ts';
import type { WeekCalendar } from '../src/weekDays.ts';
import { WHOLE_DAY } from '../src/dayHours.ts';

const WEEK = 7 * 86400;
const PARIS = 'Europe/Paris';
/** Weight 1, except Saturday and Sunday 0.5: a total of 6 over a week. */
const WEEKEND_HALF = [1, 1, 1, 1, 1, 0.5, 0.5];
const EVEN = [1, 1, 1, 1, 1, 1, 1];
const cal = (weights: number[], timeZone = PARIS): WeekCalendar => ({
  weights,
  hours: DAYS.map(() => WHOLE_DAY),
  exceptions: [],
  timeZone,
});
const at = (iso: string) => Date.parse(iso);
/** Rounded to two decimals, as the examples give them. */
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Weighted elapsed time, rounded, of the weekly window ending at `reset`, at `now`. */
const elapsed = (weights: number[], reset: string, now: string, timeZone = PARIS) =>
  r2(weightWindow(at(reset), WEEK, cal(weights, timeZone), at(now)).time);

/** The day segments of the weekly window ending at `reset`: labels and rounded widths. */
const segments = (weights: number[], reset: string, timeZone = PARIS) =>
  weightWindow(at(reset), WEEK, cal(weights, timeZone), at(reset)).days.map(({ label, width }) => [
    label,
    r2(width),
  ]);

/** A setting as package.json declares it. */
function declared(name: string): { default: object; enum?: string[]; enumItemLabels?: string[] } {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    contributes: { configuration: { properties: Record<string, ReturnType<typeof declared>> } };
  };
  return pkg.contributes.configuration.properties[name];
}

describe('weights of the calendar', () => {
  /** The weight of each day, Monday first, from the setting's value. */
  const effectiveWeights = (raw: unknown) => weekCalendar(raw, undefined, undefined, 'UTC').weights;

  it('names the days as the setting declares them in package.json', () => {
    const setting = declared('claudeUsage.dayWeights');
    assert.deepEqual(Object.keys(setting.default), [...DAYS]);
    assert.deepEqual(effectiveWeights(setting.default), EVEN);
  });

  it('reads one weight per day, Monday first', () => {
    assert.deepEqual(
      effectiveWeights({
        Monday: 1,
        Tuesday: 2,
        Wednesday: 3,
        Thursday: 0,
        Friday: 0.5,
        Saturday: 0.25,
        Sunday: 0,
      }),
      [1, 2, 3, 0, 0.5, 0.25, 0],
    );
  });

  it('weighs 1 a day that is missing, not a number or negative', () => {
    assert.deepEqual(
      effectiveWeights({
        Monday: -1,
        Tuesday: 'x',
        Wednesday: 1,
        Thursday: 1,
        Friday: 1,
        Saturday: 0.5,
      }),
      [1, 1, 1, 1, 1, 0.5, 1],
    );
    assert.deepEqual(effectiveWeights({ Monday: Infinity, Tuesday: NaN }), EVEN);
    for (const raw of [undefined, null, 'x', 3]) assert.deepEqual(effectiveWeights(raw), EVEN);
  });

  it('keeps every day at 0 when every day weighs 0', () => {
    const zeros = Object.fromEntries(DAYS.map((d) => [d, 0]));
    assert.deepEqual(effectiveWeights(zeros), [0, 0, 0, 0, 0, 0, 0]);
  });
});

describe('time zone of the days', () => {
  it('knows IANA names in any case, UTC and fixed offsets', () => {
    for (const z of ['Europe/Paris', 'europe/paris', 'UTC', '+01:00'])
      assert.equal(isTimeZone(z), true, z);
    for (const z of ['', 'Mars/Base', undefined, 3]) assert.equal(isTimeZone(z), false, String(z));
  });

  it('takes the setting first, when it names a known zone', () => {
    assert.equal(daysTimeZone(PARIS, 'Asia/Tokyo', 'UTC'), PARIS);
  });

  it('else takes the zone the view reported', () => {
    assert.equal(daysTimeZone('', PARIS, 'UTC'), PARIS);
    assert.equal(daysTimeZone('Mars/Base', PARIS, 'UTC'), PARIS);
    assert.equal(daysTimeZone(undefined, PARIS, 'UTC'), PARIS);
  });

  it("else takes the extension host's", () => {
    assert.equal(daysTimeZone('', undefined, 'UTC'), 'UTC');
    assert.equal(daysTimeZone('Mars/Base', 'Mars/Base', 'UTC'), 'UTC');
    assert.equal(daysTimeZone('', undefined, 'Asia/Tokyo'), 'Asia/Tokyo');
  });

  it("else UTC, when the extension host's zone is unknown", () => {
    assert.equal(daysTimeZone('', undefined, 'Etc/Unknown'), 'UTC');
    assert.equal(daysTimeZone(undefined, undefined, ''), 'UTC');
  });
  it('offers Automatic first, then known zones in order, in the settings list', () => {
    const setting = declared('claudeUsage.timeZone');
    const [automatic, ...zones] = setting.enum ?? [];
    assert.equal(automatic, '');
    assert.equal(setting.default, '');
    assert.equal(setting.enumItemLabels?.[0], 'Automatic');
    assert.ok(zones.includes('UTC') && zones.includes(PARIS) && zones.includes('Europe/Kyiv'));
    assert.deepEqual(zones, [...new Set(zones)].sort(), 'sorted, without duplicates');
    for (const z of zones) assert.equal(isTimeZone(z), true, z);
  });
});

describe('weightWindow', () => {
  it('weighs a week reset at midnight ending a Sunday', () => {
    const reset = '2026-12-14T00:00+01:00';
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-07T12:00+01:00'), 8.33);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-12T00:00+01:00'), 83.33);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-12T12:00+01:00'), 87.5);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-13T00:00+01:00'), 91.67);
  });

  it('weighs a week reset at midnight ending a Wednesday, one segment per day', () => {
    const reset = '2026-12-10T00:00+01:00';
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-05T00:00+01:00'), 33.33);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-06T00:00+01:00'), 41.67);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-07T00:00+01:00'), 50);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-08T00:00+01:00'), 66.67);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-09T00:00+01:00'), 83.33);
    assert.deepEqual(segments(WEEKEND_HALF, reset), [
      ['Th', 16.67],
      ['Fr', 16.67],
      ['Sa', 8.33],
      ['Su', 8.33],
      ['Mo', 16.67],
      ['Tu', 16.67],
      ['We', 16.67],
    ]);
  });

  it('cuts the first and last days of a week reset at 01:00', () => {
    const reset = '2026-12-10T01:00+01:00';
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-04T00:00+01:00'), 15.97);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-05T00:00+01:00'), 32.64);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-10T00:00+01:00'), 99.31);
    assert.deepEqual(segments(WEEKEND_HALF, reset), [
      ['Th', 15.97],
      ['Fr', 16.67],
      ['Sa', 8.33],
      ['Su', 8.33],
      ['Mo', 16.67],
      ['Tu', 16.67],
      ['We', 16.67],
      ['Th', 0.69],
    ]);
  });

  it('places the segments end to end, the last ones ending with the bar', () => {
    const { days } = weightWindow(
      at('2026-12-10T01:00+01:00'),
      WEEK,
      cal(WEEKEND_HALF),
      at('2026-12-01T00:00Z'),
    );
    assert.equal(days[0].start, 0);
    for (let i = 1; i < days.length; i++)
      assert.ok(Math.abs(days[i].start - (days[i - 1].start + days[i - 1].width)) < 1e-9);
    assert.equal(r2(days[7].start), 99.31);
    assert.ok(Math.abs(days[7].start + days[7].width - 100) < 1e-9);
  });

  it('cuts the first and last days of a week reset at 13:00', () => {
    const reset = '2026-12-12T13:00+01:00';
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-07T00:00+01:00'), 12.15);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-12T00:00+01:00'), 95.49);
    // Saturday's 11 h then 13 h at half weight: 0.229 and 0.271 of a total of 6.
    assert.deepEqual(segments(WEEKEND_HALF, reset), [
      ['Sa', 3.82],
      ['Su', 8.33],
      ['Mo', 16.67],
      ['Tu', 16.67],
      ['We', 16.67],
      ['Th', 16.67],
      ['Fr', 16.67],
      ['Sa', 4.51],
    ]);
  });

  it('stands still during a day of weight 0, which gets no segment', () => {
    const noSunday = [1, 1, 1, 1, 1, 1, 0];
    const reset = '2026-12-10T00:00+01:00';
    assert.equal(elapsed(noSunday, reset, '2026-12-06T00:00+01:00'), 50);
    assert.equal(elapsed(noSunday, reset, '2026-12-06T18:00+01:00'), 50);
    assert.equal(elapsed(noSunday, reset, '2026-12-07T12:00+01:00'), 58.33);
    assert.deepEqual(
      segments(noSunday, reset).map(([label]) => label),
      ['Th', 'Fr', 'Sa', 'Mo', 'Tu', 'We'],
    );
  });

  it('is 100 % from the start, with no segment, when every day weighs 0', () => {
    const zeros = [0, 0, 0, 0, 0, 0, 0];
    const reset = '2026-12-10T00:00+01:00';
    for (const now of ['2026-12-03T00:00+01:00', '2026-12-06T12:00+01:00', reset])
      assert.equal(elapsed(zeros, reset, now), 100, now);
    assert.deepEqual(segments(zeros, reset), []);
  });

  it('is the plain elapsed time with even weights, in seven equal segments', () => {
    const reset = '2026-12-10T00:00+01:00';
    assert.equal(elapsed(EVEN, reset, '2026-12-06T12:00+01:00'), 50);
    assert.deepEqual(
      segments(EVEN, reset),
      ['Th', 'Fr', 'Sa', 'Su', 'Mo', 'Tu', 'We'].map((label) => [label, 14.29]),
    );
  });

  it('clamps the elapsed time to the window', () => {
    const reset = '2026-12-10T00:00+01:00';
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-01T00:00+01:00'), 0);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-11T00:00+01:00'), 100);
  });

  it('counts a day of 23 hours in full on the change to summer time', () => {
    // From Thursday 25 March 00:00 CET to Thursday 1 April 01:00 CEST: total 6.0417.
    const reset = '2027-03-31T23:00Z';
    assert.equal(elapsed(WEEKEND_HALF, reset, '2027-03-28T00:00+01:00'), 41.38);
    assert.equal(elapsed(WEEKEND_HALF, reset, '2027-04-01T00:00+02:00'), 99.31);
    assert.deepEqual(
      segments(WEEKEND_HALF, reset).map(([label]) => label),
      ['Th', 'Fr', 'Sa', 'Su', 'Mo', 'Tu', 'We', 'Th'],
    );
  });

  it('starts a day whose midnight does not exist when the clocks jump', () => {
    // In Santiago, Saturday 5 September 2026 23:59:59 is followed by Sunday 01:00: Sunday lasts
    // 23 h, from 04:00 to 03:00 the next day in UTC.
    const onlySunday = [0, 0, 0, 0, 0, 0, 1];
    const reset = '2026-09-10T03:00Z';
    const z = 'America/Santiago';
    assert.equal(elapsed(onlySunday, reset, '2026-09-06T04:00Z', z), 0);
    assert.equal(elapsed(onlySunday, reset, '2026-09-06T15:30Z', z), 50);
    assert.equal(elapsed(onlySunday, reset, '2026-09-07T03:00Z', z), 100);
    assert.deepEqual(segments(onlySunday, reset, z), [['Su', 100]]);
  });

  it('follows the time zone of the days', () => {
    const reset = '2026-12-10T23:00:00Z';
    // Midnight in Paris, starting a Friday: on Saturday at 00:00, only Friday has elapsed.
    assert.equal(elapsed(WEEKEND_HALF, reset, '2026-12-04T23:00:00Z'), 16.67);
    assert.deepEqual(segments(WEEKEND_HALF, reset), [
      ['Fr', 16.67],
      ['Sa', 8.33],
      ['Su', 8.33],
      ['Mo', 16.67],
      ['Tu', 16.67],
      ['We', 16.67],
      ['Th', 16.67],
    ]);
    // 23:00 in UTC: Thursday's last hour, then six days, then Thursday's first 23 hours.
    const utc = segments(WEEKEND_HALF, reset, 'UTC');
    assert.equal(utc.length, 8);
    assert.deepEqual(utc[0], ['Th', 0.69]);
    assert.deepEqual(utc[7], ['Th', 15.97]);
  });
});

/** Weights by day name, Monday first. */
const byDay = (values: number[]) => Object.fromEntries(DAYS.map((d, i) => [d, values[i]]));
/** Every day of the week whole. */
const WHOLE_WEEK = DAYS.map(() => WHOLE_DAY);
/** Workdays 08:00–18:00, Saturday 10:00–12:00 and 15:00–17:00. */
const REFERENCE_HOURS = {
  'Other days': '08:00-18:00',
  Saturday: '10:00-12:00, 15:00-17:00',
};
/** Sunday off: with the reference hours, 54 hours a week. */
const REFERENCE_WEIGHTS = [1, 1, 1, 1, 1, 1, 0];
/** The weekly window from Monday 7 to Monday 14 December 2026, in Paris. */
const REF_RESET = at('2026-12-14T00:00+01:00');

describe('weekCalendar', () => {
  /** The hours of each day of a calendar, as `H:MM-H:MM` strings. */
  const hoursOf = (c: WeekCalendar) =>
    c.hours.map((blocks) =>
      blocks.map((b) => {
        const t = (x: number) => `${Math.floor(x / 60)}:${String(x % 60).padStart(2, '0')}`;
        return `${t(b.from)}-${t(b.to)}`;
      }),
    );

  it('gives each day its own hours, else those of Other days', () => {
    const c = weekCalendar(undefined, REFERENCE_HOURS, undefined, PARIS);
    assert.deepEqual(hoursOf(c), [
      ...Array.from({ length: 5 }, () => ['8:00-18:00']),
      ['10:00-12:00', '15:00-17:00'],
      ['8:00-18:00'],
    ]);
    assert.deepEqual(c.weights, EVEN);
    assert.equal(c.timeZone, PARIS);
  });

  it('gives the whole day to a day whose own value is invalid, not the hours of Other days', () => {
    const other = { 'Other days': '08:00-18:00' };
    for (const monday of ['', '  ', '08:00-08:00', '25:00-26:00', 9, { from: 9 }, null, '9-17,']) {
      const c = weekCalendar(undefined, { ...other, Monday: monday }, undefined, PARIS);
      assert.deepEqual(hoursOf(c)[0], ['0:00-24:00'], JSON.stringify(monday));
      assert.deepEqual(hoursOf(c)[1], ['8:00-18:00'], JSON.stringify(monday));
    }
  });

  it('gives the whole day to a day without a key when Other days is missing or invalid', () => {
    for (const other of [undefined, '', 'x', 8, '24-25', '8-8'])
      assert.deepEqual(
        hoursOf(
          weekCalendar(undefined, { 'Other days': other, Tuesday: '9-17' }, undefined, PARIS),
        )[0],
        ['0:00-24:00'],
        JSON.stringify(other),
      );
    for (const raw of [undefined, null, {}, 'x', 3])
      assert.deepEqual(
        weekCalendar(undefined, raw, undefined, PARIS).hours,
        WHOLE_WEEK,
        JSON.stringify(raw),
      );
  });

  it('weighs the window as whole days when Other days is empty', () => {
    const c = weekCalendar(undefined, { 'Other days': '' }, undefined, PARIS);
    assert.deepEqual(c.hours, WHOLE_WEEK);
    assert.deepEqual(
      weightWindow(REF_RESET, WEEK, c, at('2026-12-09T15:00+01:00')),
      weightWindow(REF_RESET, WEEK, cal(EVEN), at('2026-12-09T15:00+01:00')),
    );
  });

  it('keeps every day at 0 when every day weighs 0, with its hours', () => {
    const c = weekCalendar(byDay([0, 0, 0, 0, 0, 0, 0]), REFERENCE_HOURS, undefined, PARIS);
    assert.deepEqual(c.weights, [0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(c.hours, weekCalendar(undefined, REFERENCE_HOURS, undefined, PARIS).hours);
  });

  it('weighs the window as whole days with the default hours, with none or an empty object', () => {
    const declaredDefault = declared('claudeUsage.dayHours').default;
    const zones = [PARIS, 'America/New_York', 'America/Havana', 'Australia/Sydney', '+05:30'];
    // Resets around the changes of summer time of these zones, in 2026.
    const resets = [
      '2026-03-08T05:00Z',
      '2026-03-09T00:00Z',
      '2026-03-29T00:30Z',
      '2026-04-05T15:00Z',
      '2026-04-07T23:00Z',
      '2026-10-04T13:00Z',
      '2026-10-25T01:00Z',
      '2026-10-28T23:00Z',
      '2026-11-01T04:30Z',
      '2026-11-05T05:00Z',
    ].map(at);
    const raws = [declaredDefault, {}, undefined];
    for (const zone of zones) {
      const calendars = raws.map((raw) => weekCalendar(byDay(WEEKEND_HALF), raw, undefined, zone));
      for (const reset of resets)
        for (let now = reset - WEEK * 1000; now <= reset; now += 25 * 3600_000 + 1) {
          const expected = weightWindow(reset, WEEK, cal(WEEKEND_HALF, zone), now);
          for (const c of calendars)
            assert.deepEqual(
              weightWindow(reset, WEEK, c, now),
              expected,
              `${zone} ${reset} ${now}`,
            );
        }
    }
  });
});

describe('weightWindow with work hours', () => {
  const reference = (weights = REFERENCE_WEIGHTS, hours: object = REFERENCE_HOURS) =>
    weekCalendar(byDay(weights), hours, undefined, PARIS);
  /** Elapsed time, rounded, of the reference window at `now`. */
  const refElapsed = (now: string, weights = REFERENCE_WEIGHTS, hours: object = REFERENCE_HOURS) =>
    r2(weightWindow(REF_RESET, WEEK, reference(weights, hours), at(now)).time);

  it('grows only during the work hours, in proportion to their length', () => {
    assert.equal(refElapsed('2026-12-08T00:00+01:00'), 18.52); // Monday's 10 h of 54
    assert.equal(refElapsed('2026-12-09T13:00+01:00'), 46.3); // 25 h
    assert.equal(refElapsed('2026-12-11T12:00+01:00'), 81.48); // 44 h
    assert.equal(refElapsed('2026-12-11T18:00+01:00'), 92.59); // 50 h
    assert.equal(refElapsed('2026-12-12T13:00+01:00'), 96.3); // 52 h
    assert.equal(refElapsed('2026-12-13T12:00+01:00'), 100);
  });

  it('stands still between the blocks and on a day that weighs 0', () => {
    assert.equal(refElapsed('2026-12-08T07:00+01:00'), 18.52);
    assert.equal(refElapsed('2026-12-08T08:00+01:00'), 18.52);
    assert.equal(refElapsed('2026-12-08T18:00+01:00'), 37.04);
    assert.equal(refElapsed('2026-12-08T23:59+01:00'), 37.04);
    assert.equal(refElapsed('2026-12-12T12:00+01:00'), refElapsed('2026-12-12T15:00+01:00'));
    assert.equal(refElapsed('2026-12-12T17:00+01:00'), 100);
  });

  it('multiplies the hours of each day by its weight', () => {
    // Saturday at half weight: 50 h of 52.
    assert.equal(refElapsed('2026-12-11T18:00+01:00', [1, 1, 1, 1, 1, 0.5, 0]), 96.15);
    // Sunday at weight 1 with an empty value, so the whole day: 50 h of 78.
    const sunday = { ...REFERENCE_HOURS, Sunday: '' };
    assert.equal(refElapsed('2026-12-11T18:00+01:00', [1, 1, 1, 1, 1, 1, 1], sunday), 64.1);
  });

  it('gives each day a segment as wide as its share, none if it weighs 0, and marks the gaps', () => {
    const { days } = weightWindow(REF_RESET, WEEK, reference(), REF_RESET);
    assert.deepEqual(
      days.map(({ label, width }) => [label, r2(width)]),
      [
        ['Mo', 18.52],
        ['Tu', 18.52],
        ['We', 18.52],
        ['Th', 18.52],
        ['Fr', 18.52],
        ['Sa', 7.41],
      ],
    );
    // Saturday's gap between 12:00 and 15:00 lies after five workdays and two hours.
    assert.deepEqual(
      days.map(({ gaps }) => gaps.map(r2)),
      [[], [], [], [], [], [96.3]],
    );
  });

  it('marks only the gaps between blocks inside the window', () => {
    // Reset on Saturday at 13:00: the window starts during the Saturday gap of the week before.
    const reset = at('2026-12-12T13:00+01:00');
    const { days } = weightWindow(reset, WEEK, reference(), reset);
    assert.deepEqual(
      days.map(({ label, gaps }) => [label, gaps.length]),
      [
        ['Sa', 0],
        ['Mo', 0],
        ['Tu', 0],
        ['We', 0],
        ['Th', 0],
        ['Fr', 0],
        ['Sa', 0],
      ],
    );
  });

  describe('on a change of summer time, with hours 02:30 to 04:00 every day', () => {
    const c = weekCalendar(undefined, { 'Other days': '02:30-04:00' }, undefined, PARIS);
    /** Elapsed time, in days of 1.5 h, of the week ending at `reset`, at `now`. */
    const daysElapsed = (reset: string, now: string) =>
      Math.round((weightWindow(at(reset), WEEK, c, at(now)).time / 100) * 7 * 1e6) / 1e6;

    it('starts the block when the clocks jump, and counts its 1.5 h in one real hour', () => {
      // Sunday 28 March 2027, the fourth day of the window: 02:00 becomes 03:00 at 01:00 UTC.
      const reset = '2027-04-01T00:00+02:00';
      assert.equal(daysElapsed(reset, '2027-03-28T00:59:59Z'), 3);
      assert.equal(daysElapsed(reset, '2027-03-28T01:00Z'), 3);
      assert.equal(daysElapsed(reset, '2027-03-28T01:15Z'), 3.25);
      assert.equal(daysElapsed(reset, '2027-03-28T01:30Z'), 3.5);
      assert.equal(daysElapsed(reset, '2027-03-28T02:00Z'), 4);
      const { days } = weightWindow(at(reset), WEEK, c, at(reset));
      assert.deepEqual(
        days.map(({ width }) => r2(width)),
        DAYS.map(() => 14.29),
      );
    });

    it('starts the block at the first 02:30, and counts its 1.5 h in 2.5 real hours', () => {
      // Sunday 25 October 2026, the fourth day of the window: 03:00 becomes 02:00 at 01:00 UTC.
      const reset = '2026-10-29T00:00+01:00';
      assert.equal(daysElapsed(reset, '2026-10-25T00:29:59Z'), 3);
      assert.equal(daysElapsed(reset, '2026-10-25T00:30Z'), 3);
      assert.equal(daysElapsed(reset, '2026-10-25T01:45Z'), 3.5);
      assert.equal(daysElapsed(reset, '2026-10-25T03:00Z'), 4);
      const { days } = weightWindow(at(reset), WEEK, c, at(reset));
      assert.deepEqual(
        days.map(({ width }) => r2(width)),
        DAYS.map(() => 14.29),
      );
    });
  });

  it('is 100 % when all the hours of the week fall in the hour lost at the end of summer time', () => {
    // Only Monday 10:00–11:00 counts, and the week ending Monday 26 October 2026 at 10:00 lasts
    // 167 wall-clock hours: it starts on Monday 19 at 11:00, so it holds neither Monday's hour.
    const monday = weekCalendar(
      byDay([1, 0, 0, 0, 0, 0, 0]),
      { 'Other days': '10-11' },
      undefined,
      PARIS,
    );
    const reset = at('2026-10-26T10:00+01:00');
    const window = weightWindow(reset, WEEK, monday, at('2026-10-22T12:00+02:00'));
    assert.equal(window.time, 100);
    assert.deepEqual(window.days, []);
    // One hour more, and the window holds Monday 19 from 11:00 to 12:00.
    const longer = weekCalendar(
      byDay([1, 0, 0, 0, 0, 0, 0]),
      { 'Other days': '10-12' },
      undefined,
      PARIS,
    );
    assert.equal(weightWindow(reset, WEEK, longer, at('2026-10-22T12:00+02:00')).time, 100);
  });
});

describe('hourSegments', () => {
  /** The hours of the 5-hour window ending at `reset`: labels, rounded starts and widths. */
  const hours = (reset: string, timeZone = PARIS) =>
    hourSegments(at(reset) - 5 * 3600_000, at(reset), timeZone).map(({ label, start, width }) => [
      label,
      r2(start),
      r2(width),
    ]);

  it('cuts the first and last hours of a session reset between two hours', () => {
    assert.deepEqual(hours('2026-12-08T18:20+01:00'), [
      ['13h', 0, 13.33],
      ['14h', 13.33, 20],
      ['15h', 33.33, 20],
      ['16h', 53.33, 20],
      ['17h', 73.33, 20],
      ['18h', 93.33, 6.67],
    ]);
  });

  it('gives five whole hours to a session reset on the hour', () => {
    assert.deepEqual(hours('2026-12-08T18:00+01:00'), [
      ['13h', 0, 20],
      ['14h', 20, 20],
      ['15h', 40, 20],
      ['16h', 60, 20],
      ['17h', 80, 20],
    ]);
  });

  it('writes the hours with two digits across midnight', () => {
    assert.deepEqual(
      hours('2026-12-09T02:30+01:00').map(([label]) => label),
      ['21h', '22h', '23h', '00h', '01h', '02h'],
    );
  });

  it('starts the hours on the clock of a zone not whole hours from UTC', () => {
    assert.deepEqual(hours('2026-12-08T12:00Z', 'Asia/Kolkata')[0], ['12h', 0, 10]);
  });

  it('skips or repeats the hour the clocks do', () => {
    assert.deepEqual(
      hours('2027-03-28T06:00+02:00').map(([label]) => label),
      ['00h', '01h', '03h', '04h', '05h'],
    );
    assert.deepEqual(
      hours('2026-10-25T04:00+01:00').map(([label]) => label),
      ['00h', '01h', '02h', '02h', '03h'],
    );
  });
});

describe('outsideHours', () => {
  const HOUR = 3600_000;
  /** The spans, rounded, of the 5-hour window starting at `start`, with the `hours` setting. */
  const spans = (start: string, hours: unknown, weights?: unknown) =>
    outsideHours(
      at(start),
      at(start) + 5 * HOUR,
      weekCalendar(weights, hours, undefined, PARIS),
    ).map(({ start, width }) => [r2(start), r2(width)]);
  const OFFICE = { 'Other days': '08:00-18:00' };

  it('gives the part of the window after the work hours', () => {
    assert.deepEqual(spans('2026-12-08T16:00+01:00', OFFICE), [[40, 60]]);
  });

  it('gives the parts before and after the work hours, and between blocks', () => {
    assert.deepEqual(
      spans('2026-12-08T07:00+01:00', { 'Other days': '08:00-09:00, 10:00-11:00' }),
      [
        [0, 20],
        [40, 20],
        [80, 20],
      ],
    );
  });

  it('gives one span across midnight', () => {
    assert.deepEqual(spans('2026-12-08T22:00+01:00', OFFICE), [[0, 100]]);
    // Hours until midnight then from midnight, without a gap: only the last hour is outside them.
    const evening = { 'Other days': '00:00-01:00, 20:00-24:00' };
    assert.deepEqual(spans('2026-12-08T21:00+01:00', evening), [[80, 20]]);
  });

  it('gives the whole of a day that weighs 0, whatever its hours', () => {
    // Sunday off, a session from 10:00 to 15:00.
    const sundayOff = byDay(REFERENCE_WEIGHTS);
    assert.deepEqual(spans('2026-12-13T10:00+01:00', REFERENCE_HOURS, sundayOff), [[0, 100]]);
    // From Sunday 22:00 to Monday 03:00, with whole days: Sunday's last two hours.
    assert.deepEqual(spans('2026-12-13T22:00+01:00', undefined, sundayOff), [[0, 40]]);
  });

  it('follows the hours of a day whatever its weight above 0', () => {
    const halfFriday = byDay([1, 1, 1, 1, 0.5, 1, 1]);
    assert.deepEqual(spans('2026-12-11T16:00+01:00', OFFICE, halfFriday), [[40, 60]]);
  });

  it('gives nothing with the default hours', () => {
    assert.deepEqual(spans('2026-12-08T16:00+01:00', declared('claudeUsage.dayHours').default), []);
    assert.deepEqual(spans('2026-12-08T16:00+01:00', undefined), []);
  });

  it('gives the whole window when every day weighs 0, even inside the hours', () => {
    const none = byDay([0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(spans('2026-12-08T10:00+01:00', OFFICE, none), [[0, 100]]);
  });
});

describe('date exceptions', () => {
  /** The weekly window from Monday 21 to Monday 28 December 2026, in Paris. */
  const RESET = at('2026-12-28T00:00+01:00');
  type Row = [item: string, value: string];
  /** A calendar in Paris with these rows, weights and hours. */
  const calendar = (rows: Row[], weights?: unknown, hours?: unknown) =>
    weekCalendar(weights, hours, Object.fromEntries(rows), PARIS);
  /** Elapsed time, rounded, of the window at `now`. */
  const time = (c: WeekCalendar, now: string) => r2(weightWindow(RESET, WEEK, c, at(now)).time);
  /** The labels and rounded widths of the window's days. */
  const days = (c: WeekCalendar) =>
    weightWindow(RESET, WEEK, c, RESET).days.map(({ label, width }) => [label, r2(width)]);
  /** Every quarter of an hour of the window. */
  const quarters = Array.from({ length: 7 * 96 + 1 }, (_, i) => RESET - WEEK * 1000 + i * 900_000);
  /** Whether two calendars weigh the window the same at every quarter of an hour. */
  const sameWindow = (a: WeekCalendar, b: WeekCalendar) => {
    for (const now of quarters)
      assert.deepEqual(weightWindow(RESET, WEEK, a, now), weightWindow(RESET, WEEK, b, now));
  };
  /** Office hours, the weekend off: 45 hours a week. */
  const OFFICE = { 'Other days': '09:00-18:00' };
  const NO_WEEKEND = byDay([1, 1, 1, 1, 1, 0, 0]);

  it('changes nothing without a row, or with a row the window does not reach', () => {
    const none = calendar([]);
    assert.deepEqual(none.exceptions, []);
    sameWindow(none, cal(EVEN));
    sameWindow(calendar([['2027-03-01', '0']]), cal(EVEN));
    sameWindow(
      calendar([['2027-03-01', '0']], NO_WEEKEND, OFFICE),
      calendar([], NO_WEEKEND, OFFICE),
    );
  });

  it('leaves days with the weight 0 out of the week and its bar', () => {
    const c = calendar([['2026-12-24..2026-12-25', '0']]);
    assert.equal(time(c, '2026-12-24T00:00+01:00'), 60);
    assert.equal(time(c, '2026-12-25T15:00+01:00'), 60);
    assert.equal(time(c, '2026-12-26T00:00+01:00'), 60);
    assert.equal(time(c, '2026-12-27T00:00+01:00'), 80);
    assert.deepEqual(
      days(c).map(([label]) => label),
      ['Mo', 'Tu', 'We', 'Sa', 'Su'],
    );
  });

  it('gives a date its own hours', () => {
    const c = calendar([['2026-12-24', '09:00-12:00']], NO_WEEKEND, OFFICE);
    // Three days of 9 hours and Thursday's 3: 30 hours of 39.
    assert.equal(time(c, '2026-12-24T12:00+01:00'), 76.92);
    assert.equal(time(c, '2026-12-24T18:00+01:00'), 76.92);
    assert.equal(time(c, '2026-12-25T09:00+01:00'), 76.92);
    assert.equal(time(c, '2026-12-25T13:30+01:00'), 88.46);
  });

  it('leaves a day off a day off when its row gives only hours, and counts it with a weight', () => {
    const rows = (value: string): Row[] => [['2026-12-26', value]];
    sameWindow(calendar(rows('09:00-12:00'), NO_WEEKEND, OFFICE), calendar([], NO_WEEKEND, OFFICE));
    const c = calendar(rows('1 | 09:00-12:00'), NO_WEEKEND, OFFICE);
    // Saturday's 3 hours of 48.
    assert.equal(time(c, '2026-12-26T09:00+01:00'), 93.75);
    assert.equal(time(c, '2026-12-26T12:00+01:00'), 100);
    assert.deepEqual(days(c).at(-1), ['Sa', 6.25]);
  });

  it('makes a date inside a holiday range the only time that counts, in either order of the rows', () => {
    const rows: Row[] = [
      ['2026-12-21..2027-01-03', '0'],
      ['2026-12-24', '1 | 09:00-12:00'],
    ];
    for (const c of [calendar(rows), calendar([...rows].reverse())]) {
      assert.equal(time(c, '2026-12-21T00:00+01:00'), 0);
      assert.equal(time(c, '2026-12-24T09:00+01:00'), 0);
      assert.equal(time(c, '2026-12-24T10:30+01:00'), 50);
      assert.equal(time(c, '2026-12-24T12:00+01:00'), 100);
      assert.deepEqual(days(c), [['Th', 100]]);
    }
    // With hours alone, the date keeps the range's weight: nothing counts.
    const hoursOnly = calendar([rows[0], ['2026-12-24', '09:00-12:00']]);
    assert.equal(time(hoursOnly, '2026-12-21T00:00+01:00'), 100);
    assert.deepEqual(days(hoursOnly), []);
  });

  it('gives each date of crossing ranges the weight of the one that starts last', () => {
    const c = calendar([
      ['2026-12-21..2026-12-24', '0'],
      ['2026-12-24..2026-12-27', '1'],
    ]);
    assert.equal(time(c, '2026-12-25T00:00+01:00'), 25);
  });

  it('counts the whole week as elapsed when a range leaves nothing to count', () => {
    const c = calendar([['2026-12-21..2027-01-03', '0']]);
    for (const now of [
      '2026-12-21T00:00+01:00',
      '2026-12-24T12:00+01:00',
      '2026-12-27T23:59+01:00',
    ])
      assert.equal(time(c, now), 100, now);
    assert.deepEqual(days(c), []);
    const session = at('2026-12-24T10:00+01:00');
    assert.deepEqual(outsideHours(session, session + 5 * 3600_000, c), [{ start: 0, width: 100 }]);
  });

  it('gives the whole week to the one date that counts when every day weighs 0', () => {
    const c = calendar([['2026-12-24', '1']], byDay([0, 0, 0, 0, 0, 0, 0]));
    assert.equal(time(c, '2026-12-24T00:00+01:00'), 0);
    assert.equal(time(c, '2026-12-24T12:00+01:00'), 50);
    assert.equal(time(c, '2026-12-25T00:00+01:00'), 100);
    assert.deepEqual(days(c), [['Th', 100]]);
  });

  describe('on the session bar', () => {
    const HOUR = 3600_000;
    /** The spans, rounded, of the 5-hour session starting at `start`. */
    const spans = (start: string, c: WeekCalendar) =>
      outsideHours(at(start), at(start) + 5 * HOUR, c).map(({ start, width }) => [
        r2(start),
        r2(width),
      ]);

    it('hatches the time outside the hours of a date', () => {
      const c = calendar([['2026-12-24', '09:00-12:00']]);
      assert.deepEqual(spans('2026-12-24T10:00+01:00', c), [[40, 60]]);
    });

    it('hatches a date that weighs 0, across midnight', () => {
      const c = calendar([['2026-12-25', '0']]);
      assert.deepEqual(spans('2026-12-24T22:00+01:00', c), [[40, 60]]);
    });
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DAYS, daysTimeZone, effectiveWeights, isTimeZone, weightWindow } from '../src/weekDays.ts';
import type { WeekCalendar } from '../src/weekDays.ts';

const WEEK = 7 * 86400;
const PARIS = 'Europe/Paris';
/** Weight 1, except Saturday and Sunday 0.5: a total of 6 over a week. */
const WEEKEND_HALF = [1, 1, 1, 1, 1, 0.5, 0.5];
const EVEN = [1, 1, 1, 1, 1, 1, 1];
const cal = (weights: number[], timeZone = PARIS): WeekCalendar => ({ weights, timeZone });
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

describe('effectiveWeights', () => {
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

  it('weighs every day 1 when every day weighs 0', () => {
    const zeros = Object.fromEntries(DAYS.map((d) => [d, 0]));
    assert.deepEqual(effectiveWeights(zeros), EVEN);
    const weights = effectiveWeights(zeros);
    assert.equal(elapsed(weights, '2026-12-10T00:00+01:00', '2026-12-06T12:00+01:00'), 50);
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

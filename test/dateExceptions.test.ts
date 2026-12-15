import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  dateExceptionItemPattern,
  dateExceptionValuePattern,
  dateExceptions,
  exceptionOn,
  withoutPast,
} from '../src/dateExceptions.ts';
import { dayHoursPattern, parseDayHours } from '../src/dayHours.ts';

const DAY = 86_400_000;
/** A date `YYYY-MM-DD` as epoch ms of its midnight in UTC. */
const date = (iso: string) => Date.parse(`${iso}T00:00Z`);
/** Every date from `first` to `last`, both included, as `YYYY-MM-DD`. */
const dates = (first: string, last: string) => {
  const out: string[] = [];
  for (let t = date(first); t <= date(last); t += DAY)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};
/** A list of `n` times `x`. */
const repeat = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);
/** Every order of a list. */
const orders = <T>(list: T[]): T[][] =>
  list.length <= 1
    ? [list]
    : list.flatMap((x, i) =>
        orders([...list.slice(0, i), ...list.slice(i + 1)]).map((o) => [x, ...o]),
      );

type Row = [item: string, value: unknown];
/** What the rows, in this order in the table, give the date `iso`. */
const on = (rows: Row[], iso: string) =>
  exceptionOn(dateExceptions(Object.fromEntries(rows)), date(iso));
const weightOn = (rows: Row[], iso: string) => on(rows, iso).weight;
const hoursOn = (rows: Row[], iso: string) => on(rows, iso).hours;

describe('dateExceptions', () => {
  it('reads a date or a range, both ends included, with spaces allowed around the two dots', () => {
    for (const item of [
      '2026-12-24..2026-12-26',
      '2026-12-24 .. 2026-12-26',
      '2026-12-24  ..2026-12-26',
    ])
      assert.deepEqual(dateExceptions({ [item]: '0' }), [
        { first: date('2026-12-24'), last: date('2026-12-26'), weight: 0, hours: undefined },
      ]);
    assert.deepEqual(dateExceptions({ '2026-12-24': '0' }), [
      { first: date('2026-12-24'), last: date('2026-12-24'), weight: 0, hours: undefined },
    ]);
  });

  it('reads a weight, hours, or both with the weight first, spaces allowed around the bar', () => {
    const rows = (value: string) => on([['2026-12-24', value]], '2026-12-24');
    assert.deepEqual(rows('0'), { weight: 0, hours: undefined });
    assert.deepEqual(rows('0.5'), { weight: 0.5, hours: undefined });
    assert.deepEqual(rows('09:00-12:00, 14:00-16:00'), {
      weight: undefined,
      hours: parseDayHours('09:00-12:00, 14:00-16:00'),
    });
    for (const value of ['0.5 | 09:00-12:30', '0.5|09:00-12:30', '0.5  |  9-12:30'])
      assert.deepEqual(rows(value), { weight: 0.5, hours: parseDayHours('09:00-12:30') }, value);
  });

  it('ends at 24:00 hours that end before they start, as the day hours do', () => {
    assert.deepEqual(
      hoursOn([['2026-12-24', '22:00-02:00']], '2026-12-24'),
      parseDayHours('22:00-24:00'),
    );
  });

  it('ignores a row whose date, range or value is invalid, and keeps the valid ones', () => {
    const invalid: Row[] = [
      ['2026-02-30', '0'],
      ['2026-12-25..2026-12-24', '0'],
      ['24/12/2026', '0'],
      ['2026-13-01', '0'],
      ['2026-12-24 ', '0'],
      ['2026-12-24', '-1'],
      ['2026-12-24', ''],
      ['2026-12-24', '0 |'],
      ['2026-12-24', '| 09:00-12:00'],
      ['2026-12-24', '08:00-08:00'],
      ['2026-12-24', 'abc'],
      ['2026-12-24', ' 0'],
      ['2026-12-24', '0,5'],
      ['2026-12-24', '0 | 09:00-12:00 | 1'],
      ['2026-12-24', '0\n'],
      ['2026-12-24', 0],
      ['2026-12-24', null],
      ['2026-12-24', { weight: 0 }],
    ];
    for (const row of invalid) {
      assert.deepEqual(dateExceptions(Object.fromEntries([row])), [], JSON.stringify(row));
      const withValid: Row[] = [row, ['2026-12-23', '0']];
      assert.deepEqual(
        dates('2026-12-22', '2026-12-26').map((d) => weightOn(withValid, d)),
        [undefined, 0, undefined, undefined, undefined],
        JSON.stringify(row),
      );
    }
    for (const raw of [undefined, null, 'x', 3, []]) assert.deepEqual(dateExceptions(raw), []);
  });

  it('leaves a date that no row covers as it is', () => {
    assert.deepEqual(on([['2026-12-24', '0']], '2026-12-25'), {
      weight: undefined,
      hours: undefined,
    });
  });
});

describe('precedence of the rows that cover a date', () => {
  it('gives the date to the lowest of two rows with the same dates written differently', () => {
    const rows: Row[] = [
      ['2026-12-24', '0'],
      ['2026-12-24..2026-12-24', '1'],
    ];
    assert.equal(weightOn(rows, '2026-12-24'), 1);
    assert.equal(weightOn([...rows].reverse(), '2026-12-24'), 0);
  });

  it('gives each date of crossing ranges to the one that starts last, from its first day', () => {
    for (const rows of orders<Row>([
      ['2026-12-21..2026-12-24', '0'],
      ['2026-12-24..2026-12-27', '1'],
    ]))
      assert.deepEqual(
        dates('2026-12-21', '2026-12-27').map((d) => weightOn(rows, d)),
        [0, 0, 0, 1, 1, 1, 1],
      );
  });

  it('gives a range inside another with the same first date its dates, the outer one the rest', () => {
    for (const rows of orders<Row>([
      ['2026-12-21..2026-12-27', '0'],
      ['2026-12-21..2026-12-22', '1'],
    ]))
      assert.deepEqual(
        dates('2026-12-21', '2026-12-27').map((d) => weightOn(rows, d)),
        [1, 1, 0, 0, 0, 0, 0],
      );
  });

  it('applies a range again after a date inside it with its own weight', () => {
    for (const rows of orders<Row>([
      ['2026-11-21..2026-12-03', '0.5'],
      ['2026-11-28', '0'],
    ])) {
      const expected = [undefined, ...repeat(7, 0.5), 0, ...repeat(5, 0.5), undefined];
      assert.deepEqual(
        dates('2026-11-20', '2026-12-04').map((d) => weightOn(rows, d)),
        expected,
      );
    }
  });

  /** Which of three rows giving both parts applies on each date of December 2026: 1, 2, 3 or 0. */
  const winners = (items: string[]) =>
    orders(
      items.map((item, i): Row => [
        `2026-${item.replace('..', '..2026-')}`,
        `${i + 1} | ${i + 1}-${i + 2}`,
      ]),
    ).map((rows) =>
      dates('2026-12-01', '2026-12-31').map((d) => {
        const { weight, hours } = on(rows, d);
        assert.deepEqual(
          hours,
          weight === undefined ? undefined : parseDayHours(`${weight}-${weight + 1}`),
        );
        return weight ?? 0;
      }),
    );
  /** One winner per date of December, from runs of `[row, days]`. */
  const runs = (...parts: [number, number][]) => parts.flatMap(([row, n]) => repeat(n, row));

  it('gives nested ranges their dates, innermost first, in any order', () => {
    const expected = runs([1, 4], [2, 5], [3, 3], [2, 3], [1, 5], [0, 11]);
    for (const w of winners(['12-01..12-20', '12-05..12-15', '12-10..12-12']))
      assert.deepEqual(w, expected);
  });

  it('gives crossing ranges their dates, the one that starts last first, in any order', () => {
    const expected = runs([1, 9], [2, 5], [3, 11], [1, 6]);
    for (const w of winners(['12-01..12-31', '12-10..12-20', '12-15..12-25']))
      assert.deepEqual(w, expected);
  });

  it('looks up the weight and the hours separately', () => {
    const nineToNoon = parseDayHours('09:00-12:00');
    for (const rows of orders<Row>([
      ['2026-12-01..2026-12-20', '0.5'],
      ['2026-12-05..2026-12-15', '09:00-12:00'],
      ['2026-12-10..2026-12-12', '1'],
    ])) {
      const days = dates('2026-12-01', '2026-12-21').map((d) => on(rows, d));
      assert.deepEqual(
        days.map((d) => d.weight),
        [...runs([0.5, 9], [1, 3], [0.5, 8]), undefined],
      );
      assert.deepEqual(
        days.map((d) => d.hours),
        [...repeat(4, undefined), ...repeat(11, nineToNoon), ...repeat(6, undefined)],
      );
    }
  });

  it('keeps the weight of an outer range for a date whose own row gives only hours', () => {
    const rows = (inner: string): Row[] => [
      ['2026-12-21..2026-12-27', '0'],
      ['2026-12-24', inner],
    ];
    assert.deepEqual(on(rows('09:00-12:00'), '2026-12-24'), {
      weight: 0,
      hours: parseDayHours('9-12'),
    });
    assert.deepEqual(on(rows('1 | 09:00-12:00'), '2026-12-24'), {
      weight: 1,
      hours: parseDayHours('9-12'),
    });
  });
});

/** The setting as package.json declares it. */
interface Setting {
  order: number;
  type: string;
  patternProperties: Record<string, { type: string; pattern: string; patternErrorMessage: string }>;
  additionalProperties: boolean;
  default: object;
  markdownDescription: string;
}

describe('patterns of the Settings editor', () => {
  const item = new RegExp(dateExceptionItemPattern());
  const value = new RegExp(dateExceptionValuePattern());

  it('accepts a date or a range as the item, and flags any other item', () => {
    for (const v of ['2026-12-24', '2026-12-24..2026-12-26', '2026-12-24 .. 2026-12-26'])
      assert.ok(item.test(v), v);
    for (const v of ['24/12/2026', '2026-12-24..', '2026-12-24 ', '2026-12-24...2026-12-26', ''])
      assert.ok(!item.test(v), v);
  });

  it('accepts a weight, hours, or both, and flags other values', () => {
    for (const v of ['0', '0.5', '12', '09:00-12:00', '0.5 | 09:00-12:30, 14:00-16:00', '1|9-12'])
      assert.ok(value.test(v), v);
    for (const v of [
      '-1',
      'abc',
      '0 |',
      '| 9-12',
      '22:00-02:00',
      '0.5 | 22:00-02:00',
      '',
      ' 0',
      '0,5',
      '.5',
    ])
      assert.ok(!value.test(v), v);
  });

  it('checks the hours as the day hours setting does', () => {
    const hours = new RegExp(dayHoursPattern());
    for (const v of [
      '08:40-08:10',
      '8 - 18 , 19 - 24',
      '08:00-18:00,',
      '24:00-25:00',
      '18-08',
      '8',
    ])
      assert.equal(value.test(`1 | ${v}`), hours.test(v), v);
  });

  it('is what package.json declares, right after the day hours', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, Setting> } };
    };
    const properties = pkg.contributes.configuration.properties;
    const setting = properties['claudeUsage.dateExceptions'];
    assert.equal(setting.type, 'object');
    assert.deepEqual(setting.default, {});
    assert.equal(setting.additionalProperties, false);
    assert.deepEqual(Object.keys(setting.patternProperties), [dateExceptionItemPattern()]);
    const row = setting.patternProperties[dateExceptionItemPattern()];
    assert.equal(row.type, 'string');
    assert.equal(row.pattern, dateExceptionValuePattern());
    assert.match(row.patternErrorMessage, /0\.5 \| 09:00-12:00/);
    assert.equal(setting.order, properties['claudeUsage.dayHours'].order + 1);
    assert.equal(properties['claudeUsage.timeZone'].order, setting.order + 1);
    const orders = Object.values(properties).map((p) => p.order);
    assert.deepEqual(orders, [...new Set(orders)], 'each setting has its own order');
  });
});

describe('withoutPast', () => {
  it('removes the rows whose last date is before the date, keeping the others in their order', () => {
    const raw = {
      '2026-12-24': '1',
      '2026-12-20..2026-12-23': '0',
      '2026-12-26': '09:00-12:00',
    };
    const kept = withoutPast(raw, date('2026-12-24'));
    assert.deepEqual(kept, { '2026-12-24': '1', '2026-12-26': '09:00-12:00' });
    assert.deepEqual(Object.keys(kept ?? {}), ['2026-12-24', '2026-12-26']);
    assert.deepEqual(raw['2026-12-20..2026-12-23'], '0', 'the value read stays as it is');
  });

  it('keeps a range whole until its last date is past', () => {
    const raw = { '2026-12-21..2027-01-03': '0' };
    assert.equal(withoutPast(raw, date('2026-12-28')), null);
    assert.equal(withoutPast(raw, date('2027-01-03')), null);
    assert.deepEqual(withoutPast(raw, date('2027-01-04')), {});
  });

  it('never removes an invalid row', () => {
    const raw = { '2026-02-30': '0', '2026-12-25..2026-12-24': '0', '2026-12-01': '-1' };
    assert.equal(withoutPast(raw, date('2027-06-01')), null);
    assert.deepEqual(withoutPast({ ...raw, '2026-12-02': '0' }, date('2027-06-01')), raw);
  });

  it('gives null without a row to remove', () => {
    for (const raw of [undefined, null, {}, 'x'])
      assert.equal(withoutPast(raw, date('2027-01-01')), null);
  });
});

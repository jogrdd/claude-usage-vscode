import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OTHER_DAYS, dayHoursPattern, parseDayHours } from '../src/dayHours.ts';
import { DAYS } from '../src/weekDays.ts';

/** Minutes of a wall-clock time `H:MM`. */
const m = (time: string) => {
  const [h, min] = time.split(':').map(Number);
  return h * 60 + min;
};
/** Blocks from `H:MM-H:MM` strings. */
const blocks = (...spans: string[]) =>
  spans.map((s) => {
    const [from, to] = s.split('-');
    return { from: m(from), to: m(to) };
  });

describe('parseDayHours', () => {
  it('reads hours with or without minutes and a leading zero', () => {
    assert.deepEqual(parseDayHours('8-18'), parseDayHours('08:00-18:00'));
    assert.deepEqual(parseDayHours('8-18'), blocks('8:00-18:00'));
    assert.deepEqual(parseDayHours('10-12,15-17'), parseDayHours('10:00-12:00, 15:00-17:00'));
    assert.deepEqual(parseDayHours('10-12,15-17'), blocks('10:00-12:00', '15:00-17:00'));
    assert.deepEqual(parseDayHours('8:30 - 24 ,  0-1'), blocks('0:00-1:00', '8:30-24:00'));
  });

  it('ends at 24:00 a block that ends before it starts', () => {
    assert.deepEqual(parseDayHours('18:00-08:00'), parseDayHours('18:00-24:00'));
    assert.deepEqual(parseDayHours('08:40-08:10'), blocks('8:40-24:00'));
  });

  it('rejects a value whose blocks all end when they start', () => {
    assert.equal(parseDayHours('08:00-08:00'), null);
    assert.equal(parseDayHours('8-8, 12:30-12:30'), null);
    assert.deepEqual(parseDayHours('8-8, 9-10'), blocks('9:00-10:00'));
  });

  it('merges overlapping or touching blocks, in any order', () => {
    assert.deepEqual(parseDayHours('08:00-12:00, 11:00-14:00'), blocks('8:00-14:00'));
    assert.deepEqual(parseDayHours('08:00-12:00, 12:00-14:00'), blocks('8:00-14:00'));
    assert.deepEqual(parseDayHours('15-17, 8-9, 9-12, 10-11'), blocks('8:00-12:00', '15:00-17:00'));
  });

  it('rejects a value that is not a list of blocks', () => {
    for (const v of [
      '',
      '  ',
      '08:00-18:00,',
      '24:00-25:00',
      '08:60-09:00',
      '25:00-26:00',
      ' 8-18',
      '8-18 ',
      '8:0-9',
      '8',
      '8-',
      '8-9,,10-11',
      'x',
      8,
      null,
      undefined,
      { from: 8 },
    ])
      assert.equal(parseDayHours(v), null, JSON.stringify(v));
  });
});

/** Every way a time can be written, with its hour: `8`, `08`, `8:30`, `08:30`... up to `24:00`. */
const TIMES = Array.from({ length: 25 }, (_, hour) => {
  const hs = hour < 10 ? [`${hour}`, `0${hour}`] : [`${hour}`];
  const minutes = hour === 24 ? ['', ':00'] : ['', ':00', ':01', ':30', ':59'];
  return hs.flatMap((h) =>
    minutes.map((min) => ({ text: h + min, hour, minute: hour * 60 + Number(min.slice(1)) })),
  );
}).flat();

/** An object setting, as package.json declares it. */
interface Setting {
  order: number;
  properties: Record<string, Record<string, string>>;
  additionalProperties: boolean;
  default: object;
}

describe('dayHoursPattern', () => {
  const pattern = new RegExp(dayHoursPattern());

  it('accepts a block exactly when its start is not 24 and its end hour is not before its start hour', () => {
    let pairs = 0;
    for (const start of TIMES)
      for (const end of TIMES) {
        const block = `${start.text}-${end.text}`;
        const valid = start.hour < 24 && end.hour >= start.hour;
        for (const value of [block, `${block}, 22-23`, `0-1 ,${block}`, `0 - 1,${block} , 23-24`])
          assert.equal(pattern.test(value), valid, value);
        // The parser takes every well-formed block that gives some time, whatever the order of
        // its hours.
        const parsed = start.hour < 24 && end.minute !== start.minute;
        assert.equal(parseDayHours(block) !== null, parsed, block);
        pairs++;
      }
    assert.equal(pairs, TIMES.length ** 2);
  });

  it('accepts a block inverted within one hour, or one that ends when it starts', () => {
    for (const v of ['08:40-08:10', '08:00-08:00', '8 - 18 , 19 - 24'])
      assert.ok(pattern.test(v), v);
  });

  it('rejects a value that is not a list of blocks, as the parser does', () => {
    for (const v of [
      '',
      '  ',
      '08:00-18:00,',
      '24:00-25:00',
      '08:60-09:00',
      ' 8-18',
      '8-9,,10-11',
      '8',
    ])
      assert.ok(!pattern.test(v), v);
  });

  it('is the pattern package.json declares for every key of the setting', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, Setting> } };
    };
    const properties = pkg.contributes.configuration.properties;
    const setting = properties['claudeUsage.dayHours'];
    assert.deepEqual(Object.keys(setting.properties), [OTHER_DAYS, ...DAYS]);
    assert.equal(setting.additionalProperties, false);
    assert.deepEqual(setting.default, { [OTHER_DAYS]: '00:00-24:00' });
    for (const [key, p] of Object.entries(setting.properties)) {
      assert.equal(p.type, 'string', key);
      assert.equal(p.pattern, dayHoursPattern(), key);
      assert.match(p.patternErrorMessage, /H\[:MM\]-H\[:MM\].*09:00-12:30/, key);
      assert.ok(p.description, key);
    }
    assert.equal(setting.order, properties['claudeUsage.dayWeights'].order + 1);
  });
});

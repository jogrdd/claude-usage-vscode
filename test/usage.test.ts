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
} from '../src/usage.ts';
import { daysTimeZone } from '../src/weekDays.ts';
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
/** Every day weighs the same: the weekly elapsed time grows evenly. */
const CAL: WeekCalendar = { weights: [1, 1, 1, 1, 1, 1, 1], timeZone: 'UTC' };
/** Weight 1, except Saturday and Sunday 0.5, in Paris. */
const WEEKEND_HALF: WeekCalendar = { weights: [1, 1, 1, 1, 1, 0.5, 0.5], timeZone: 'Europe/Paris' };

describe('windowState', () => {
  it('returns null when the window is missing or has no utilization', () => {
    assert.equal(windowState(FIVE_HOUR, null, undefined, CAL, NOW), null);
    assert.equal(windowState(FIVE_HOUR, {}, undefined, CAL, NOW), null);
    assert.equal(
      windowState(FIVE_HOUR, { five_hour: { utilization: null } }, undefined, CAL, NOW),
      null,
    );
  });

  it('computes elapsed time from resets_at', () => {
    // 1h left of a 5h window → 80% elapsed.
    const st = windowState(
      FIVE_HOUR,
      { five_hour: { utilization: 50, resets_at: inSeconds(3600) } },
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
      { yellow: 10, red: 25, base: 'total' },
      CAL,
      NOW,
    );
    assert.equal(st?.level, 'ok');
  });

  it('clamps utilization and treats unknown reset time as under', () => {
    const st = windowState(FIVE_HOUR, { five_hour: { utilization: 140 } }, undefined, CAL, NOW);
    assert.ok(st);
    assert.equal(st.used, 100);
    assert.equal(st.time, null);
    assert.equal(st.level, 'under');
  });

  it('weighs the weekly elapsed time by day of the week, and the level follows it', () => {
    // A week reset on Monday at midnight in Paris, at the end of Saturday: 5.5 of 6 days.
    const data = { seven_day: { utilization: 95, resets_at: '2026-12-14T00:00+01:00' } };
    const now = Date.parse('2026-12-13T00:00+01:00');
    const weighted = windowState(SEVEN_DAY, data, DEFAULT_THRESHOLDS, WEEKEND_HALF, now);
    assert.equal(Math.round((weighted?.time ?? -1) * 100) / 100, 91.67);
    assert.equal(weighted?.level, 'warn');
    const even = windowState(SEVEN_DAY, data, DEFAULT_THRESHOLDS, CAL, now);
    assert.equal(Math.round((even?.time ?? -1) * 100) / 100, 85.71);
    assert.equal(even?.level, 'bad');
  });

  it('gives the weekly window its day segments', () => {
    const data = { seven_day: { utilization: 10, resets_at: '2026-12-10T00:00+01:00' } };
    const st = windowState(SEVEN_DAY, data, undefined, WEEKEND_HALF, NOW);
    assert.deepEqual(
      st?.days?.map((d) => d.label),
      ['Th', 'Fr', 'Sa', 'Su', 'Mo', 'Tu', 'We'],
    );
  });

  it("computes the weekly window in UTC when the extension host's zone is unknown", () => {
    const timeZone = daysTimeZone('', undefined, 'Etc/Unknown');
    // Reset on Monday at midnight UTC: seven whole days, where Paris would split eight.
    const data = { seven_day: { utilization: 10, resets_at: '2026-01-05T00:00:00Z' } };
    const st = windowState(SEVEN_DAY, data, undefined, { ...CAL, timeZone }, NOW);
    assert.equal(st?.time, 50);
    assert.deepEqual(
      st?.days?.map((d) => d.label),
      ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'],
    );
  });

  it('gives the weekly window no elapsed time and no days when its reset time is unknown', () => {
    const st = windowState(
      SEVEN_DAY,
      { seven_day: { utilization: 30, resets_at: null } },
      undefined,
      WEEKEND_HALF,
      NOW,
    );
    assert.ok(st);
    assert.equal(st.time, null);
    assert.equal(st.remain, null);
    assert.equal(st.days, null);
  });

  it('leaves the 5-hour window as it is, whatever the day weights', () => {
    const data = { five_hour: { utilization: 50, resets_at: inSeconds(3600) } };
    const weighted = windowState(FIVE_HOUR, data, undefined, WEEKEND_HALF, NOW);
    assert.deepEqual(weighted, windowState(FIVE_HOUR, data, undefined, CAL, NOW));
    assert.equal(weighted?.time, 80);
    assert.equal(weighted?.days, null);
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

describe('isUnstarted', () => {
  const state = (d: UsageData[string]) =>
    windowState(FIVE_HOUR, { five_hour: d }, undefined, CAL, NOW);

  it('is true at 0% with no reset time, missing or unreadable', () => {
    for (const d of [{ utilization: 0, resets_at: null }, { utilization: 0 }]) {
      const st = state(d);
      assert.ok(st);
      assert.equal(isUnstarted(st), true);
    }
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
    days: null,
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

  it('says how long ago the usage was fetched, or never', () => {
    assert.equal(fetchedSource(AT, false, AT), 'fetched just now');
    assert.equal(fetchedSource(AT, false, AT + 3 * 60_000), 'fetched 3 min ago');
    assert.equal(fetchedSource(0, false, AT), 'fetched never');
  });

  it('gives an unconfirmed age as a lower bound', () => {
    assert.equal(fetchedSource(AT, true, AT), 'fetched ≥ 0 min ago');
    assert.equal(fetchedSource(AT, true, AT + 59_999), 'fetched ≥ 0 min ago');
    assert.equal(fetchedSource(AT, true, AT + 3 * 60_000), 'fetched ≥ 3 min ago');
    assert.equal(fetchedSource(AT, true, AT + 65 * 60_000), 'fetched ≥ 1h05 ago');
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
});

describe('simulationStep', () => {
  const PERIOD = 60_000;
  const CYCLE = PERIOD * WINDOWS.length;
  const FAIL = 30_000;
  /** A window of a step, evaluated at its simulated time. */
  const stateOf = (w: WindowDef, step: SimulationStep) =>
    windowState(w, step.data, undefined, CAL, step.clock[w.key]);
  /** Usage and elapsed time of both windows, rounded to the percent. */
  const shown = (step: SimulationStep) =>
    [FIVE_HOUR, SEVEN_DAY].map((w) => {
      const st = stateOf(w, step);
      assert.ok(st && st.time != null);
      return { used: Math.round(st.used), time: Math.round(st.time) };
    });

  it('starts both windows at reset', () => {
    const step = simulationStep(0, PERIOD, 0, 0, NOW);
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
    const half = simulationStep(PERIOD / 2, PERIOD, 0, 0, NOW);
    assert.equal(stateOf(FIVE_HOUR, half)?.time, 50);
    assert.equal(stateOf(SEVEN_DAY, half)?.time, 25);
    const next = simulationStep(PERIOD * 2 + PERIOD / 2, PERIOD, 0, 0, NOW);
    assert.equal(stateOf(FIVE_HOUR, next)?.time, 50);
    assert.equal(stateOf(SEVEN_DAY, next)?.time, 25);
  });

  it('keeps the reset time of each window fixed from the start of the simulation', () => {
    const steps = [0, PERIOD / 3, PERIOD * 1.5, CYCLE - 1].map((t) =>
      simulationStep(t, PERIOD, 0, 0, NOW),
    );
    for (const w of [FIVE_HOUR, SEVEN_DAY])
      for (const step of steps)
        assert.equal(step.data[w.key]?.resets_at, new Date(NOW + w.seconds * 1000).toISOString());
  });

  it('shows the time until reset of the simulated window', () => {
    // A third of the 5-hour window and a sixth of the weekly one.
    const step = simulationStep(PERIOD / 3, PERIOD, 0, 0, NOW);
    assert.equal(Math.round(stateOf(FIVE_HOUR, step)?.remain ?? -1), (FIVE_HOUR.seconds * 2) / 3);
    assert.equal(Math.round(stateOf(SEVEN_DAY, step)?.remain ?? -1), (SEVEN_DAY.seconds * 5) / 6);
  });

  it('goes through every level over one 5-hour window with the default thresholds', () => {
    const seen = new Set<string>();
    for (let ms = 0; ms < PERIOD; ms += 500) {
      const st = stateOf(FIVE_HOUR, simulationStep(ms, PERIOD, 0, 0, NOW));
      assert.ok(st);
      seen.add(st.level);
    }
    assert.deepEqual([...seen].sort(), ['bad', 'ok', 'under', 'warn']);
  });

  it('runs a normal cycle first', () => {
    const at = (t: number) => {
      const step = simulationStep(t, PERIOD, FAIL, 0, NOW);
      assert.equal(step.retryInMs, null);
      return shown(step);
    };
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

  it('then fails, keeping the last usage, until the retry', () => {
    const last = simulationStep(CYCLE - 1, PERIOD, FAIL, 0, NOW);
    const start = simulationStep(CYCLE, PERIOD, FAIL, 0, NOW);
    const end = simulationStep(CYCLE + FAIL - 1, PERIOD, FAIL, 0, NOW);
    assert.equal(start.retryInMs, FAIL);
    assert.equal(end.retryInMs, 1);
    for (const step of [start, end]) {
      assert.deepEqual(step.data, last.data);
      assert.deepEqual(step.clock, last.clock);
      assert.deepEqual(shown(step), [
        { used: 100, time: 100 },
        { used: 100, time: 100 },
      ]);
    }
  });

  it('starts a new cycle with the retry', () => {
    assert.deepEqual(
      simulationStep(CYCLE + FAIL + PERIOD / 4, PERIOD, FAIL, 0, NOW),
      simulationStep(PERIOD / 4, PERIOD, FAIL, 0, NOW),
    );
  });

  it('never fails without a failure time, as in the preview', () => {
    for (const t of [CYCLE - 1, CYCLE, CYCLE * 3 + 5])
      assert.equal(simulationStep(t, PERIOD, 0, 0, NOW).retryInMs, null);
  });

  describe('with a 5-hour window that stays unstarted after its reset', () => {
    const P = 30_000;
    const F = 30_000;
    const GAP = 10_000;
    const step = (t: number, gap = GAP) => simulationStep(t, P, F, gap, NOW);
    const five = (t: number, gap = GAP) => stateOf(FIVE_HOUR, step(t, gap));
    const UNSTARTED = { utilization: 0, resets_at: null };

    it('runs the first 5-hour session from the start of the loop', () => {
      assert.deepEqual(five(0), {
        ...FIVE_HOUR,
        used: 0,
        time: 0,
        remain: FIVE_HOUR.seconds,
        level: 'under',
        days: null,
      });
      const half = five(15_000);
      assert.equal(half?.time, 50);
      assert.equal(half?.used, 90);
      const end = five(29_999);
      assert.ok(end && end.remain != null && end.remain < 1);
      assert.ok(end.used > 99.9);
    });

    it('then shows the 5-hour session unstarted for the gap', () => {
      assert.deepEqual(step(30_000).data.five_hour, UNSTARTED);
      assert.deepEqual(step(39_999).data.five_hour, UNSTARTED);
    });

    it('starts the second 5-hour session once the gap is over', () => {
      assert.deepEqual(five(40_000), {
        ...FIVE_HOUR,
        used: 0,
        time: 0,
        remain: FIVE_HOUR.seconds,
        level: 'under',
        days: null,
      });
      assert.equal(five(55_000)?.time, 50);
    });

    it('keeps the 5-hour usage reached at the end of the loop during the failure', () => {
      for (const t of [60_000, 89_999]) {
        const s = step(t);
        assert.ok(s.retryInMs != null);
        const st = stateOf(FIVE_HOUR, s);
        // 20 s into a 30 s session: two thirds of the window, on the flat part of the curve.
        assert.equal(st?.used, 90);
        assert.equal(Math.round(st?.time ?? -1), 67);
      }
    });

    it('leaves the weekly window as it is without the gap', () => {
      const week = (t: number) => {
        const st = stateOf(SEVEN_DAY, step(t));
        assert.ok(st && st.time != null);
        return { used: Math.round(st.used), time: Math.round(st.time) };
      };
      assert.deepEqual(week(0), { used: 0, time: 0 });
      // A quarter of the way, between the curve points (20 %, 10 %) and (35 %, 48 %).
      assert.deepEqual(week(15_000), { used: 23, time: 25 });
      assert.deepEqual(week(30_000), { used: 90, time: 50 });
      assert.deepEqual(week(35_000), { used: 90, time: 58 });
      assert.deepEqual(week(45_000), { used: 90, time: 75 });
      for (const t of [59_999, 60_000, 89_999]) assert.deepEqual(week(t), { used: 100, time: 100 });
    });

    it('restarts the 5-hour session at once in the next loop', () => {
      assert.deepEqual(five(90_000), {
        ...FIVE_HOUR,
        used: 0,
        time: 0,
        remain: FIVE_HOUR.seconds,
        level: 'under',
        days: null,
      });
    });

    it('stays unstarted until the failure when the gap is as long as a session', () => {
      for (const t of [30_000, 59_999, 60_000, 89_999])
        assert.deepEqual(step(t, P).data.five_hour, UNSTARTED);
    });
  });
});

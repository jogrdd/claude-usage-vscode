import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { WINDOWS, fmtRemain, textBar, windowState } from '../src/usage.ts';

const [FIVE_HOUR, SEVEN_DAY] = WINDOWS;
const NOW = Date.parse('2026-01-01T12:00:00Z');
const inSeconds = (s: number) => new Date(NOW + s * 1000).toISOString();

describe('windowState', () => {
  it('returns null when the window is missing or has no utilization', () => {
    assert.equal(windowState(FIVE_HOUR, null, 10, NOW), null);
    assert.equal(windowState(FIVE_HOUR, {}, 10, NOW), null);
    assert.equal(windowState(FIVE_HOUR, { five_hour: { utilization: null } }, 10, NOW), null);
  });

  it('computes elapsed time from resets_at', () => {
    // 1h left of a 5h window → 80% elapsed.
    const st = windowState(
      FIVE_HOUR,
      { five_hour: { utilization: 50, resets_at: inSeconds(3600) } },
      10,
      NOW,
    );
    assert.ok(st);
    assert.equal(st.remain, 3600);
    assert.equal(st.time, 80);
    assert.equal(st.level, 'ok');
  });

  it('flags warn within the margin and bad beyond it', () => {
    const at = (utilization: number) =>
      windowState(
        SEVEN_DAY,
        { seven_day: { utilization, resets_at: inSeconds(3.5 * 86400) } }, // 50% elapsed
        10,
        NOW,
      )?.level;
    assert.equal(at(50), 'ok');
    assert.equal(at(60), 'warn');
    assert.equal(at(61), 'bad');
  });

  it('clamps utilization and treats unknown reset time as ok', () => {
    const st = windowState(FIVE_HOUR, { five_hour: { utilization: 140 } }, 10, NOW);
    assert.ok(st);
    assert.equal(st.used, 100);
    assert.equal(st.time, null);
    assert.equal(st.level, 'ok');
  });
});

describe('fmtRemain', () => {
  it('formats hours and minutes under a day', () => {
    assert.equal(fmtRemain(3 * 3600 + 5 * 60), '3h05');
  });
  it('formats days and hours from a day up', () => {
    assert.equal(fmtRemain(2 * 86400 + 7 * 3600), '2d7h');
  });
  it('shows a dash when unknown', () => {
    assert.equal(fmtRemain(null), '—');
  });
});

describe('textBar', () => {
  it('fills by usage and places the time marker', () => {
    assert.equal(textBar({ used: 60, time: 40 }), '████┃█░░░░');
  });
  it('omits the marker when time is unknown', () => {
    assert.equal(textBar({ used: 30, time: null }), '███░░░░░░░');
  });
});

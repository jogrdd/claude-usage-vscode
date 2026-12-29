import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BACKOFF_MAX_MS,
  LOCK_STALE_MS,
  SharedCache,
  backoffDelay,
  isFresh,
  nextState,
  shownError,
  toFile,
} from '../src/sharedCache.ts';
import type { SharedState } from '../src/sharedCache.ts';
import type { Failure, Reading } from '../src/cliUsage.ts';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const state = (over: Partial<SharedState> = {}): SharedState => ({
  attemptAt: NOW,
  data: { five_hour: { utilization: 42, resets_at: null } },
  fetched: { five_hour: { at: NOW, unconfirmed: false } },
  resetPassed: [],
  error: null,
  rateLimited: false,
  backoffUntil: 0,
  failureCount: 0,
  ...over,
});

describe('isFresh', () => {
  it('is false without a state', () => {
    assert.equal(isFresh(null, 60_000, false, NOW), false);
  });

  it('compares the last attempt with the minimum age', () => {
    assert.equal(isFresh(state(), 60_000, false, NOW + 59_999), true);
    assert.equal(isFresh(state(), 60_000, false, NOW + 60_000), false);
  });

  it('counts a failed attempt too', () => {
    const failed = state({
      error: 'HTTP 500',
      fetched: { five_hour: { at: NOW - 3_600_000, unconfirmed: false } },
    });
    assert.equal(isFresh(failed, 60_000, false, NOW + 1000), true);
  });

  it('holds scheduled requests during a backoff, but not forced ones', () => {
    const limited = state({ backoffUntil: NOW + 300_000 });
    assert.equal(isFresh(limited, 60_000, false, NOW + 120_000), true);
    assert.equal(isFresh(limited, 15_000, true, NOW + 120_000), false);
    assert.equal(isFresh(limited, 60_000, false, NOW + 300_000), false);
  });
});

describe('backoffDelay', () => {
  const MIN = 60_000;

  it('starts at the poll interval and grows 1.5 times per failure in a row', () => {
    assert.equal(backoffDelay(1, 2 * MIN), 2 * MIN);
    assert.equal(backoffDelay(2, 2 * MIN), 3 * MIN);
    assert.equal(backoffDelay(3, 2 * MIN), 4.5 * MIN);
    assert.equal(backoffDelay(4, 2 * MIN), 6.75 * MIN);
  });

  it('stops at one hour', () => {
    assert.equal(backoffDelay(9, 2 * MIN), 51.2578125 * MIN);
    assert.equal(backoffDelay(10, 2 * MIN), BACKOFF_MAX_MS);
    assert.equal(backoffDelay(100, 2 * MIN), BACKOFF_MAX_MS);
  });
});

describe('nextState', () => {
  const MIN = 60_000;
  const LATER = NOW + 10 * MIN;
  const usage = { five_hour: { utilization: 50, resets_at: null } };
  const both = {
    five_hour: { utilization: 50, resets_at: null },
    seven_day: { utilization: 30, resets_at: null },
  };
  const reading = (over: Partial<Reading> = {}): Reading => ({
    data: both,
    fetchedAt: NOW,
    kind: 'fresh',
    ageSeconds: null,
    resetPassed: null,
    ...over,
  });

  it('adopts the usage read, with the time it was read, and ends a run of failures', () => {
    const prev = state({ error: 'HTTP 500', failureCount: 2, backoffUntil: LATER + MIN });
    const snapshot = reading({
      data: usage,
      fetchedAt: LATER - 37_000,
      kind: 'snapshot',
      ageSeconds: 37,
    });
    assert.deepEqual(nextState(prev, snapshot, LATER - 40_000, 2 * MIN), {
      attemptAt: LATER - 40_000,
      data: usage,
      fetched: { five_hour: { at: LATER - 37_000, unconfirmed: false } },
      resetPassed: [],
      error: null,
      rateLimited: false,
      backoffUntil: 0,
      failureCount: 0,
    });
  });

  it("gives every window of the answer the answer's time, each never moving back", () => {
    const prev = state({
      data: both,
      fetched: {
        five_hour: { at: NOW + 10_000, unconfirmed: false },
        seven_day: { at: NOW - MIN, unconfirmed: false },
      },
    });
    const next = nextState(prev, reading({ fetchedAt: NOW }), NOW, 2 * MIN);
    assert.deepEqual(next.fetched, {
      five_hour: { at: NOW + 10_000, unconfirmed: false },
      seven_day: { at: NOW, unconfirmed: false },
    });
    assert.deepEqual(next.data, both);
  });

  it('keeps a time only for the windows of the answer', () => {
    const prev = state({
      data: both,
      fetched: {
        five_hour: { at: NOW - MIN, unconfirmed: false },
        seven_day: { at: NOW - MIN, unconfirmed: false },
      },
    });
    const next = nextState(prev, reading({ data: usage, fetchedAt: NOW }), NOW, 2 * MIN);
    assert.deepEqual(next.fetched, { five_hour: { at: NOW, unconfirmed: false } });
  });

  it('marks every window the log could not confirm, until a confirmed reading', () => {
    const marked = nextState(state(), reading({ kind: 'unconfirmed' }), NOW, 2 * MIN);
    assert.deepEqual(marked.fetched, {
      five_hour: { at: NOW, unconfirmed: true },
      seven_day: { at: NOW, unconfirmed: true },
    });
    const failed = nextState(marked, { error: 'HTTP 500' }, LATER, 2 * MIN);
    assert.deepEqual(failed.fetched, marked.fetched);
    const confirmed = nextState(failed, reading({ fetchedAt: LATER + MIN }), LATER + MIN, 2 * MIN);
    assert.deepEqual(confirmed.fetched, {
      five_hour: { at: LATER + MIN, unconfirmed: false },
      seven_day: { at: LATER + MIN, unconfirmed: false },
    });
  });

  it('keeps the usage and its times on failure, and waits longer after each failure in a row', () => {
    const fetched = { five_hour: { at: NOW - 5 * MIN, unconfirmed: false } };
    const prev = state({ fetched, failureCount: 1 });
    assert.deepEqual(
      nextState(prev, { error: 'Claude Code could not refresh the usage.' }, LATER, 2 * MIN),
      {
        attemptAt: LATER,
        data: prev.data,
        fetched,
        resetPassed: [],
        error: 'Claude Code could not refresh the usage.',
        rateLimited: false,
        backoffUntil: LATER + 3 * MIN,
        failureCount: 2,
      },
    );
  });

  it('has no usage after a first request that fails', () => {
    const next = nextState(null, { error: 'Claude Code /usage timed out.' }, NOW, 2 * MIN);
    assert.equal(next.data, null);
    assert.deepEqual(next.fetched, {});
    assert.equal(next.failureCount, 1);
    assert.equal(next.backoffUntil, NOW + 2 * MIN);
  });
});

describe('a rate limit', () => {
  const MIN = 60_000;
  const LATER = NOW + 10 * MIN;
  const POLL = 5 * MIN;
  const refused = (retryAt: number | null): Failure => ({
    error: 'Usage requests are rate limited.',
    rateLimited: { retryAt },
  });

  it('waits until Claude Code asks again, or longer after failures in a row', () => {
    const first = nextState(state(), refused(LATER + 5 * MIN + 900), LATER, 2 * MIN);
    assert.equal(first.backoffUntil, LATER + 5 * MIN + 900);
    const third = nextState(state({ failureCount: 2 }), refused(LATER + 5 * MIN), LATER, POLL);
    assert.equal(third.backoffUntil, LATER + 11.25 * MIN);
    assert.equal(nextState(state(), refused(null), LATER, POLL).backoffUntil, LATER + POLL);
  });

  it('never waits more than an hour', () => {
    const next = nextState(state(), refused(LATER + 24 * 60 * MIN), LATER, POLL);
    assert.equal(next.backoffUntil, LATER + BACKOFF_MAX_MS);
  });

  it('shows no error while the usage was under 10 minutes old at the request', () => {
    const first = nextState(state(), refused(null), NOW + POLL, POLL);
    assert.equal(shownError(first), null);
    const second = nextState(first, refused(null), NOW + 2 * POLL, POLL);
    assert.equal(shownError(second), 'Usage requests are rate limited.');
  });

  it('shows the error when no usage was ever read', () => {
    const next = nextState(null, refused(null), NOW, POLL);
    assert.equal(shownError(next), 'Usage requests are rate limited.');
  });

  it('goes with the last request: another failure shows at once, a success clears it', () => {
    const limited = nextState(state(), refused(null), NOW + POLL, POLL);
    const failed = nextState(limited, { error: 'HTTP 500' }, NOW + POLL + MIN, POLL);
    assert.equal(shownError(failed), 'HTTP 500');
    const read: Reading = {
      data: { five_hour: { utilization: 43, resets_at: null } },
      fetchedAt: NOW + 2 * POLL,
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: null,
    };
    const next = nextState(limited, read, NOW + 2 * POLL, POLL);
    assert.equal(next.rateLimited, false);
    assert.equal(shownError(next), null);
  });
});

describe('nextState with a reset time passed in the answer', () => {
  const POLL = 2 * 60_000;
  const t = (time: string) => Date.parse(`2026-12-07T${time}Z`);
  const SESSION_RESET = '2026-12-07T11:00:00.000Z';
  const THURSDAY = '2026-12-10T00:00:00.000Z';
  const at10 = { at: t('10:00:00'), unconfirmed: false };
  /** At 10:00, a fresh answer gave the 5-hour session 40 % and the week 30 %. */
  const start: SharedState = {
    attemptAt: t('10:00:00'),
    data: {
      five_hour: { utilization: 40, resets_at: SESSION_RESET },
      seven_day: { utilization: 30, resets_at: THURSDAY },
    },
    fetched: { five_hour: at10, seven_day: at10 },
    resetPassed: [],
    error: null,
    rateLimited: false,
    backoffUntil: 0,
    failureCount: 0,
  };
  /** At 11:30, a fresh answer whose 5-hour reset, 11:00, has passed. */
  const sessionPassed = (weekly: number, weeklyReset = THURSDAY): Reading => ({
    data: {
      five_hour: { utilization: 55, resets_at: SESSION_RESET },
      seven_day: { utilization: weekly, resets_at: weeklyReset },
    },
    fetchedAt: t('11:30:01'),
    kind: 'fresh',
    ageSeconds: null,
    resetPassed: 'five_hour',
  });

  it("keeps the passed window and takes the other's changed usage, marked unconfirmed", () => {
    assert.deepEqual(nextState(start, sessionPassed(33), t('11:30:00'), POLL), {
      attemptAt: t('11:30:00'),
      data: {
        five_hour: { utilization: 40, resets_at: SESSION_RESET },
        seven_day: { utilization: 33, resets_at: THURSDAY },
      },
      fetched: { five_hour: at10, seven_day: { at: t('11:30:01'), unconfirmed: true } },
      resetPassed: ['five_hour'],
      error: null,
      rateLimited: false,
      backoffUntil: 0,
      failureCount: 0,
    });
  });

  it("keeps the other window's usage, time and mark when its % and reset are unchanged", () => {
    const next = nextState(start, sessionPassed(30), t('11:30:00'), POLL);
    assert.deepEqual(next.data, start.data);
    assert.deepEqual(next.fetched, start.fetched);
    assert.deepEqual(next.resetPassed, ['five_hour']);
  });

  it("takes the other window's moved reset when its % is unchanged, marked unconfirmed", () => {
    const friday = '2026-12-11T09:00:00.000Z';
    const next = nextState(start, sessionPassed(30, friday), t('11:30:00'), POLL);
    assert.deepEqual(next.data, {
      five_hour: { utilization: 40, resets_at: SESSION_RESET },
      seven_day: { utilization: 30, resets_at: friday },
    });
    assert.deepEqual(next.fetched, {
      five_hour: at10,
      seven_day: { at: t('11:30:01'), unconfirmed: true },
    });
    assert.deepEqual(next.resetPassed, ['five_hour']);
  });

  it("takes the session's moved reset when the weekly reset has passed", () => {
    const sessionMoved = '2026-12-07T13:00:00.000Z';
    const weeklyPassed: Reading = {
      data: {
        five_hour: { utilization: 40, resets_at: sessionMoved },
        seven_day: { utilization: 31, resets_at: '2026-12-07T09:00:00.000Z' },
      },
      fetchedAt: t('10:30:01'),
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: 'seven_day',
    };
    const next = nextState(start, weeklyPassed, t('10:30:00'), POLL);
    assert.deepEqual(next.data, {
      five_hour: { utilization: 40, resets_at: sessionMoved },
      seven_day: { utilization: 30, resets_at: THURSDAY },
    });
    assert.deepEqual(next.fetched, {
      five_hour: { at: t('10:30:01'), unconfirmed: true },
      seven_day: at10,
    });
    assert.deepEqual(next.resetPassed, ['seven_day']);
  });

  it("takes the other window's usage when it went down", () => {
    const next = nextState(start, sessionPassed(28), t('11:30:00'), POLL);
    assert.equal(next.data?.seven_day?.utilization, 28);
    assert.deepEqual(next.fetched.seven_day, { at: t('11:30:01'), unconfirmed: true });
  });

  it('counts as a success: ends a run of failures and its pause', () => {
    const failing = { ...start, error: 'Timed out.', failureCount: 2, backoffUntil: t('11:40') };
    const next = nextState(failing, sessionPassed(33), t('11:30:00'), POLL);
    assert.equal(next.error, null);
    assert.equal(next.failureCount, 0);
    assert.equal(next.backoffUntil, 0);
  });

  it('clears the mark and every window time with the next consistent answer', () => {
    const warned = nextState(start, sessionPassed(33), t('11:30:00'), POLL);
    const consistent: Reading = {
      data: {
        five_hour: { utilization: 0, resets_at: null },
        seven_day: { utilization: 33, resets_at: THURSDAY },
      },
      fetchedAt: t('11:32:01'),
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: null,
    };
    const next = nextState(warned, consistent, t('11:32:00'), POLL);
    assert.deepEqual(next.data, consistent.data);
    const at1132 = { at: t('11:32:01'), unconfirmed: false };
    assert.deepEqual(next.fetched, { five_hour: at1132, seven_day: at1132 });
    assert.deepEqual(next.resetPassed, []);
  });

  it('keeps the mark, the usage and the times through a failure', () => {
    const warned = nextState(start, sessionPassed(33), t('11:30:00'), POLL);
    const next = nextState(warned, { error: 'Claude Code /usage timed out.' }, t('11:32'), POLL);
    assert.equal(next.error, 'Claude Code /usage timed out.');
    assert.deepEqual(next.resetPassed, ['five_hour']);
    assert.deepEqual(next.data, warned.data);
    assert.deepEqual(next.fetched, warned.fetched);
  });

  it('keeps the mark of a window the next answer leaves out', () => {
    const warned = nextState(start, sessionPassed(33), t('11:30:00'), POLL);
    const weeklyOnly: Reading = {
      data: { seven_day: { utilization: 34, resets_at: THURSDAY } },
      fetchedAt: t('11:32:01'),
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: null,
    };
    const next = nextState(warned, weeklyOnly, t('11:32:00'), POLL);
    assert.deepEqual(next.data, weeklyOnly.data);
    assert.deepEqual(next.resetPassed, ['five_hour']);
  });

  it('marks the passed window without usage when it had none before', () => {
    const next = nextState(null, { ...sessionPassed(6) }, t('11:30:00'), POLL);
    assert.deepEqual(next.data, { seven_day: { utilization: 6, resets_at: THURSDAY } });
    assert.deepEqual(next.fetched, { seven_day: { at: t('11:30:01'), unconfirmed: true } });
    assert.deepEqual(next.resetPassed, ['five_hour']);
  });

  it('works the same with the weekly window passed', () => {
    const weeklyPassed: Reading = {
      data: {
        five_hour: { utilization: 45, resets_at: SESSION_RESET },
        seven_day: { utilization: 31, resets_at: '2026-12-07T09:00:00.000Z' },
      },
      fetchedAt: t('10:30:01'),
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: 'seven_day',
    };
    const next = nextState(start, weeklyPassed, t('10:30:00'), POLL);
    assert.deepEqual(next.data, {
      five_hour: { utilization: 45, resets_at: SESSION_RESET },
      seven_day: { utilization: 30, resets_at: THURSDAY },
    });
    assert.deepEqual(next.fetched, {
      five_hour: { at: t('10:30:01'), unconfirmed: true },
      seven_day: at10,
    });
    assert.deepEqual(next.resetPassed, ['seven_day']);
  });

  it("clears the other window's mark even when its % is unchanged", () => {
    const weeklyWarned = { ...start, resetPassed: ['seven_day' as const] };
    const next = nextState(weeklyWarned, sessionPassed(30), t('11:30:00'), POLL);
    assert.deepEqual(next.resetPassed, ['five_hour']);
  });

  const BOTH_PASSED = "Claude Code's usage is out of date: both reset times have passed.";
  /** At 11:30, an answer whose two reset times have passed. */
  const bothPassed: Failure = { error: BOTH_PASSED, resetPassed: ['five_hour', 'seven_day'] };

  it('fails when every reset has passed, keeping the usage and times and marking both', () => {
    assert.deepEqual(nextState(start, bothPassed, t('11:30:00'), POLL), {
      ...start,
      attemptAt: t('11:30:00'),
      resetPassed: ['five_hour', 'seven_day'],
      error: BOTH_PASSED,
      rateLimited: false,
      backoffUntil: t('11:30:00') + POLL,
      failureCount: 1,
    });
  });

  it('marks both windows without usage when every reset has passed in the first answer', () => {
    const next = nextState(null, bothPassed, t('11:30:00'), POLL);
    assert.equal(next.data, null);
    assert.deepEqual(next.fetched, {});
    assert.deepEqual(next.resetPassed, ['five_hour', 'seven_day']);
    assert.equal(next.error, BOTH_PASSED);
  });

  it('adds the passed window of a one-window answer to the window already marked', () => {
    const warned = nextState(start, sessionPassed(33), t('11:30:00'), POLL);
    const weeklyOnly: Failure = {
      error: "Claude Code's usage is out of date: the weekly limit's reset time has passed.",
      resetPassed: ['seven_day'],
    };
    const next = nextState(warned, weeklyOnly, t('11:32:00'), POLL);
    assert.equal(next.error, weeklyOnly.error);
    assert.deepEqual(next.resetPassed, ['five_hour', 'seven_day']);
    assert.deepEqual(next.data, warned.data);
    assert.deepEqual(next.fetched, warned.fetched);
  });

  it('keeps both marks through a failed refresh, then clears them with a consistent answer', () => {
    const warned = nextState(start, bothPassed, t('11:30:00'), POLL);
    const failed = nextState(
      warned,
      { error: 'Claude Code could not refresh the usage.' },
      t('11:35:00'),
      POLL,
    );
    assert.equal(failed.error, 'Claude Code could not refresh the usage.');
    assert.deepEqual(failed.resetPassed, ['five_hour', 'seven_day']);
    const consistent: Reading = {
      data: {
        five_hour: { utilization: 0, resets_at: null },
        seven_day: { utilization: 2, resets_at: '2026-12-14T09:00:00.000Z' },
      },
      fetchedAt: t('11:40:01'),
      kind: 'fresh',
      ageSeconds: null,
      resetPassed: null,
    };
    const next = nextState(failed, consistent, t('11:40:00'), POLL);
    assert.deepEqual(next.resetPassed, []);
    assert.equal(next.error, null);
  });
});

describe('SharedCache', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-usage-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads back what it wrote, from another instance, without leaving temporary files', () => {
    const written = state({
      data: {
        five_hour: { utilization: 42, resets_at: null },
        seven_day: { utilization: 7, resets_at: '2026-01-05T00:00:00.000Z' },
      },
      fetched: {
        five_hour: { at: NOW - 90_000, unconfirmed: false },
        seven_day: { at: NOW, unconfirmed: true },
      },
      resetPassed: ['five_hour'],
    });
    new SharedCache(dir).write(written);
    assert.deepEqual(new SharedCache(dir).read(), written);
    assert.deepEqual(readdirSync(dir), ['usage-cache.json']);
  });

  it('keeps that the last failure was a rate limit', () => {
    const written = state({ error: 'Usage requests are rate limited.', rateLimited: true });
    new SharedCache(dir).write(written);
    assert.deepEqual(new SharedCache(dir).read(), written);
  });

  it('creates its folder', () => {
    const sub = join(dir, 'a', 'b');
    new SharedCache(sub).write(state());
    assert.deepEqual(new SharedCache(sub).read(), state());
  });

  it('writes times as ISO 8601 in UTC, and null when unset', () => {
    const cache = new SharedCache(dir);
    cache.write(state({ backoffUntil: NOW + 90_000 }));
    const raw = JSON.parse(readFileSync(cache.file, 'utf8')) as ReturnType<typeof toFile>;
    assert.equal(raw.attemptAt, '2026-01-01T12:00:00.000Z');
    assert.equal(raw.backoffUntil, '2026-01-01T12:01:30.000Z');
    assert.deepEqual(raw.fetched, {
      five_hour: { at: '2026-01-01T12:00:00.000Z', unconfirmed: false },
    });
    assert.ok(!('dataAt' in raw));
    cache.write(state());
    assert.equal((JSON.parse(readFileSync(cache.file, 'utf8')) as typeof raw).backoffUntil, null);
  });

  it('reads the same instant from an ISO time with an offset', () => {
    const cache = new SharedCache(dir);
    writeFileSync(
      cache.file,
      JSON.stringify({ ...toFile(state()), attemptAt: '2026-01-01T13:00:00.000+01:00' }),
    );
    assert.equal(cache.read()?.attemptAt, NOW);
  });

  it('reads null for an unreadable time', () => {
    const cache = new SharedCache(dir);
    writeFileSync(cache.file, JSON.stringify({ ...toFile(state()), backoffUntil: 'soon' }));
    assert.equal(cache.read(), null);
    const fetched = { five_hour: { at: 'soon', unconfirmed: false } };
    writeFileSync(cache.file, JSON.stringify({ ...toFile(state()), fetched }));
    assert.equal(cache.read(), null);
  });

  it("reads a single fetch time and mark of the previous version as each window's", () => {
    const cache = new SharedCache(dir);
    const data = {
      five_hour: { utilization: 40, resets_at: '2026-01-01T13:00:00.000Z' },
      seven_day: { utilization: 30, resets_at: '2026-01-05T00:00:00.000Z' },
    };
    writeFileSync(
      cache.file,
      JSON.stringify({
        attemptAt: '2026-01-01T12:00:00.000Z',
        data,
        dataAt: '2026-01-01T11:59:00.000Z',
        dataUnconfirmed: true,
        error: null,
        rateLimited: false,
        backoffUntil: null,
        failureCount: 0,
      }),
    );
    const fetch = { at: NOW - 60_000, unconfirmed: true };
    assert.deepEqual(
      cache.read(),
      state({ data, fetched: { five_hour: fetch, seven_day: fetch } }),
    );
  });

  it('reads no fetch time from a previous version that never read the usage', () => {
    const cache = new SharedCache(dir);
    writeFileSync(
      cache.file,
      JSON.stringify({
        attemptAt: '2026-01-01T12:00:00.000Z',
        data: null,
        dataAt: null,
        dataUnconfirmed: false,
        error: 'Claude Code /usage timed out.',
        rateLimited: false,
        backoffUntil: '2026-01-01T12:02:00.000Z',
        failureCount: 1,
      }),
    );
    assert.deepEqual(cache.read()?.fetched, {});
  });

  it('reads a file of an earlier version: epoch ms times, no failureCount, no unconfirmed mark', () => {
    const cache = new SharedCache(dir);
    writeFileSync(
      cache.file,
      JSON.stringify({
        attemptAt: NOW,
        data: { five_hour: { utilization: 42, resets_at: null } },
        dataAt: NOW,
        error: null,
        rateLimited: false,
        backoffUntil: 0,
      }),
    );
    assert.deepEqual(cache.read(), state());
  });

  it('reads a file written with a token key, and drops the key', () => {
    const cache = new SharedCache(dir);
    writeFileSync(cache.file, JSON.stringify({ ...toFile(state()), key: '0123456789abcdef' }));
    assert.deepEqual(cache.read(), state());
  });

  it('reads null for a missing, corrupt or foreign file', () => {
    const cache = new SharedCache(dir);
    assert.equal(cache.read(), null);
    writeFileSync(cache.file, '{"key":');
    assert.equal(cache.read(), null);
    writeFileSync(cache.file, '{"hello":1}');
    assert.equal(cache.read(), null);
  });

  it('writes the error file in the same folder, without leaving temporary files', () => {
    const cache = new SharedCache(dir);
    cache.writeError('first');
    cache.writeError('second');
    assert.equal(readFileSync(cache.errorFile, 'utf8'), 'second');
    assert.deepEqual(readdirSync(dir), ['last-error.txt']);
  });

  it('lets one instance hold the lock at a time', () => {
    const a = new SharedCache(dir);
    const b = new SharedCache(dir);
    assert.equal(a.tryLock(), true);
    assert.equal(b.tryLock(), false);
    b.unlock(); // not the holder: must not release a's lock
    assert.equal(b.tryLock(), false);
    a.unlock();
    assert.equal(b.tryLock(), true);
    b.unlock();
  });

  it('takes over a stale lock', () => {
    const a = new SharedCache(dir);
    assert.equal(a.tryLock(), true);
    const old = (Date.now() - LOCK_STALE_MS - 1000) / 1000;
    utimesSync(join(dir, 'usage-cache.lock'), old, old);
    assert.equal(new SharedCache(dir).tryLock(), true);
  });

  it('ignores the format alert of one version, for every window', () => {
    const cache = new SharedCache(dir);
    assert.equal(cache.ignoresFormat(null), false);
    cache.ignoreFormat('2.1.358');
    assert.equal(new SharedCache(dir).ignoresFormat('2.1.358'), true);
    assert.equal(cache.ignoresFormat('2.1.359'), false);
    cache.ignoreFormat(null);
    assert.equal(cache.ignoresFormat(null), true);
    cache.clear();
    assert.equal(cache.ignoresFormat(null), false);
  });

  it('clears its state, lock and error report, and keeps the other files of the folder', () => {
    const cache = new SharedCache(dir);
    cache.write(state());
    cache.writeError('failed');
    assert.equal(cache.tryLock(), true);
    writeFileSync(join(dir, 'custom-scenario.stdout'), 'kept');
    cache.clear();
    assert.deepEqual(readdirSync(dir), ['custom-scenario.stdout']);
    assert.equal(cache.read(), null);
    assert.equal(new SharedCache(dir).tryLock(), true);
  });
});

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
  toFile,
} from '../src/sharedCache.ts';
import type { SharedState } from '../src/sharedCache.ts';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const state = (over: Partial<SharedState> = {}): SharedState => ({
  attemptAt: NOW,
  data: { five_hour: { utilization: 42, resets_at: null } },
  dataAt: NOW,
  dataUnconfirmed: false,
  error: null,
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
    const failed = state({ error: 'HTTP 500', dataAt: NOW - 3_600_000 });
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

  it('adopts the usage read, with the time it was read, and ends a run of failures', () => {
    const prev = state({ error: 'HTTP 500', failureCount: 2, backoffUntil: LATER + MIN });
    const reading = {
      data: usage,
      fetchedAt: LATER - 37_000,
      kind: 'snapshot' as const,
      ageSeconds: 37,
    };
    assert.deepEqual(nextState(prev, reading, LATER - 40_000, 2 * MIN), {
      attemptAt: LATER - 40_000,
      data: usage,
      dataAt: LATER - 37_000,
      dataUnconfirmed: false,
      error: null,
      backoffUntil: 0,
      failureCount: 0,
    });
  });

  it('never moves the time of the usage back', () => {
    const prev = state({ dataAt: NOW + 10_000 });
    const reading = {
      data: usage,
      fetchedAt: NOW - 10_000,
      kind: 'fresh' as const,
      ageSeconds: null,
    };
    const next = nextState(prev, reading, NOW, 2 * MIN);
    assert.equal(next.dataAt, NOW + 10_000);
    assert.deepEqual(next.data, usage);
  });

  it('marks usage the log could not confirm until a confirmed reading', () => {
    const unconfirmed = {
      data: usage,
      fetchedAt: NOW,
      kind: 'unconfirmed' as const,
      ageSeconds: null,
    };
    const marked = nextState(state(), unconfirmed, NOW, 2 * MIN);
    assert.equal(marked.dataUnconfirmed, true);
    const failed = nextState(marked, { error: 'HTTP 500' }, LATER, 2 * MIN);
    assert.equal(failed.dataUnconfirmed, true);
    const confirmed = {
      data: usage,
      fetchedAt: LATER + MIN,
      kind: 'fresh' as const,
      ageSeconds: null,
    };
    assert.equal(nextState(failed, confirmed, LATER + MIN, 2 * MIN).dataUnconfirmed, false);
  });

  it('keeps the usage and its time on failure, and waits longer after each failure in a row', () => {
    const prev = state({ dataAt: NOW - 5 * MIN, failureCount: 1 });
    assert.deepEqual(
      nextState(prev, { error: 'Claude Code could not refresh the usage.' }, LATER, 2 * MIN),
      {
        attemptAt: LATER,
        data: prev.data,
        dataAt: NOW - 5 * MIN,
        dataUnconfirmed: false,
        error: 'Claude Code could not refresh the usage.',
        backoffUntil: LATER + 3 * MIN,
        failureCount: 2,
      },
    );
  });

  it('has no usage after a first request that fails', () => {
    const next = nextState(null, { error: 'Claude Code /usage timed out.' }, NOW, 2 * MIN);
    assert.equal(next.data, null);
    assert.equal(next.dataAt, 0);
    assert.equal(next.failureCount, 1);
    assert.equal(next.backoffUntil, NOW + 2 * MIN);
  });
});

describe('SharedCache', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-usage-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads back what it wrote, from another instance, without leaving temporary files', () => {
    new SharedCache(dir).write(state({ dataUnconfirmed: true }));
    assert.deepEqual(new SharedCache(dir).read(), state({ dataUnconfirmed: true }));
    assert.deepEqual(readdirSync(dir), ['usage-cache.json']);
  });

  it('creates its folder', () => {
    const sub = join(dir, 'a', 'b');
    new SharedCache(sub).write(state());
    assert.deepEqual(new SharedCache(sub).read(), state());
  });

  it('writes times as ISO 8601 in UTC, and null when unset', () => {
    const cache = new SharedCache(dir);
    cache.write(state({ backoffUntil: NOW + 90_000, dataAt: 0 }));
    const raw = JSON.parse(readFileSync(cache.file, 'utf8')) as ReturnType<typeof toFile>;
    assert.equal(raw.attemptAt, '2026-01-01T12:00:00.000Z');
    assert.equal(raw.backoffUntil, '2026-01-01T12:01:30.000Z');
    assert.equal(raw.dataAt, null);
    assert.deepEqual(cache.read(), state({ backoffUntil: NOW + 90_000, dataAt: 0 }));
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
  });

  it('reads a file of an earlier version: epoch ms times, no failureCount, no unconfirmed mark', () => {
    const cache = new SharedCache(dir);
    const old: Partial<SharedState> = state();
    delete old.failureCount;
    delete old.dataUnconfirmed;
    writeFileSync(cache.file, JSON.stringify(old));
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

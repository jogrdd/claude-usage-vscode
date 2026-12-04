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
  parseRetryAfter,
  toFile,
  tokenKey,
} from '../src/sharedCache.ts';
import type { SharedState } from '../src/sharedCache.ts';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const state = (over: Partial<SharedState> = {}): SharedState => ({
  key: 'k',
  attemptAt: NOW,
  data: { five_hour: { utilization: 42, resets_at: null } },
  dataAt: NOW,
  error: null,
  backoffUntil: 0,
  rateLimitCount: 0,
  ...over,
});

describe('tokenKey', () => {
  it('is stable, short and differs between tokens', () => {
    assert.equal(tokenKey('a'), tokenKey('a'));
    assert.notEqual(tokenKey('a'), tokenKey('b'));
    assert.equal(tokenKey('secret-token').length, 16);
    assert.ok(!tokenKey('secret-token').includes('secret'));
  });
});

describe('isFresh', () => {
  it('is false without a state or for another token', () => {
    assert.equal(isFresh(null, 'k', 60_000, false, NOW), false);
    assert.equal(isFresh(state({ key: 'other' }), 'k', 60_000, false, NOW), false);
  });

  it('compares the last attempt with the minimum age', () => {
    assert.equal(isFresh(state(), 'k', 60_000, false, NOW + 59_999), true);
    assert.equal(isFresh(state(), 'k', 60_000, false, NOW + 60_000), false);
  });

  it('counts a failed attempt too', () => {
    const failed = state({ error: 'HTTP 500', dataAt: NOW - 3_600_000 });
    assert.equal(isFresh(failed, 'k', 60_000, false, NOW + 1000), true);
  });

  it('holds scheduled requests during a backoff, but not forced ones', () => {
    const limited = state({ backoffUntil: NOW + 300_000 });
    assert.equal(isFresh(limited, 'k', 60_000, false, NOW + 120_000), true);
    assert.equal(isFresh(limited, 'k', 15_000, true, NOW + 120_000), false);
    assert.equal(isFresh(limited, 'k', 60_000, false, NOW + 300_000), false);
  });
});

describe('backoffDelay', () => {
  const MIN = 60_000;

  it('starts at the poll interval and grows 1.5 times per 429 in a row', () => {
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

  it('waits longer when the server asks for it, even beyond the ceiling', () => {
    assert.equal(backoffDelay(1, 2 * MIN, 10 * MIN), 10 * MIN);
    assert.equal(backoffDelay(3, 2 * MIN, 1000), 4.5 * MIN);
    assert.equal(backoffDelay(20, 2 * MIN, 90 * MIN), 90 * MIN);
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates', () => {
    assert.equal(parseRetryAfter('120', NOW), 120_000);
    assert.equal(parseRetryAfter(new Date(NOW + 30_000).toUTCString(), NOW), 30_000);
  });

  it('ignores a missing, zero, past or unreadable value', () => {
    assert.equal(parseRetryAfter(null, NOW), 0);
    assert.equal(parseRetryAfter('0', NOW), 0);
    assert.equal(parseRetryAfter(new Date(NOW - 30_000).toUTCString(), NOW), 0);
    assert.equal(parseRetryAfter('soon', NOW), 0);
  });
});

describe('SharedCache', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-usage-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads back what it wrote, from another instance, without leaving temporary files', () => {
    new SharedCache(dir).write(state());
    assert.deepEqual(new SharedCache(dir).read(), state());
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

  it('reads a file of an earlier version: epoch ms times, no rateLimitCount', () => {
    const cache = new SharedCache(dir);
    const old: Partial<SharedState> = state();
    delete old.rateLimitCount;
    writeFileSync(cache.file, JSON.stringify(old));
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
});

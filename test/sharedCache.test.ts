import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOCK_STALE_MS, SharedCache, isFresh, tokenKey } from '../src/sharedCache.ts';
import type { SharedState } from '../src/sharedCache.ts';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const state = (over: Partial<SharedState> = {}): SharedState => ({
  key: 'k',
  attemptAt: NOW,
  data: { five_hour: { utilization: 42, resets_at: null } },
  dataAt: NOW,
  error: null,
  backoffUntil: 0,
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

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SharedCache, sharedFetch } from '../src/sharedCache.ts';
import type { Attempt } from '../src/cliUsage.ts';
import type { SharedState } from '../src/sharedCache.ts';

const NOW = Date.parse('2026-12-06T15:00:00Z');
const MIN = 60_000;
const POLL = 2 * MIN;
const usage = { five_hour: { utilization: 4, resets_at: '2026-12-06T18:00:00.000Z' } };

const state = (over: Partial<SharedState> = {}): SharedState => ({
  attemptAt: NOW - 5 * MIN,
  data: { five_hour: { utilization: 2, resets_at: '2026-12-06T18:00:00.000Z' } },
  fetched: { five_hour: { at: NOW - 5 * MIN, unconfirmed: false } },
  resetPassed: [],
  error: null,
  rateLimited: false,
  backoffUntil: 0,
  failureCount: 0,
  ...over,
});

const success: Attempt = {
  startedAt: NOW,
  endedAt: NOW + 800,
  command: 'claude -p /usage',
  run: { code: 0, signal: null, stdout: '{}', stderr: '', endedAt: NOW + 800 },
  outcome: {
    data: usage,
    fetchedAt: NOW + 800,
    kind: 'fresh',
    ageSeconds: null,
    resetPassed: null,
  },
};

const notFound: Attempt = {
  startedAt: NOW,
  endedAt: NOW + 5,
  command: 'claude -p /usage',
  outcome: { error: 'Claude Code not found on the PATH.' },
};

describe('sharedFetch', () => {
  let dir: string;
  let cache: SharedCache;
  let attempts: number;
  /** A host whose attempt answers `result` and counts its calls. */
  const host = (result: Attempt) => ({
    readState: () => cache.read(),
    attempt: () => {
      attempts++;
      return Promise.resolve(result);
    },
  });
  const options = (over: Partial<Parameters<typeof sharedFetch>[2]> = {}) => ({
    force: false,
    minAgeMs: POLL,
    baseMs: POLL,
    now: NOW,
    ...over,
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-usage-'));
    cache = new SharedCache(dir);
    attempts = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes and returns the usage read, and releases the lock', async () => {
    cache.write(state());
    const next = await sharedFetch(cache, host(success), options());
    const expected = {
      ...state(),
      attemptAt: NOW,
      data: usage,
      fetched: { five_hour: { at: NOW + 800, unconfirmed: false } },
    };
    assert.deepEqual(next, expected);
    assert.deepEqual(cache.read(), expected);
    assert.equal(existsSync(cache.errorFile), false);
    assert.equal(new SharedCache(dir).tryLock(NOW), true);
  });

  it('on failure, keeps the usage, starts the pause and writes the error report', async () => {
    cache.write(state());
    const next = await sharedFetch(cache, host(notFound), options());
    assert.deepEqual(next, {
      ...state(),
      attemptAt: NOW,
      error: 'Claude Code not found on the PATH.',
      backoffUntil: NOW + POLL,
      failureCount: 1,
    });
    assert.deepEqual(cache.read(), next);
    assert.equal(
      readFileSync(cache.errorFile, 'utf8'),
      'Claude Usage could not read the usage from Claude Code.\n\n' +
        'Time:    2026-12-06T15:00:00.000Z\n' +
        'Command: claude -p /usage\n' +
        'Error:   Claude Code not found on the PATH.\n',
    );
  });

  it('counts what could not be read, until an answer that reads it', async () => {
    const issues = [{ code: 'freshness' as const, certain: false }];
    const check = { version: '2.1.358', issues, answered: true };
    const fetchWith = (attempt: Attempt) =>
      sharedFetch(cache, host(attempt), options({ minAgeMs: 0, force: true }));
    await fetchWith({ ...success, format: check });
    await fetchWith({ ...notFound, format: { version: null, issues: [], answered: false } });
    const second = await fetchWith({ ...success, format: check });
    assert.deepEqual(second?.format, { version: '2.1.358', counts: { freshness: 2 } });
    assert.deepEqual(cache.read(), second);
    const read = await fetchWith({ ...success, format: { ...check, issues: [] } });
    assert.ok(read && !('format' in read));
  });

  it('takes an answer with one reset time passed as a success: no pause, no error report', async () => {
    cache.write(state({ error: 'Claude Code /usage timed out.', failureCount: 1 }));
    const passed: Attempt = {
      ...success,
      outcome: {
        data: { ...usage, seven_day: { utilization: 6, resets_at: '2026-12-10T15:00:00.000Z' } },
        fetchedAt: NOW + 800,
        kind: 'fresh',
        ageSeconds: null,
        resetPassed: 'five_hour',
      },
    };
    const next = await sharedFetch(cache, host(passed), options());
    assert.equal(next?.error, null);
    assert.equal(next?.backoffUntil, 0);
    assert.deepEqual(next?.resetPassed, ['five_hour']);
    assert.equal(existsSync(cache.errorFile), false);
  });

  it('returns a state recent enough without a request', async () => {
    cache.write(state({ attemptAt: NOW - POLL + 1 }));
    const next = await sharedFetch(cache, host(success), options());
    assert.equal(attempts, 0);
    assert.deepEqual(next, state({ attemptAt: NOW - POLL + 1 }));
  });

  it('waits out the pause after failures unless forced', async () => {
    const paused = state({ error: 'HTTP 500', backoffUntil: NOW + MIN, failureCount: 1 });
    cache.write(paused);
    assert.deepEqual(await sharedFetch(cache, host(success), options()), paused);
    assert.equal(attempts, 0);
    await sharedFetch(cache, host(success), options({ force: true, minAgeMs: 15_000 }));
    assert.equal(attempts, 1);
  });

  it("returns null without a request while another window's request runs", async () => {
    cache.write(state());
    const other = new SharedCache(dir);
    assert.equal(other.tryLock(NOW), true);
    assert.equal(await sharedFetch(cache, host(success), options()), null);
    assert.equal(attempts, 0);
    assert.deepEqual(cache.read(), state());
  });

  it("adopts another window's result written between its read and the lock", async () => {
    let reads = 0;
    const racing = {
      readState: () => (reads++ === 0 ? state() : state({ attemptAt: NOW - 1000 })),
      attempt: host(success).attempt,
    };
    const next = await sharedFetch(cache, racing, options());
    assert.equal(attempts, 0);
    assert.deepEqual(next, state({ attemptAt: NOW - 1000 }));
  });

  it('makes the first request when there is no state yet', async () => {
    const next = await sharedFetch(cache, host(success), options());
    assert.equal(attempts, 1);
    assert.deepEqual(next?.data, usage);
  });

  describe('log', () => {
    const FORCED = { force: true, minAgeMs: 15_000 };

    it('adds the run of a request that read usage', async () => {
      await sharedFetch(cache, host(success), options());
      assert.deepEqual(cache.log.list(), [
        {
          type: 'run',
          startedAt: NOW,
          endedAt: NOW + 800,
          command: 'claude -p /usage',
          outcome: { kind: 'fresh', ageSeconds: null, data: usage },
          run: { code: 0, signal: null, stdout: '{}', stderr: '' },
        },
      ]);
    });

    it('adds the run of a request that failed', async () => {
      await sharedFetch(cache, host(notFound), options());
      assert.deepEqual(cache.log.list(), [
        {
          type: 'run',
          startedAt: NOW,
          endedAt: NOW + 5,
          command: 'claude -p /usage',
          outcome: { kind: 'failed', error: 'Claude Code not found on the PATH.' },
        },
      ]);
    });

    it("adds a forced request ignored while another window's request runs", async () => {
      assert.equal(new SharedCache(dir).tryLock(NOW), true);
      await sharedFetch(cache, host(success), options(FORCED));
      assert.equal(attempts, 0);
      assert.deepEqual(cache.log.list(), [{ type: 'ignored', at: NOW, reason: 'running' }]);
    });

    it('adds a forced request ignored after a recent one, with its time', async () => {
      cache.write(state({ attemptAt: NOW - 5000 }));
      await sharedFetch(cache, host(success), options(FORCED));
      assert.equal(attempts, 0);
      assert.deepEqual(cache.log.list(), [
        { type: 'ignored', at: NOW, reason: 'recent', requestAt: NOW - 5000 },
      ]);
    });

    it("adds a forced request ignored after another window's result written meanwhile", async () => {
      let reads = 0;
      const racing = {
        readState: () => (reads++ === 0 ? state() : state({ attemptAt: NOW - 1000 })),
        attempt: host(success).attempt,
      };
      await sharedFetch(cache, racing, options(FORCED));
      assert.deepEqual(cache.log.list(), [
        { type: 'ignored', at: NOW, reason: 'recent', requestAt: NOW - 1000 },
      ]);
    });

    it('adds nothing for automatic checks that make no request', async () => {
      cache.write(state({ attemptAt: NOW - MIN }));
      await sharedFetch(cache, host(success), options());
      cache.write(state({ error: 'HTTP 500', backoffUntil: NOW + MIN, failureCount: 1 }));
      await sharedFetch(cache, host(success), options());
      cache.write(state());
      assert.equal(new SharedCache(dir).tryLock(NOW), true);
      await sharedFetch(cache, host(success), options());
      assert.equal(attempts, 0);
      assert.deepEqual(cache.log.list(), []);
    });

    it('is emptied with the shared state', async () => {
      await sharedFetch(cache, host(success), options());
      cache.clear();
      assert.deepEqual(new SharedCache(dir).log.list(), []);
    });
  });
});

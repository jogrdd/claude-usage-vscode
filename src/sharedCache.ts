// State shared by the VS Code windows that use the same Claude config folder, so that they ask
// Claude Code for the usage once per interval between them instead of once each.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { errorReport } from './cliUsage.ts';
import type { Attempt, Failure, Reading } from './cliUsage.ts';
import { formatFromFile, nextFormat } from './formatCheck.ts';
import type { FormatState } from './formatCheck.ts';
import { writeAtomic } from './atomicFile.ts';
import { RequestLog, runEntry } from './requestLog.ts';
import { WINDOWS } from './usage.ts';
import type { UsageData, UsageWindowData, WindowFetch, WindowKey } from './usage.ts';

/** When each window's usage was read; a window never read is absent. */
export type WindowFetches = Partial<Record<WindowKey, WindowFetch>>;

/** The outcome of the last request, as every window shows it. */
export interface SharedState {
  /** When the last request was made, whether it succeeded or not. */
  attemptAt: number;
  /** Last usage received, kept when a later request fails. */
  data: UsageData | null;
  /** When the usage of each window in `data` was read. */
  fetched: WindowFetches;
  /**
   * The windows whose reset time had passed in an answer: their usage is not updated until an
   * answer gives them a reset time that has not passed.
   */
  resetPassed: WindowKey[];
  /** Error of the last request, null if it succeeded. */
  error: string | null;
  /** Whether that error is the endpoint's rate limit (see shownError). */
  rateLimited: boolean;
  /** After a failure, no window makes a scheduled request before this time. */
  backoffUntil: number;
  /** Failures in a row: each one lengthens the pause. 0 once a request succeeds. */
  failureCount: number;
  /** What Claude Code prints in a way the extension cannot read; absent when it reads it all. */
  format?: FormatState;
}

/** Growth of the pause after each failure in a row, and its ceiling. */
export const BACKOFF_FACTOR = 1.5;
export const BACKOFF_MAX_MS = 60 * 60_000;

/**
 * Pause after the `count`-th failure in a row: the poll interval, then 1.5 times longer after
 * each further failure, up to an hour.
 */
export function backoffDelay(count: number, baseMs: number): number {
  return Math.min(baseMs * BACKOFF_FACTOR ** Math.max(0, count - 1), BACKOFF_MAX_MS);
}

/** A rate limit is not shown as an error while the usage was younger than this when it hit. */
export const RATE_LIMIT_GRACE_MS = 10 * 60_000;

/**
 * The error to show the user, null if none. A rate limit usually ends by itself, so it stays
 * silent while the usage shown is recent. The age is the one at the request, not the current one:
 * else, at the default poll interval, a lone refusal would show for the few seconds between the
 * end of the grace and the next request.
 */
export function shownError(state: SharedState): string | null {
  const times = Object.values(state.fetched).map((f) => f.at);
  const recent = times.length > 0 && state.attemptAt - Math.min(...times) < RATE_LIMIT_GRACE_MS;
  return state.rateLimited && recent ? null : state.error;
}

/**
 * The state after a request made at `attemptAt`, from the state before it and the request's
 * outcome: the usage read, or why there is none. A failure keeps the usage received before, when
 * each window's was read and which windows' reset had passed, adding those of an answer where
 * every window's had, and makes every window wait longer after each failure in a row, and at
 * least until Claude Code asks a rate-limited endpoint again, within an hour. A window's time
 * never moves back: a reading older than the usage shown keeps the time shown.
 *
 * In a reading where one window's reset time has passed, that window keeps what it had and is
 * marked as such. As the answer is then inconsistent, another window takes its usage only when it
 * had none or its % or reset time differs, marked unconfirmed whatever the log says; it otherwise
 * keeps what it had. Either way its reset time has not passed, which clears its mark. The request still
 * counts as a success, so the polling goes on at its pace.
 */
export function nextState(
  prev: SharedState | null,
  outcome: Reading | Failure,
  attemptAt: number,
  baseMs: number,
): SharedState {
  if ('error' in outcome) {
    const failureCount = (prev?.failureCount ?? 0) + 1;
    const retryAt = Math.min(outcome.rateLimited?.retryAt ?? 0, attemptAt + BACKOFF_MAX_MS);
    return {
      attemptAt,
      data: prev?.data ?? null,
      fetched: prev?.fetched ?? {},
      resetPassed: WINDOWS.map((w) => w.key).filter(
        (key) => prev?.resetPassed.includes(key) || outcome.resetPassed?.includes(key),
      ),
      error: outcome.error,
      rateLimited: !!outcome.rateLimited,
      backoffUntil: Math.max(attemptAt + backoffDelay(failureCount, baseMs), retryAt),
      failureCount,
    };
  }
  const passed = outcome.resetPassed;
  const data: UsageData = {};
  const fetched: WindowFetches = {};
  /** Takes the window's usage from the reading, with the reading's time. */
  const take = (key: WindowKey, unconfirmed: boolean) => {
    data[key] = outcome.data[key];
    fetched[key] = { at: Math.max(prev?.fetched[key]?.at ?? 0, outcome.fetchedAt), unconfirmed };
  };
  /** Keeps what the window had before the reading. */
  const keep = (key: WindowKey) => {
    if (prev?.data?.[key]) data[key] = prev.data[key];
    const fetch = prev?.fetched[key];
    if (fetch) fetched[key] = fetch;
  };
  /** Whether the reading gives the window another % or reset time than the one kept, or none is. */
  const changed = (kept: UsageWindowData | null | undefined, read: UsageWindowData) =>
    !kept ||
    kept.utilization !== read.utilization ||
    (kept.resets_at ?? null) !== (read.resets_at ?? null);
  for (const { key } of WINDOWS) {
    const read = outcome.data[key];
    if (!read) continue;
    if (!passed) take(key, outcome.kind === 'unconfirmed');
    else if (key === passed) keep(key);
    else if (changed(prev?.data?.[key], read)) take(key, true);
    else keep(key);
  }
  return {
    attemptAt,
    data,
    fetched,
    // A window the reading leaves out keeps its mark: the reading gives it no reset time.
    resetPassed: WINDOWS.map((w) => w.key).filter(
      (key) => key === passed || (!outcome.data[key] && prev?.resetPassed.includes(key)),
    ),
    error: null,
    rateLimited: false,
    backoffUntil: 0,
    failureCount: 0,
  };
}

/** A lock older than this was left by a window that closed during its request. */
export const LOCK_STALE_MS = 30_000;

/**
 * Whether `state` spares this window a request: it is younger than `minAgeMs`, or, unless the
 * request is forced, failures asked every window to wait.
 */
export function isFresh(
  state: SharedState | null,
  minAgeMs: number,
  force: boolean,
  now = Date.now(),
): boolean {
  if (!state) return false;
  return now - state.attemptAt < minAgeMs || (!force && now < state.backoffUntil);
}

/**
 * The state as written to disk: times are ISO 8601 strings in UTC (null when unset), readable
 * and free of any time zone or daylight saving offset. In memory they are epoch milliseconds.
 */
type StateFile = Omit<SharedState, 'attemptAt' | 'fetched' | 'backoffUntil'> & {
  attemptAt: string;
  fetched: Partial<Record<WindowKey, { at: string; unconfirmed: boolean }>>;
  backoffUntil: string | null;
};

const toIso = (ms: number): string | null => (ms ? new Date(ms).toISOString() : null);

/** An ISO time, or epoch ms as files written before ISO times held; NaN if neither. */
function fromIso(v: unknown): number {
  if (v == null) return 0;
  if (typeof v === 'number') return v;
  return typeof v === 'string' ? Date.parse(v) : NaN;
}

export function toFile(state: SharedState): StateFile {
  const fetched: StateFile['fetched'] = {};
  for (const [key, fetch] of Object.entries(state.fetched) as [WindowKey, WindowFetch][])
    fetched[key] = { at: new Date(fetch.at).toISOString(), unconfirmed: fetch.unconfirmed };
  return {
    ...state,
    attemptAt: new Date(state.attemptAt).toISOString(),
    fetched,
    backoffUntil: toIso(state.backoffUntil),
  };
}

/** The `fetched` of a file; null if a time in it is unreadable. */
function fetchedFromFile(v: object): WindowFetches | null {
  const f = v as Partial<Record<WindowKey, { at?: unknown; unconfirmed?: unknown } | null>>;
  const fetched: WindowFetches = {};
  for (const { key } of WINDOWS) {
    const entry = f[key];
    if (!entry) continue;
    const at = fromIso(entry.at);
    if (!at) return null;
    fetched[key] = { at, unconfirmed: entry.unconfirmed === true };
  }
  return fetched;
}

/**
 * The `fetched` of a file written before each window had its own time: its single time and
 * mark, `dataAt` and `dataUnconfirmed`, apply to every window its usage holds. Null if the time
 * is unreadable.
 */
function fetchedFromSingleTime(
  data: UsageData | null,
  dataAt: unknown,
  unconfirmed: unknown,
): WindowFetches | null {
  const at = fromIso(dataAt);
  if (!Number.isFinite(at)) return null;
  const fetched: WindowFetches = {};
  if (!at) return fetched;
  for (const { key } of WINDOWS)
    // Files written by earlier versions lack the mark.
    if (data?.[key]) fetched[key] = { at, unconfirmed: unconfirmed === true };
  return fetched;
}

export function fromFile(v: unknown): SharedState | null {
  if (typeof v !== 'object' || v === null) return null;
  const f = v as Partial<Record<keyof SharedState | 'dataAt' | 'dataUnconfirmed', unknown>>;
  const times = [fromIso(f.attemptAt), fromIso(f.backoffUntil)];
  // Files written before 0.1.1 also hold a `key`, which is ignored.
  if (!f.attemptAt || times.some((t) => !Number.isFinite(t))) return null;
  const [attemptAt, backoffUntil] = times;
  const data = (f.data ?? null) as UsageData | null;
  const fetched =
    typeof f.fetched === 'object' && f.fetched !== null
      ? fetchedFromFile(f.fetched)
      : fetchedFromSingleTime(data, f.dataAt, f.dataUnconfirmed);
  if (!fetched) return null;
  const format = formatFromFile(f.format);
  const passed = Array.isArray(f.resetPassed) ? (f.resetPassed as unknown[]) : [];
  return {
    attemptAt,
    data,
    fetched,
    // Files written by earlier versions lack it.
    resetPassed: WINDOWS.map((w) => w.key).filter((key) => passed.includes(key)),
    error: typeof f.error === 'string' ? f.error : null,
    // Files written by earlier versions lack it.
    rateLimited: f.rateLimited === true,
    backoffUntil,
    // Files written before 0.1.1 lack it.
    failureCount: typeof f.failureCount === 'number' ? f.failureCount : 0,
    ...(format && { format }),
  };
}

/**
 * The state file and the lock that lets only one window make a request at a time. No method
 * throws: if the folder cannot be written, each window falls back to its own requests.
 */
export class SharedCache {
  readonly file: string;
  /** What Claude Code printed the last time the usage could not be read, for the user to see. */
  readonly errorFile: string;
  /** The version of Claude Code whose format alert the user ignores. */
  private readonly ignoredFile: string;
  /** The last requests, whatever their outcome. */
  readonly log: RequestLog;
  private readonly lock: string;
  private held = false;

  constructor(dir: string) {
    this.file = path.join(dir, 'usage-cache.json');
    this.errorFile = path.join(dir, 'last-error.txt');
    this.ignoredFile = path.join(dir, 'ignored-format.txt');
    this.lock = path.join(dir, 'usage-cache.lock');
    this.log = new RequestLog(path.join(dir, 'request-log'));
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* write() and tryLock() fail quietly */
    }
  }

  read(): SharedState | null {
    try {
      return fromFile(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      return null;
    }
  }

  write(state: SharedState): void {
    writeAtomic(this.file, JSON.stringify(toFile(state), null, 2));
  }

  writeError(text: string): void {
    writeAtomic(this.errorFile, text);
  }

  /** Whether the user ignores the format alert of this version of Claude Code, null if unknown. */
  ignoresFormat(version: string | null): boolean {
    try {
      return fs.readFileSync(this.ignoredFile, 'utf8') === (version ?? 'unknown');
    } catch {
      return false;
    }
  }

  /** Ignores the format alert in every window until Claude Code has another version. */
  ignoreFormat(version: string | null): void {
    writeAtomic(this.ignoredFile, version ?? 'unknown');
  }

  /** Deletes every file it writes, and nothing else in the folder. */
  clear(): void {
    for (const file of [this.file, this.lock, this.errorFile, this.ignoredFile])
      try {
        fs.unlinkSync(file);
      } catch {
        /* already gone */
      }
    this.log.clear();
    this.held = false;
  }

  /**
   * Takes the lock, unless another window holds it. A stale lock is taken over; if two windows
   * do so at the same moment, both may make a request, which costs one extra request at most.
   * When the folder cannot be written at all, returns true: the window then works on its own.
   */
  tryLock(now = Date.now()): boolean {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.closeSync(fs.openSync(this.lock, 'wx'));
        this.held = true;
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return true;
        try {
          if (now - fs.statSync(this.lock).mtimeMs < LOCK_STALE_MS) return false;
          fs.unlinkSync(this.lock);
        } catch {
          /* released meanwhile: try again */
        }
      }
    }
    return false;
  }

  unlock(): void {
    if (!this.held) return;
    this.held = false;
    try {
      fs.unlinkSync(this.lock);
    } catch {
      /* already gone */
    }
  }
}

/** What sharedFetch() needs from the window it runs in. */
export interface SharedFetchHost {
  /** The shared state, or this window's last one when the shared file cannot be read. */
  readState(): SharedState | null;
  /** Asks Claude Code for the usage, writing nothing; never rejects. */
  attempt(): Promise<Attempt>;
}

export interface SharedFetchOptions {
  /** Asked by the user: ignores the pause after failures. */
  force: boolean;
  /** A state younger than this spares the request. */
  minAgeMs: number;
  /** The poll interval, which the pause after failures starts from. */
  baseMs: number;
  now: number;
}

/**
 * Brings the shared usage up to date: the request is made only when the state is older than
 * `minAgeMs` (or in a pause after failures, unless forced), and only by the window that takes
 * the lock. Returns the state to show, or null when another window's request is running: that
 * window writes the result, which the others read when the state file changes.
 *
 * Every request is logged, and so is a forced one that makes none; an automatic check that
 * makes none is not.
 */
export async function sharedFetch(
  cache: SharedCache,
  host: SharedFetchHost,
  { force, minAgeMs, baseMs, now }: SharedFetchOptions,
): Promise<SharedState | null> {
  /** A state that spares the request; forced, the request is logged as ignored. */
  const skip = (state: SharedState): SharedState => {
    // Forced, only the age of the state spares the request, not a pause after failures.
    if (force)
      cache.log.add({ type: 'ignored', at: now, reason: 'recent', requestAt: state.attemptAt });
    return state;
  };
  let state = host.readState();
  if (isFresh(state, minAgeMs, force, now) && state) return skip(state);
  if (!cache.tryLock(now)) {
    if (force) cache.log.add({ type: 'ignored', at: now, reason: 'running' });
    return null;
  }
  try {
    // That window may have finished between the read and the lock.
    state = host.readState();
    if (isFresh(state, minAgeMs, force, now) && state) return skip(state);
    const attempt = await host.attempt();
    cache.log.add(runEntry(attempt));
    const { outcome } = attempt;
    // Whatever the cause (Claude Code missing, signed out, rate limited, a report worded
    // differently…), each failure in a row makes every window wait longer before the next try.
    if ('error' in outcome)
      cache.writeError(errorReport(attempt.command, outcome.error, attempt.startedAt, attempt.run));
    const format = attempt.format ? nextFormat(state?.format, attempt.format) : state?.format;
    const next = {
      ...nextState(state, outcome, attempt.startedAt, baseMs),
      ...(format && { format }),
    };
    cache.write(next);
    return next;
  } finally {
    cache.unlock();
  }
}

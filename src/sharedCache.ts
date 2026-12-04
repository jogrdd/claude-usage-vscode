// State shared by the VS Code windows that read the same Claude credentials, so that they make
// one request per interval between them instead of one each.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { UsageData } from './usage';

/** The outcome of the last request, as every window shows it. */
export interface SharedState {
  /** Hash of the token the request was made with: a window logged in elsewhere ignores the state. */
  key: string;
  /** When the last request was made, whether it succeeded or not. */
  attemptAt: number;
  /** Last usage received, kept when a later request fails. */
  data: UsageData | null;
  /** When `data` was received; 0 if never. */
  dataAt: number;
  /** Error of the last request, null if it succeeded. */
  error: string | null;
  /** After a 429, no window makes a scheduled request before this time. */
  backoffUntil: number;
}

/** A lock older than this was left by a window that closed during its request. */
export const LOCK_STALE_MS = 30_000;

/** Short, non-reversible identifier of a token. */
export function tokenKey(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
}

/**
 * Whether `state` spares this window a request: it belongs to the same token and is younger
 * than `minAgeMs`, or, unless the request is forced, a 429 asked every window to wait.
 */
export function isFresh(
  state: SharedState | null,
  key: string,
  minAgeMs: number,
  force: boolean,
  now = Date.now(),
): boolean {
  if (!state || state.key !== key) return false;
  return now - state.attemptAt < minAgeMs || (!force && now < state.backoffUntil);
}

function isState(v: unknown): v is SharedState {
  const s = v as SharedState;
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof s.key === 'string' &&
    typeof s.attemptAt === 'number' &&
    typeof s.dataAt === 'number' &&
    typeof s.backoffUntil === 'number'
  );
}

/**
 * The state file and the lock that lets only one window make a request at a time. No method
 * throws: if the folder cannot be written, each window falls back to its own requests.
 */
export class SharedCache {
  readonly file: string;
  private readonly lock: string;
  private held = false;

  constructor(dir: string) {
    this.file = path.join(dir, 'usage-cache.json');
    this.lock = path.join(dir, 'usage-cache.lock');
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* write() and tryLock() fail quietly */
    }
  }

  read(): SharedState | null {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return isState(v) ? v : null;
    } catch {
      return null;
    }
  }

  /** Writes through a temporary file, so that no window ever reads half a file. */
  write(state: SharedState): void {
    // Random, not the pid: windows in different containers can have the same pid.
    const tmp = `${this.file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, this.file);
    } catch {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* nothing to clean up */
      }
    }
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

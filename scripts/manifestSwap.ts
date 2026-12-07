// Replaces package.json for the time vsce packages the extension, then puts its exact bytes back.
// The backup on disk is there for a run killed before it could restore: the next run finds it and
// refuses to start, since package.json may then be the altered one.

import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Where the backup is kept, relative to the folder of package.json. */
export const BACKUP = join('out', 'package.json.backup');

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error ? String(error.code) : undefined;
}

function restoreHint(): string {
  return `check it, then restore it with: mv ${BACKUP} package.json`;
}

/**
 * Writes `contents` to `dir/package.json` after keeping its bytes in a backup, and returns the
 * function that puts them back and then deletes the backup. Refuses, touching nothing, when a
 * backup is already there.
 */
export function swapManifest(dir: string, contents: string): () => void {
  const manifest = join(dir, 'package.json');
  const backup = join(dir, BACKUP);
  const original = readFileSync(manifest);
  mkdirSync(join(dir, 'out'), { recursive: true });
  try {
    writeFileSync(backup, original, { flag: 'wx' });
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    throw new Error(
      `${backup} exists: an earlier packaging was stopped before it restored package.json, ` +
        `which may still be the manifest without the test proxy commands; ${restoreHint()}`,
      { cause: error },
    );
  }
  const restore = () => {
    try {
      writeFileSync(manifest, original);
    } catch (error) {
      throw new Error(
        `Could not restore package.json (${error instanceof Error ? error.message : String(error)}); ` +
          `its original is kept in ${backup}: ${restoreHint()}`,
        { cause: error },
      );
    }
    unlinkSync(backup);
  };
  try {
    writeFileSync(manifest, contents);
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}

/** The signals that stop a packaging run, each restoring package.json first. */
export type StopSignal = 'SIGINT' | 'SIGTERM';

/** Where the stop signals come from: the process, or a stand-in in tests. */
export type SignalSource = Pick<NodeJS.EventEmitter, 'on' | 'off'>;

/** What `run` returned, and the signal that stopped it, if one did. */
export type SwapOutcome<T> = { result: T; stoppedBy?: StopSignal };

/**
 * Swaps package.json for `contents` while `run` works, then restores it, whether `run` returns,
 * throws or is stopped. Ctrl-C and SIGTERM are caught from before the swap until after the
 * restore: they abort the `stop` signal given to `run`, whose reason is the signal's name, so it
 * can end its work. `stoppedBy` then names the signal.
 */
export async function withSwappedManifest<T>(
  dir: string,
  contents: string,
  run: (stop: AbortSignal) => Promise<T>,
  signals: SignalSource = process,
): Promise<SwapOutcome<T>> {
  const controller = new AbortController();
  const onSigint = () => controller.abort('SIGINT');
  const onSigterm = () => controller.abort('SIGTERM');
  signals.on('SIGINT', onSigint);
  signals.on('SIGTERM', onSigterm);
  try {
    const restore = swapManifest(dir, contents);
    let result: T;
    try {
      result = await run(controller.signal);
    } finally {
      restore();
    }
    const stop = controller.signal;
    return stop.aborted ? { result, stoppedBy: stop.reason as StopSignal } : { result };
  } finally {
    signals.off('SIGINT', onSigint);
    signals.off('SIGTERM', onSigterm);
  }
}

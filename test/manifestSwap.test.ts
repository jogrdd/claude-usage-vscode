import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter, once } from 'node:events';
import { BACKUP, swapManifest, withSwappedManifest } from '../scripts/manifestSwap.ts';

// Bytes a JSON round trip would not reproduce: odd spacing, no final newline.
const ORIGINAL = '{ "name":  "x",\n\t"version": "1.0.0" }';
const SWAPPED = '{\n  "name": "x"\n}\n';

let dir: string;
const manifest = () => readFileSync(join(dir, 'package.json'), 'utf8');
const backupPath = () => join(dir, 'out', 'package.json.backup');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'manifest-swap-'));
  writeFileSync(join(dir, 'package.json'), ORIGINAL);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('swapManifest', () => {
  it('keeps the backup in out/, next to the other build output', () => {
    assert.equal(join(dir, BACKUP), backupPath());
  });

  it('writes the new contents and backs up the original bytes until restored', () => {
    const restore = swapManifest(dir, SWAPPED);
    assert.equal(manifest(), SWAPPED);
    assert.equal(readFileSync(backupPath(), 'utf8'), ORIGINAL);
    restore();
    assert.equal(manifest(), ORIGINAL);
    assert.equal(existsSync(backupPath()), false);
  });

  it('refuses while a backup is left, naming it and the restore step, and touches nothing', () => {
    swapManifest(dir, SWAPPED); // killed before it could restore
    assert.throws(
      () => swapManifest(dir, '{}\n'),
      (error: Error) =>
        error.message.includes(backupPath()) && error.message.includes(`mv ${BACKUP} package.json`),
    );
    assert.equal(manifest(), SWAPPED);
    assert.equal(readFileSync(backupPath(), 'utf8'), ORIGINAL);
  });

  it('works again once the backup is moved back as told', () => {
    swapManifest(dir, SWAPPED);
    renameSync(backupPath(), join(dir, 'package.json'));
    const restore = swapManifest(dir, SWAPPED);
    restore();
    assert.equal(manifest(), ORIGINAL);
    assert.equal(existsSync(backupPath()), false);
  });

  it('keeps the backup and says so when the restore cannot write package.json', () => {
    const restore = swapManifest(dir, SWAPPED);
    // A folder in place of package.json makes the restore's write fail.
    rmSync(join(dir, 'package.json'));
    mkdirSync(join(dir, 'package.json'));
    assert.throws(
      restore,
      (error: Error) =>
        error.message.includes(`kept in ${backupPath()}`) &&
        error.message.includes(`mv ${BACKUP} package.json`),
    );
    assert.equal(readFileSync(backupPath(), 'utf8'), ORIGINAL);
  });
});

describe('withSwappedManifest', () => {
  const handlerCounts = (signals: EventEmitter) => [
    signals.listenerCount('SIGINT'),
    signals.listenerCount('SIGTERM'),
  ];

  it('runs with the new contents and both stop signals caught, then restores', async () => {
    const signals = new EventEmitter();
    const outcome = await withSwappedManifest(
      dir,
      SWAPPED,
      () => Promise.resolve({ seen: manifest(), handlers: handlerCounts(signals) }),
      signals,
    );
    assert.deepEqual(outcome, { result: { seen: SWAPPED, handlers: [1, 1] } });
    assert.equal(manifest(), ORIGINAL);
    assert.equal(existsSync(backupPath()), false);
    assert.deepEqual(handlerCounts(signals), [0, 0]);
  });

  it('restores the original bytes when the run throws, and rethrows', async () => {
    const signals = new EventEmitter();
    await assert.rejects(
      withSwappedManifest(dir, SWAPPED, () => Promise.reject(new Error('vsce failed')), signals),
      /vsce failed/,
    );
    assert.equal(manifest(), ORIGINAL);
    assert.equal(existsSync(backupPath()), false);
    assert.deepEqual(handlerCounts(signals), [0, 0]);
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    it(`aborts the run on ${signal}, restores, and names the signal`, async () => {
      const signals = new EventEmitter();
      const outcome = await withSwappedManifest(
        dir,
        SWAPPED,
        async (stop) => {
          // The signal arrives while the run is waiting, as during a vsce build.
          setImmediate(() => signals.emit(signal));
          await once(stop, 'abort');
          return { aborted: stop.aborted, reason: stop.reason as unknown, seen: manifest() };
        },
        signals,
      );
      assert.deepEqual(outcome, {
        result: { aborted: true, reason: signal, seen: SWAPPED },
        stoppedBy: signal,
      });
      assert.equal(manifest(), ORIGINAL);
      assert.equal(existsSync(backupPath()), false);
      assert.deepEqual(handlerCounts(signals), [0, 0]);
    });
  }

  it('catches the stop signals from before the swap', async () => {
    const signals = new EventEmitter();
    let swappedWhenCaught: boolean | undefined;
    signals.on('newListener', () => {
      swappedWhenCaught ??= manifest() === SWAPPED;
    });
    await withSwappedManifest(dir, SWAPPED, () => Promise.resolve(), signals);
    assert.equal(swappedWhenCaught, false);
  });

  it('refuses while a backup is left, running nothing and leaving no handler', async () => {
    const signals = new EventEmitter();
    swapManifest(dir, SWAPPED); // killed before it could restore
    let ran = false;
    await assert.rejects(
      withSwappedManifest(
        dir,
        '{}\n',
        () => {
          ran = true;
          return Promise.resolve();
        },
        signals,
      ),
      (error: Error) => error.message.includes(`mv ${BACKUP} package.json`),
    );
    assert.equal(ran, false);
    assert.equal(manifest(), SWAPPED);
    assert.deepEqual(handlerCounts(signals), [0, 0]);
  });
});

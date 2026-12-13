// npm run package [-- --release] [-- --out <path>]: writes the .vsix without the test proxy
// commands, then checks the manifest inside it. Without --release, the version is suffixed with
// the build time, so installing the build never collides with a release or an earlier build in
// VS Code's caches. With --release, the README's relative links point to the tag vX.Y.Z on GitHub
// rather than to HEAD, so each published version keeps the images it was released with.
// package.json is swapped only while vsce runs, and restored even when vsce fails or the run is
// stopped by Ctrl-C or SIGTERM.

import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve as resolvePath } from 'node:path';
import { parseArgs } from 'node:util';
import { openPromise, type Entry } from 'yauzl';
import { withSwappedManifest, type StopSignal, type SwapOutcome } from './manifestSwap.ts';
import {
  devVersion,
  manifestProblems,
  withoutTestProxy,
  withVersion,
  type JsonObject,
} from './packageManifest.ts';

const SIGNAL_EXIT_CODES: Record<StopSignal, number> = { SIGINT: 130, SIGTERM: 143 };

const root = join(import.meta.dirname, '..');

async function readPackagedManifest(vsix: string): Promise<JsonObject> {
  const zip = await openPromise(vsix, { lazyEntries: true });
  try {
    const text = await new Promise<string>((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', () => reject(new Error(`No extension/package.json in ${vsix}`)));
      zip.on('entry', (entry: Entry) => {
        if (entry.fileName !== 'extension/package.json') return zip.readEntry();
        zip
          .openReadStreamPromise(entry)
          .then(async (stream) => {
            const chunks: Buffer[] = [];
            for await (const chunk of stream) chunks.push(chunk as Buffer);
            resolve(Buffer.concat(chunks).toString('utf8'));
          })
          .catch(reject);
      });
      zip.readEntry();
    });
    return JSON.parse(text) as JsonObject;
  } finally {
    zip.close();
  }
}

/** Runs vsce, killing it with the signal that aborts `stop`; resolves once it has exited. */
function runVsce(args: string[], stop: AbortSignal): Promise<{ ok: boolean }> {
  const vsce = join(root, 'node_modules', '@vscode', 'vsce', 'vsce');
  const child = spawn(process.execPath, [vsce, 'package', ...args], {
    cwd: root,
    stdio: 'inherit',
  });
  const kill = () => child.kill(stop.reason as StopSignal);
  stop.addEventListener('abort', kill, { once: true });
  return new Promise((resolve, reject) => {
    child.on('error', (error) => {
      stop.removeEventListener('abort', kill);
      reject(error);
    });
    child.on('exit', (code) => {
      stop.removeEventListener('abort', kill);
      resolve({ ok: code === 0 });
    });
  });
}

function fail(messages: string[], vsix?: string): never {
  for (const message of messages) console.error(message);
  if (vsix !== undefined) rmSync(vsix, { force: true });
  process.exit(1);
}

const { values } = parseArgs({
  options: { out: { type: 'string' }, release: { type: 'boolean' } },
});
const source = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as JsonObject & {
  name: string;
  version: string;
};
const version = values.release ? source.version : devVersion(source.version, new Date());
const target = withVersion(source, version);
const out = resolvePath(root, values.out ?? `${source.name}-${version}.vsix`);
const vsceArgs = ['--no-dependencies', '--out', out];
if (values.release) vsceArgs.push('--githubBranch', `v${version}`);

rmSync(out, { force: true });
let packaging: SwapOutcome<{ ok: boolean }>;
try {
  packaging = await withSwappedManifest(
    root,
    `${JSON.stringify(withoutTestProxy(target), null, 2)}\n`,
    (stop) => runVsce(vsceArgs, stop),
  );
} catch (error) {
  fail([error instanceof Error ? error.message : String(error)], out);
}
if (packaging.stoppedBy !== undefined) {
  rmSync(out, { force: true });
  process.exit(SIGNAL_EXIT_CODES[packaging.stoppedBy]);
}
if (!packaging.result.ok) fail(['vsce could not package the extension'], out);

let packaged: JsonObject;
try {
  packaged = await readPackagedManifest(out);
} catch (error) {
  fail([error instanceof Error ? error.message : String(error)], out);
}
const problems = manifestProblems(packaged, target);
if (problems.length > 0) fail(problems, out);
console.log(
  `${relative(process.cwd(), out)}: checked, version ${version}, no test proxy command and the rest as in package.json`,
);

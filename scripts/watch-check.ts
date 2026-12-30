// node scripts/watch-check.ts <claude binary> <Agent SDK folder>: checks that a version of Claude
// Code still gives what the extension reads, without any login, and prints the findings as JSON.
// In a GitHub workflow, they also become the step's outputs `version` and `findings`.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { JSON_REQUEST, usageArgs } from '../src/cliUsage.ts';
import { runFindings, textFindings, typeFindings, typeProbe } from './formatWatch.ts';
import type { WatchedRun } from './formatWatch.ts';

const TIMEOUT_MS = 60_000;

const [binArg, sdkArg] = process.argv.slice(2);
if (!binArg || !sdkArg) throw new Error('Usage: watch-check.ts <claude binary> <Agent SDK folder>');
const bin = resolve(binArg);
const sdk = resolve(sdkArg);
const dir = mkdtempSync(join(tmpdir(), 'format-watch-'));

/** Runs `claude` in an empty home, with nothing of this environment but the PATH. */
function runClaude(args: readonly string[], input?: string): Promise<WatchedRun> {
  return new Promise((done, reject) => {
    const child = spawn(bin, args, {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        CLAUDE_CONFIG_DIR: join(dir, '.claude'),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      stdio: 'pipe',
      timeout: TIMEOUT_MS,
    });
    let stdout = '';
    let stderr = '';
    child.stdin.on('error', () => undefined);
    child.stdin.end(input && `${input}\n`);
    child.stdout.setEncoding('utf8').on('data', (s: string) => (stdout += s));
    child.stderr.setEncoding('utf8').on('data', (s: string) => (stderr += s));
    child.on('error', reject);
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}

/** The errors of the compiler on the probe of the SDK's type; empty if it compiles. */
function typeErrors(): string {
  const probe = join(dir, 'probe.ts');
  writeFileSync(probe, typeProbe(join(sdk, 'sdk.d.ts')));
  const tsc = join(import.meta.dirname, '..', 'node_modules', 'typescript', 'bin', 'tsc');
  // The SDK's own imports are not installed: skipLibCheck leaves them out.
  const options =
    '--noEmit --strict --skipLibCheck --allowImportingTsExtensions ' +
    '--module preserve --moduleResolution bundler --target es2022';
  const args = [tsc, ...options.split(' '), probe];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: dir,
    encoding: 'utf8',
  });
  // Any other error is one of this script, not of the type.
  if (status !== 0 && !stdout.includes('probe.ts(')) throw new Error(stdout || stderr);
  return stdout;
}

try {
  const version = (await runClaude(['--version'])).stdout.trim().split(' ')[0];
  // Without a version, the package itself changed: the workflow fails, which GitHub reports.
  if (!/^\d+\.\d+\.\d+/.test(version)) throw new Error(`No version given by ${bin}`);
  const [json, text] = await Promise.all([
    runClaude(usageArgs(true, true), JSON_REQUEST),
    runClaude(usageArgs(true)),
  ]);
  const findings = [
    ...typeFindings(typeErrors()),
    ...runFindings(json, text),
    ...textFindings(readFileSync(bin)),
  ];
  console.log(JSON.stringify({ version, findings }, null, 2));
  const output = process.env.GITHUB_OUTPUT;
  // On one line each, as JSON escapes line breaks.
  if (output) appendFileSync(output, `version=${version}\nfindings=${JSON.stringify(findings)}\n`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

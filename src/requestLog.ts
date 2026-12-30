// The log of the last usage requests, shared by the windows like the usage itself, so that what
// was asked and answered can be checked afterwards. No `vscode` import: unit-tested in plain Node.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DEBUG_LOG_ARG, resultMessage, runLines, usageAnswer } from './cliUsage.ts';
import type { Attempt, ClaudeRun, Reading, RefusedRun, UnreadRun } from './cliUsage.ts';
import { writeAtomic } from './atomicFile.ts';
import { WINDOWS } from './usage.ts';
import type { UsageData, WindowKey } from './usage.ts';

/** How many entries the log keeps, of any kind. */
export const LOG_SIZE = 10;

/**
 * One request to Claude Code (or to the test proxy). The command, outcome and run are those of
 * its last run.
 */
export interface RunEntry {
  type: 'run';
  startedAt: number;
  endedAt: number;
  command: string;
  outcome:
    | {
        kind: Reading['kind'];
        ageSeconds: number | null;
        data: UsageData;
        /** The window whose reset time had passed; absent when none had, and in older entries. */
        resetPassed?: WindowKey;
      }
    | { kind: 'failed'; error: string };
  /** How it ended and what it printed; absent when it could not be started. */
  run?: Omit<ClaudeRun, 'endedAt'>;
  /** The first run, when it refused the debug log; absent otherwise, and in older entries. */
  refused?: RefusedRun;
  /** The run whose JSON gave no usage; absent otherwise, and in older entries. */
  unread?: UnreadRun;
}

/** A request the user asked for that made none. */
export type IgnoredEntry = { type: 'ignored'; at: number } & (
  | { reason: 'running' }
  | {
      reason: 'recent';
      /** When usage was last requested, too recently for another request. */
      requestAt: number;
    }
);

export type LogEntry = RunEntry | IgnoredEntry;

/** The entry of an attempt, as sharedFetch() made it. */
export function runEntry({
  startedAt,
  endedAt,
  command,
  run,
  outcome,
  refused,
  unread,
}: Attempt): RunEntry {
  return {
    type: 'run',
    startedAt,
    endedAt,
    command,
    outcome:
      'error' in outcome
        ? { kind: 'failed', error: outcome.error }
        : {
            kind: outcome.kind,
            ageSeconds: outcome.ageSeconds,
            data: outcome.data,
            ...(outcome.resetPassed && { resetPassed: outcome.resetPassed }),
          },
    ...(run && {
      run: { code: run.code, signal: run.signal, stdout: run.stdout, stderr: run.stderr },
    }),
    ...(refused && { refused }),
    ...(unread && { unread }),
  };
}

/** When the entry happened: a run is dated by its start, as the state dates its request. */
export function entryTime(e: LogEntry): number {
  return e.type === 'run' ? e.startedAt : e.at;
}

/** The time fields of an entry, which the file holds as ISO 8601 strings in UTC. */
const TIME_FIELDS = ['startedAt', 'endedAt', 'at', 'requestAt'] as const;

function toFile(e: LogEntry): Record<string, unknown> {
  const f: Record<string, unknown> = { ...e };
  for (const k of TIME_FIELDS) if (k in e) f[k] = new Date(f[k] as number).toISOString();
  return f;
}

/** The entry in a file's JSON; null if it is not one. */
function fromFile(v: unknown): LogEntry | null {
  if (typeof v !== 'object' || v === null) return null;
  const f: Record<string, unknown> = { ...v };
  if (f.type !== 'run' && f.type !== 'ignored') return null;
  for (const k of TIME_FIELDS) {
    if (!(k in f)) continue;
    const t = typeof f[k] === 'string' ? Date.parse(f[k]) : NaN;
    if (!Number.isFinite(t)) return null;
    f[k] = t;
  }
  return f as unknown as LogEntry;
}

/**
 * The log in a folder of its own, one file per entry, so that windows adding entries at the same
 * moment cannot lose one. File names start with the entry's time: they sort by time. No method
 * throws: an entry that cannot be written or read is left out.
 */
export class RequestLog {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  /** Adds an entry, then drops the oldest beyond LOG_SIZE. */
  add(entry: LogEntry): void {
    const time = new Date(entryTime(entry)).toISOString().replaceAll(':', '-');
    const name = `${time}-${crypto.randomBytes(4).toString('hex')}.json`;
    writeAtomic(path.join(this.dir, name), JSON.stringify(toFile(entry), null, 2));
    for (const old of this.names().slice(LOG_SIZE))
      try {
        fs.unlinkSync(path.join(this.dir, old));
      } catch {
        /* dropped by another window */
      }
  }

  /** The entries, newest first. */
  list(): LogEntry[] {
    const entries: LogEntry[] = [];
    for (const name of this.names().slice(0, LOG_SIZE))
      try {
        const entry = fromFile(JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8')));
        if (entry) entries.push(entry);
      } catch {
        /* dropped meanwhile, or unreadable */
      }
    return entries;
  }

  /** Deletes the log. */
  clear(): void {
    try {
      fs.rmSync(this.dir, { recursive: true, force: true });
    } catch {
      /* left as is: the folder cannot be written */
    }
  }

  /** Entry files, newest first; skips writeAtomic()'s temporary files. */
  private names(): string[] {
    try {
      return fs
        .readdirSync(this.dir)
        .filter((n) => n.endsWith('.json'))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The outcome of a run, e.g. `fresh` or `snapshot 37 s old`. */
function outcomeName(outcome: RunEntry['outcome']): string {
  if (outcome.kind === 'snapshot' && outcome.ageSeconds != null)
    return `snapshot ${outcome.ageSeconds} s old`;
  return outcome.kind;
}

/** The note of a run whose answer had one window past its reset time, e.g. `5-hour reset passed`. */
const resetPassedNote = (key: WindowKey): string =>
  `${key === 'five_hour' ? '5-hour' : 'weekly'} reset passed`;

/** Why a request was ignored, in a sentence that follows `ignored: `. */
function ignoredReason(e: IgnoredEntry): string {
  return e.reason === 'running'
    ? 'request already running'
    : `usage requested at ${iso(e.requestAt)}`;
}

/** The entry in one line: its time, its outcome and the usage read, the error or the reason. */
export function entryLine(e: LogEntry): string {
  if (e.type === 'ignored') return `${iso(e.at)}  ignored: ${ignoredReason(e)}`;
  const { outcome } = e;
  const detail =
    outcome.kind === 'failed'
      ? outcome.error
      : [
          ...WINDOWS.flatMap((w) => {
            const used = outcome.data[w.key]?.utilization;
            return used == null ? [] : [`${w.label} ${used}%`];
          }),
          ...(outcome.resetPassed ? [resetPassedNote(outcome.resetPassed)] : []),
        ].join(' · ');
  return `${iso(e.startedAt)}  ${outcomeName(outcome)}: ${detail}`;
}

/** Which answer of Claude Code the outcome comes from; null when it gave none. */
function sourceName({ run }: RunEntry): string | null {
  if (!run) return null;
  if (usageAnswer(run.stdout)) return 'JSON';
  return resultMessage(run.stdout) ? 'text' : null;
}

/** The whole entry, as the document that shows it reads. */
export function entryText(e: LogEntry): string {
  if (e.type === 'ignored')
    return [
      'Claude Usage made no request for the usage.',
      '',
      `Time:    ${iso(e.at)}`,
      `Reason:  ${ignoredReason(e)}`,
      '',
    ].join('\n');
  const { outcome } = e;
  const lines = [
    'Claude Usage asked Claude Code for the usage.',
    '',
    `Started: ${iso(e.startedAt)}`,
    `Ended:   ${iso(e.endedAt)}`,
  ];
  // The runs of the same request, each under its own heading.
  const earlier: [string, RefusedRun][] = [];
  if (e.refused) earlier.push([`refused ${DEBUG_LOG_ARG}`, e.refused]);
  if (e.unread) earlier.push([`no usage as JSON: ${e.unread.error}`, e.unread]);
  earlier.forEach(([title, { command, run }], i) =>
    lines.push('', `Run ${i + 1}, ${title}`, `Command: ${command}`, ...runLines(run)),
  );
  if (earlier.length) {
    const how = [
      ...(e.unread ? ['as text'] : []),
      ...(e.refused ? [`without ${DEBUG_LOG_ARG}`] : []),
    ];
    lines.push('', `Run ${earlier.length + 1}, ${how.join(', ')}`);
  }
  lines.push(`Command: ${e.command}`, `Outcome: ${outcomeName(outcome)}`);
  const source = sourceName(e);
  if (source) lines.push(`Source:  ${source}`);
  if (outcome.kind === 'failed') lines.push(`Error:   ${outcome.error}`);
  else {
    for (const w of WINDOWS) {
      const win = outcome.data[w.key];
      if (!win) continue;
      const reset = win.resets_at ? `, resets ${iso(Date.parse(win.resets_at))}` : '';
      lines.push(`${`${w.label}:`.padEnd(9)}${win.utilization}% used${reset}`);
    }
    if (outcome.resetPassed) lines.push(`Note:    ${resetPassedNote(outcome.resetPassed)}`);
  }
  if (e.run) lines.push(...runLines(e.run));
  return lines.join('\n') + '\n';
}

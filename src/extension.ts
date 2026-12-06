// Claude Usage — usage % vs elapsed-time % for the 5h and weekly windows.
import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BAR_STYLES,
  DEFAULT_STATUS_PARTS,
  DEFAULT_THRESHOLDS,
  WINDOWS,
  barStyle,
  fetchedSource,
  fmtRemain,
  fmtWait,
  shownStates,
  simulationStep,
  statusText,
  textBar,
  windowState,
} from './usage';
import type { Level, StatusParts, Thresholds, UsageData } from './usage';
import { SharedCache, isFresh, nextState } from './sharedCache';
import type { SharedState } from './sharedCache';
import { USAGE_ARGS, readUsage, resultMessage, stderrMessage } from './cliUsage';
import type { Reading } from './cliUsage';
import { viewDesign } from './view';
import type { ViewMessage } from './view';
import { daysTimeZone, effectiveWeights, isTimeZone } from './weekDays';
import type { WeekCalendar } from './weekDays';

/** The Claude Code extension for VS Code, which ships the `claude` binary. */
const CLAUDE_CODE_EXTENSION = 'anthropic.claude-code';
/** How long `claude -p /usage` may run; it usually takes under a second. */
const USAGE_TIMEOUT_MS = 30_000;
const TICK_MS = 30_000;
/** How often each window checks whether the shared usage is due for a new request. */
const CHECK_MS = 10_000;
/**
 * A forced request (refresh click) is skipped if any window made one this recently: the
 * windows that open together then make a single request.
 */
const FORCED_MIN_AGE_MS = 15_000;
/** Set by the "Run Extension (simulated usage)" launch config: seconds per simulated window. */
const SIM_ENV = 'CLAUDE_USAGE_SIMULATE';
const SIM_TICK_MS = 1000;
/** How long the development simulation shows an unstarted 5-hour session, whatever the period. */
const SIM_UNSTARTED_MS = 10_000;
/** Seconds per 5-hour window in the preview; the weekly window takes twice as long. */
const PREVIEW_PERIOD_MS = 30_000;
/**
 * globalState key of the time zone the view last reported: the VS Code UI's, which the extension
 * host cannot read (UTC in most containers). Kept across restarts for the status bar.
 */
const REPORTED_ZONE_KEY = 'reportedTimeZone';

let ctx: vscode.ExtensionContext;
let statusItems: vscode.StatusBarItem[] = [];
let view: vscode.WebviewView | undefined;
let lastData: UsageData | null = null;
let lastError: string | null = null;
let lastFetch = 0;
/** Whether lastFetch is only the latest time the usage may have been read. */
let lastUnconfirmed = false;
let pollTimer: NodeJS.Timeout | undefined;
let tickTimer: NodeJS.Timeout | undefined;
/** Shared with the other windows; unset only if the extension storage cannot be used. */
let shared: SharedCache | undefined;
/** Stops watching the shared file. */
let unwatch: (() => void) | undefined;
/** Last state this window wrote or read, used when the shared file is missing. */
let lastState: SharedState | null = null;
/**
 * Fake data shown instead of the real usage: a preview (claudeUsage.preview), which ends by
 * itself, or the endless simulation of the development host (CLAUDE_USAGE_SIMULATE).
 */
interface Simulation {
  start: number;
  periodMs: number;
  /**
   * Development simulation only: after each cycle, reading the usage fails for this long, to
   * show the error. 0 in a preview, which never fails.
   */
  failMs: number;
  /**
   * Development simulation only: after its reset within a cycle, the 5-hour window stays
   * unstarted for this long, to show a session that has not started. 0 in a preview.
   */
  unstartedMs: number;
  /** Preview only: when it ends and the real usage comes back. */
  endsAt?: number;
}
let sim: Simulation | undefined;
/** The development simulation, kept apart so that a preview cannot end it. */
let devSim: Simulation | undefined;
/** Bar style shown while the user browses the styles, before they pick one. */
let barStyleTrial: string | undefined;

// ---------- helpers ----------
const cfg = <T>(k: string): T | undefined =>
  vscode.workspace.getConfiguration('claudeUsage').get<T>(k);

/** Claude Code's config folder, where it keeps the login that /usage uses. */
function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

/**
 * The `claude` binary: the one set in the settings, else the one the Claude Code extension
 * ships, else whichever `claude` is on the PATH.
 */
function claudeBinary(): string {
  const configured = cfg<string>('claudePath')?.trim();
  if (configured) return configured.replace(/^~(?=$|[\\/])/, os.homedir());
  const ext = vscode.extensions.getExtension(CLAUDE_CODE_EXTENSION);
  if (ext) {
    const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const bin = path.join(ext.extensionPath, 'resources', 'native-binary', exe);
    if (fs.existsSync(bin)) return bin;
  }
  return 'claude';
}

/** What `claude -p /usage` printed, and how it ended. */
interface ClaudeRun {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  /** When the process ended (epoch ms). */
  endedAt: number;
}

/** Runs `claude -p /usage`; rejects only if it cannot be started. */
function runClaudeUsage(bin: string): Promise<ClaudeRun> {
  return new Promise((resolve, reject) => {
    // stdin closed: otherwise claude waits 3 s for piped input.
    const child = spawn(bin, USAGE_ARGS, {
      cwd: os.homedir(),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: USAGE_TIMEOUT_MS,
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => (out += s));
    child.stderr.setEncoding('utf8').on('data', (s: string) => (err += s));
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        new Error(
          e.code === 'ENOENT'
            ? `Claude Code not found${bin === 'claude' ? ' on the PATH' : ` at ${bin}`}. Install it, or set claudeUsage.claudePath.`
            : `Cannot run Claude Code: ${e.message}`,
        ),
      ),
    );
    child.on('close', (code, signal) =>
      resolve({ code, signal, stdout: out, stderr: err, endedAt: Date.now() }),
    );
  });
}

/** What the development simulation pretends Claude Code printed when reading the usage fails. */
const SIM_FAILED_RUN: Omit<ClaudeRun, 'endedAt'> = {
  code: 0,
  signal: null,
  stdout:
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Failed to load usage data (simulated failure).',
    }) + '\n',
  stderr: '',
};
const SIM_ERROR =
  "No plan usage in Claude Code's /usage: Failed to load usage data (simulated failure).";

/** The usage in what `claude -p /usage` printed. Throws an Error that says why there is none. */
function usageFrom(run: ClaudeRun): Reading {
  // The timeout kills the process with SIGTERM.
  if (run.signal === 'SIGTERM') throw new Error('Claude Code /usage timed out.');
  // A failure still prints its JSON result when it can: then the parser reports it.
  if (run.code !== 0 && !run.stdout.trim()) {
    // The debug log fills the standard error: the reason is the first line outside it.
    const why = stderrMessage(run.stderr) || 'no output';
    throw new Error(`Claude Code exited with ${run.signal ?? `code ${run.code}`}: ${why}`);
  }
  return readUsage(run.stdout, run.stderr, run.endedAt);
}

/** The contents of the error file: the error, the command and everything it printed. */
function errorReport(
  bin: string,
  error: string,
  at: number,
  run?: Omit<ClaudeRun, 'endedAt'>,
): string {
  const quote = (a: string) => (/[\s"'{}]/.test(a) ? `'${a}'` : a);
  const lines = [
    'Claude Usage could not read the usage from Claude Code.',
    '',
    `Time:    ${new Date(at).toISOString()}`,
    `Command: ${[bin, ...USAGE_ARGS].map(quote).join(' ')}`,
    `Error:   ${error}`,
  ];
  if (run) {
    lines.push(`Exit:    ${run.signal ? `signal ${run.signal}` : `code ${run.code}`}`);
    // The report's text, with its line breaks, which the JSON escapes.
    const result = resultMessage(run.stdout)?.result;
    if (typeof result === 'string') lines.push('', '--- Report ---', result.trimEnd());
    lines.push('', '--- Standard output ---', run.stdout.trimEnd() || '(empty)');
    lines.push('', '--- Standard error ---', run.stderr.trimEnd() || '(empty)');
  }
  return lines.join('\n') + '\n';
}

/** Simulation settings from the environment, only in the Extension Development Host. */
function devSimulation(context: vscode.ExtensionContext): Simulation | undefined {
  const v = process.env[SIM_ENV];
  if (!v || context.extensionMode === vscode.ExtensionMode.Production) return undefined;
  const seconds = Number(v) > 0 ? Number(v) : 30;
  return {
    start: Date.now(),
    periodMs: seconds * 1000,
    failMs: seconds * 1000,
    unstartedMs: SIM_UNSTARTED_MS,
  };
}

/** Runs every window through one simulated cycle, then shows the real usage again. */
function startPreview(): void {
  const start = Date.now();
  // Window i takes (i + 1) periods: the preview lasts until the slowest one has reset.
  sim = {
    start,
    periodMs: PREVIEW_PERIOD_MS,
    failMs: 0,
    unstartedMs: 0,
    endsAt: start + PREVIEW_PERIOD_MS * WINDOWS.length,
  };
  startTicking();
  render();
}

function stopPreview(): void {
  sim = devSim;
  startTicking();
  if (lastData) render();
  else void fetchUsage(true);
}

function pollMs(): number {
  return Math.max(30, cfg<number>('pollSeconds') || 120) * 1000;
}

function readState(): SharedState | null {
  return shared?.read() ?? lastState;
}

function adopt(state: SharedState): void {
  lastState = state;
  lastData = state.data;
  lastFetch = state.dataAt;
  lastUnconfirmed = state.dataUnconfirmed;
  lastError = state.error;
}

/**
 * Brings the usage up to date. All windows share the result: the request is made only when
 * the shared state is older than the poll interval (FORCED_MIN_AGE_MS when forced), and only
 * by the window that takes the lock. The others get the result when the state file changes.
 */
async function fetchUsage(force = false): Promise<void> {
  // The development simulation never runs Claude Code, even during a preview;
  // in normal use a preview lets it run underneath.
  if (devSim) return render();
  const minAge = force ? FORCED_MIN_AGE_MS : pollMs();
  let state = readState();
  if (isFresh(state, minAge, force) && state) {
    adopt(state);
    return render();
  }
  if (shared && !shared.tryLock()) return; // another window is making the request
  try {
    // That window may have finished between the read and the lock.
    state = readState();
    if (isFresh(state, minAge, force) && state) {
      adopt(state);
      return render();
    }
    const next = await request(state);
    shared?.write(next);
    adopt(next);
  } finally {
    shared?.unlock();
  }
  render();
}

/** Asks Claude Code for the usage; a failure keeps the usage of `prev`. */
async function request(prev: SharedState | null): Promise<SharedState> {
  const now = Date.now();
  const bin = claudeBinary();
  let run: ClaudeRun | undefined;
  try {
    run = await runClaudeUsage(bin);
    return nextState(prev, usageFrom(run), now, pollMs());
  } catch (e) {
    // Whatever the cause (Claude Code missing, signed out, rate limited, a report worded
    // differently…), each failure in a row makes every window wait longer before the next try.
    // The wait is added when rendering, as a countdown: see errorText().
    const error = (e as Error).message;
    shared?.writeError(errorReport(bin, error, now, run));
    return nextState(prev, { error }, now, pollMs());
  }
}

/** Shows at once what another window received. */
function onSharedChange(): void {
  if (devSim) return;
  const state = shared?.read();
  if (!state) return;
  adopt(state);
  render();
}

function thresholds(): Thresholds {
  return {
    yellow: cfg<number>('yellowThreshold') ?? DEFAULT_THRESHOLDS.yellow,
    red: cfg<number>('redThreshold') ?? DEFAULT_THRESHOLDS.red,
    base: cfg<Thresholds['base']>('thresholdBase') === 'total' ? 'total' : 'remaining',
  };
}

/** The day weights, in the time zone the settings or the view give. */
function calendar(): WeekCalendar {
  return {
    weights: effectiveWeights(cfg('dayWeights')),
    timeZone: daysTimeZone(
      cfg('timeZone'),
      ctx.globalState.get(REPORTED_ZONE_KEY),
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    ),
  };
}

/** Keeps the time zone the view reports, and redraws with it when it changed. */
function onReportedTimeZone(timeZone: unknown): void {
  if (!isTimeZone(timeZone) || timeZone === ctx.globalState.get(REPORTED_ZONE_KEY)) return;
  void ctx.globalState.update(REPORTED_ZONE_KEY, timeZone).then(render);
}

function statusParts(): StatusParts {
  return {
    bar: cfg<boolean>('statusBar.showBar') ?? DEFAULT_STATUS_PARTS.bar,
    used: cfg<boolean>('statusBar.showUsage') ?? DEFAULT_STATUS_PARTS.used,
    time: cfg<boolean>('statusBar.showTime') ?? DEFAULT_STATUS_PARTS.time,
  };
}

/** Lets the user browse the bar styles, each shown at once in the status bar. */
async function chooseBarStyle(): Promise<void> {
  const current = cfg<string>('statusBar.barStyle');
  const items = Object.entries(BAR_STYLES).map(([id, style]) => ({
    id,
    label: `${textBar({ used: 62, time: 40 }, style)}`,
    description: id === current ? `${id} (current)` : id,
  }));
  const pick = vscode.window.createQuickPick<(typeof items)[number]>();
  pick.title = 'Claude Usage: bar style';
  pick.placeholder = 'Move through the styles to see each one in the status bar';
  pick.matchOnDescription = true;
  pick.items = items;
  pick.activeItems = items.filter((it) => it.id === current);
  pick.onDidChangeActive(([it]) => {
    barStyleTrial = it?.id;
    render();
  });
  const chosen = await new Promise<string | undefined>((resolve) => {
    pick.onDidAccept(() => resolve(pick.activeItems[0]?.id));
    pick.onDidHide(() => resolve(undefined));
    pick.show();
  });
  pick.dispose();
  barStyleTrial = undefined;
  if (chosen)
    await vscode.workspace
      .getConfiguration('claudeUsage')
      .update('statusBar.barStyle', chosen, true);
  render();
}

/** Theme color per level; undefined keeps the status bar's own foreground (white in most themes). */
const LEVEL_COLOR: Record<Level, string | undefined> = {
  under: undefined,
  ok: 'charts.green',
  warn: 'charts.yellow',
  bad: 'charts.red',
};

// ---------- rendering ----------
const SHOW_ERROR_COMMAND = 'claudeUsage.showLastError';
const SHOW_ERROR_LINK = `[Show details](command:${SHOW_ERROR_COMMAND})`;

/** Markdown that shows `s` as is, e.g. an error that holds a path with underscores. */
const mdText = (s: string): string => s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');

/** A tooltip whose links may run only the command that opens the error file. */
function tooltip(markdown: string): vscode.MarkdownString {
  const md = new vscode.MarkdownString(markdown);
  md.isTrusted = { enabledCommands: [SHOW_ERROR_COMMAND] };
  return md;
}

/** Opens what Claude Code printed the last time the usage could not be read. */
async function showLastError(): Promise<void> {
  if (devSim) {
    // The development simulation never runs Claude Code: show what its failure would have written.
    const content = errorReport(claudeBinary(), SIM_ERROR, Date.now(), SIM_FAILED_RUN);
    const doc = await vscode.workspace.openTextDocument({ content, language: 'plaintext' });
    await vscode.window.showTextDocument(doc, { preview: true });
    return;
  }
  const file = shared?.errorFile;
  if (!file || !fs.existsSync(file)) {
    void vscode.window.showInformationMessage('Claude Usage: no failure recorded.');
    return;
  }
  await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
}

/** The error, with the time left before the next request while the pause after failures lasts. */
function errorText(now = Date.now()): string | null {
  const wait = lastState && lastState.error === lastError ? lastState.backoffUntil - now : 0;
  return wait > 0 ? `${lastError} Retrying in ${fmtWait(wait)}.` : lastError;
}

function render(): void {
  if (sim?.endsAt && Date.now() >= sim.endsAt) return stopPreview();
  const limits = thresholds();
  const days = calendar();
  const parts = statusParts();
  const style = barStyle(barStyleTrial ?? cfg<string>('statusBar.barStyle'));
  const now = Date.now();
  const step =
    sim && simulationStep(now - sim.start, sim.periodMs, sim.failMs, sim.unstartedMs, sim.start);
  const data = step ? step.data : lastData;
  const error = !step
    ? errorText(now)
    : step.retryInMs == null
      ? null
      : `${SIM_ERROR} Retrying in ${fmtWait(step.retryInMs)}.`;
  const { states, placeholder } = shownStates(
    WINDOWS.map((w) => windowState(w, data, limits, days, step ? step.clock[w.key] : now)),
    cfg<boolean>('hideUnstartedSession') ?? false,
  );
  const source = sim?.endsAt
    ? `preview, ${Math.ceil((sim.endsAt - Date.now()) / 1000)} s left`
    : sim
      ? 'simulated data'
      : fetchedSource(lastFetch, lastUnconfirmed, now);
  const click = sim?.endsAt ? 'end the preview' : sim ? 'restart' : 'refresh';

  states.forEach((st, i) => {
    const item = statusItems[i];
    if (!st) {
      // While the 5-hour session has no data, its item shows the loading or warning placeholder.
      if (i === 0 && placeholder) {
        item.text = error ? '$(warning) Claude usage' : '$(sync~spin) Claude usage';
        item.color = undefined;
        item.tooltip = error ? tooltip(`⚠ ${mdText(error)}\n\n${SHOW_ERROR_LINK}`) : 'Loading…';
        item.show();
      } else item.hide();
      return;
    }
    const t = st.time == null ? '—' : `${Math.round(st.time)}%`;
    // The warning marks usage that may be out of date. Each item gets it: the user may hide either.
    item.text = `${sim ? '$(beaker) ' : ''}${error ? '$(warning) ' : ''}${statusText(st, parts, style)}`;
    const color = LEVEL_COLOR[st.level];
    item.color = color ? new vscode.ThemeColor(color) : undefined;
    const pace =
      st.time == null
        ? '—'
        : (st.used - st.time >= 0 ? '+' : '') + (st.used - st.time).toFixed(0) + ' pts';
    item.tooltip = tooltip(
      `**Claude ${st.label === '5h' ? '5-hour session' : 'weekly'} limit**\n\n` +
        `- Usage: **${st.used.toFixed(1)}%**\n` +
        `- Elapsed time: **${t}** (resets in ${fmtRemain(st.remain)})\n` +
        `- Pace: ${pace}\n\n` +
        `_${source[0].toUpperCase()}${source.slice(1)} · click to ${click}_` +
        (error ? `\n\n⚠ ${mdText(error)} · ${SHOW_ERROR_LINK}` : ''),
    );
    item.show();
  });

  const fetchedAt = sim || !lastFetch ? null : lastFetch;
  if (view)
    void view.webview.postMessage({
      design: viewDesign(cfg('view.design')),
      states,
      error,
      source,
      fetchedAt,
      fetchedUnconfirmed: lastUnconfirmed,
    } satisfies ViewMessage);
}

/** The view's page: its styles, and the script that draws each message (src/webview.ts). */
function viewPage(webview: vscode.Webview): string {
  const script = webview
    .asWebviewUri(vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'webview.js'))
    .toString();
  return /* html */ `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${webview.cspSource};">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 6px 4px; }
  .row { margin-bottom: 12px; }
  .head { display: flex; align-items: baseline; white-space: nowrap; margin-bottom: 4px; }
  .title { flex: none; font-weight: 600; }
  /* Takes the room the name and the numbers leave, centered, cut with an ellipsis down to nothing. */
  .when { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; text-align: center; padding: 0 8px; opacity: .75; font-size: .92em; }
  .nums { flex: none; font-variant-numeric: tabular-nums; }
  .track { position: relative; height: 12px; border-radius: 3px; background: var(--vscode-editorWidget-border, rgba(128,128,128,.25)); overflow: visible; }
  .fill { position: absolute; inset: 0 auto 0 0; border-radius: 3px; }
  .under { background: var(--vscode-foreground); }
  .ok   { background: var(--vscode-charts-green); }
  .warn { background: var(--vscode-charts-yellow); }
  .bad  { background: var(--vscode-charts-red); }
  /* The day boundaries and the labels over the fill take the color of the view's background. */
  .track { --bg: var(--vscode-sideBar-background, var(--vscode-editor-background)); }
  .days, .labels { position: absolute; inset: 0; pointer-events: none; }
  /* No boundary in the track's rounded ends: one there, such as after the last minute of a day
     when the week resets at 23:59, would cut the corner of the fill. */
  .days { clip-path: inset(0 3px); }
  .days i { position: absolute; top: 0; bottom: 0; width: 1px; margin-left: -.5px; background: var(--bg); }
  .labels span { position: absolute; top: 0; bottom: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; container: day / inline-size; }
  .labels b { font-weight: normal; font-size: 9px; line-height: 1; opacity: .6; }
  .off-fill b { color: var(--vscode-foreground); }
  .on-fill b { color: var(--bg); }
  /* A day too narrow for its label shows none. */
  @container day (max-width: 15.98px) { .labels b { display: none; } }
  .mark { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; background: var(--vscode-foreground); }
  .err { color: var(--vscode-errorForeground); margin-bottom: 10px; }
  .foot { opacity: .6; font-size: .85em; }
  .compact { display: grid; grid-template-columns: auto auto minmax(0, 1fr) auto auto; row-gap: 6px; align-items: center; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .line { display: contents; }
  .ecell { grid-column: 1; padding-right: 8px; color: var(--vscode-errorForeground); }
  .ecell a { color: inherit; text-decoration: underline; }
  .label { grid-column: 2; font-weight: 600; }
  .bar { grid-column: 3; margin: 0 8px; container-type: inline-size; }
  .pct { grid-column: 4; text-align: right; }
  .reset { grid-column: 5; padding-left: 8px; text-align: right; opacity: .75; }
  /* Every bar shares the grid column: under 50 px, all of them hide and the texts keep their columns. */
  @container (max-width: 49.98px) { .track { display: none; } }
</style></head><body>
<div id="root">Loading…</div>
<script src="${script}"></script></body></html>`;
}

// ---------- lifecycle ----------
/** Elapsed-time % moves without network; in a simulation, the usage moves too. */
function startTicking(): void {
  clearInterval(tickTimer);
  tickTimer = setInterval(render, sim ? SIM_TICK_MS : TICK_MS);
}

/**
 * Opens the shared state in Claude Code's config folder, so that every window using the same
 * Claude login shares it, including windows of dev containers that mount the same Claude config
 * volume. Without that folder, uses the extension's storage, which only the windows of one
 * machine or container share.
 */
function openShared(): void {
  unwatch?.();
  const config = claudeConfigDir();
  const dir = fs.existsSync(config)
    ? path.join(config, 'claude-usage-hpee5o')
    : ctx.globalStorageUri.fsPath;
  const cache = new SharedCache(dir);
  shared = cache;
  fs.watchFile(cache.file, { interval: 2000 }, onSharedChange);
  unwatch = () => fs.unwatchFile(cache.file);
}

/** Checks often but cheaply: fetchUsage() makes a request only once the poll interval is up. */
function schedule(): void {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => void fetchUsage(), CHECK_MS);
}

/**
 * (Re)creates the status bar items on the configured side. The 5-hour item gets the higher
 * priority, so it stays left of the weekly one on either side.
 *
 * The side and priority are part of the id: VS Code remembers every item id it has seen in the
 * window and gives a new item with a known id the side and priority of the first one, even after
 * that one is disposed. A new id is the only way to move an item without reloading the window.
 * The catch: an item the user hid from the status bar's menu shows again after a move.
 */
function createStatusItems(): void {
  statusItems.forEach((it) => it.dispose());
  const side = cfg<string>('statusBar.alignment') === 'left' ? 'left' : 'right';
  const alignment =
    side === 'left' ? vscode.StatusBarAlignment.Left : vscode.StatusBarAlignment.Right;
  const priority = cfg<number>('statusBar.priority') ?? 100;
  statusItems = WINDOWS.map((w, i) => {
    const it = vscode.window.createStatusBarItem(
      `claudeUsage.${w.key}.${side}.${priority}`,
      alignment,
      priority + 0.2 - i * 0.1,
    );
    it.name = `Claude Usage (${w.label === '5h' ? '5-hour session' : 'weekly'})`;
    it.command = 'claudeUsage.refresh';
    return it;
  });
}

export function activate(context: vscode.ExtensionContext): void {
  ctx = context;
  devSim = devSimulation(context);
  sim = devSim;
  createStatusItems();

  context.subscriptions.push(
    { dispose: () => statusItems.forEach((it) => it.dispose()) },
    vscode.commands.registerCommand('claudeUsage.refresh', () => {
      if (sim?.endsAt) return stopPreview();
      if (sim) sim.start = Date.now(); // restart the development simulation
      return fetchUsage(true);
    }),
    vscode.commands.registerCommand('claudeUsage.preview', startPreview),
    vscode.commands.registerCommand('claudeUsage.chooseBarStyle', chooseBarStyle),
    vscode.commands.registerCommand(SHOW_ERROR_COMMAND, showLastError),
    vscode.window.registerWebviewViewProvider('claudeUsage.view', {
      resolveWebviewView(v) {
        view = v;
        v.webview.options = {
          enableScripts: true,
          localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'dist')],
        };
        v.webview.html = viewPage(v.webview);
        v.webview.onDidReceiveMessage((m: { command?: string; timeZone?: unknown }) => {
          if (m?.command === 'showLastError') void showLastError();
          else if (m?.command === 'timeZone') onReportedTimeZone(m.timeZone);
        });
        v.onDidDispose(() => {
          view = undefined;
        });
        v.onDidChangeVisibility(() => v.visible && render());
        setTimeout(render, 50);
      },
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      // Only the binary changes what /usage returns; other settings change the display.
      if (e.affectsConfiguration('claudeUsage.claudePath')) {
        void fetchUsage(true);
      } else if (e.affectsConfiguration('claudeUsage')) {
        // An item's side and priority are fixed at creation: move the items by recreating them.
        if (
          e.affectsConfiguration('claudeUsage.statusBar.alignment') ||
          e.affectsConfiguration('claudeUsage.statusBar.priority')
        )
          createStatusItems();
        render();
      }
    }),
    {
      dispose: () => {
        clearInterval(pollTimer);
        clearInterval(tickTimer);
        unwatch?.();
      },
    },
  );

  openShared();
  startTicking();
  schedule();
  // Not forced: a window opened soon after another one reuses its usage.
  void fetchUsage();
}

export function deactivate(): void {}

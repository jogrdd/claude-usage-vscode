// Claude Usage — usage % vs elapsed-time % for the 5h and weekly windows.
import * as vscode from 'vscode';
import { execFile, spawn } from 'node:child_process';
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
  fmtWait,
  shownStates,
  simulationStep,
  textBar,
  windowState,
  withoutPastExceptions,
} from './usage';
import type { Level, StatusParts, Thresholds, UsageData, WindowKey } from './usage';
import { SharedCache, sharedFetch, shownError } from './sharedCache';
import type { SharedState, WindowFetches } from './sharedCache';
import { DEBUG_LOG_ARG, UsageRequester } from './cliUsage';
import type { Attempt, ClaudeRun } from './cliUsage';
import { alertCodes, checkFormat, formatReport, newIssueUrl, reportedUrl } from './formatCheck';
import type { FormatCode, FormatReport } from './formatCheck';
import { entryLine, entryText, entryTime } from './requestLog';
import {
  DEFAULT_SETTINGS,
  answerDelay,
  proxyPollSeconds,
  readSettings,
  scenarioLabel,
  scenarioRun,
  settingsFile,
  writeSettings,
} from './testProxy';
import { registerTestProxyCommands } from './testProxyCommands';
import {
  FORMAT_COMMANDS,
  SHOW_ERROR_COMMAND,
  SHOW_ERROR_LINK,
  formatItem,
  mdText,
  statusItem,
} from './statusBar';
import type { ItemContext } from './statusBar';
import { GLIDE_TIMING } from './glide';
import { viewDesign } from './view';
import type { ViewMessage } from './view';
import { daysTimeZone, isTimeZone, weekCalendar } from './weekDays';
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
/** How often the preview moves its usage: the view's bars take as long to glide to each step. */
const PREVIEW_TICK_MS = GLIDE_TIMING.duration;
/** Seconds per 5-hour window in the preview; the weekly window takes twice as long. */
const PREVIEW_PERIOD_MS = 30_000;
/**
 * globalState key of the time zone the view last reported: the VS Code UI's, which the extension
 * host cannot read (UTC in most containers). Kept across restarts for the status bar.
 */
const REPORTED_ZONE_KEY = 'reportedTimeZone';

let ctx: vscode.ExtensionContext;
let statusItems: vscode.StatusBarItem[] = [];
/** Says that Claude Code changed what it prints; hidden otherwise. */
let formatStatus: vscode.StatusBarItem | undefined;
let view: vscode.WebviewView | undefined;
let lastData: UsageData | null = null;
/** When each window of lastData was read. */
let lastFetched: WindowFetches = {};
/** The windows whose reset time had passed in the answer, so their usage was not updated. */
let lastResetPassed: WindowKey[] = [];
let pollTimer: NodeJS.Timeout | undefined;
let tickTimer: NodeJS.Timeout | undefined;
/** Shared with the other windows; set by openShared() at activation. */
let shared!: SharedCache;
/** Stops watching the shared file. */
let unwatch: (() => void) | undefined;
/** Last state this window wrote or read, used when the shared file is missing. */
let lastState: SharedState | null = null;
/** Fake data shown instead of the real usage (claudeUsage.preview), until it ends by itself. */
interface Preview {
  start: number;
  /** When it ends and the real usage comes back. */
  endsAt: number;
}
let preview: Preview | undefined;
/** Bar style shown while the user browses the styles, before they pick one. */
let barStyleTrial: string | undefined;
/**
 * In the Extension Development Host, every /usage call goes to the test proxy, which answers
 * with the scenario chosen through its commands (src/testProxy.ts) instead of running `claude`.
 */
let proxyOn = false;
/** Requests the usage from `claude`, or from the test proxy; built at activation. */
let requester: UsageRequester;
/** The last reset of the testing environment this window started over from. */
let knownResetAt: string | null = null;
/** Past date exceptions are being removed from the settings: the next removal waits for it. */
let removing = false;

// ---------- helpers ----------
const cfg = <T>(k: string): T | undefined =>
  vscode.workspace.getConfiguration('claudeUsage').get<T>(k);

/** Claude Code's config folder, where it keeps the login that /usage uses. */
function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

interface ClaudeBinary {
  bin: string;
  /** The version of the Claude Code extension that ships it; absent when it comes from elsewhere. */
  version?: string;
  /** The Claude Code extension is installed, without the binary where it is expected. */
  missing?: boolean;
}

/**
 * The `claude` binary: the one set in the settings, else the one the Claude Code extension
 * ships, else whichever `claude` is on the PATH.
 */
function claudeBinary(): ClaudeBinary {
  const configured = cfg<string>('claudePath')?.trim();
  if (configured) return { bin: configured.replace(/^~(?=$|[\\/])/, os.homedir()) };
  const ext = vscode.extensions.getExtension(CLAUDE_CODE_EXTENSION);
  if (!ext) return { bin: 'claude' };
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const bin = path.join(ext.extensionPath, 'resources', 'native-binary', exe);
  if (!fs.existsSync(bin)) return { bin: 'claude', missing: true };
  return { bin, version: (ext.packageJSON as { version?: string }).version };
}

/** The version `bin` gives; null if it gives none. */
function askVersion(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 5000, windowsHide: true }, (_, stdout) =>
      resolve(/^\d+\.\d+\.\d+\S*/.exec(stdout)?.[0] ?? null),
    );
  });
}

/** Asks Claude Code for the usage, and checks that it still prints what the extension reads. */
async function attemptUsage(): Promise<Attempt> {
  const { bin, version, missing } = claudeBinary();
  const attempt = await requester.attempt(bin);
  let known = version ?? null;
  let format = checkFormat(attempt, known, missing);
  // The version matters only when something is amiss: a `claude` from elsewhere is then asked,
  // unless it does not run or the test proxy answers in its place. Without the debug log, the
  // check needs the version to tell.
  const amiss = format.issues.length > 0 || !attempt.command.includes(DEBUG_LOG_ARG);
  if (!known && amiss && attempt.run && !proxyOn) {
    known = await askVersion(bin);
    format = checkFormat(attempt, known, missing);
  }
  return { ...attempt, format };
}

function notFoundMessage(bin: string): string {
  return `Claude Code not found${bin === 'claude' ? ' on the PATH' : ` at ${bin}`}. Install it, or set claudeUsage.claudePath.`;
}

/** Runs `claude` with `args`, `input` on its standard input; rejects only if it cannot be started. */
function runClaudeUsage(bin: string, args: readonly string[], input?: string): Promise<ClaudeRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: os.homedir(),
      stdio: 'pipe',
      timeout: USAGE_TIMEOUT_MS,
      windowsHide: true,
    });
    // Claude Code may stop before it reads its input, such as when it refuses an option.
    child.stdin.on('error', () => undefined);
    // Closed at once, even without input: otherwise claude waits 3 s for some.
    child.stdin.end(input && `${input}\n`);
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => (out += s));
    child.stderr.setEncoding('utf8').on('data', (s: string) => (err += s));
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        new Error(
          e.code === 'ENOENT' ? notFoundMessage(bin) : `Cannot run Claude Code: ${e.message}`,
        ),
      ),
    );
    child.on('close', (code, signal) =>
      resolve({ code, signal, stdout: out, stderr: err, endedAt: Date.now() }),
    );
  });
}

/**
 * The shared folder of the Extension Development Host, apart from the installed extension's.
 * The test proxy keeps its settings there and reads the custom scenario's files from it.
 */
function devDir(): string {
  return path.join(ctx.globalStorageUri.fsPath, 'development');
}

/** Answers as runClaudeUsage does, with the test proxy's scenario. */
async function runTestProxy(
  bin: string,
  args: readonly string[],
  input?: string,
): Promise<ClaudeRun> {
  const settings = readSettings(devDir());
  const { scenario } = settings;
  if (scenario === 'passthrough') return runClaudeUsage(bin, args, input);
  const callAt = Date.now();
  await new Promise((resolve) => setTimeout(resolve, answerDelay(Math.random())));
  if (scenario === 'notFound') throw new Error(notFoundMessage(bin));
  // Claude Code prints its times in the zone of the extension host, whose environment it gets.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const withDebugLog = args.includes(DEBUG_LOG_ARG);
  const run = scenarioRun(scenario, settings, callAt, zone, devDir(), withDebugLog, !!input);
  return { ...run, endedAt: Date.now() };
}

/** Runs every window through one simulated cycle, then shows the real usage again. */
function startPreview(): void {
  const start = Date.now();
  // Window i takes (i + 1) periods: the preview lasts until the slowest one has reset.
  preview = { start, endsAt: start + PREVIEW_PERIOD_MS * WINDOWS.length };
  startTicking();
  render();
}

function stopPreview(): void {
  preview = undefined;
  startTicking();
  if (lastData) render();
  else void fetchUsage(true);
}

/** The time between usage requests: the test proxy's, except in passthrough, else the setting's. */
function pollMs(): number {
  const proxySeconds = proxyOn ? proxyPollSeconds(readSettings(devDir())) : null;
  return (proxySeconds ?? Math.max(30, cfg<number>('pollSeconds') || 300)) * 1000;
}

function readState(): SharedState | null {
  return shared.read() ?? lastState;
}

function adopt(state: SharedState): void {
  lastState = state;
  lastData = state.data;
  lastFetched = state.fetched;
  lastResetPassed = state.resetPassed;
}

/**
 * Brings the usage up to date. All windows share the result: the request is made only when
 * the shared state is older than the poll interval (FORCED_MIN_AGE_MS when forced), and only
 * by the window that takes the lock. The others get the result when the state file changes.
 */
async function fetchUsage(force = false): Promise<void> {
  const baseMs = pollMs();
  const minAgeMs = force ? FORCED_MIN_AGE_MS : baseMs;
  const host = { readState, attempt: attemptUsage };
  const state = await sharedFetch(shared, host, { force, minAgeMs, baseMs, now: Date.now() });
  if (!state) return;
  adopt(state);
  render();
}

/** Shows at once what another window received. */
function onSharedChange(): void {
  const state = shared.read();
  if (!state) return;
  adopt(state);
  render();
}

/** Forgets the usage and the error, and reads the usage again, as at activation. */
function startOver(): void {
  openShared();
  lastState = null;
  lastData = null;
  lastFetched = {};
  lastResetPassed = [];
  render();
  void fetchUsage();
}

/**
 * Deletes the files the extension wrote in the development host's folder, not the custom
 * scenario's, restores the proxy's defaults, and starts over. The other windows start over
 * when they see the new reset time in the proxy's settings.
 */
function resetTestingEnvironment(): void {
  shared.clear();
  knownResetAt = new Date().toISOString();
  writeSettings(devDir(), { ...DEFAULT_SETTINGS, resetAt: knownResetAt });
  startOver();
}

/** Shows the scenario chosen in any window, and starts over after a reset in another one. */
function onProxySettingsChange(): void {
  const { resetAt } = readSettings(devDir());
  if (resetAt === knownResetAt) return render();
  knownResetAt = resetAt;
  startOver();
}

function thresholds(): Thresholds {
  return {
    yellow: cfg<number>('yellowThreshold') ?? DEFAULT_THRESHOLDS.yellow,
    red: cfg<number>('redThreshold') ?? DEFAULT_THRESHOLDS.red,
    base: cfg<Thresholds['base']>('thresholdBase') === 'total' ? 'total' : 'remaining',
  };
}

/** The day weights, hours and date exceptions, in the time zone the settings or the view give. */
function calendar(): WeekCalendar {
  return weekCalendar(
    cfg('dayWeights'),
    cfg('dayHours'),
    cfg('dateExceptions'),
    daysTimeZone(
      cfg('timeZone'),
      ctx.globalState.get(REPORTED_ZONE_KEY),
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    ),
  );
}

/**
 * Removes from the settings the date exceptions whose dates are all before the current weekly
 * window and 5-hour session, in each file that holds them, on its own value. Nothing is removed
 * while the weekly window is unknown, during the preview, or while a removal is being written. A
 * write that fails, such as to a read-only file, leaves the rows for the next try.
 */
async function removePastExceptions(): Promise<void> {
  if (preview || removing) return;
  const config = vscode.workspace.getConfiguration('claudeUsage');
  const values = config.inspect('dateExceptions');
  if (!values) return;
  // In a remote window, VS Code writes the user's settings to the remote file when it holds the
  // setting, while globalValue merges it with the local one. VS Code 1.97 and later give the
  // remote file's own value as globalRemoteValue, which their typings lack; before, the user's
  // files are left alone there. A folder's file of a multi-root workspace does not apply this
  // setting: its rows stay until that folder is opened on its own.
  const files: [vscode.ConfigurationTarget, unknown][] = [];
  if ('globalRemoteValue' in values || !vscode.env.remoteName)
    files.push([
      vscode.ConfigurationTarget.Global,
      (values as { globalRemoteValue?: unknown }).globalRemoteValue ?? values.globalValue,
    ]);
  files.push([vscode.ConfigurationTarget.Workspace, values.workspaceValue]);
  const timeZone = calendar().timeZone;
  removing = true;
  try {
    for (const [target, value] of files) {
      const kept = withoutPastExceptions(value, lastData, Date.now(), timeZone);
      if (!kept) continue;
      const table = Object.keys(kept).length ? kept : undefined;
      await config.update('dateExceptions', table, target).then(undefined, () => undefined);
    }
  } finally {
    removing = false;
  }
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
/** A tooltip whose links may run only the commands that show the error or report a change. */
function tooltip(markdown: string): vscode.MarkdownString {
  const md = new vscode.MarkdownString(markdown);
  md.isTrusted = { enabledCommands: [SHOW_ERROR_COMMAND, ...Object.values(FORMAT_COMMANDS)] };
  return md;
}

/** Opens what Claude Code printed the last time the usage could not be read. */
async function showLastError(): Promise<void> {
  const file = shared.errorFile;
  if (!fs.existsSync(file)) {
    void vscode.window.showInformationMessage('Claude Usage: no failure recorded.');
    return;
  }
  await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
}

/** Scheme of the read-only documents that show an entry of the request log. */
const LOG_SCHEME = 'claude-usage-log';
/** Text of the log documents opened, by URI. */
const logTexts = new Map<string, string>();

/** Lists the last requests, newest first, and opens the one picked. */
async function showRequestLog(): Promise<void> {
  const entries = shared.log.list();
  if (!entries.length) {
    void vscode.window.showInformationMessage('Claude Usage: no request recorded.');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    entries.map((entry) => ({ label: entryLine(entry), entry })),
    { title: 'Claude Usage: last requests, newest first (times in UTC)' },
  );
  if (!picked) return;
  const time = new Date(entryTime(picked.entry)).toISOString();
  const uri = vscode.Uri.from({ scheme: LOG_SCHEME, path: `/Request ${time}.txt` });
  logTexts.set(uri.toString(), entryText(picked.entry));
  await vscode.window.showTextDocument(uri, { preview: true });
}

/** The address of the project's issues. */
function issuesUrl(): string {
  return (ctx.extension.packageJSON as { bugs: { url: string } }).bugs.url;
}

/** What the format alert is about; empty when it does not show. */
function shownFormatCodes(): FormatCode[] {
  const codes = alertCodes(lastState?.format);
  return codes.length && !shared.ignoresFormat(lastState?.format?.version ?? null) ? codes : [];
}

/**
 * The report about what the extension cannot read, seen in the last request that shows it, else
 * in the last one: the user may also report what was not detected.
 */
async function currentReport(): Promise<FormatReport> {
  const codes = alertCodes(lastState?.format);
  const runs = shared.log.list().filter((e) => e.type === 'run');
  const { bin, version: shipped } = claudeBinary();
  const version = lastState?.format?.version ?? shipped ?? (proxyOn ? null : await askVersion(bin));
  const shows = runs.find((run) =>
    checkFormat(run, version).issues.some(({ code }) => codes.includes(code)),
  );
  return formatReport(codes, shows ?? runs[0] ?? null, {
    extensionVersion: (ctx.extension.packageJSON as { version: string }).version,
    claudeVersion: version,
    vscodeVersion: vscode.version,
    system: `${process.platform} ${process.arch}${vscode.env.remoteName ? ` (${vscode.env.remoteName})` : ''}`,
    home: os.homedir(),
    userName: os.userInfo().username,
  });
}

/** Opens GitHub's new issue page, filled with the report: the user reads it, then sends it. */
async function reportFormatChange(): Promise<void> {
  const url = newIssueUrl(issuesUrl(), await currentReport());
  // As a Uri, VS Code would encode the address again, and GitHub would misread it: its openExternal
  // also takes a string, which it leaves as is.
  const opened = await vscode.env.openExternal(url as unknown as vscode.Uri);
  if (!opened) await copyFormatReport();
}

/** Shows the report as it would be sent. */
async function viewFormatReport(): Promise<void> {
  const { title, body } = await currentReport();
  const uri = vscode.Uri.from({
    scheme: LOG_SCHEME,
    path: `/Report ${new Date().toISOString()}.md`,
  });
  logTexts.set(uri.toString(), `# ${title}\n\n${body}`);
  await vscode.window.showTextDocument(uri, { preview: true });
}

async function copyFormatReport(): Promise<void> {
  const { title, body } = await currentReport();
  await vscode.env.clipboard.writeText(`${title}\n\n${body}`);
  const open = 'Open GitHub issues';
  const chosen = await vscode.window.showInformationMessage(
    'Claude Usage: report copied. Paste it in a new GitHub issue.',
    open,
  );
  if (chosen === open) await vscode.env.openExternal(vscode.Uri.parse(`${issuesUrl()}/new`));
}

/** Hides the format alert in every window until Claude Code has another version. */
function ignoreFormatChange(): void {
  shared.ignoreFormat(lastState?.format?.version ?? null);
  render();
}

/** Offers what the alert's tooltip does, for the keyboard and for what was not detected. */
async function formatChangeMenu(): Promise<void> {
  const items: (vscode.QuickPickItem & { run: () => void | Promise<void> })[] = [
    {
      label: '$(github) Report on GitHub',
      detail: 'Opens a filled issue to review and send',
      run: reportFormatChange,
    },
    { label: '$(eye) View the report', detail: 'Shows what would be sent', run: viewFormatReport },
    {
      label: '$(copy) Copy the report',
      detail: 'To paste it in an issue yourself',
      run: copyFormatReport,
    },
    ...(shownFormatCodes().length
      ? [
          {
            label: '$(bell-slash) Ignore for this version',
            detail: 'Until Claude Code is updated',
            run: ignoreFormatChange,
          },
        ]
      : []),
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Claude Usage: report a change in what Claude Code prints',
  });
  await picked?.run();
}

/** Shows the format alert, or hides it when there is none or while the preview runs. */
function renderFormatAlert(): void {
  const codes = preview ? [] : shownFormatCodes();
  if (!codes.length) return formatStatus?.hide();
  const content = formatItem(codes, lastState?.format?.version ?? null, reportedUrl(issuesUrl()));
  if (!formatStatus) return;
  formatStatus.text = content.text;
  formatStatus.tooltip = tooltip(content.tooltip);
  formatStatus.show();
}

/** The error, with the time left before the next request while the pause after failures lasts. */
function errorText(now = Date.now()): string | null {
  const error = lastState && shownError(lastState);
  if (!lastState || !error) return null;
  const wait = lastState.backoffUntil - now;
  return wait > 0 ? `${error} Retrying in ${fmtWait(wait)}.` : error;
}

function render(): void {
  if (preview && Date.now() >= preview.endsAt) return stopPreview();
  const limits = thresholds();
  const days = calendar();
  const parts = statusParts();
  const style = barStyle(barStyleTrial ?? cfg<string>('statusBar.barStyle'));
  const now = Date.now();
  const step = preview && simulationStep(now - preview.start, PREVIEW_PERIOD_MS, preview.start);
  const error = step ? null : errorText(now);
  const { states, placeholder } = shownStates(
    WINDOWS.map((w) =>
      step
        ? windowState(w, step.data, null, false, limits, days, step.clock[w.key])
        : windowState(
            w,
            lastData,
            lastFetched[w.key] ?? null,
            lastResetPassed.includes(w.key),
            limits,
            days,
            now,
          ),
    ),
    cfg<boolean>('hideUnstartedSession') ?? false,
  );
  const shown: ItemContext = {
    parts,
    style,
    error,
    source: preview ? `preview, ${Math.ceil((preview.endsAt - Date.now()) / 1000)} s left` : null,
    click: preview ? 'end the preview' : 'refresh',
    beaker: !!preview || proxyOn,
    proxyLine: proxyOn
      ? `\n\nTest proxy: ${mdText(scenarioLabel(readSettings(devDir()).scenario))}`
      : '',
    now,
  };

  states.forEach((st, i) => {
    const item = statusItems[i];
    if (!st) {
      // While the 5-hour session has no data, its item shows the loading or warning placeholder.
      if (i === 0 && placeholder) {
        const beaker = shown.beaker ? '$(beaker) ' : '';
        item.text = `${beaker}${error ? '$(warning)' : '$(sync~spin)'} Claude usage`;
        item.color = undefined;
        item.tooltip = tooltip(
          (error ? `⚠ ${mdText(error)}\n\n${SHOW_ERROR_LINK}` : 'Loading…') + shown.proxyLine,
        );
        item.show();
      } else item.hide();
      return;
    }
    const content = statusItem(st, shown);
    item.text = content.text;
    const color = LEVEL_COLOR[st.level];
    item.color = color ? new vscode.ThemeColor(color) : undefined;
    item.tooltip = tooltip(content.tooltip);
    item.show();
  });

  renderFormatAlert();

  if (view)
    void view.webview.postMessage({
      design: viewDesign(cfg('view.design')),
      states,
      error,
      source: shown.source || fetchedSource(null),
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
  /* A track's positions, typed as percentages so that src/webview.ts can animate them. */
  @property --used { syntax: '<percentage>'; inherits: true; initial-value: 0%; }
  @property --time { syntax: '<percentage>'; inherits: true; initial-value: 0%; }
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 6px 4px; }
  .row { margin-bottom: 12px; }
  .head { display: flex; align-items: baseline; white-space: nowrap; margin-bottom: 4px; }
  .title { flex: none; font-weight: 600; }
  /* Takes the room the name and the numbers leave, centered, cut with an ellipsis down to nothing. */
  .when { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; text-align: center; padding: 0 8px; opacity: .75; font-size: .92em; }
  .nums { flex: none; font-variant-numeric: tabular-nums; }
  .track { position: relative; height: 12px; border-radius: 3px; background: var(--vscode-editorWidget-border, rgba(128,128,128,.25)); overflow: visible; }
  .fill { position: absolute; inset: 0 auto 0 0; width: var(--used); border-radius: 3px; }
  /* The layers drawn twice over a track, each copy cut to its part: empty, or under the fill. */
  .off-fill { clip-path: inset(0 0 0 var(--used)); }
  .on-fill { clip-path: inset(0 calc(100% - var(--used)) 0 0); }
  .under { background: var(--vscode-foreground); }
  .ok   { background: var(--vscode-charts-green); }
  .warn { background: var(--vscode-charts-yellow); }
  .bad  { background: var(--vscode-charts-red); }
  /* The segment boundaries and the labels over the fill take the color of the view's background. */
  .track { --bg: var(--vscode-sideBar-background, var(--vscode-editor-background)); }
  .segments, .gaps, .labels { position: absolute; inset: 0; pointer-events: none; }
  /* No boundary in the track's rounded ends: one there, such as after the last minute of a day
     when the week resets at 23:59, would cut the corner of the fill. */
  .segments { clip-path: inset(0 3px); }
  .segments i, .gaps i { position: absolute; top: 0; bottom: 0; width: 1px; margin-left: -.5px; background: var(--bg); }
  /* A gap between two blocks of work hours of a day: a day boundary cut to two ticks at the track's
     edges, so it leaves the labels clear. */
  .segments i.gap { background: linear-gradient(var(--bg) 1px, transparent 1px calc(100% - 1px), var(--bg) calc(100% - 1px)); }
  /* Over the empty part of the track, where the gaps to come matter most, a fainter line joins the
     ticks, which keep their full color. */
  .gaps i { background: linear-gradient(var(--bg) 2px, color-mix(in srgb, var(--bg) 30%, transparent) 2px calc(100% - 2px), var(--bg) calc(100% - 2px)); }
  /* The time that does not count: thin stripes, cut to the track's rounded ends; of the text's
     color over the empty part of the track, of the view's background over the fill. */
  .off-hours { position: absolute; inset: 0; border-radius: 3px; overflow: hidden; pointer-events: none; }
  .off-hours.off-fill { --stripe: var(--vscode-foreground); opacity: .5; }
  .off-hours.on-fill { --stripe: var(--bg); opacity: .3; }
  /* One diagonal per 4 px tile, the tiles anchored to the window: every stripe falls on the pixels
     the same way, and the parts of one bar share the stripes. */
  .off-hours i { position: absolute; top: 0; bottom: 0; background: linear-gradient(-45deg, var(--stripe) .5px, transparent .5px calc(50% - .5px), var(--stripe) calc(50% - .5px) calc(50% + .5px), transparent calc(50% + .5px) calc(100% - .5px), var(--stripe) calc(100% - .5px)) 0 0 / 4px 4px fixed; }
  .labels span { position: absolute; top: 0; bottom: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; container: segment / inline-size; }
  .labels b { font-weight: normal; font-size: 9px; line-height: 1; opacity: .8; }
  .off-fill b { color: var(--vscode-foreground); }
  .on-fill b { color: var(--bg); }
  /* On a hatched bar, the stripes have the text's color: the labels over the empty part of the
     track go further, to the opposite of the view's background, pushed to white or black. */
  .off-hours ~ .labels.off-fill b { color: var(--bg); filter: invert(1) contrast(4); }
  /* A segment too narrow for its label shows none. */
  @container segment (max-width: 15.98px) { .labels b { display: none; } }
  .mark { position: absolute; top: -3px; bottom: -3px; left: var(--time); width: 2px; margin-left: -1px; background: var(--vscode-foreground); }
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
/**
 * Elapsed-time % moves without network; in a preview, the usage moves too. Out of the preview,
 * each tick also removes the date exceptions that became past.
 */
function startTicking(): void {
  clearInterval(tickTimer);
  tickTimer = setInterval(
    () => {
      render();
      void removePastExceptions();
    },
    preview ? PREVIEW_TICK_MS : TICK_MS,
  );
}

/**
 * Opens the shared state in Claude Code's config folder, so that every window using the same
 * Claude login shares it, including windows of dev containers that mount the same Claude config
 * volume. Without that folder, uses the extension's storage, which only the windows of one
 * machine or container share. The development host uses a folder of its own.
 */
function openShared(): void {
  unwatch?.();
  const config = claudeConfigDir();
  const dir = proxyOn
    ? devDir()
    : fs.existsSync(config)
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
  formatStatus?.dispose();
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
  formatStatus = vscode.window.createStatusBarItem(
    `claudeUsage.format.${side}.${priority}`,
    alignment,
    priority + 0.05,
  );
  formatStatus.name = 'Claude Usage (format change)';
  formatStatus.command = FORMAT_COMMANDS.menu;
  formatStatus.color = new vscode.ThemeColor('charts.red');
}

export function activate(context: vscode.ExtensionContext): void {
  ctx = context;
  proxyOn = context.extensionMode === vscode.ExtensionMode.Development;
  requester = new UsageRequester(proxyOn ? runTestProxy : runClaudeUsage);
  createStatusItems();

  context.subscriptions.push(
    { dispose: () => statusItems.forEach((it) => it.dispose()) },
    { dispose: () => formatStatus?.dispose() },
    vscode.commands.registerCommand('claudeUsage.refresh', () => {
      if (preview) return stopPreview();
      return fetchUsage(true);
    }),
    vscode.commands.registerCommand('claudeUsage.preview', startPreview),
    vscode.commands.registerCommand('claudeUsage.chooseBarStyle', chooseBarStyle),
    vscode.commands.registerCommand(SHOW_ERROR_COMMAND, showLastError),
    vscode.commands.registerCommand('claudeUsage.showRequestLog', showRequestLog),
    vscode.commands.registerCommand(FORMAT_COMMANDS.menu, formatChangeMenu),
    vscode.commands.registerCommand(FORMAT_COMMANDS.report, reportFormatChange),
    vscode.commands.registerCommand(FORMAT_COMMANDS.view, viewFormatReport),
    vscode.commands.registerCommand(FORMAT_COMMANDS.copy, copyFormatReport),
    vscode.commands.registerCommand(FORMAT_COMMANDS.ignore, ignoreFormatChange),
    vscode.workspace.registerTextDocumentContentProvider(LOG_SCHEME, {
      provideTextDocumentContent: (uri) => logTexts.get(uri.toString()) ?? '',
    }),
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
        void removePastExceptions();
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

  if (proxyOn) {
    // Lists the proxy's commands in the Command Palette.
    void vscode.commands.executeCommand('setContext', 'claudeUsage.testProxy', true);
    knownResetAt = readSettings(devDir()).resetAt;
    const file = settingsFile(devDir());
    fs.watchFile(file, { interval: 2000 }, onProxySettingsChange);
    context.subscriptions.push(
      { dispose: () => fs.unwatchFile(file) },
      ...registerTestProxyCommands({
        dir: devDir(),
        zone: () => calendar().timeZone,
        changed: render,
        reset: resetTestingEnvironment,
      }),
    );
  }

  openShared();
  startTicking();
  schedule();
  // Not forced: a window opened soon after another one reuses its usage.
  void fetchUsage();
}

export function deactivate(): void {}

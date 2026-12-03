// Claude Usage Bars — usage % vs elapsed-time % for the 5h and weekly windows.
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BAR_STYLES,
  DEFAULT_STATUS_PARTS,
  DEFAULT_THRESHOLDS,
  WINDOWS,
  barStyle,
  fmtRemain,
  simulatedUsage,
  statusText,
  textBar,
  windowState,
} from './usage';
import type { Level, StatusParts, Thresholds, UsageData, WindowState } from './usage';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const SECRET_KEY = 'claudeUsage.manualToken';
const TICK_MS = 30_000;
/** Set by the "Run Extension (simulated usage)" launch config: seconds per simulated window. */
const SIM_ENV = 'CLAUDE_USAGE_SIMULATE';
const SIM_TICK_MS = 1000;
/** Seconds per 5-hour window in the preview; the weekly window takes twice as long. */
const PREVIEW_PERIOD_MS = 30_000;

let ctx: vscode.ExtensionContext;
let statusItems: vscode.StatusBarItem[] = [];
let view: vscode.WebviewView | undefined;
let lastData: UsageData | null = null;
let lastError: string | null = null;
let lastFetch = 0;
let pollTimer: NodeJS.Timeout | undefined;
let tickTimer: NodeJS.Timeout | undefined;
let backoffUntil = 0;
/**
 * Fake data shown instead of the real usage: a preview (claudeUsage.preview), which ends by
 * itself, or the endless simulation of the development host (CLAUDE_USAGE_SIMULATE).
 */
interface Simulation {
  start: number;
  periodMs: number;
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

function credentialsPath(): string {
  const p = cfg<string>('credentialsPath');
  if (p) return p.replace(/^~(?=$|\/)/, os.homedir());
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(dir, '.credentials.json');
}

interface ClaudeAiOauth {
  accessToken?: string;
  expiresAt?: number;
}

async function getToken(): Promise<{ token: string; source: string }> {
  const manual = await ctx.secrets.get(SECRET_KEY);
  if (manual) return { token: manual, source: 'manual token' };
  const file = credentialsPath();
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error(
      `No credentials at ${file}. Log in to Claude Code (in this ${vscode.env.remoteName ? 'container' : 'machine'}) or set a token manually.`,
    );
  }
  let o: ClaudeAiOauth | undefined;
  try {
    o = (JSON.parse(raw) as { claudeAiOauth?: ClaudeAiOauth }).claudeAiOauth;
  } catch {
    throw new Error(`Cannot parse ${file}.`);
  }
  if (!o || !o.accessToken)
    throw new Error(`No claude.ai login in ${file} (API key login has no plan limits).`);
  if (o.expiresAt && o.expiresAt < Date.now())
    throw new Error('OAuth token expired. Send any message in Claude Code to refresh it.');
  return { token: o.accessToken, source: file };
}

/** Simulation settings from the environment, only in the Extension Development Host. */
function devSimulation(context: vscode.ExtensionContext): Simulation | undefined {
  const v = process.env[SIM_ENV];
  if (!v || context.extensionMode === vscode.ExtensionMode.Production) return undefined;
  const seconds = Number(v) > 0 ? Number(v) : 30;
  return { start: Date.now(), periodMs: seconds * 1000 };
}

/** Runs every window through one simulated cycle, then shows the real usage again. */
function startPreview(): void {
  const start = Date.now();
  // Window i takes (i + 1) periods: the preview lasts until the slowest one has reset.
  sim = { start, periodMs: PREVIEW_PERIOD_MS, endsAt: start + PREVIEW_PERIOD_MS * WINDOWS.length };
  startTicking();
  render();
}

function stopPreview(): void {
  sim = devSim;
  startTicking();
  if (lastData) render();
  else void fetchUsage(true);
}

async function fetchUsage(force = false): Promise<void> {
  // The development simulation never calls the endpoint, even during a preview;
  // in normal use a preview lets it run underneath.
  if (devSim) return render();
  if (!force && Date.now() < backoffUntil) return;
  try {
    const { token } = await getToken();
    const res = await fetch(USAGE_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401)
      throw new Error('Token rejected (401). Send a message in Claude Code to refresh it.');
    if (res.status === 403) throw new Error('Forbidden (403): this login cannot read plan usage.');
    if (res.status === 429) {
      backoffUntil = Date.now() + 5 * 60_000;
      throw new Error('Rate limited (429), retrying in 5 min.');
    }
    if (!res.ok) throw new Error(`Usage request failed: HTTP ${res.status}`);
    lastData = (await res.json()) as UsageData;
    lastError = null;
    lastFetch = Date.now();
  } catch (e) {
    const err = e as Error;
    lastError = err.name === 'TimeoutError' ? 'Usage request timed out.' : err.message;
  }
  render();
}

function thresholds(): Thresholds {
  return {
    yellow: cfg<number>('yellowThreshold') ?? DEFAULT_THRESHOLDS.yellow,
    red: cfg<number>('redThreshold') ?? DEFAULT_THRESHOLDS.red,
    base: cfg<Thresholds['base']>('thresholdBase') === 'total' ? 'total' : 'remaining',
  };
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
    label: `${textBar({ used: 62, time: 40 }, style)}   ${textBar({ used: 35, time: 70 }, style)}`,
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

/** Message posted to the webview on every render. */
interface ViewMessage {
  states: (WindowState | null)[];
  error: string | null;
  /** Where the data comes from, e.g. "fetched 14:02:10". */
  source: string;
}

// ---------- rendering ----------
function render(): void {
  if (sim?.endsAt && Date.now() >= sim.endsAt) return stopPreview();
  const limits = thresholds();
  const parts = statusParts();
  const style = barStyle(barStyleTrial ?? cfg<string>('statusBar.barStyle'));
  const data = sim ? simulatedUsage(Date.now() - sim.start, sim.periodMs) : lastData;
  const error = sim ? null : lastError;
  const states = WINDOWS.map((w) => windowState(w, data, limits));
  const source = sim?.endsAt
    ? `preview, ${Math.ceil((sim.endsAt - Date.now()) / 1000)} s left`
    : sim
      ? 'simulated data'
      : `fetched ${lastFetch ? new Date(lastFetch).toLocaleTimeString() : 'never'}`;
  const click = sim?.endsAt ? 'end the preview' : sim ? 'restart' : 'refresh';

  states.forEach((st, i) => {
    const item = statusItems[i];
    if (!st) {
      item.text = i === 0 ? (error ? '$(warning) Claude usage' : '$(sync~spin) Claude usage') : '';
      item.color = undefined;
      if (i === 0) {
        item.tooltip = error || 'Loading…';
        item.show();
      } else item.hide();
      return;
    }
    const t = st.time == null ? '—' : `${Math.round(st.time)}%`;
    item.text = `${sim ? '$(beaker) ' : ''}${statusText(st, parts, style)}`;
    const color = LEVEL_COLOR[st.level];
    item.color = color ? new vscode.ThemeColor(color) : undefined;
    const pace =
      st.time == null
        ? '—'
        : (st.used - st.time >= 0 ? '+' : '') + (st.used - st.time).toFixed(0) + ' pts';
    item.tooltip = new vscode.MarkdownString(
      `**Claude ${st.label === '5h' ? '5-hour session' : 'weekly'} limit**\n\n` +
        `- Usage: **${st.used.toFixed(1)}%**\n` +
        `- Elapsed time: **${t}** (resets in ${fmtRemain(st.remain)})\n` +
        `- Pace: ${pace}\n\n` +
        `_${source[0].toUpperCase()}${source.slice(1)}${error ? ` · ⚠ ${error}` : ''}` +
        ` · click to ${click}_`,
    );
    item.show();
  });

  if (view) void view.webview.postMessage({ states, error, source } satisfies ViewMessage);
}

function viewHtml(): string {
  return /* html */ `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 6px 4px; }
  .row { margin-bottom: 14px; }
  .head { display: flex; justify-content: space-between; margin-bottom: 4px; }
  .title { font-weight: 600; }
  .nums { font-variant-numeric: tabular-nums; }
  .track { position: relative; height: 12px; border-radius: 3px; background: var(--vscode-editorWidget-border, rgba(128,128,128,.25)); overflow: visible; }
  .fill { position: absolute; inset: 0 auto 0 0; border-radius: 3px; }
  .under { background: var(--vscode-foreground); }
  .ok   { background: var(--vscode-charts-green); }
  .warn { background: var(--vscode-charts-yellow); }
  .bad  { background: var(--vscode-charts-red); }
  .mark { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; background: var(--vscode-foreground); }
  .sub { display: flex; justify-content: space-between; opacity: .75; margin-top: 3px; font-size: .92em; }
  .err { color: var(--vscode-errorForeground); margin-bottom: 10px; }
  .foot { opacity: .6; font-size: .85em; }
</style></head><body>
<div id="root">Loading…</div>
<script>
  const fmt = (s) => s == null ? '—' : s >= 86400 ? Math.floor(s/86400)+'d '+Math.floor(s%86400/3600)+'h'
    : Math.floor(s/3600)+'h '+String(Math.floor(s%3600/60)).padStart(2,'0')+'m';
  window.addEventListener('message', ({ data }) => {
    const { states, error, source } = data;
    let h = error ? '<div class="err">⚠ ' + error.replace(/</g,'&lt;') + '</div>' : '';
    for (const st of states) {
      if (!st) continue;
      const name = st.label === '5h' ? '5-hour session' : 'Weekly';
      const t = st.time == null ? '—' : Math.round(st.time) + '%';
      const pace = st.time == null ? '' : ((st.used - st.time >= 0 ? '+' : '') + Math.round(st.used - st.time) + ' pts');
      h += '<div class="row"><div class="head"><span class="title">' + name + '</span>'
        + '<span class="nums">' + Math.round(st.used) + '% used · ' + t + ' time</span></div>'
        + '<div class="track"><div class="fill ' + st.level + '" style="width:' + st.used + '%"></div>'
        + (st.time == null ? '' : '<div class="mark" style="left:' + st.time + '%"></div>') + '</div>'
        + '<div class="sub"><span>resets in ' + fmt(st.remain) + '</span><span>' + pace + '</span></div></div>';
    }
    h += '<div class="foot">Bar = usage · line = elapsed time · ' + source + '</div>';
    document.getElementById('root').innerHTML = h;
  });
</script></body></html>`;
}

// ---------- lifecycle ----------
/** Elapsed-time % moves without network; in a simulation, the usage moves too. */
function startTicking(): void {
  clearInterval(tickTimer);
  tickTimer = setInterval(render, sim ? SIM_TICK_MS : TICK_MS);
}

function schedule(): void {
  clearInterval(pollTimer);
  pollTimer = setInterval(
    () => void fetchUsage(),
    Math.max(30, cfg<number>('pollSeconds') || 120) * 1000,
  );
}

export function activate(context: vscode.ExtensionContext): void {
  ctx = context;
  devSim = devSimulation(context);
  sim = devSim;
  statusItems = [100.2, 100.1].map((prio) => {
    const it = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, prio);
    it.command = 'claudeUsage.refresh';
    context.subscriptions.push(it);
    return it;
  });

  context.subscriptions.push(
    vscode.commands.registerCommand('claudeUsage.refresh', () => {
      if (sim?.endsAt) return stopPreview();
      if (sim) sim.start = Date.now(); // restart the development simulation
      return fetchUsage(true);
    }),
    vscode.commands.registerCommand('claudeUsage.preview', startPreview),
    vscode.commands.registerCommand('claudeUsage.chooseBarStyle', chooseBarStyle),
    vscode.commands.registerCommand('claudeUsage.setToken', async () => {
      const t = await vscode.window.showInputBox({
        prompt: 'Claude OAuth access token (stored in VS Code secret storage)',
        password: true,
        ignoreFocusOut: true,
      });
      if (t) {
        await ctx.secrets.store(SECRET_KEY, t.trim());
        await fetchUsage(true);
      }
    }),
    vscode.commands.registerCommand('claudeUsage.clearToken', async () => {
      await ctx.secrets.delete(SECRET_KEY);
      await fetchUsage(true);
    }),
    vscode.window.registerWebviewViewProvider('claudeUsage.view', {
      resolveWebviewView(v) {
        view = v;
        v.webview.options = { enableScripts: true };
        v.webview.html = viewHtml();
        v.onDidDispose(() => {
          view = undefined;
        });
        v.onDidChangeVisibility(() => v.visible && render());
        setTimeout(render, 50);
      },
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('claudeUsage.pollSeconds')) schedule();
      // Only the credentials change what the server returns; other settings change the display.
      if (e.affectsConfiguration('claudeUsage.credentialsPath')) void fetchUsage(true);
      else if (e.affectsConfiguration('claudeUsage')) render();
    }),
    {
      dispose: () => {
        clearInterval(pollTimer);
        clearInterval(tickTimer);
      },
    },
  );

  // Refetch soon after Claude Code rewrites its credentials (token refresh / login).
  try {
    const f = credentialsPath();
    fs.watchFile(f, { interval: 10_000 }, () => setTimeout(() => void fetchUsage(true), 2000));
    context.subscriptions.push({ dispose: () => fs.unwatchFile(f) });
  } catch {
    /* ignore */
  }

  startTicking();
  schedule();
  void fetchUsage(true);
}

export function deactivate(): void {}

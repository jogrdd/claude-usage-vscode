// The commands of the test proxy, registered in the Extension Development Host only.
import * as vscode from 'vscode';
import {
  CUSTOM_STDERR,
  CUSTOM_STDOUT,
  DEFAULT_SETTINGS,
  SCENARIOS,
  changeSettings,
  parsePercent,
  parsePollSeconds,
  parseResetInput,
  readSettings,
  resetInputText,
  writeSettings,
} from './testProxy';
import type { Parsed, ProxySettings } from './testProxy';

/** What the commands need from the extension. */
export interface TestProxyHost {
  /** The development host's shared folder, which holds the proxy's files. */
  dir: string;
  /** The user's time zone, in which reset times are typed. */
  zone: () => string;
  /** Shows a change of the settings. */
  changed: () => void;
  /** Resets the testing environment. */
  reset: () => void;
}

const TITLE = 'Claude Usage test proxy';

export function registerTestProxyCommands(host: TestProxyHost): vscode.Disposable[] {
  const command = (id: string, run: () => unknown) =>
    vscode.commands.registerCommand(`claudeUsage.testProxy.${id}`, run);
  return [
    command('chooseScenario', () => chooseScenario(host)),
    command('setSessionUsage', () => setUsage(host, 'sessionUsed', '5-hour session')),
    command('setWeeklyUsage', () => setUsage(host, 'weeklyUsed', 'weekly limit')),
    command('setSessionReset', () => setReset(host, true)),
    command('setWeeklyReset', () => setReset(host, false)),
    command('setPollInterval', () => setPollInterval(host)),
    command('resetEnvironment', host.reset),
  ];
}

function update(host: TestProxyHost, change: Partial<ProxySettings>): void {
  writeSettings(host.dir, changeSettings(readSettings(host.dir), change, Date.now()));
  host.changed();
}

/** Picks the scenario of the next calls; makes none. */
async function chooseScenario(host: TestProxyHost): Promise<void> {
  const current = readSettings(host.dir).scenario;
  const items = SCENARIOS.map((s) => ({
    id: s.id,
    label: s.label,
    description: s.id === current ? '(current)' : undefined,
    detail: s.id === 'custom' ? `${CUSTOM_STDOUT} and ${CUSTOM_STDERR} in ${host.dir}` : s.detail,
  }));
  const pick = await vscode.window.showQuickPick(items, {
    title: `${TITLE}: scenario`,
    placeHolder: 'What the next /usage calls answer',
  });
  if (pick) update(host, { scenario: pick.id });
}

/**
 * Asks for a value, refusing an invalid one as it is typed. Undefined if the user escapes.
 */
async function ask<T>(
  title: string,
  prompt: string,
  value: string,
  parse: (text: string) => Parsed<T>,
): Promise<T | undefined> {
  const text = await vscode.window.showInputBox({
    title: `${TITLE}: ${title}`,
    prompt,
    value,
    validateInput: (t) => {
      const p = parse(t);
      return 'error' in p ? p.error : null;
    },
  });
  if (text === undefined) return undefined;
  const p = parse(text);
  return 'error' in p ? undefined : p.value;
}

async function setUsage(
  host: TestProxyHost,
  key: 'sessionUsed' | 'weeklyUsed',
  name: string,
): Promise<void> {
  const s = readSettings(host.dir);
  const current = s[key];
  const starts =
    key === 'sessionUsed' && s.sessionReset === 'none'
      ? ' The session has not started: this starts it, its reset 5 hours from now.'
      : '';
  const value = await ask(
    `${name} usage`,
    `Usage % of the ${name}, 0 to 100. Empty for the default${key === 'sessionUsed' ? ': 0 %' : ''}.${starts}`,
    current == null ? '' : String(current),
    parsePercent,
  );
  if (value !== undefined) update(host, { [key]: value ?? DEFAULT_SETTINGS[key] });
}

async function setReset(host: TestProxyHost, session: boolean): Promise<void> {
  const zone = host.zone();
  const current = readSettings(host.dir)[session ? 'sessionReset' : 'weeklyReset'];
  const value = await ask(
    `${session ? '5-hour session' : 'weekly limit'} reset`,
    `A date and time YYYY-MM-DD HH:MM (${zone}), or an offset from now such as +2h10 or -10m` +
      (session
        ? ', or none (the default, also when empty) for a session that has not started: its usage becomes 0 %.'
        : '. Empty for the default: 4 days after each call.'),
    resetInputText(current, zone),
    (t) => parseResetInput(t, Date.now(), zone, session),
  );
  if (value === undefined) return;
  if (session) update(host, { sessionReset: value ?? DEFAULT_SETTINGS.sessionReset });
  else if (value !== 'none') update(host, { weeklyReset: value });
}

async function setPollInterval(host: TestProxyHost): Promise<void> {
  const current = readSettings(host.dir).pollSeconds;
  const value = await ask(
    'poll interval',
    'Seconds between usage requests, 10 or more. Empty for 20 s; not used in passthrough.',
    current == null ? '' : String(current),
    parsePollSeconds,
  );
  if (value !== undefined) update(host, { pollSeconds: value });
}

// The content of the status bar items, without the VS Code API so it can be unit-tested.
import { FORMAT_CODES } from './formatCheck.ts';
import type { FormatCode } from './formatCheck.ts';
import { fetchedSource, fmtRemain, statusText } from './usage.ts';
import type { BarStyle, StatusParts, WindowState } from './usage.ts';
import { RESET_PASSED_TEXT } from './view.ts';

/** The command that opens what Claude Code printed the last time the usage could not be read. */
export const SHOW_ERROR_COMMAND = 'claudeUsage.showLastError';
export const SHOW_ERROR_LINK = `[Show details](command:${SHOW_ERROR_COMMAND})`;

/** Markdown that shows `s` as is, e.g. an error that holds a path with underscores. */
export const mdText = (s: string): string => s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');

/** What every window item shows beside its own window. */
export interface ItemContext {
  parts: StatusParts;
  style: BarStyle;
  /** The error of the last request, with its retry time; null when the usage is up to date. */
  error: string | null;
  /** Shown in place of the fetched time, e.g. while the preview runs. */
  source: string | null;
  /** What a click does: "refresh" or "end the preview". */
  click: string;
  /** Marks the preview and the test proxy. */
  beaker: boolean;
  /** Markdown appended to the tooltip: the test proxy's scenario, or empty. */
  proxyLine: string;
  now: number;
}

/** The text of a window's status bar item and its tooltip, as Markdown. */
export function statusItem(st: WindowState, ctx: ItemContext): { text: string; tooltip: string } {
  const beaker = ctx.beaker ? '$(beaker) ' : '';
  // The warning marks usage that may be out of date: after a failure, each item gets it, since
  // the user may hide either; a window whose reset time had passed gets it alone.
  const warning = ctx.error || st.resetPassed ? '$(warning) ' : '';
  const t = st.time == null ? '—' : `${Math.round(st.time)}%`;
  const ahead = st.used == null || st.time == null ? null : st.used - st.time;
  const pace = ahead == null ? '—' : (ahead >= 0 ? '+' : '') + ahead.toFixed(0) + ' pts';
  const source = ctx.source || fetchedSource(st.fetch, ctx.now);
  const tooltip =
    `**Claude ${st.label === '5h' ? '5-hour session' : 'weekly'} limit**\n\n` +
    `- Usage: **${st.used == null ? '—' : `${st.used.toFixed(1)}%`}**\n` +
    (st.resetPassed
      ? `- Elapsed time: **${t}**\n- Pace: ${pace}\n\n⚠ ${mdText(RESET_PASSED_TEXT)}\n\n`
      : `- Elapsed time: **${t}** (resets in ${fmtRemain(st.remain)})\n- Pace: ${pace}\n\n`) +
    `_${source[0].toUpperCase()}${source.slice(1)} · click to ${ctx.click}_` +
    (ctx.error ? `\n\n⚠ ${mdText(ctx.error)} · ${SHOW_ERROR_LINK}` : '') +
    ctx.proxyLine;
  return { text: `${beaker}${warning}${statusText(st, ctx.parts, ctx.style)}`, tooltip };
}

/** The commands of the format alert, by what they do with the report. */
export const FORMAT_COMMANDS = {
  menu: 'claudeUsage.reportFormatChange',
  report: 'claudeUsage.formatChange.report',
  view: 'claudeUsage.formatChange.view',
  copy: 'claudeUsage.formatChange.copy',
  ignore: 'claudeUsage.formatChange.ignore',
} as const;

/**
 * The status bar item that says Claude Code's output changed, and its tooltip, as Markdown.
 * `reported` is the address of the reports already made.
 */
export function formatItem(
  codes: readonly FormatCode[],
  version: string | null,
  reported: string,
): { text: string; tooltip: string } {
  const claude = version ? `Claude Code ${version}` : 'Claude Code';
  const { report, view, copy, ignore } = FORMAT_COMMANDS;
  return {
    text: '$(bug) Claude format changed',
    tooltip:
      `**${mdText(claude)} changed what it prints**\n\n` +
      'Claude Usage can no longer read part of it, so what it shows may be missing or out of date:\n\n' +
      codes.map((c) => `- ${mdText(FORMAT_CODES[c])}\n`).join('') +
      `\n[Report on GitHub](command:${report}) · [View the report](command:${view}) · ` +
      `[Copy it](command:${copy})\n\n` +
      `[Already reported?](${reported}) · [Ignore for this version](command:${ignore})`,
  };
}

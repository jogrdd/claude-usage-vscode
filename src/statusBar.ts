// The content of the status bar items, without the VS Code API so it can be unit-tested.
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
  /** The day weights and hours of the settings fell back (see WeekCalendar). */
  misconfigured: boolean;
  now: number;
}

/** Shown in the weekly item's tooltip while the day weights and hours fall back. */
export const MISCONFIGURED_TEXT = 'Day weight/hours misconfiguration';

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
    `- Elapsed time: **${t}**${st.resetPassed ? '' : ` (resets in ${fmtRemain(st.remain)})`}\n` +
    `- Pace: ${pace}\n\n` +
    (st.byDay && ctx.misconfigured ? `⚠ ${mdText(MISCONFIGURED_TEXT)}\n\n` : '') +
    (st.resetPassed ? `⚠ ${mdText(RESET_PASSED_TEXT)}\n\n` : '') +
    `_${source[0].toUpperCase()}${source.slice(1)} · click to ${ctx.click}_` +
    (ctx.error ? `\n\n⚠ ${mdText(ctx.error)} · ${SHOW_ERROR_LINK}` : '') +
    ctx.proxyLine;
  return { text: `${beaker}${warning}${statusText(st, ctx.parts, ctx.style)}`, tooltip };
}

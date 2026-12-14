// Content of the Claude Usage view. Pure: no `vscode`, no DOM, so it runs in the webview
// (bundled by src/webview.ts) and in plain Node tests.
import type { WindowFetch, WindowState } from './usage';

/** How the view lays out the windows: two lines each, or one line each. */
export type ViewDesign = 'detailed' | 'compact';

/** The design a `claudeUsage.view.design` value selects: anything but "compact" is detailed. */
export const viewDesign = (value: unknown): ViewDesign =>
  value === 'compact' ? 'compact' : 'detailed';

/** Message posted to the webview on every render. */
export interface ViewMessage {
  design: ViewDesign;
  /**
   * Each window carries when its usage was read, which the view shows as a local time: it runs
   * in the VS Code UI, which knows the user's time zone, unlike the extension host (UTC in most
   * containers).
   */
  states: (WindowState | null)[];
  error: string | null;
  /** Where the data comes from when no window shown was read, e.g. "fetched never" or the preview. */
  source: string;
}

/** What a window's tooltips say in place of its reset time when that time had passed. */
export const RESET_PASSED_TEXT = "Reset time passed in Claude Code's answer: usage not updated.";

/** Text that shows as is in HTML, in content and in attribute values. */
export const esc = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Seconds until reset, as the view shows them: "2h 13m", "4.1 days", "—" when unknown. */
export function fmtReset(s: number | null): string {
  if (s == null) return '—';
  if (s >= 86400) return `${(s / 86400).toFixed(1)} days`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

/** Formats a time (epoch ms) in the user's time zone, which only the webview knows. */
type LocalTime = (ms: number) => string;

/** When a window's usage was read: "14:32:05", "≤ 14:32:05" when unconfirmed, "never". */
const fetchTime = (fetch: WindowFetch | null, localTime: LocalTime): string =>
  fetch ? `${fetch.unconfirmed ? '≤ ' : ''}${localTime(fetch.at)}` : 'never';

/**
 * When the windows shown were read: one time when they all read the same, else each window's,
 * e.g. "fetched 10:00:00 (5h session) / ≤ 11:30:05 (weekly)". The message's source when none
 * was read.
 */
function footSource({ states, source }: ViewMessage, localTime: LocalTime): string {
  const shown = states.filter((st) => st != null);
  if (!shown.some((st) => st.fetch)) return source;
  const times = shown.map((st) => fetchTime(st.fetch, localTime));
  if (times.every((t) => t === times[0])) return `fetched ${times[0]}`;
  const name = (st: WindowState) => (st.label === '5h' ? '5h session' : 'weekly');
  return `fetched ${shown.map((st, i) => `${times[i]} (${name(st)})`).join(' / ')}`;
}

/** The view's HTML for a message. */
export function viewHtml(msg: ViewMessage, localTime: LocalTime): string {
  // Before any data, both designs show the same placeholder.
  if (!msg.error && !msg.states.some(Boolean)) return 'Loading…';
  return msg.design === 'compact' ? compactHtml(msg, localTime) : detailedHtml(msg, localTime);
}

const LEGEND = 'Bar = usage · line = elapsed time';

/** The window's full name, as the detailed design titles it. */
const windowName = (st: WindowState): string => (st.label === '5h' ? '5-hour session' : 'Weekly');

/** A window's usage, as both designs show it: "62%", or "—" when none was kept. */
const usedText = ({ used }: WindowState): string => (used == null ? '—' : `${Math.round(used)}%`);

/** A position on a bar, in % of its length, to a thousandth of a percent. */
const pct = (n: number): string => `${+n.toFixed(3)}%`;

/** `inner` in a layer cut to the empty part of a track whose fill reaches `fill` %. */
const offFill = (cls: string, inner: string, fill: number): string =>
  `<div class="${cls} off-fill" style="clip-path:inset(0 0 0 ${pct(fill)})">${inner}</div>`;

/** `inner` in a layer cut to the part of a track under its fill, which reaches `fill` %. */
const onFill = (cls: string, inner: string, fill: number): string =>
  `<div class="${cls} on-fill" style="clip-path:inset(0 ${pct(100 - fill)} 0 0)">${inner}</div>`;

/**
 * The segments of a window, its days or its hours, over its track: a thin boundary where each
 * starts, except the first, and two ticks at the track's edges at each gap between two blocks of
 * work hours of a day, which leave its middle clear for the labels; over the empty part of the
 * track, a fainter line joins them, to show the gaps still to come. With `labels`, each segment
 * carries its label, twice: once for the empty part of the track, once for the part under the
 * fill, each copy clipped to its part, so the page's styles can give each the color that reads
 * over it. A segment too narrow for its label hides it, by the page's styles; every segment keeps
 * its width.
 */
function segments({ segments, used }: WindowState, labels: boolean): string {
  if (!segments?.length) return '';
  const fill = used ?? 0;
  const bounds = segments.slice(1).map((s) => `<i style="left:${pct(s.start)}"></i>`);
  const gaps = segments.flatMap((s) =>
    s.gaps.map((g) => `<i class="gap" style="left:${pct(g)}"></i>`),
  );
  let h = `<div class="segments">${bounds.join('')}${gaps.join('')}</div>`;
  if (gaps.length) h += offFill('gaps', gaps.join(''), fill);
  if (!labels) return h;
  const spans = segments
    .map((s) => `<span style="left:${pct(s.start)};width:${pct(s.width)}"><b>${s.label}</b></span>`)
    .join('');
  return h + offFill('labels', spans, fill) + onFill('labels', spans, fill);
}

/**
 * The parts of a window's bar that do not count, hatched twice: over the empty part of the
 * track and over the fill, each copy clipped to its part, so the page's styles can give each the
 * stripes that read over it.
 */
function offHours({ offHours, used }: WindowState): string {
  if (!offHours.length) return '';
  const fill = used ?? 0;
  const spans = offHours
    .map((s) => `<i style="left:${pct(s.start)};width:${pct(s.width)}"></i>`)
    .join('');
  return offFill('off-hours', spans, fill) + onFill('off-hours', spans, fill);
}

/**
 * A track with the usage fill (empty without usage), the window's time that does not count
 * hatched, its segments when it has them and, when the elapsed time is known, its line.
 */
function bar(st: WindowState, labels: boolean): string {
  return (
    `<div class="track"><div class="fill ${st.level}" style="width:${st.used ?? 0}%"></div>` +
    offHours(st) +
    segments(st, labels) +
    (st.time == null ? '' : `<div class="mark" style="left:${st.time}%"></div>`) +
    '</div>'
  );
}

/**
 * Each window on two lines (name, reset and numbers, then the bar), then a footer. The reset
 * text sits between the name and the numbers, which the page's styles never shrink: it is the
 * one cut when the line lacks room.
 */
function detailedHtml(msg: ViewMessage, localTime: LocalTime): string {
  const { states, error } = msg;
  let h = error
    ? `<div class="err">⚠ ${esc(error)} <a href="#" id="details">Show details</a></div>`
    : '';
  for (const st of states) {
    if (!st) continue;
    const t = st.time == null ? '—' : `${Math.round(st.time)}%`;
    const when = st.resetPassed
      ? '⚠ reset passed · not updated'
      : `resets in ${fmtReset(st.remain)}`;
    h +=
      `<div class="row"><div class="head"><span class="title">${windowName(st)}</span>` +
      `<span class="when">${when}</span>` +
      `<span class="nums">${usedText(st)} used · ${t} time</span></div>` +
      bar(st, true) +
      '</div>';
  }
  return h + `<div class="foot">${LEGEND} · ${esc(footSource(msg, localTime))}</div>`;
}

/**
 * One line per window (label, bar, usage, reset) in a grid that aligns them in columns; the
 * details go in each line's tooltip. An error takes a column on the left, so it adds no height.
 */
function compactHtml({ states, error, source }: ViewMessage, localTime: LocalTime): string {
  const shown = states.filter((st) => st != null);
  let h = '';
  if (error) {
    const title = esc(error);
    const details = '<a href="#" id="details">Details</a>';
    // Without any window line, the error still takes the two lines of a full view.
    const cells = shown.length === 1 ? [`⚠ ${details}`] : ['⚠ Not read', details];
    cells.forEach((cell, i) => {
      h += `<span class="ecell" style="grid-row:${i + 1}" title="${title}">${cell}</span>`;
    });
  }
  for (const st of shown) {
    const t = st.time == null ? '—' : `${Math.round(st.time)}%`;
    const fetched = st.fetch ? `fetched ${fetchTime(st.fetch, localTime)}` : source;
    const reset = st.resetPassed ? RESET_PASSED_TEXT : `Resets in ${fmtReset(st.remain)}`;
    const title = esc(
      `${windowName(st)}\nUsage: ${usedText(st)}\nElapsed time: ${t}\n` +
        `${reset}\n${LEGEND} · ${fetched}`,
    );
    h +=
      `<div class="line" title="${title}">` +
      `<span class="label">${st.label === '5h' ? '5h' : 'Week'}</span>` +
      `<div class="bar">${bar(st, false)}</div>` +
      `<span class="pct">${usedText(st)}</span>` +
      `<span class="reset">${st.resetPassed ? '⚠ stale' : fmtReset(st.remain)}</span></div>`;
  }
  return `<div class="compact">${h}</div>`;
}

// Content of the Claude Usage view. Pure: no `vscode`, no DOM, so it runs in the webview
// (bundled by src/webview.ts) and in plain Node tests.
import type { WindowState } from './usage';

/** How the view lays out the windows: three tiers each, or one line each. */
export type ViewDesign = 'detailed' | 'compact';

/** The design a `claudeUsage.view.design` value selects: anything but "compact" is detailed. */
export const viewDesign = (value: unknown): ViewDesign =>
  value === 'compact' ? 'compact' : 'detailed';

/** Message posted to the webview on every render. */
export interface ViewMessage {
  design: ViewDesign;
  states: (WindowState | null)[];
  error: string | null;
  /** Where the data comes from, e.g. "fetched 2 min ago". */
  source: string;
  /**
   * When the real usage was fetched (epoch ms), null in a simulation or before any fetch. The
   * view shows it as a local time: it runs in the VS Code UI, which knows the user's time zone,
   * unlike the extension host (UTC in most containers).
   */
  fetchedAt: number | null;
}

/** Text that shows as is in HTML, in content and in attribute values. */
export const esc = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Seconds until reset, as the view shows them: "2h 13m", "4.1 days", "—" when unknown. */
export function fmtReset(s: number | null): string {
  if (s == null) return '—';
  if (s >= 86400) return `${(s / 86400).toFixed(1)} days`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

/**
 * The view's HTML for a message. `localTime` formats the fetch time (epoch ms) in the user's
 * time zone, which only the webview knows.
 */
export function viewHtml(msg: ViewMessage, localTime: (ms: number) => string): string {
  // Before any data, both designs show the same placeholder.
  if (!msg.error && !msg.states.some(Boolean)) return 'Loading…';
  const source = msg.fetchedAt ? `fetched ${localTime(msg.fetchedAt)}` : msg.source;
  return msg.design === 'compact' ? compactHtml(msg, source) : detailedHtml(msg, source);
}

const LEGEND = 'Bar = usage · line = elapsed time';

/** The window's full name, as the detailed design titles it. */
const windowName = (st: WindowState): string => (st.label === '5h' ? '5-hour session' : 'Weekly');

/** A track with the usage fill and, when the elapsed time is known, its line. */
function bar(st: WindowState): string {
  return (
    `<div class="track"><div class="fill ${st.level}" style="width:${st.used}%"></div>` +
    (st.time == null ? '' : `<div class="mark" style="left:${st.time}%"></div>`) +
    '</div>'
  );
}

/** Each window on three tiers (title and numbers, bar, reset and pace), then a footer. */
function detailedHtml({ states, error }: ViewMessage, source: string): string {
  let h = error
    ? `<div class="err">⚠ ${esc(error)} <a href="#" id="details">Show details</a></div>`
    : '';
  for (const st of states) {
    if (!st) continue;
    const t = st.time == null ? '—' : `${Math.round(st.time)}%`;
    const pace =
      st.time == null
        ? ''
        : `${st.used - st.time >= 0 ? '+' : ''}${Math.round(st.used - st.time)} pts`;
    h +=
      `<div class="row"><div class="head"><span class="title">${windowName(st)}</span>` +
      `<span class="nums">${Math.round(st.used)}% used · ${t} time</span></div>` +
      bar(st) +
      `<div class="sub"><span>resets in ${fmtReset(st.remain)}</span><span>${pace}</span></div></div>`;
  }
  return h + `<div class="foot">${LEGEND} · ${esc(source)}</div>`;
}

/**
 * One line per window (label, bar, usage, reset) in a grid that aligns them in columns; the
 * details go in each line's tooltip. An error takes a column on the left, so it adds no height.
 */
function compactHtml({ states, error }: ViewMessage, source: string): string {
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
    const title = esc(
      `${windowName(st)}\nUsage: ${Math.round(st.used)}%\nElapsed time: ${t}\n` +
        `Resets in ${fmtReset(st.remain)}\n${LEGEND} · ${source}`,
    );
    h +=
      `<div class="line" title="${title}">` +
      `<span class="label">${st.label === '5h' ? '5h' : 'Week'}</span>` +
      `<div class="bar">${bar(st)}</div>` +
      `<span class="pct">${Math.round(st.used)}%</span>` +
      `<span class="reset">${fmtReset(st.remain)}</span></div>`;
  }
  return `<div class="compact">${h}</div>`;
}

// Content of the Claude Usage view. Pure: no `vscode`, no DOM, so it runs in the webview
// (bundled by src/webview.ts) and in plain Node tests.
import type { WindowState } from './usage';

/** Message posted to the webview on every render. */
export interface ViewMessage {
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
  const source = msg.fetchedAt ? `fetched ${localTime(msg.fetchedAt)}` : msg.source;
  return detailedHtml(msg, source);
}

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
    const name = st.label === '5h' ? '5-hour session' : 'Weekly';
    const t = st.time == null ? '—' : `${Math.round(st.time)}%`;
    const pace =
      st.time == null
        ? ''
        : `${st.used - st.time >= 0 ? '+' : ''}${Math.round(st.used - st.time)} pts`;
    h +=
      `<div class="row"><div class="head"><span class="title">${name}</span>` +
      `<span class="nums">${Math.round(st.used)}% used · ${t} time</span></div>` +
      bar(st) +
      `<div class="sub"><span>resets in ${fmtReset(st.remain)}</span><span>${pace}</span></div></div>`;
  }
  return h + `<div class="foot">Bar = usage · line = elapsed time · ${esc(source)}</div>`;
}

// Script of the Claude Usage view, bundled into dist/webview.js: draws each message the extension
// posts, and asks the extension to open the error report when its link is clicked. On load, it
// reports the time zone the VS Code UI shows times in, which the extension host cannot read.
import { viewHtml } from './view';
import type { ViewMessage } from './view';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();
const root = document.getElementById('root')!;

vscode.postMessage({
  command: 'timeZone',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

document.addEventListener('click', (e) => {
  if (!(e.target instanceof Element) || e.target.id !== 'details') return;
  e.preventDefault();
  vscode.postMessage({ command: 'showLastError' });
});

window.addEventListener('message', ({ data }: MessageEvent<ViewMessage>) => {
  root.innerHTML = viewHtml(data, (ms) => new Date(ms).toLocaleTimeString());
});

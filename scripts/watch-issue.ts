// node scripts/watch-issue.ts: opens, updates or closes the issue about the findings of
// watch-check.ts, given in VERSION and FINDINGS. The other variables are those of a GitHub
// workflow, with its token in GITHUB_TOKEN, which must be allowed to write issues.
import { LABEL, issueAction, issueText } from './formatWatch.ts';
import type { Finding } from './formatWatch.ts';

/** The account that a workflow's token acts as. */
const BOT = 'github-actions[bot]';

const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL, VERSION, FINDINGS } = process.env;
if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !GITHUB_API_URL || !VERSION || !FINDINGS)
  throw new Error('This script needs the variables of a GitHub workflow, VERSION and FINDINGS.');
const findings = JSON.parse(FINDINGS) as Finding[];

interface Issue {
  number: number;
  state: string;
  body: string | null;
  html_url: string;
  closed_by?: { login: string } | null;
}

async function api<T>(method: string, path: string, body?: object, accepted?: number): Promise<T> {
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${GITHUB_TOKEN}`,
      'x-github-api-version': '2022-11-28',
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok && response.status !== accepted)
    throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

const query = new URLSearchParams({ labels: LABEL, creator: BOT, state: 'all', per_page: '1' });
const [found] = await api<Issue[]>('GET', `issues?${query}`);
// Only an issue read on its own says who closed it.
const last = found ? await api<Issue>('GET', `issues/${found.number}`) : null;
const action = issueAction(
  last && {
    body: last.body ?? '',
    open: last.state === 'open',
    closedByWatch: last.closed_by?.login === BOT,
  },
  findings,
);

const comment = (body: string) => api('POST', `issues/${last?.number}/comments`, { body });
const edit = (change: object) => api<Issue>('PATCH', `issues/${last?.number}`, change);
let url = last?.html_url;
if (action === 'create') {
  const label = { name: LABEL, color: 'd93f0b', description: 'Claude Code changed its formats' };
  // 422: it exists.
  await api('POST', 'labels', label, 422);
  url = (await api<Issue>('POST', 'issues', { ...issueText(VERSION, findings), labels: [LABEL] }))
    .html_url;
} else if (action === 'update' || action === 'reopen') {
  await edit({ ...issueText(VERSION, findings), state: 'open' });
  // Unlike an edit, a comment notifies.
  await comment(`The list changed with Claude Code ${VERSION}: see above.`);
} else if (action === 'close') {
  await comment(`Nothing left to report with Claude Code ${VERSION}.`);
  await edit({ state: 'closed', state_reason: 'completed' });
}
console.log(`Claude Code ${VERSION}: ${findings.length} finding(s), issue: ${action} ${url ?? ''}`);

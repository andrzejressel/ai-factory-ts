import express, { type Request, type Response } from 'express';
import { runResearchAgent } from '../research/research.ts';
import { runAgentsUpdateAgent } from '../agents-update/agents-update.ts';
import { runPrAgent } from '../pr-agent/pr-agent.ts';
import { runPrMergeMain } from '../pr-merge-main/pr-merge-main.ts';
import { runPrFixFailedActions } from '../pr-fix-failed-actions/pr-fix-failed-actions.ts';
import { runPrReviewAgent } from '../pr-review/pr-review.ts';
import { runIssueRefinerAgent } from '../issue-refiner/issue-refiner.ts';
import { readSignals, streamElementPatches } from './datastar.ts';
import { escapeHtml } from './html.ts';
import {
  createOpenPrsPoller,
  getPrDropdown,
  OPEN_PRS_REFRESH_INTERVAL_MS,
  renderPrOptionsPatches,
  renderPrSelect,
} from './open-prs.ts';

const PORT = Number(process.env.PORT) || 3000;

const app = express();

/** Open pull requests of the agents' repository, refreshed every minute. */
const openPrs = createOpenPrsPoller();

/**
 * Streams a single `datastar-patch-elements` event that replaces the contents of
 * `selector` with `html` (which must be a single line).
 */
function sendFragment(req: Request, res: Response, selector: string, html: string): Promise<void> {
  return streamElementPatches(req, res, [{ selector, elements: html }]);
}

/**
 * Reads a text value from the request signals. The first key with a non-empty value
 * wins, which lets the Datastar forms use their own per-form signal names while still
 * accepting the generic `prUrl` / `command` / `issueUrl` keys.
 */
function readField(signals: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = String(signals[key] ?? '').trim();
    if (value) return value;
  }
  return '';
}

/** Sends a validation error fragment when the value is empty. Returns true when rejected. */
async function rejectIfEmpty(
  req: Request,
  res: Response,
  statusSelector: string,
  value: string,
  message: string
): Promise<boolean> {
  if (value) return false;
  await sendFragment(req, res, statusSelector, `<p>${escapeHtml(message)}</p>`);
  return true;
}

/**
 * Starts an agent run in the background. Agents take a long time to finish, so
 * the HTTP response is sent immediately and progress is only logged to the
 * server console.
 */
async function runInBackground(
  req: Request,
  res: Response,
  statusSelector: string,
  agentName: string,
  run: () => Promise<unknown>
): Promise<void> {
  await sendFragment(
    req,
    res,
    statusSelector,
    `<p>${escapeHtml(agentName)} started. Progress is logged on the server console.</p>`
  );

  run()
    .then(() => {
      console.log(`${agentName} finished successfully.`);
    })
    .catch((error) => {
      console.error(`${agentName} failed:`, error);
    });
}

app.post('/research', async (req, res) => {
  const prompt = readField(await readSignals(req), ['prompt']);

  if (await rejectIfEmpty(req, res, '#research-status', prompt, 'Please enter a prompt first.')) {
    return;
  }

  await runInBackground(req, res, '#research-status', 'Research agent', () =>
    runResearchAgent(prompt)
  );
});

app.post('/agents-update', async (req, res) => {
  await runInBackground(req, res, '#agents-update-status', 'AGENTS.md update agent', () =>
    runAgentsUpdateAgent()
  );
});

app.post('/pr-agent', async (req, res) => {
  const signals = await readSignals(req);
  const prUrl = readField(signals, ['prAgentUrl', 'prUrl']);
  const command = readField(signals, ['prAgentCommand', 'command']);

  if (
    (await rejectIfEmpty(req, res, '#pr-agent-status', prUrl, 'Please enter a PR URL first.')) ||
    (await rejectIfEmpty(req, res, '#pr-agent-status', command, 'Please enter a command first.'))
  ) {
    return;
  }

  await runInBackground(req, res, '#pr-agent-status', 'PR agent', () => runPrAgent(prUrl, command));
});

app.post('/pr-merge-main', async (req, res) => {
  const prUrl = readField(await readSignals(req), ['prMergeMainUrl', 'prUrl']);

  if (
    await rejectIfEmpty(req, res, '#pr-merge-main-status', prUrl, 'Please enter a PR URL first.')
  ) {
    return;
  }

  await runInBackground(req, res, '#pr-merge-main-status', 'PR merge-main agent', () =>
    runPrMergeMain(prUrl)
  );
});

app.post('/pr-fix-failed-actions', async (req, res) => {
  const prUrl = readField(await readSignals(req), ['prFixFailedActionsUrl', 'prUrl']);

  if (
    await rejectIfEmpty(
      req,
      res,
      '#pr-fix-failed-actions-status',
      prUrl,
      'Please enter a PR URL first.'
    )
  ) {
    return;
  }

  await runInBackground(
    req,
    res,
    '#pr-fix-failed-actions-status',
    'PR fix-failed-actions agent',
    () => runPrFixFailedActions(prUrl)
  );
});

app.post('/pr-review', async (req, res) => {
  const prUrl = readField(await readSignals(req), ['prReviewUrl', 'prUrl']);

  if (await rejectIfEmpty(req, res, '#pr-review-status', prUrl, 'Please enter a PR URL first.')) {
    return;
  }

  await runInBackground(req, res, '#pr-review-status', 'PR review agent', () =>
    runPrReviewAgent(prUrl)
  );
});

app.post('/issue-refiner', async (req, res) => {
  const issueUrl = readField(await readSignals(req), ['issueRefinerUrl', 'issueUrl']);

  if (
    await rejectIfEmpty(
      req,
      res,
      '#issue-refiner-status',
      issueUrl,
      'Please enter an issue URL first.'
    )
  ) {
    return;
  }

  await runInBackground(req, res, '#issue-refiner-status', 'Issue refiner agent', () =>
    runIssueRefinerAgent(issueUrl)
  );
});

app.get('/open-prs', async (req, res) => {
  const signals = await readSignals(req);
  // The poller keeps the list fresh, so this is normally a cache read.
  const pullRequests = await openPrs.getPullRequests();
  await streamElementPatches(req, res, renderPrOptionsPatches(pullRequests, signals));
});

app.get('/', async (_req, res) => {
  const pullRequests = await openPrs.getPullRequests();

  res.type('text/html').send(`
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Datastar Demo</title>
  <script type="module" src="https://cdn.jsdelivr.net/gh/starfederation/datastar@v1.0.5/bundles/datastar.js"></script>
</head>
<body data-on-interval__duration.${OPEN_PRS_REFRESH_INTERVAL_MS / 1000}s.leading="@get('/open-prs')">
  <h1>Datastar Demo</h1>

  <h2>Research agent</h2>
  <form data-on:submit="@post('/research')">
    <textarea data-signals:prompt="''" data-bind:prompt rows="6" cols="60" placeholder="What should the research agent do?"></textarea>
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="research-status"></div>

  <h2>AGENTS.md update agent</h2>
  <form data-on:submit="@post('/agents-update')">
    <button type="submit">Run</button>
  </form>
  <div id="agents-update-status"></div>

  <h2>PR agent</h2>
  <form data-on:submit="@post('/pr-agent')">
    ${renderPrSelect(getPrDropdown('prAgentUrl'), pullRequests)}
    <br />
    <textarea data-signals:pr-agent-command="''" data-bind:pr-agent-command rows="6" cols="60" placeholder="What should the PR agent do?"></textarea>
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="pr-agent-status"></div>

  <h2>PR merge-main agent</h2>
  <form data-on:submit="@post('/pr-merge-main')">
    ${renderPrSelect(getPrDropdown('prMergeMainUrl'), pullRequests)}
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="pr-merge-main-status"></div>

  <h2>PR fix-failed-actions agent</h2>
  <form data-on:submit="@post('/pr-fix-failed-actions')">
    ${renderPrSelect(getPrDropdown('prFixFailedActionsUrl'), pullRequests)}
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="pr-fix-failed-actions-status"></div>

  <h2>PR review agent</h2>
  <form data-on:submit="@post('/pr-review')">
    ${renderPrSelect(getPrDropdown('prReviewUrl'), pullRequests)}
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="pr-review-status"></div>

  <h2>Issue refiner agent</h2>
  <form data-on:submit="@post('/issue-refiner')">
    <input type="text" data-signals:issue-refiner-url="''" data-bind:issue-refiner-url size="60" placeholder="https://github.com/owner/repo/issues/123" />
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="issue-refiner-status"></div>
</body>
</html>
  `);
});

// Start the minute-by-minute refresh of the open pull request dropdowns.
openPrs.start();

const server = app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}/`);
});

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error('Server error:', error);
  process.exit(1);
});

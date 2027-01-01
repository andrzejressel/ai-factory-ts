import express, { type Response } from 'express';
import { runResearchAgent } from '../research/research.ts';
import { runAgentsUpdateAgent } from '../agents-update/agents-update.ts';
import { runPrAgent } from '../pr-agent/pr-agent.ts';
import { runPrMergeMain } from '../pr-merge-main/pr-merge-main.ts';
import { runPrFixFailedActions } from '../pr-fix-failed-actions/pr-fix-failed-actions.ts';
import { runPrReviewAgent } from '../pr-review/pr-review.ts';
import { runIssueRefinerAgent } from '../issue-refiner/issue-refiner.ts';

const PORT = Number(process.env.PORT) || 3000;

const app = express();

app.use(express.json());

// `html` must be a single line
function sendFragment(res: Response, selector: string, html: string): void {
  res.type('text/event-stream');
  res.send(
    'event: datastar-patch-elements\n' +
      `data: selector ${selector}\n` +
      'data: mode inner\n' +
      `data: elements ${html}\n\n`
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\r\n]+/g, ' ');
}

/**
 * Reads a text value from the JSON body. The first key with a non-empty value wins,
 * which lets the Datastar forms use their own per-form signal names while still
 * accepting the generic `prUrl` / `command` / `issueUrl` keys.
 */
function readField(body: unknown, keys: string[]): string {
  const record = (body ?? {}) as Record<string, unknown>;
  for (const key of keys) {
    const value = String(record[key] ?? '').trim();
    if (value) return value;
  }
  return '';
}

/** Sends a validation error fragment when the value is empty. Returns true when rejected. */
function rejectIfEmpty(
  res: Response,
  statusSelector: string,
  value: string,
  message: string
): boolean {
  if (value) return false;
  sendFragment(res, statusSelector, `<p>${escapeHtml(message)}</p>`);
  return true;
}

/**
 * Starts an agent run in the background. Agents take a long time to finish, so
 * the HTTP response is sent immediately and progress is only logged to the
 * server console.
 */
function runInBackground(
  res: Response,
  statusSelector: string,
  agentName: string,
  run: () => Promise<unknown>
): void {
  sendFragment(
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

app.post('/research', (req, res) => {
  const prompt = readField(req.body, ['prompt']);

  if (rejectIfEmpty(res, '#research-status', prompt, 'Please enter a prompt first.')) return;

  runInBackground(res, '#research-status', 'Research agent', () => runResearchAgent(prompt));
});

app.post('/agents-update', (_req, res) => {
  runInBackground(res, '#agents-update-status', 'AGENTS.md update agent', () =>
    runAgentsUpdateAgent()
  );
});

app.post('/pr-agent', (req, res) => {
  const prUrl = readField(req.body, ['prAgentUrl', 'prUrl']);
  const command = readField(req.body, ['prAgentCommand', 'command']);

  if (
    rejectIfEmpty(res, '#pr-agent-status', prUrl, 'Please enter a PR URL first.') ||
    rejectIfEmpty(res, '#pr-agent-status', command, 'Please enter a command first.')
  ) {
    return;
  }

  runInBackground(res, '#pr-agent-status', 'PR agent', () => runPrAgent(prUrl, command));
});

app.post('/pr-merge-main', (req, res) => {
  const prUrl = readField(req.body, ['prMergeMainUrl', 'prUrl']);

  if (rejectIfEmpty(res, '#pr-merge-main-status', prUrl, 'Please enter a PR URL first.')) return;

  runInBackground(res, '#pr-merge-main-status', 'PR merge-main agent', () => runPrMergeMain(prUrl));
});

app.post('/pr-fix-failed-actions', (req, res) => {
  const prUrl = readField(req.body, ['prFixFailedActionsUrl', 'prUrl']);

  if (rejectIfEmpty(res, '#pr-fix-failed-actions-status', prUrl, 'Please enter a PR URL first.')) {
    return;
  }

  runInBackground(res, '#pr-fix-failed-actions-status', 'PR fix-failed-actions agent', () =>
    runPrFixFailedActions(prUrl)
  );
});

app.post('/pr-review', (req, res) => {
  const prUrl = readField(req.body, ['prReviewUrl', 'prUrl']);

  if (rejectIfEmpty(res, '#pr-review-status', prUrl, 'Please enter a PR URL first.')) return;

  runInBackground(res, '#pr-review-status', 'PR review agent', () => runPrReviewAgent(prUrl));
});

app.post('/issue-refiner', (req, res) => {
  const issueUrl = readField(req.body, ['issueRefinerUrl', 'issueUrl']);

  if (rejectIfEmpty(res, '#issue-refiner-status', issueUrl, 'Please enter an issue URL first.')) {
    return;
  }

  runInBackground(res, '#issue-refiner-status', 'Issue refiner agent', () =>
    runIssueRefinerAgent(issueUrl)
  );
});

app.get('/', (_req, res) => {
  res.type('text/html').send(`
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Datastar Demo</title>
  <script type="module" src="https://cdn.jsdelivr.net/gh/starfederation/datastar@v1.0.5/bundles/datastar.js"></script>
</head>
<body>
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
    <input type="text" data-signals:pr-agent-url="''" data-bind:pr-agent-url size="60" placeholder="https://github.com/owner/repo/pull/123" />
    <br />
    <textarea data-signals:pr-agent-command="''" data-bind:pr-agent-command rows="6" cols="60" placeholder="What should the PR agent do?"></textarea>
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="pr-agent-status"></div>

  <h2>PR merge-main agent</h2>
  <form data-on:submit="@post('/pr-merge-main')">
    <input type="text" data-signals:pr-merge-main-url="''" data-bind:pr-merge-main-url size="60" placeholder="https://github.com/owner/repo/pull/123" />
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="pr-merge-main-status"></div>

  <h2>PR fix-failed-actions agent</h2>
  <form data-on:submit="@post('/pr-fix-failed-actions')">
    <input type="text" data-signals:pr-fix-failed-actions-url="''" data-bind:pr-fix-failed-actions-url size="60" placeholder="https://github.com/owner/repo/pull/123" />
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="pr-fix-failed-actions-status"></div>

  <h2>PR review agent</h2>
  <form data-on:submit="@post('/pr-review')">
    <input type="text" data-signals:pr-review-url="''" data-bind:pr-review-url size="60" placeholder="https://github.com/owner/repo/pull/123" />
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

const server = app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}/`);
});

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error('Server error:', error);
  process.exit(1);
});

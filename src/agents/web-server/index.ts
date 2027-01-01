import express, { type Request, type Response } from 'express';
import { runResearchAgent } from '../research/research.ts';
import { runAgentsUpdateAgent } from '../agents-update/agents-update.ts';
import { runPrAgent } from '../pr-agent/pr-agent.ts';
import { runPrMergeMain } from '../pr-merge-main/pr-merge-main.ts';
import { runPrFixFailedActions } from '../pr-fix-failed-actions/pr-fix-failed-actions.ts';
import { runPrReviewAgent } from '../pr-review/pr-review.ts';
import { runIssueRefinerAgent } from '../issue-refiner/issue-refiner.ts';
import {
  renderAgentSelectionHtml,
  runSelectedAgent,
  selectAgent,
  type AgentSelection,
} from '../meta-agent/meta-agent.ts';
import { runMigrations } from '../../database/run-migrations.ts';
import { escapeHtml, patchElementsEvent } from './html.ts';
import {
  createOpenPrsPoller,
  getPrDropdown,
  OPEN_PRS_REFRESH_INTERVAL_MS,
  readDatastarSignals,
  renderPrOptionsEvents,
  renderPrSelect,
} from './open-prs.ts';

const PORT = Number(process.env.PORT) || 3000;

const app = express();

app.use(express.json());

/** Open pull requests of the agents' repository, refreshed every minute. */
const openPrs = createOpenPrsPoller();

// `html` must be a single line
function sendFragment(res: Response, selector: string, html: string): void {
  res.type('text/event-stream');
  res.send(patchElementsEvent(selector, html));
}

function sendEvents(res: Response, events: string): void {
  res.type('text/event-stream');
  res.send(events);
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

/**
 * Meta agent route: asks the LLM which agent should handle the prompt, reports the
 * selection (agent + arguments) to the browser, then runs that agent in the
 * background.
 */
app.post('/meta-agent', (req, res) => {
  const prompt = readField(req.body, ['metaAgentPrompt']);

  if (rejectIfEmpty(res, '#meta-agent-status', prompt, 'Please enter a prompt first.')) return;

  const startedAt = Date.now();

  void (async () => {
    let selection: AgentSelection;
    try {
      selection = await selectAgent(prompt);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Meta agent failed to select an agent:', error);
      sendFragment(
        res,
        '#meta-agent-status',
        `<p>Meta agent could not select an agent: ${escapeHtml(message)}</p>`
      );
      return;
    }

    sendFragment(
      res,
      '#meta-agent-status',
      `${renderAgentSelectionHtml(selection)}<p>${escapeHtml(selection.title)} started. Progress is logged on the server console.</p>`
    );

    console.log(
      `Meta agent selected ${selection.agent} after ${Date.now() - startedAt} ms:`,
      JSON.stringify(selection.arguments)
    );

    runSelectedAgent(selection)
      .then(() => {
        console.log(`${selection.title} finished successfully.`);
      })
      .catch((error) => {
        console.error(`${selection.title} failed:`, error);
      });
  })();
});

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

app.get('/open-prs', async (req: Request, res: Response) => {
  const signals = readDatastarSignals(req.query);
  // The poller keeps the list fresh, so this is normally a cache read.
  const pullRequests = await openPrs.getPullRequests();
  sendEvents(res, renderPrOptionsEvents(pullRequests, signals));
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

  <h2>Meta agent</h2>
  <form data-on:submit="@post('/meta-agent')">
    <textarea data-signals:meta-agent-prompt="''" data-bind:meta-agent-prompt rows="6" cols="60" placeholder="Describe what you want to do — the meta agent picks the right agent"></textarea>
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="meta-agent-status"></div>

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

/**
 * Starts the server: applies pending database migrations first, then begins
 * polling the open pull requests and starts listening for HTTP requests.
 *
 * Migrations are applied on every start (they are idempotent) so the database
 * schema is always up to date before any agent runs.
 */
async function start(): Promise<void> {
  console.log('=== Database migrations ===');
  await runMigrations();

  // Start the minute-by-minute refresh of the open pull request dropdowns.
  openPrs.start();

  const server = app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}/`);
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error('Server error:', error);
    process.exit(1);
  });
}

start().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

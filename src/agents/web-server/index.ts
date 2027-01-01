import express, { type Response } from 'express';
import { runResearchAgent } from '../research/research.ts';

const PORT = Number(process.env.PORT) || 3000;

const app = express();

app.use(express.json());

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\r\n]+/g, ' ');
}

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

app.post('/greet', (req, res) => {
  const name = String(req.body?.name || 'World');
  sendFragment(res, '#greeting', `<h2>Hello, ${escapeHtml(name)}!</h2>`);
});

app.post('/research', (req, res) => {
  const prompt = String(req.body?.prompt || '').trim();

  if (!prompt) {
    sendFragment(res, '#research-status', '<p>Please enter a prompt first.</p>');
    return;
  }

  sendFragment(
    res,
    '#research-status',
    '<p>Research agent started. Progress is logged on the server console.</p>'
  );

  // The research agent takes a long time to finish, so it runs in the background.
  // Its output is not streamed back to the browser yet.
  runResearchAgent(prompt)
    .then(() => {
      console.log('Research agent finished successfully.');
    })
    .catch((error) => {
      console.error('Research agent failed:', error);
    });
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
  <div id="greeting">
    <h2>Hello, World!</h2>
  </div>
  <form data-on:submit="@post('/greet')">
    <input type="text" data-signals:name="'World'" data-bind:name placeholder="Your name" />
    <button type="submit">Greet</button>
  </form>
  <h2>Research agent</h2>
  <form data-on:submit="@post('/research')">
    <textarea data-signals:prompt="''" data-bind:prompt rows="6" cols="60" placeholder="What should the research agent do?"></textarea>
    <br />
    <button type="submit">Send</button>
  </form>
  <div id="research-status"></div>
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

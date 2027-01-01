import express from 'express';

const PORT = Number(process.env.PORT) || 3000;

const app = express();

app.use(express.text({ type: '*/*' }));

app.post('/greet', (req, res) => {
  const name = (req.body as string) || 'World';
  res.type('text/event-stream');
  res.send(`data: {"fragments":[{"selector":"#greeting","html":"<h2>Hello, ${name}!</h2>"}]}\n\n`);
  res.end();
});

app.get('/', (_req, res) => {
  res.type('text/html').send(`
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Datastar Demo</title>
  <script src="https://cdn.jsdelivr.net/gh/starfederation/datastar@latest/bundles/datastar.js"></script>
</head>
<body>
  <h1>Datastar Demo</h1>
  <div id="greeting">
    <h2>Hello, World!</h2>
  </div>
  <form>
    <input type="text" data-signals="name:'World'" placeholder="Your name" />
    <button type="button" data-on-click="@post('/greet', { body: $name })">Greet</button>
  </form>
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

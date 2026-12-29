import express from 'express';

const PORT = Number(process.env.PORT) || 3000;

const app = express();

app.get('/', (_req, res) => {
  res.type('text/plain').send('Hello World\n');
});

const server = app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}/`);
});

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error('Server error:', error);
  process.exit(1);
});

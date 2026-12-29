import { createServer } from 'node:http';

const PORT = Number(process.env.PORT) || 3000;

const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Hello World\n');
});

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}/`);
});

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error('Server error:', error);
  process.exit(1);
});

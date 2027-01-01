import { test, expect, afterAll, beforeAll } from 'vitest';
import { GenericContainer } from 'testcontainers';
import { Client } from 'pg';
import { Wait } from 'testcontainers';

let startedContainer: any = null;
let client: Client | null = null;

const connectWithRetry = async (retries = 15, delayMs = 1000) => {
  let lastError: Error | null = null;
  for (let i = 0; i < retries; i++) {
    const c = new Client({
      host: startedContainer!.getHost(),
      port: startedContainer!.getMappedPort(5432),
      user: 'testuser',
      password: 'testpass',
      database: 'testdb',
    });
    try {
      await c.connect();
      client = c;
      return;
    } catch (err) {
      lastError = err as Error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
};

beforeAll(async () => {
  startedContainer = await new GenericContainer('postgres:16-alpine')
    .withEnvironment({
      POSTGRES_USER: 'testuser',
      POSTGRES_PASSWORD: 'testpass',
      POSTGRES_DB: 'testdb',
    })
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forLogMessage('database system is ready to accept connections'))
    .start();

  await connectWithRetry();
}, 120000);

afterAll(async () => {
  if (client) {
    await client.end();
  }
  if (startedContainer) {
    await startedContainer.stop();
  }
});

test('SELECT 1 returns 1', async () => {
  const result = await client!.query('SELECT 1');
  expect(result.rows[0]).toEqual({ '?column?': 1 });
});

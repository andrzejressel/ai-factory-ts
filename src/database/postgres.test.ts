import { test, expect, afterAll, beforeAll } from 'vitest';
import { GenericContainer } from 'testcontainers';
import { Client } from 'pg';
import { Wait } from 'testcontainers';
import { runMigrations } from './run-migrations.ts';

let startedContainer: any = null;
let client: Client | null = null;

/** Connection string for the testcontainers Postgres instance. */
const getConnectionString = () =>
  `postgresql://testuser:testpass@${startedContainer!.getHost()}:${startedContainer!.getMappedPort(5432)}/testdb`;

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

test('runMigrations applies pending migrations and is idempotent', async () => {
  const applied = await runMigrations({ databaseUrl: getConnectionString() });

  expect(applied.map((migration) => migration.name)).toContain('0001-create-agent-runs');

  const tables = await client!.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
  );
  expect(tables.rows.map((row) => row.table_name)).toEqual(
    expect.arrayContaining(['agent_runs', 'schema_migrations'])
  );

  // Running again must not re-apply anything.
  expect(await runMigrations({ databaseUrl: getConnectionString() })).toEqual([]);
}, 60000);

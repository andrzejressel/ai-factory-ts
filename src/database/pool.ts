import { Pool } from 'pg';

/**
 * Default PostgreSQL connection string, matching `docker-compose.yml`
 * (the same default used by the LangGraph checkpointer).
 */
export const DEFAULT_POSTGRES_CONNECTION_STRING =
  'postgresql://langgraph:langgraph@localhost:5432/langgraph';

/**
 * Returns the PostgreSQL connection string to use.
 *
 * Reads `POSTGRES_CONNECTION_STRING` and falls back to
 * {@link DEFAULT_POSTGRES_CONNECTION_STRING}.
 */
export function getPostgresConnectionString(): string {
  return process.env['POSTGRES_CONNECTION_STRING'] || DEFAULT_POSTGRES_CONNECTION_STRING;
}

/**
 * Creates a new pg connection pool.
 *
 * @param connectionString - PostgreSQL connection string (defaults to
 *   {@link getPostgresConnectionString})
 * @returns A pg `Pool` that the caller is responsible for closing (`pool.end()`)
 */
export function createDatabasePool(connectionString: string = getPostgresConnectionString()): Pool {
  return new Pool({ connectionString });
}

let sharedPool: Pool | null = null;

/**
 * Returns a lazily created, process-wide connection pool.
 *
 * @returns The shared pg `Pool`
 */
export function getSharedDatabasePool(): Pool {
  if (!sharedPool) {
    sharedPool = createDatabasePool();
  }
  return sharedPool;
}

/**
 * Closes the pool returned by {@link getSharedDatabasePool}, if it was created.
 */
export async function closeSharedDatabasePool(): Promise<void> {
  if (!sharedPool) {
    return;
  }

  const pool = sharedPool;
  sharedPool = null;
  await pool.end();
}

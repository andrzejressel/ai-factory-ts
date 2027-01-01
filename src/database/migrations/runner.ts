import type { Pool, PoolClient } from 'pg';
import { migrations as defaultMigrations } from './index.ts';
import type { Migration } from './migration.ts';

/** Arbitrary key used with `pg_advisory_lock` so concurrent migrators do not race. */
const MIGRATION_ADVISORY_LOCK_KEY = 4815162342;

export interface AppliedMigration {
  id: string;
  owner: string;
  appliedAt: Date;
}

/**
 * Runs the given migrations that have not been applied yet.
 *
 * Applied migrations are tracked in the `schema_migrations` table. Each
 * migration runs inside its own transaction and is recorded in the same
 * transaction, so a failing migration leaves no partial state behind.
 *
 * A session-level advisory lock is held for the duration of the run, making it
 * safe to call this from multiple processes at once.
 *
 * @param pool - pg connection pool to run the migrations on
 * @param migrations - migrations to apply, in order (defaults to all project migrations)
 * @returns The migrations that were applied by this call
 */
export async function runMigrations(
  pool: Pool,
  migrations: Migration[] = defaultMigrations
): Promise<AppliedMigration[]> {
  const client = await pool.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        owner text NOT NULL,
        description text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const appliedIds = await getAppliedMigrationIds(client);
    const applied: AppliedMigration[] = [];

    for (const migration of migrations) {
      if (appliedIds.has(migration.id)) {
        continue;
      }

      await applyMigration(client, migration);
      applied.push({
        id: migration.id,
        owner: migration.owner,
        appliedAt: new Date(),
      });
    }

    return applied;
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
    } finally {
      client.release();
    }
  }
}

async function getAppliedMigrationIds(client: PoolClient): Promise<Set<string>> {
  const result = await client.query<{ id: string }>('SELECT id FROM schema_migrations');
  return new Set(result.rows.map((row) => row.id));
}

async function applyMigration(client: PoolClient, migration: Migration): Promise<void> {
  console.log(`Applying migration ${migration.id} (owner: ${migration.owner})...`);

  await client.query('BEGIN');
  try {
    await client.query(migration.sql);
    await client.query(
      'INSERT INTO schema_migrations (id, owner, description) VALUES ($1, $2, $3)',
      [migration.id, migration.owner, migration.description]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw new Error(
      `Migration ${migration.id} failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  console.log(`Migration ${migration.id} applied.`);
}

/**
 * Lists the migrations that have been applied to the database, oldest first.
 *
 * @param pool - pg connection pool to query
 */
export async function getAppliedMigrations(pool: Pool): Promise<AppliedMigration[]> {
  const result = await pool.query<{ id: string; owner: string; applied_at: Date }>(
    'SELECT id, owner, applied_at FROM schema_migrations ORDER BY applied_at, id'
  );

  return result.rows.map((row) => ({
    id: row.id,
    owner: row.owner,
    appliedAt: row.applied_at,
  }));
}

import { runner } from 'node-pg-migrate';
import { fileURLToPath } from 'node:url';
import { getPostgresConnectionString } from './pool.ts';

/** A migration applied by {@link runMigrations} (mirrors node-pg-migrate's `RunMigration`). */
export interface AppliedMigration {
  /** Absolute path of the migration file. */
  path: string;
  /** Migration name, i.e. the file name without the `.sql` extension. */
  name: string;
  /** Ordering timestamp derived from the numeric file prefix. */
  timestamp: number;
}

/**
 * Directory containing the SQL migration files.
 *
 * Resolved relative to this module (not `process.cwd()`), so migrations are
 * found no matter which directory the process was started from.
 */
export const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url));

/** Name of the table node-pg-migrate uses to track applied migrations. */
export const MIGRATIONS_TABLE = 'schema_migrations';

export interface RunMigrationsOptions {
  /** PostgreSQL connection string (defaults to {@link getPostgresConnectionString}). */
  databaseUrl?: string;
  /** When true, node-pg-migrate prints every SQL statement it runs. */
  verbose?: boolean;
}

/**
 * Applies all pending SQL migrations from {@link MIGRATIONS_DIR}.
 *
 * Safe to call repeatedly — already applied migrations are skipped, so this can
 * be run on every process start (the web server does this at startup).
 *
 * @returns The migrations that were applied by this call (empty when up to date)
 */
export async function runMigrations(
  options: RunMigrationsOptions = {}
): Promise<AppliedMigration[]> {
  const { databaseUrl = getPostgresConnectionString(), verbose = false } = options;

  const applied = await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    migrationsTable: MIGRATIONS_TABLE,
    count: undefined,
    direction: 'up',
    checkOrder: true,
    noLock: false,
    singleTransaction: true,
    verbose,
    ignorePattern: '\\..*',
  });

  if (applied.length === 0) {
    console.log('Database is already up to date.');
  } else {
    console.log(`Applied ${applied.length} migration(s):`);
    for (const migration of applied) {
      console.log(`  - ${migration.name}`);
    }
  }

  return applied;
}

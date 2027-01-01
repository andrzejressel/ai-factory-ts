/**
 * Database access layer.
 *
 * - `pool.ts` — pg connection pool helpers (`createDatabasePool`, `getSharedDatabasePool`)
 * - `agent-run-repository.ts` — repository abstraction over the `agent_runs` table
 * - `run-migrations.ts` — `runMigrations()` — applies pending SQL migrations (via node-pg-migrate)
 * - `migrate.ts` — CLI entry point that applies SQL migrations
 */
export {
  DEFAULT_POSTGRES_CONNECTION_STRING,
  getPostgresConnectionString,
  createDatabasePool,
  getSharedDatabasePool,
  closeSharedDatabasePool,
} from './pool.ts';

export { runMigrations, MIGRATIONS_DIR, MIGRATIONS_TABLE } from './run-migrations.ts';
export type { AppliedMigration, RunMigrationsOptions } from './run-migrations.ts';

export { AgentRunRepository } from './agent-run-repository.ts';
export type {
  AgentRun,
  AgentRunStatus,
  CreateAgentRunInput,
  UpdateAgentRunInput,
} from './agent-run-repository.ts';

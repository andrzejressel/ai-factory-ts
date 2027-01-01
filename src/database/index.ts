/**
 * Database access layer.
 *
 * - `pool.ts` — pg connection pool helpers (`createDatabasePool`, `getSharedDatabasePool`)
 * - `migrations/` — SQL migrations as TypeScript modules plus the migration runner
 * - `agent-run-repository.ts` — repository abstraction over the `agent_runs` table
 * - `migrate.ts` — CLI entry point that applies all pending migrations
 */
export {
  DEFAULT_POSTGRES_CONNECTION_STRING,
  getPostgresConnectionString,
  createDatabasePool,
  getSharedDatabasePool,
  closeSharedDatabasePool,
} from './pool.ts';

export { runMigrations, getAppliedMigrations } from './migrations/runner.ts';
export type { AppliedMigration } from './migrations/runner.ts';
export { migrations } from './migrations/index.ts';
export type { Migration } from './migrations/migration.ts';

export { AgentRunRepository } from './agent-run-repository.ts';
export type {
  AgentRun,
  AgentRunStatus,
  CreateAgentRunInput,
  UpdateAgentRunInput,
} from './agent-run-repository.ts';

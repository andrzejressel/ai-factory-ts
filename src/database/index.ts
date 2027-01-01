/**
 * Database access layer.
 *
 * - `pool.ts` — pg connection pool helpers (`createDatabasePool`, `getSharedDatabasePool`)
 * - `agent-run-repository.ts` — repository abstraction over the `agent_runs` table
 * - `migrate.ts` — CLI entry point that applies SQL migrations (via node-pg-migrate)
 */
export {
  DEFAULT_POSTGRES_CONNECTION_STRING,
  getPostgresConnectionString,
  createDatabasePool,
  getSharedDatabasePool,
  closeSharedDatabasePool,
} from './pool.ts';

export { AgentRunRepository } from './agent-run-repository.ts';
export type {
  AgentRun,
  AgentRunStatus,
  CreateAgentRunInput,
  UpdateAgentRunInput,
} from './agent-run-repository.ts';

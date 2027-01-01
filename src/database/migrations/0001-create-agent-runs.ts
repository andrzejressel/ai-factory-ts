import type { Migration } from './migration.ts';

/**
 * Creates the `agent_runs` table — a simple record of agent runs
 * (which agent ran, on which LangGraph thread, and how it ended).
 *
 * Owner: andrzejressel
 */
export const createAgentRunsMigration: Migration = {
  id: '0001-create-agent-runs',
  owner: 'andrzejressel',
  description: 'Creates the agent_runs table used to track agent runs.',
  sql: `
    CREATE TABLE agent_runs (
      id uuid PRIMARY KEY,
      agent text NOT NULL,
      thread_id text,
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'succeeded', 'failed')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE INDEX agent_runs_agent_idx ON agent_runs (agent);
    CREATE INDEX agent_runs_thread_id_idx ON agent_runs (thread_id);
  `,
};

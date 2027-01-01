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

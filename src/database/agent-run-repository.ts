import type { Pool, QueryResultRow } from 'pg';
import { uuidv7 } from 'uuidv7';

export type AgentRunStatus = 'pending' | 'running' | 'succeeded' | 'failed';

export interface AgentRun {
  id: string;
  agent: string;
  threadId: string | null;
  status: AgentRunStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateAgentRunInput {
  /** Agent name, e.g. `research`. */
  agent: string;
  /** LangGraph thread id, if the run is checkpointed. */
  threadId?: string | null;
  /** Initial status. Defaults to `pending`. */
  status?: AgentRunStatus;
  /** Optional explicit id. Defaults to a freshly generated UUIDv7. */
  id?: string;
}

export interface UpdateAgentRunInput {
  status?: AgentRunStatus;
  threadId?: string | null;
}

/** Shape of a row in the `agent_runs` table. */
interface AgentRunRow extends QueryResultRow {
  id: string;
  agent: string;
  thread_id: string | null;
  status: AgentRunStatus;
  created_at: Date;
  updated_at: Date;
}

function mapRow(row: AgentRunRow): AgentRun {
  return {
    id: row.id,
    agent: row.agent,
    threadId: row.thread_id,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const COLUMNS = 'id, agent, thread_id, status, created_at, updated_at';

/**
 * Repository (data access abstraction) over the `agent_runs` table.
 *
 * @example
 * ```ts
 * import { AgentRunRepository } from './agent-run-repository.ts';
 * import { getSharedDatabasePool } from './pool.ts';
 *
 * const repository = new AgentRunRepository(getSharedDatabasePool());
 * const run = await repository.create({ agent: 'research', threadId: 'my-thread' });
 * await repository.updateStatus(run.id, 'running');
 * ```
 */
export class AgentRunRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  /**
   * Inserts a new run and returns the stored row.
   */
  async create(input: CreateAgentRunInput): Promise<AgentRun> {
    const result = await this.pool.query<AgentRunRow>(
      `INSERT INTO agent_runs (id, agent, thread_id, status)
       VALUES ($1, $2, $3, $4)
       RETURNING ${COLUMNS}`,
      [input.id ?? uuidv7(), input.agent, input.threadId ?? null, input.status ?? 'pending']
    );

    return mapRow(result.rows[0]!);
  }

  /**
   * Returns a run by id, or `null` if it does not exist.
   */
  async findById(id: string): Promise<AgentRun | null> {
    const result = await this.pool.query<AgentRunRow>(
      `SELECT ${COLUMNS} FROM agent_runs WHERE id = $1`,
      [id]
    );

    return result.rows[0] ? mapRow(result.rows[0]) : null;
  }

  /**
   * Returns all runs for the given agent, newest first.
   */
  async findByAgent(agent: string): Promise<AgentRun[]> {
    const result = await this.pool.query<AgentRunRow>(
      `SELECT ${COLUMNS} FROM agent_runs WHERE agent = $1 ORDER BY created_at DESC, id DESC`,
      [agent]
    );

    return result.rows.map(mapRow);
  }

  /**
   * Returns all runs associated with the given LangGraph thread, newest first.
   */
  async findByThreadId(threadId: string): Promise<AgentRun[]> {
    const result = await this.pool.query<AgentRunRow>(
      `SELECT ${COLUMNS} FROM agent_runs WHERE thread_id = $1 ORDER BY created_at DESC, id DESC`,
      [threadId]
    );

    return result.rows.map(mapRow);
  }

  /**
   * Returns all runs, newest first.
   */
  async findAll(): Promise<AgentRun[]> {
    const result = await this.pool.query<AgentRunRow>(
      `SELECT ${COLUMNS} FROM agent_runs ORDER BY created_at DESC, id DESC`
    );

    return result.rows.map(mapRow);
  }

  /**
   * Applies the given changes to a run and returns the updated row,
   * or `null` if the run does not exist.
   */
  async update(id: string, input: UpdateAgentRunInput): Promise<AgentRun | null> {
    const sets: string[] = [];
    const values: unknown[] = [];

    if (input.status !== undefined) {
      values.push(input.status);
      sets.push(`status = $${values.length}`);
    }

    if (input.threadId !== undefined) {
      values.push(input.threadId);
      sets.push(`thread_id = $${values.length}`);
    }

    if (sets.length === 0) {
      return this.findById(id);
    }

    values.push(id);
    const result = await this.pool.query<AgentRunRow>(
      `UPDATE agent_runs
       SET ${sets.join(', ')}, updated_at = now()
       WHERE id = $${values.length}
       RETURNING ${COLUMNS}`,
      values
    );

    return result.rows[0] ? mapRow(result.rows[0]) : null;
  }

  /**
   * Convenience wrapper around {@link AgentRunRepository.update} that only
   * changes the run's status.
   */
  async updateStatus(id: string, status: AgentRunStatus): Promise<AgentRun | null> {
    return this.update(id, { status });
  }

  /**
   * Deletes a run. Returns `true` if a row was deleted.
   */
  async delete(id: string): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM agent_runs WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  }
}

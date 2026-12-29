import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { Pool } from 'pg';

/**
 * Creates a PostgreSQL-backed LangGraph checkpointer.
 *
 * This enables state persistence across graph runs, allowing LangGraph
 * agents to resume from checkpoints, support time-travel debugging, and
 * maintain conversation history across sessions.
 *
 * @param connectionString - PostgreSQL connection string
 *   (e.g. 'postgresql://langgraph:langgraph@localhost:5432/langgraph')
 * @param schema - Optional database schema name (defaults to 'public')
 * @returns A PostgresSaver instance ready to be used as a LangGraph checkpointer
 *
 * @example
 * ```ts
 * import { createPostgresCheckpointer } from './langgraph-postgres-checkpointer.ts';
 * import { StateGraph } from '@langchain/langgraph';
 *
 * const checkpointer = createPostgresCheckpointer(
 *   'postgresql://langgraph:langgraph@localhost:5432/langgraph'
 * );
 *
 * const graph = new StateGraph({ ... })
 *   .addNode(...)
 *   .addEdge(...)
 *   .compile({ checkpointer });
 *
 * const config = { configurable: { thread_id: 'my-thread-1' } };
 * await graph.invoke({ messages: [...] }, config);
 * ```
 */
export function createPostgresCheckpointer(
  connectionString: string,
  schema?: string
): PostgresSaver {
  const checkpointer = PostgresSaver.fromConnString(connectionString, {
    schema,
  });

  // Setup the necessary tables in the database (idempotent).
  void checkpointer.setup();

  return checkpointer;
}

/**
 * Creates a PostgreSQL-backed LangGraph checkpointer using an existing pg Pool.
 *
 * @param pool - An existing node-postgres connection pool
 * @param schema - Optional database schema name (defaults to 'public')
 * @returns A PostgresSaver instance ready to be used as a LangGraph checkpointer
 *
 * @example
 * ```ts
 * import { createPostgresCheckpointerFromPool } from './langgraph-postgres-checkpointer.ts';
 * import { Pool } from 'pg';
 * import { StateGraph } from '@langchain/langgraph';
 *
 * const pool = new Pool({
 *   connectionString: 'postgresql://langgraph:langgraph@localhost:5432/langgraph',
 * });
 *
 * const checkpointer = createPostgresCheckpointerFromPool(pool);
 * const graph = new StateGraph({ ... }).compile({ checkpointer });
 * ```
 */
export function createPostgresCheckpointerFromPool(pool: Pool, schema?: string): PostgresSaver {
  const checkpointer = new PostgresSaver(pool, undefined, {
    schema,
  });

  // Setup the necessary tables in the database (idempotent).
  void checkpointer.setup();

  return checkpointer;
}

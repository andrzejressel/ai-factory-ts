import type { Migration } from './migration.ts';
import { createAgentRunsMigration } from './0001-create-agent-runs.ts';

/**
 * All migrations, in the order they must be applied.
 *
 * Append new migrations to the end of this list; never reorder or edit an
 * already applied migration.
 */
export const migrations: Migration[] = [createAgentRunsMigration];

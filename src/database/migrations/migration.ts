/**
 * A single, immutable database migration.
 *
 * Migrations are plain SQL strings kept in TypeScript modules (rather than
 * `.sql` files) so they are compiled together with the rest of the project by
 * `tsc` and do not require a copy step when building to `dist/`.
 */
export interface Migration {
  /** Unique, human-readable migration identifier, e.g. `0001-create-agent-runs`. */
  id: string;
  /** Who owns this migration (the author responsible for it), e.g. `andrzejressel`. */
  owner: string;
  /** Short description of what the migration does. */
  description: string;
  /** SQL to execute. Runs inside a single transaction. */
  sql: string;
}

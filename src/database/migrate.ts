import { runner } from 'node-pg-migrate';
import { getPostgresConnectionString } from './pool.ts';

async function main() {
  console.log('=== Database migrations ===');

  const applied = await runner({
    databaseUrl: getPostgresConnectionString(),
    dir: 'src/database/migrations',
    migrationsTable: 'schema_migrations',
    count: undefined,
    direction: 'up',
    checkOrder: true,
    noLock: false,
    singleTransaction: true,
    verbose: false,
    ignorePattern: '\..*',
  });

  if (applied.length === 0) {
    console.log('Database is already up to date.');
  } else {
    console.log(`Applied ${applied.length} migration(s):`);
    for (const migration of applied) {
      console.log(`  - ${migration.name}`);
    }
  }
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

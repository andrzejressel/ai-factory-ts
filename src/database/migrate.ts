import { closeSharedDatabasePool, getSharedDatabasePool, runMigrations } from './index.ts';

async function main() {
  console.log('=== Database migrations ===');

  const pool = getSharedDatabasePool();

  try {
    const applied = await runMigrations(pool);

    if (applied.length === 0) {
      console.log('Database is already up to date.');
    } else {
      console.log(`Applied ${applied.length} migration(s):`);
      for (const migration of applied) {
        console.log(`  - ${migration.id} (owner: ${migration.owner})`);
      }
    }
  } finally {
    await closeSharedDatabasePool();
  }
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

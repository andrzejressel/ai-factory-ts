import { runMigrations } from './run-migrations.ts';

async function main() {
  console.log('=== Database migrations ===');

  await runMigrations();
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

import { runAgentsUpdateAgent } from './agents-update.ts';

async function main() {
  console.log('=== AGENTS.md Update Agent ===');

  await runAgentsUpdateAgent();
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

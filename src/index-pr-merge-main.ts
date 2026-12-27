import 'dotenv/config';

import { runPrMergeMain } from './pr-merge-main.ts';
import Enquirer from 'enquirer';
import { initLangSmith } from './observability.ts';

// Initialize LangSmith observability (see src/observability.ts).
initLangSmith();

async function main() {
  console.log('=== PR Merge Main ===');

  // Prompt for PR URL if not provided as CLI argument
  const prUrlArg = process.argv[2];
  let prUrl = prUrlArg;
  if (!prUrl) {
    const response = await Enquirer.prompt({
      type: 'text',
      name: 'prUrl',
      message: 'Enter GitHub PR URL (e.g. https://github.com/owner/repo/pull/123):',
    });
    prUrl = (response as { prUrl: string }).prUrl;
  }

  if (!prUrl) {
    console.error('PR URL is required.');
    process.exit(1);
  }

  await runPrMergeMain(prUrl);
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

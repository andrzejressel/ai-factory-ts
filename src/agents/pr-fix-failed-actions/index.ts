import { runPrFixFailedActions } from './pr-fix-failed-actions.ts';
import inquirer from 'inquirer';

async function main() {
  console.log('=== PR Fix Failed Actions ===');

  // Prompt for PR URL if not provided as CLI argument
  const prUrlArg = process.argv[2];
  let prUrl = prUrlArg;
  if (!prUrl) {
    const response = await inquirer.prompt([
      {
        type: 'editor',
        name: 'prUrl',
        message: 'Enter GitHub PR URL (e.g. https://github.com/owner/repo/pull/123):',
      },
    ]);
    prUrl = (response as { prUrl: string }).prUrl;
  }

  if (!prUrl) {
    console.error('PR URL is required.');
    process.exit(1);
  }

  await runPrFixFailedActions(prUrl);
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

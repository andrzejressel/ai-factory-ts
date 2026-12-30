import { runPrReviewAgent } from './pr-review.ts';
import inquirer from 'inquirer';

async function main() {
  // Check for CLI arguments first
  const prUrl = process.argv[2];

  let finalPrUrl = prUrl;

  if (!finalPrUrl) {
    // Prompt interactively
    const answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'prUrl',
        message: 'Enter the GitHub PR URL (e.g., https://github.com/owner/repo/pull/123):',
        validate: (input) => {
          if (!input.trim()) return 'PR URL is required';
          if (!input.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+\/?$/)) {
            return 'Invalid PR URL format. Expected: https://github.com/owner/repo/pull/123';
          }
          return true;
        },
      },
    ]);
    finalPrUrl = answers.prUrl;
  }

  try {
    await runPrReviewAgent(finalPrUrl);
    console.log('\n✅ PR review completed successfully!');
  } catch (error) {
    console.error('\n❌ PR review failed:', error);
    process.exit(1);
  }
}

main();

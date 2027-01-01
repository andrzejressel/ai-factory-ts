import { runIssueRefinerAgent } from './issue-refiner.ts';
import inquirer from 'inquirer';

async function main(): Promise<void> {
  console.log('=== Issue Refiner Agent ===');
  console.log('This agent analyzes a GitHub issue and adds refinement questions to it.');
  console.log('');

  // Check for command line arguments first
  const args = process.argv.slice(2);
  let issueUrl = '';

  if (args.length > 0) {
    issueUrl = args[0];
  } else {
    // Prompt for issue URL if not provided
    const answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'issueUrl',
        message: 'Enter the GitHub issue URL (e.g., https://github.com/owner/repo/issues/123):',
        validate: (input: string) => {
          if (!input.trim()) {
            return 'Issue URL is required';
          }
          const urlPattern = /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+\/?$/;
          if (!urlPattern.test(input.trim())) {
            return 'Invalid URL format. Expected: https://github.com/owner/repo/issues/123';
          }
          return true;
        },
      },
    ]);
    issueUrl = answers.issueUrl;
  }

  console.log(`Processing issue: ${issueUrl}`);
  console.log('');

  try {
    await runIssueRefinerAgent(issueUrl);
    console.log('');
    console.log('✅ Issue refinement complete!');
  } catch (error) {
    console.error('');
    console.error('❌ Issue refiner failed:');
    console.error(error);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

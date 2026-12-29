import { runPrAgent } from './pr-agent.ts';
import inquirer from 'inquirer';

async function main() {
  console.log('=== PR Agent Main ===');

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

  // Prompt for command if not provided as CLI argument
  const commandArg = process.argv[3];
  let command = commandArg;
  if (!command) {
    const response = await inquirer.prompt([
      {
        type: 'editor',
        name: 'command',
        message: 'Enter the command for the agent to execute:',
      },
    ]);
    command = (response as { command: string }).command;
  }

  if (!prUrl || !command) {
    console.error('Both PR URL and command are required.');
    process.exit(1);
  }

  await runPrAgent(prUrl, command);
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

import { runResearchAgent } from './research.ts';
import Enquirer from 'enquirer';

async function main() {
  console.log('=== Research Agent ===');

  console.log('Obtaining user message...');

  const response = await Enquirer.prompt({
    type: 'text',
    name: 'message',
    message: 'Enter your message (press Enter twice to submit, or Ctrl+C to cancel):',
    multiline: true,
  });

  const userMessage = (response as { message: string }).message;

  await runResearchAgent(userMessage);
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

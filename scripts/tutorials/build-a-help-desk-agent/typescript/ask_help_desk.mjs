// Ask the help-desk agent three questions in one conversation and print each step.
//
// The agent runs on AcruxCore: it searches the policies, queries the orders table and loops until
// it has an answer. The first question starts a conversation; the second and third continue it
// with the conversation id the first run returns, so the agent reads the earlier turns.
//
// Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
// Usage: node ask_help_desk.mjs ["your question" ...]
import { acruxcore } from '@acruxcoreai/sdk';

const QUESTIONS = process.argv.length > 2 ? process.argv.slice(2) : [
  'I bought a Trail 2 tent three weeks ago and used it once. Can I still return it, and how much do I get back?',
  'Where is my order 20401?',
  'Which product category was returned most often, and how many orders are still waiting to ship?',
];

// AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
const hub = new acruxcore({ baseUrl: process.env.ACRUXCORE_BASE_URL || 'https://api.acruxcore.com/api/v1' });
let conversationId;
for (const question of QUESTIONS) {
  console.log(`Q: ${question}`);
  // Without newConversation the run keeps no history and its conversationId is null.
  const turn = conversationId ? { conversationId } : { newConversation: true };
  for await (const event of hub.agents.stream('Help desk', { message: question, ...turn })) {
    if (event.type === 'step.llm') {
      for (const call of event.toolCalls) console.log(`  model calls ${call.name}(${call.arguments})`);
    } else if (event.type === 'run.failed' && !event.run) {
      // A run that fails before it is recorded carries only the error, no run.
      console.error(`The run failed: ${event.error.message} (${event.error.code})`);
      process.exit(1);
    } else if (event.type === 'run.completed' || event.type === 'run.failed') {
      conversationId = event.run.conversationId;
      console.log(`A: ${event.run.output}`);
      console.log(`   status=${event.run.status}  cost=$${(event.run.costUsd ?? 0).toFixed(6)}  trace=${event.run.traceId}\n`);
    }
  }
}

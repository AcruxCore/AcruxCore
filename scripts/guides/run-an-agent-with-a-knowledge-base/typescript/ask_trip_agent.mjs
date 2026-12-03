// Ask the trip-planner agent a question and print each step as it happens.
//
// The agent runs on AcruxCore: it searches the knowledge base, calls the weather tool and
// loops until it has an answer. This script sends the message and reads the steps.
//
// Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
// Usage: node ask_trip_agent.mjs ["your question"]
import { acruxcore } from '@acruxcoreai/sdk';

const QUESTION =
  process.argv[2] ??
  "I'd like a winter trip with snow. Which one do you have, what does it cost, and what is the weather like there right now?";

// AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
const hub = new acruxcore({ baseUrl: process.env.ACRUXCORE_BASE_URL || 'https://api.acruxcore.com/api/v1' });
console.log(`Q: ${QUESTION}\n`);
for await (const event of hub.agents.stream('Trip planner', { message: QUESTION })) {
  if (event.type === 'step.llm') {
    for (const call of event.toolCalls) console.log(`  step ${event.step}: model calls ${call.name}(${call.arguments})`);
  } else if (event.type === 'step.tool') {
    console.log(`  step ${event.step}: ${event.name} -> ok=${event.ok}`);
  } else if (event.type === 'run.failed' && !event.run) {
    // A run that fails before it is recorded carries only the error, no run.
    console.error(`\nThe run failed: ${event.error.message} (${event.error.code})`);
    process.exit(1);
  } else if (event.type === 'run.completed' || event.type === 'run.failed') {
    console.log(`\nA: ${event.run.output}\n`);
    console.log(`status=${event.run.status}  trace=${event.run.traceId}`);
  }
}

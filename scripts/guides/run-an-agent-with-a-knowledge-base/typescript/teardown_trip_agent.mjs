// Delete everything setup_trip_agent.mjs (or the dashboard steps) created, so you can start again.
//
// Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
import { acruxcore } from '@acruxcoreai/sdk';

// AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
const hub = new acruxcore({ baseUrl: process.env.ACRUXCORE_BASE_URL || 'https://api.acruxcore.com/api/v1' });
for (const agent of await hub.agents.list()) {
  if (agent.name === 'Trip planner') await hub.agents.delete(agent.id);
}
for (const kb of await hub.knowledgeBases.list()) {
  if (kb.name === 'Trip itineraries') await hub.knowledgeBases.delete(kb.id);
}
for (const tool of (await hub.tools.list({ search: 'get_trip_weather' })).data) {
  if (tool.name === 'get_trip_weather') await hub.tools.delete(tool.id);
}
for (const prompt of (await hub.prompts.list({ search: 'trip-planner' })).data) {
  if (prompt.name === 'trip-planner') await hub.prompts.delete(prompt.id);
}
console.log('Removed the trip-planner agent, prompt, tool and knowledge base.');

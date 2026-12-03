// Delete everything setup_help_desk.mjs (or the dashboard steps) created, so you can start again.
//
// Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
import { acruxcore } from '@acruxcoreai/sdk';

// AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
const hub = new acruxcore({ baseUrl: process.env.ACRUXCORE_BASE_URL || 'https://api.acruxcore.com/api/v1' });
for (const agent of await hub.agents.list()) {
  if (agent.name === 'Help desk') await hub.agents.delete(agent.id);
}
for (const kb of await hub.knowledgeBases.list()) {
  if (kb.name === 'Help desk policies' || kb.name === 'Help desk orders') await hub.knowledgeBases.delete(kb.id);
}
for (const prompt of (await hub.prompts.list({ search: 'help-desk' })).data) {
  if (prompt.name === 'help-desk') await hub.prompts.delete(prompt.id);
}
console.log('Removed the help-desk agent, prompt and both knowledge bases.');

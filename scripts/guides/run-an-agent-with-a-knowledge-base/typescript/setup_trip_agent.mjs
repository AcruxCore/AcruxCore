// Set up the trip-planner agent from the guide "Run an agent with a knowledge base".
//
// Creates, all through the SDK:
//   1. the knowledge base `Trip itineraries`, with the three files in ../data/itineraries
//   2. the HTTP tool `get_trip_weather` (calls wttr.in, needs no key)
//   3. the prompt `trip-planner`, with the weather tool connected
//   4. the agent `Trip planner`: the prompt, a chat model and the knowledge base
//
// Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1),
// and CHAT_MODEL and EMBED_MODEL: the names of a chat model and an embedding model in your gateway
// (Gateway → Models). Defaults: gpt-4o-mini and text-embedding-3-small. Each model's Kind must match
// its use: Chat for CHAT_MODEL, Embedding for EMBED_MODEL, or the API refuses it with MODEL_KIND_MISMATCH.
// Run teardown_trip_agent.mjs first if you ran this before.
import { readFileSync, readdirSync } from 'node:fs';
import { acruxcore } from '@acruxcoreai/sdk';

const DATA = new URL('../data/', import.meta.url);
const read = (path) => readFileSync(new URL(path, DATA), 'utf8');
// AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
const hub = new acruxcore({ baseUrl: process.env.ACRUXCORE_BASE_URL || 'https://api.acruxcore.com/api/v1' });

// Agents and knowledge bases take a model id; look it up by the name the dashboard shows.
const models = await hub.models.list();
const modelId = (name) => {
  const model = models.find((m) => m.publicName === name);
  if (!model) throw new Error(`No gateway model named ${name}`);
  return model.id;
};
const chatModel = modelId(process.env.CHAT_MODEL ?? 'gpt-4o-mini');
const embedModel = modelId(process.env.EMBED_MODEL ?? 'text-embedding-3-small');

// 1. Knowledge base. The description tells the model when to search it.
const kb = await hub.knowledgeBases.create({
  name: 'Trip itineraries',
  embeddingModelId: embedModel,
  description: "The agency's trip itineraries: destination, season, price and day-by-day plan.",
});
const files = readdirSync(new URL('itineraries/', DATA)).sort();
await hub.knowledgeBases.uploadFiles(
  kb.id,
  files.map((filename) => ({ filename, data: read(`itineraries/${filename}`) })),
);

// Files are chunked and embedded in the background; wait until all are ready.
for (;;) {
  const docs = await hub.knowledgeBases.listDocuments(kb.id);
  const failed = docs.find((d) => d.status === 'failed');
  if (failed) throw new Error(`${failed.filename} failed: ${failed.error}`);
  if (docs.every((d) => d.status === 'ready')) break;
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

const [hit] = await hub.knowledgeBases.search(kb.id, 'a trip with snow', { topK: 1 });
console.log(`Search 'a trip with snow': ${hit.filename} (score ${hit.score.toFixed(2)})`);

// 2. Weather tool: AcruxCore calls wttr.in and trims the reply with the transform.
const tool = await hub.tools.create({ name: 'get_trip_weather', description: 'Current weather and a 3-day forecast for one city.' });
await hub.tools.commitVersion(tool.id, {
  parametersSchema: {
    type: 'object',
    required: ['city'],
    properties: { city: { type: 'string', description: "City name, e.g. 'Rovaniemi'." } },
    additionalProperties: false,
  },
  executor: {
    type: 'http',
    method: 'GET',
    url: 'https://wttr.in/{{arg.city}}',
    headers: [],
    query: [{ name: 'format', value: 'j1' }],
    responseTransform: read('weather_transform.js'),
  },
  description: 'Get the current weather and a three-day forecast for one city.',
});

// 3. Prompt, then connect the weather tool to it. The first version becomes `production`.
const prompt = await hub.prompts.create({ name: 'trip-planner' });
await hub.prompts.commitVersion(prompt.id, { messages: [{ role: 'system', content: read('system-prompt.txt') }] });
await hub.prompts.setToolBinding(prompt.id, tool.id, { toolAlias: 'production' });

// 4. Agent. Attaching the knowledge base is enough: no tool binding for it.
const agent = await hub.agents.create({
  name: 'Trip planner',
  promptId: prompt.id,
  modelId: chatModel,
  knowledgeBases: [{ knowledgeBaseId: kb.id, topK: 3 }],
});
console.log(`Agent ${agent.name} (${agent.id})`);
console.log('Tools the model sees:', [...agent.knowledgeBases.map((k) => k.toolName), ...agent.tools.map((t) => t.name)]);

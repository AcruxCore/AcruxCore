// Set up the help-desk agent from the tutorial "Build a help-desk agent from documents and a spreadsheet".
//
// Creates, all through the SDK:
//   1. the prompt `help-desk`, with the system message in ../data/system-prompt.txt
//   2. the documents knowledge base `Help desk policies`
//   3. the tables knowledge base `Help desk orders`
//   4. the agent `Help desk`: the prompt, a chat model and both knowledge bases
//   5. the files: the four policies in ../data/policies and ../data/orders.csv
//
// Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1),
// CHAT_MODEL and EMBED_MODEL (the names of a chat model and an embedding model in Gateway → Models;
// defaults gpt-4o-mini and text-embedding-3-small). Optional: RERANK_MODEL and DECISION_MODEL,
// the names of a rerank model and a decision model, to rerank and filter the policy search.
// Run teardown_help_desk.mjs first if you ran this before.
import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { acruxcore } from '@acruxcoreai/sdk';

const DATA = new URL('../data/', import.meta.url);
// AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
const hub = new acruxcore({ baseUrl: process.env.ACRUXCORE_BASE_URL || 'https://api.acruxcore.com/api/v1' });

// Agents and knowledge bases take a model id; look it up by the name the dashboard shows.
const models = await hub.models.list();
// An unset optional model gives null (that search stage stays off); an unknown name stops the script.
const modelId = (name) => {
  if (!name) return null;
  const model = models.find((m) => m.publicName === name);
  if (!model) throw new Error(`No gateway model named ${name}`);
  return model.id;
};
const chatModel = modelId(process.env.CHAT_MODEL ?? 'gpt-4o-mini');
const embedModel = modelId(process.env.EMBED_MODEL ?? 'text-embedding-3-small');
const rerankModel = modelId(process.env.RERANK_MODEL);
const decisionModel = modelId(process.env.DECISION_MODEL);

// 1. Prompt. Its first version becomes `production`, which the agent follows.
const prompt = await hub.prompts.create({ name: 'help-desk' });
await hub.prompts.commitVersion(prompt.id, {
  messages: [{ role: 'system', content: await readFile(new URL('system-prompt.txt', DATA), 'utf8') }],
});

// 2. Documents base, split at Markdown headings: one chunk per policy section.
const policies = await hub.knowledgeBases.create({
  name: 'Help desk policies',
  embeddingModelId: embedModel,
  chunkStrategy: 'markdown',
  description: "The shop's policies: returns and refunds, shipping and delivery times, warranty, and product care.",
});

// 3. Tables base: one table per CSV file or Excel sheet.
const orders = await hub.knowledgeBases.create({
  kind: 'tables',
  name: 'Help desk orders',
  description:
    'Every web-shop order since October: order id, order date, country, product, category, quantity, total in EUR, status (processing, shipped, delivered or returned), ship date and delivery date.',
});

// 4. Agent. Each attached base becomes a tool; the search settings apply to this agent only.
const agent = await hub.agents.create({
  name: 'Help desk',
  promptId: prompt.id,
  modelId: chatModel,
  knowledgeBases: [
    { knowledgeBaseId: policies.id, topK: 4, rerankModelId: rerankModel, deciderModelId: decisionModel },
    { knowledgeBaseId: orders.id },
  ],
});

// 5. Files. The CSV is a table as soon as its upload returns; the policies are chunked and
//    embedded in the background, so wait until every file is ready.
await hub.knowledgeBases.uploadFiles(orders.id, [{ filename: 'orders.csv', data: await readFile(new URL('orders.csv', DATA)) }]);
const files = (await readdir(new URL('policies/', DATA))).filter((f) => f.endsWith('.md')).sort();
await hub.knowledgeBases.uploadFiles(
  policies.id,
  await Promise.all(files.map(async (f) => ({ filename: f, data: await readFile(new URL(`policies/${f}`, DATA)) }))),
);
for (;;) {
  const docs = await hub.knowledgeBases.listDocuments(policies.id);
  const failed = docs.find((d) => d.status === 'failed');
  if (failed) throw new Error(`${failed.filename} failed: ${failed.error}`);
  if (docs.every((d) => d.status === 'ready')) break;
  await sleep(1000);
}

console.log(`Agent ${agent.name} (${agent.id})`);
for (const k of agent.knowledgeBases) {
  const extras = [k.rerankModel, k.deciderModel].filter(Boolean);
  console.log(`  ${k.toolName}${extras.length ? `  (search with ${extras.join(', ')})` : ''}`);
}

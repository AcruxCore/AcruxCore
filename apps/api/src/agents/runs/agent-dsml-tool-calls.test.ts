import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import {
  authedAgent,
  bindTool,
  createPromptWithVersion,
  createTool,
  registerFakeModels,
  startFakeProvider,
  type FakeProvider,
} from '../../test-utils';
import { AgentRunner } from './agent-runner';

// DeepSeek V4 Flash, through some OpenRouter upstreams, writes its native tool-call markup
// into the answer text and returns no `tool_calls` (issue #929). This is the reply seen.
const DSML_REPLY =
  '<｜DSML｜invoke name="lookup">\n<｜DSML｜parameter name="query" string="true">add assistant to WordPress</｜DSML｜parameter>\n' +
  '<｜DSML｜parameter name="limit" string="false">3</｜DSML｜parameter>\n</｜DSML｜invoke>';

const app = createApp();
let fake: FakeProvider;
let toolServer: http.Server;
let toolUrl: string;
let toolBodies: unknown[] = [];

beforeAll(async () => {
  fake = await startFakeProvider();
  toolServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      toolBodies.push(JSON.parse(body || '{}'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"answer":"Paste the snippet into your theme footer."}');
    });
  });
  await new Promise<void>((resolve) => toolServer.listen(0, resolve));
  toolUrl = `http://localhost:${(toolServer.address() as AddressInfo).port}/lookup`;
});
beforeEach(() => {
  fake.reset();
  toolBodies = [];
});
afterAll(async () => {
  toolServer.closeAllConnections();
  await new Promise<void>((resolve) => toolServer.close(() => resolve()));
  await fake.close();
  await prisma.$disconnect();
});

/** An agent with one HTTP tool, `lookup`, taking a string `query` and a number `limit`. */
async function arrange() {
  const { agent, teamId } = await authedAgent(app);
  const models = await registerFakeModels(agent, fake);
  const promptId = await createPromptWithVersion(agent, { name: `dsml-${Date.now()}`, messages: [{ role: 'system', content: 'Help.' }] });
  await bindTool(
    agent,
    promptId,
    await createTool(agent, {
      name: 'lookup',
      executor: { type: 'http', url: toolUrl, method: 'POST' },
      parametersSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
    }),
  );
  const created = await agent.post('/api/v1/agents').send({ name: 'Docs', promptId, modelId: models.chatModelId }).expect(201);
  return { teamId, agentId: created.body.id as string };
}

describe('DeepSeek DSML tool-call markup in the answer text (issue #929)', () => {
  it('runs the tool it names and never returns the markup as the answer', async () => {
    const { teamId, agentId } = await arrange();
    fake.onChat((req) => (req.messages.some((m) => m.role === 'tool') ? { content: 'Paste the snippet into your theme footer.' } : { content: DSML_REPLY }));

    const run = await new AgentRunner().run(teamId, agentId, { message: 'How do I add the assistant to WordPress?' }, { source: 'api', gateway: { teamId } });

    expect(run).toMatchObject({ status: 'succeeded', output: 'Paste the snippet into your theme footer.' });
    expect(run.output).not.toContain('DSML');
    expect(toolBodies).toEqual([{ query: 'add assistant to WordPress', limit: 3 }]);
    // The model's next turn sees a proper tool round, not the markup.
    const second = fake.chatRequests[1]!.messages;
    const assistant = second.find((m) => m.role === 'assistant') as { content?: unknown; tool_calls?: Array<{ function: { name: string } }> };
    expect(assistant.tool_calls?.[0]?.function).toMatchObject({ name: 'lookup' });
    expect(String(assistant.content ?? '')).not.toContain('DSML');
  });

  it('leaves the answer alone when the markup names a tool the request did not offer', async () => {
    const { teamId, agentId } = await arrange();
    const reply = DSML_REPLY.replace('name="lookup"', 'name="delete_everything"');
    fake.onChat(() => ({ content: reply }));

    const run = await new AgentRunner().run(teamId, agentId, { message: 'hi' }, { source: 'api', gateway: { teamId } });

    expect(run.status).toBe('succeeded');
    expect(toolBodies).toEqual([]);
    expect(fake.chatRequests).toHaveLength(1);
  });
});

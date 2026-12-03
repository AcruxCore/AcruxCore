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
import { MAX_TOOL_CALLS_PER_STEP } from './agent-runs.types';

const app = createApp();
let fake: FakeProvider;
let toolServer: http.Server;
let toolUrl: string;
let toolHits = 0;
/** How long the HTTP tool takes to answer; each test sets its own. */
let toolDelayMs = 0;

beforeAll(async () => {
  fake = await startFakeProvider();
  toolServer = http.createServer((_req, res) => {
    toolHits += 1;
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    }, toolDelayMs);
  });
  await new Promise<void>((resolve) => toolServer.listen(0, resolve));
  toolUrl = `http://localhost:${(toolServer.address() as AddressInfo).port}/lookup`;
});
beforeEach(() => {
  fake.reset();
  toolHits = 0;
});
afterAll(async () => {
  toolServer.closeAllConnections();
  await new Promise<void>((resolve) => toolServer.close(() => resolve()));
  await fake.close();
  await prisma.$disconnect();
});

/** An agent with one HTTP tool whose first model reply asks for `calls` calls to it. */
async function arrange(calls: number) {
  const { agent, teamId } = await authedAgent(app);
  const models = await registerFakeModels(agent, fake);
  const promptId = await createPromptWithVersion(agent, { name: `limits-${Date.now()}`, messages: [{ role: 'system', content: 'Help.' }] });
  await bindTool(agent, promptId, await createTool(agent, { name: 'lookup', executor: { type: 'http', url: toolUrl, method: 'POST' } }));
  const created = await agent.post('/api/v1/agents').send({ name: 'Limits', promptId, modelId: models.chatModelId }).expect(201);
  fake.onChat((req) =>
    req.messages.some((m) => m.role === 'tool')
      ? { content: 'done' }
      : { toolCalls: Array.from({ length: calls }, () => ({ name: 'lookup', arguments: {} })) },
  );
  return { teamId, agentId: created.body.id as string };
}

describe('tool calls within one agent step', () => {
  it(`runs at most ${MAX_TOOL_CALLS_PER_STEP} and answers the rest with an error`, async () => {
    toolDelayMs = 0;
    const { teamId, agentId } = await arrange(15);

    const run = await new AgentRunner().run(teamId, agentId, { message: 'go' }, { source: 'api', gateway: { teamId } });

    expect(run).toMatchObject({ status: 'succeeded', output: 'done' });
    expect(toolHits).toBe(MAX_TOOL_CALLS_PER_STEP);
    // The model still got an answer for every call it made, as providers require.
    const toolMessages = fake.chatRequests[1]!.messages.filter((m) => m.role === 'tool');
    expect(toolMessages).toHaveLength(15);
    const skipped = toolMessages.filter((m) => String(m.content).includes('Not run'));
    expect(skipped).toHaveLength(15 - MAX_TOOL_CALLS_PER_STEP);
  });

  it('stops at the run deadline while tool calls are still running', async () => {
    toolDelayMs = 400;
    const { teamId, agentId } = await arrange(5);
    const deadlineMs = 1000;

    const started = Date.now();
    const run = await new AgentRunner().run(teamId, agentId, { message: 'go' }, { source: 'api', gateway: { teamId }, deadlineMs });
    const elapsed = Date.now() - started;

    // Five 400 ms calls would take 2 s; the run ends at its 1 s deadline instead.
    expect(run.status).toBe('failed');
    expect(run.error).toMatchObject({ code: 'AGENT_RUN_TIMEOUT' });
    expect(elapsed).toBeLessThan(deadlineMs + 700);
    expect(await prisma.agentRun.count({ where: { id: run.id, status: 'running' } })).toBe(0);
  });
});

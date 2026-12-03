import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import request from 'supertest';
import { signupTestUser, createPromptWithVersion, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { processKbIngest } from '../../knowledge/ingest/ingest.processor';

const app = createApp();
let fake: FakeProvider;
let server: Server;
let base: string;

beforeAll(async () => {
  fake = await startFakeProvider();
  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => fake.reset());
afterAll(async () => {
  delete process.env.AGENT_SSE_HEARTBEAT_MS;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await fake.close();
  await prisma.$disconnect();
});

async function arrange() {
  const ctx = await signupTestUser(app);
  const authed = { agent: request.agent(app), teamId: ctx.teamId };
  authed.agent.set('Cookie', ctx.cookie);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201);
  const up = await authed.agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).send({ filename: 'a.md', text: 'Refunds within 30 days.' }).expect(201);
  await processKbIngest({ teamId: authed.teamId, documentId: up.body.data[0].id });
  const promptId = await createPromptWithVersion(authed.agent, { name: `p-${Date.now()}`, messages: [{ role: 'system', content: 'Help.' }] });
  const agent = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Streamer', promptId, modelId: models.chatModelId, knowledgeBases: [{ knowledgeBaseId: kb.body.id }] })
    .expect(201);
  return { ...authed, agentId: agent.body.id as string, cookie: ctx.cookie };
}

function scriptSearchThenAnswer() {
  fake.onChat((req) =>
    req.messages[req.messages.length - 1]!.role === 'tool' ? { content: 'Within 30 days.' } : { toolCalls: [{ name: 'search_docs', arguments: { query: 'refund' } }] },
  );
}

/** Splits an SSE body into `{event, data}` frames and comment lines. */
function parseSse(text: string): { events: Array<{ event: string; data: any }>; comments: string[] } {
  const events: Array<{ event: string; data: any }> = [];
  const comments: string[] = [];
  for (const frame of text.split('\n\n')) {
    if (!frame.trim()) continue;
    let event = 'message';
    let data = '';
    for (const line of frame.split('\n')) {
      if (line.startsWith(':')) comments.push(line);
      else if (line.startsWith('event: ')) event = line.slice(7);
      else if (line.startsWith('data: ')) data += line.slice(6);
    }
    if (data) events.push({ event, data: JSON.parse(data) });
  }
  return { events, comments };
}

describe('POST /agents/:agentRef/runs with stream: true', () => {
  it('streams step events in order and ends with the finished run', async () => {
    const { agentId, cookie } = await arrange();
    scriptSearchThenAnswer();

    const res = await fetch(`${base}/api/v1/agents/${agentId}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ message: 'Refunds?', stream: true }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    const { events } = parseSse(await res.text());

    expect(events.map((e) => e.event)).toEqual(['run.started', 'step.llm', 'step.tool', 'step.llm', 'run.completed']);
    expect(events[0]!.data).toMatchObject({ runId: expect.any(String), traceId: expect.any(String), conversationId: null });
    expect(events[1]!.data).toMatchObject({ step: 1, toolCalls: [{ name: 'search_docs' }] });
    expect(events[2]!.data).toMatchObject({ step: 1, name: 'search_docs', ok: true });
    expect(events[4]!.data.run).toMatchObject({ status: 'succeeded', output: 'Within 30 days.', id: events[0]!.data.runId });
  });

  it('answers a pre-flight error as plain JSON with its status, and a later failure as run.failed', async () => {
    const { agentId, cookie } = await arrange();
    const bad = await fetch(`${base}/api/v1/agents/${agentId}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ message: 'x', conversationId: '00000000-0000-4000-8000-000000000000', stream: true }),
    });
    expect(bad.status).toBe(404);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBeDefined();

    fake.onChat(() => ({ status: 500, body: { error: { message: 'down' } } }));
    const res = await fetch(`${base}/api/v1/agents/${agentId}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ message: 'x', stream: true }),
    });
    const { events } = parseSse(await res.text());
    expect(events.map((e) => e.event)).toEqual(['run.started', 'run.failed']);
    expect(events[1]!.data.run.status).toBe('failed');
    expect(events[1]!.data.error.code).toEqual(expect.any(String));
  });

  it('sends heartbeat comments while a step is slow', async () => {
    const { agentId, cookie } = await arrange();
    process.env.AGENT_SSE_HEARTBEAT_MS = '40';
    fake.onChat(async () => {
      await new Promise((r) => setTimeout(r, 250));
      return { content: 'done' };
    });
    const res = await fetch(`${base}/api/v1/agents/${agentId}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ message: 'x', stream: true }),
    });
    const { comments, events } = parseSse(await res.text());
    delete process.env.AGENT_SSE_HEARTBEAT_MS;
    expect(comments.filter((c) => c === ': ping').length).toBeGreaterThanOrEqual(2);
    expect(events[events.length - 1]!.event).toBe('run.completed');
  });

  it('finishes and records the run when the client goes away mid-stream', async () => {
    const { agent, agentId, cookie } = await arrange();
    fake.onChat(async () => {
      await new Promise((r) => setTimeout(r, 300));
      return { content: 'finished anyway' };
    });
    const abort = new AbortController();
    const res = await fetch(`${base}/api/v1/agents/${agentId}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ message: 'x', stream: true }),
      signal: abort.signal,
    });
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    const runId = parseSse(first).events[0]!.data.runId as string;
    abort.abort();

    let run: { status: string; output: string } | undefined;
    for (let i = 0; i < 40; i++) {
      run = (await agent.get(`/api/v1/agents/${agentId}/runs/${runId}`).expect(200)).body;
      if (run!.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(run).toMatchObject({ status: 'succeeded', output: 'finished anyway' });
  });
});

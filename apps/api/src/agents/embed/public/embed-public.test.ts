import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../../../app';
import prisma from '../../../shared/db/client';
import { loadAuthConfig } from '../../../shared/auth/auth.config';
import { authHeaders, createPromptWithVersion, registerFakeModels, signupTestUser, startFakeProvider, type FakeProvider, type TestAuthContext } from '../../../test-utils';
import { processKbIngest } from '../../../knowledge/ingest/ingest.processor';
import { __resetVisitorLimiter } from './visitor-rate-limiter';

const app = createApp();
let fake: FakeProvider;
let server: Server;
let base: string;

const SITE = 'https://shop.example.com';
const CHUNK = 'CHUNKTEXT refunds are possible within 30 days of the purchase';
const SYSTEM = 'SYSTEMTEXT You answer questions about refunds.';
const ANSWER = 'You can get a refund within 30 days.';

beforeAll(async () => {
  fake = await startFakeProvider();
  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  fake.reset();
  __resetVisitorLimiter();
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await fake.close();
  await prisma.$disconnect();
});

interface Arranged {
  ctx: TestAuthContext;
  agentId: string;
  publicId: string;
}

async function arrange(settings: Record<string, unknown> = {}, system = SYSTEM): Promise<Arranged> {
  const ctx = await signupTestUser(app);
  const agent = request.agent(app);
  agent.set('Cookie', ctx.cookie);
  const models = await registerFakeModels(agent, fake);
  const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201);
  const up = await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).send({ filename: 'a.md', text: CHUNK }).expect(201);
  await processKbIngest({ teamId: ctx.teamId, documentId: up.body.data[0].id });
  const promptId = await createPromptWithVersion(agent, { name: `p-${Date.now()}`, messages: [{ role: 'system', content: system }] });
  const created = await agent
    .post('/api/v1/agents')
    .send({ name: 'Help desk', promptId, modelId: models.chatModelId, knowledgeBases: [{ knowledgeBaseId: kb.body.id }] })
    .expect(201);
  const embed = await agent
    .put(`/api/v1/agents/${created.body.id}/embed`)
    .send({ enabled: true, allowedDomains: ['shop.example.com'], title: 'Ask us', greeting: 'Hi there!', ...settings })
    .expect(200);
  return { ctx, agentId: created.body.id, publicId: embed.body.publicId };
}

function scriptSearchThenAnswer(): void {
  fake.onChat((req) =>
    req.messages[req.messages.length - 1]!.role === 'tool'
      ? { content: ANSWER }
      : { toolCalls: [{ name: 'search_docs', arguments: { query: 'refund' } }] },
  );
}

function visitor(): string {
  return `v_${randomUUID().replace(/-/g, '')}`;
}

function parseSse(text: string): Array<{ event: string; data: any }> {
  const out: Array<{ event: string; data: any }> = [];
  for (const frame of text.split('\n\n')) {
    let event = 'message';
    let data = '';
    for (const line of frame.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7);
      else if (line.startsWith('data: ')) data += line.slice(6);
    }
    if (data) out.push({ event, data: JSON.parse(data) });
  }
  return out;
}

async function send(
  publicId: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Headers; text: string }> {
  const res = await fetch(`${base}/api/v1/embed/${publicId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: SITE, 'x-real-ip': '203.0.113.7', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

describe('CORS and origin checks', () => {
  it('answers a preflight from an allowed origin and refuses another', async () => {
    const { publicId } = await arrange();
    const ok = await request(app)
      .options(`/api/v1/embed/${publicId}/messages`)
      .set('Origin', SITE)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,x-acrux-visitor');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(SITE);
    expect(ok.headers['access-control-allow-headers']).toMatch(/x-acrux-visitor/i);

    const bad = await request(app).options(`/api/v1/embed/${publicId}/messages`).set('Origin', 'https://evil.com').set('Access-Control-Request-Method', 'POST');
    expect(bad.status).toBe(403);
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('refuses a request with no Origin header', async () => {
    const { publicId } = await arrange();
    const res = await request(app).get(`/api/v1/embed/${publicId}/config`).expect(403);
    expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('allows a same-origin request, which browsers send without an Origin header (the dashboard preview)', async () => {
    const { publicId } = await arrange();
    await request(app).get(`/api/v1/embed/${publicId}/config`).set('Sec-Fetch-Site', 'same-origin').expect(200);
    await request(app).get(`/api/v1/embed/${publicId}/config`).set('Sec-Fetch-Site', 'cross-site').expect(403);
  });

  it('allows a same-origin request from a dashboard page on plain HTTP, which sends only a Referer', async () => {
    const { publicId } = await arrange();
    const appUrl = new URL(loadAuthConfig().appUrl).origin;
    await request(app).get(`/api/v1/embed/${publicId}/config`).set('Referer', `${appUrl}/agents/x?tab=embed`).expect(200);
    await request(app).get(`/api/v1/embed/${publicId}/config`).set('Referer', 'https://evil.com/page').expect(403);
  });

  it('allows the dashboard origin so the team can preview the widget', async () => {
    const { publicId } = await arrange();
    const appUrl = new URL(loadAuthConfig().appUrl).origin;
    const res = await request(app).get(`/api/v1/embed/${publicId}/config`).set('Origin', appUrl).expect(200);
    expect(res.headers['access-control-allow-origin']).toBe(appUrl);
  });
});

describe('GET /embed/:publicId/config', () => {
  it('returns only the title, greeting and colour', async () => {
    const { publicId } = await arrange();
    const res = await request(app).get(`/api/v1/embed/${publicId}/config`).set('Origin', SITE).expect(200);
    expect(res.body).toEqual({ title: 'Ask us', greeting: 'Hi there!', color: '#4f46e5' });
  });

  it('uses the agent name when the title is empty', async () => {
    const { publicId } = await arrange({ title: '' });
    const res = await request(app).get(`/api/v1/embed/${publicId}/config`).set('Origin', SITE).expect(200);
    expect(res.body.title).toBe('Help desk');
  });

  it('is 404 for an unknown id, a turned-off embed and a deleted agent', async () => {
    await request(app).get('/api/v1/embed/emb_doesnotexist000000000000/config').set('Origin', SITE).expect(404);
    const off = await arrange();
    await request(app).put(`/api/v1/agents/${off.agentId}/embed`).set(authHeaders(off.ctx)).send({ enabled: false }).expect(200);
    const r1 = await request(app).get(`/api/v1/embed/${off.publicId}/config`).set('Origin', SITE).expect(404);
    expect(r1.body.error.code).toBe('EMBED_NOT_FOUND');
    const gone = await arrange();
    await request(app).delete(`/api/v1/agents/${gone.agentId}`).set(authHeaders(gone.ctx)).expect(204);
    await request(app).get(`/api/v1/embed/${gone.publicId}/config`).set('Origin', SITE).expect(404);
  });
});

describe('POST /embed/:publicId/messages', () => {
  it('runs the agent and streams only the answer, under the embed key', async () => {
    const { publicId, agentId } = await arrange();
    scriptSearchThenAnswer();
    const token = visitor();
    const res = await send(publicId, { message: 'Can I get a refund?' }, { 'x-acrux-visitor': token });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(res.headers.get('access-control-allow-origin')).toBe(SITE);
    const events = parseSse(res.text);
    expect(events[0].event).toBe('reply.started');
    const done = events.find((e) => e.event === 'reply.completed')!;
    expect(done.data.answer).toBe(ANSWER);
    expect(Object.keys(done.data).sort()).toEqual(['answer', 'conversationId', 'mode', 'runId']);
    expect(res.text).not.toContain('CHUNKTEXT');
    expect(res.text).not.toContain('SYSTEMTEXT');
    expect(res.text).not.toMatch(/traceId|costUsd|search_docs/);

    const run = await prisma.agentRun.findFirstOrThrow({ where: { agentId } });
    expect(run.source).toBe('widget');
    expect(run.createdBy).toBeNull();
    const conv = await prisma.agentConversation.findUniqueOrThrow({ where: { id: done.data.conversationId } });
    expect(conv.visitorHash).toBe(createHash('sha256').update(token).digest('hex'));
    const embed = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
    const calls = await prisma.gatewayRequest.findMany({ where: { teamId: embed.teamId, virtualKeyId: embed.virtualKeyId } });
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it('continues a conversation for the same visitor and hides it from another', async () => {
    const { publicId } = await arrange();
    scriptSearchThenAnswer();
    const token = visitor();
    const first = parseSse((await send(publicId, { message: 'Refund?' }, { 'x-acrux-visitor': token })).text);
    const conversationId = first.find((e) => e.event === 'reply.completed')!.data.conversationId;

    let seen: number | undefined;
    fake.onChat((req) => {
      seen = req.messages.filter((m) => m.role === 'user').length;
      return { content: 'Yes.' };
    });
    const second = await send(publicId, { message: 'And after 40 days?', conversationId }, { 'x-acrux-visitor': token });
    expect(parseSse(second.text).find((e) => e.event === 'reply.completed')!.data.conversationId).toBe(conversationId);
    expect(seen).toBe(2);

    const stolen = await send(publicId, { message: 'Show me', conversationId }, { 'x-acrux-visitor': visitor() });
    expect(stolen.status).toBe(404);
  });

  it('returns a conversation to its visitor only', async () => {
    const { publicId } = await arrange();
    scriptSearchThenAnswer();
    const token = visitor();
    const events = parseSse((await send(publicId, { message: 'Refund?' }, { 'x-acrux-visitor': token })).text);
    const cid = events.find((e) => e.event === 'reply.completed')!.data.conversationId;
    const mine = await request(app).get(`/api/v1/embed/${publicId}/conversations/${cid}`).set('Origin', SITE).set('X-Acrux-Visitor', token).expect(200);
    const runId = events.find((e) => e.event === 'reply.completed')!.data.runId;
    expect(mine.body).toEqual({ mode: 'agent', member: null, waitingSince: null, messages: [{ role: 'user', content: 'Refund?' }, { role: 'assistant', content: ANSWER, runId, rating: null }] });
    await request(app).get(`/api/v1/embed/${publicId}/conversations/${cid}`).set('Origin', SITE).set('X-Acrux-Visitor', visitor()).expect(404);
  });

  it('validates the visitor token and the message', async () => {
    const { publicId } = await arrange();
    expect((await send(publicId, { message: 'hi' })).status).toBe(400);
    expect((await send(publicId, { message: 'hi' }, { 'x-acrux-visitor': 'short' })).status).toBe(400);
    expect((await send(publicId, { message: 'x'.repeat(2001) }, { 'x-acrux-visitor': visitor() })).status).toBe(400);
    expect((await send(publicId, { message: '' }, { 'x-acrux-visitor': visitor() })).status).toBe(400);
  });

  it('refuses a message Postgres cannot store (a NUL or a lone surrogate) with a 400', async () => {
    const { publicId } = await arrange();
    fake.onChat(() => ({ content: 'ok' }));
    for (const message of ['hi\u0000there', 'hi \ud83d']) {
      const res = await send(publicId, { message }, { 'x-acrux-visitor': visitor() });
      expect(res.status).toBe(400);
      expect(JSON.parse(res.text).error.code).toBe('VALIDATION_ERROR');
      // Without the CORS header the browser hides the 400, and the widget can only
      // report a network error.
      expect(res.headers.get('access-control-allow-origin')).toBe(SITE);
    }
  });

  it('answers a first message whose 80th character is an emoji', async () => {
    const { publicId, agentId } = await arrange();
    fake.onChat(() => ({ content: 'ok' }));
    // The conversation title keeps the first 80 characters; here that cut falls inside the emoji.
    const message = `${'a'.repeat(79)}\u{1F600} and more`;

    const res = await send(publicId, { message }, { 'x-acrux-visitor': visitor() });

    expect(res.status).toBe(200);
    expect(parseSse(res.text).map((e) => e.event)).toContain('reply.completed');
    const conv = await prisma.agentConversation.findFirstOrThrow({ where: { agentId } });
    expect(conv.title).toBe('a'.repeat(79));
  });

  it('limits messages per client IP per hour', async () => {
    const { publicId } = await arrange({ messagesPerHour: 2 });
    fake.onChat(() => ({ content: 'ok' }));
    const token = visitor();
    expect((await send(publicId, { message: 'a' }, { 'x-acrux-visitor': token })).status).toBe(200);
    expect((await send(publicId, { message: 'b' }, { 'x-acrux-visitor': token })).status).toBe(200);
    const third = await send(publicId, { message: 'c' }, { 'x-acrux-visitor': visitor() });
    expect(third.status).toBe(429);
    expect(JSON.parse(third.text).error.code).toBe('EMBED_RATE_LIMITED');
    expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await send(publicId, { message: 'd' }, { 'x-acrux-visitor': token, 'x-real-ip': '198.51.100.9' })).status).toBe(200);
  });

  it('answers 503 when the team revoked the widget key', async () => {
    const { publicId, agentId, ctx } = await arrange();
    const embed = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
    await request(app).delete(`/api/v1/gateway/keys/${embed.virtualKeyId}`).set(authHeaders(ctx));
    const res = await send(publicId, { message: 'hi' }, { 'x-acrux-visitor': visitor() });
    expect(res.status).toBe(503);
    expect(JSON.parse(res.text).error.code).toBe('EMBED_UNAVAILABLE');
  });

  it('refuses with the visitor message, and writes nothing, once the daily cap is reached', async () => {
    const { publicId, agentId } = await arrange({ dailyBudgetUsd: 0.01 });
    const embed = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
    await prisma.budget.updateMany({ where: { virtualKeyId: embed.virtualKeyId }, data: { spendUsd: 0.01 } });
    fake.onChat(() => ({ content: 'should not run' }));
    const res = await send(publicId, { message: 'hi' }, { 'x-acrux-visitor': visitor() });
    expect(res.status).toBe(402);
    expect(JSON.parse(res.text).error).toEqual({ code: 'BUDGET_EXCEEDED', message: 'This assistant has reached its limit for today.' });
    expect(await prisma.agentConversation.count({ where: { agentId } })).toBe(0);
    expect(await prisma.agentRun.count({ where: { agentId } })).toBe(0);
  });

  it('counts the search embedding of a widget run against the daily cap', async () => {
    const { publicId, agentId } = await arrange();
    scriptSearchThenAnswer();
    await send(publicId, { message: 'Can I get a refund?' }, { 'x-acrux-visitor': visitor() });
    const embed = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
    const calls = await prisma.gatewayRequest.findMany({ where: { virtualKeyId: embed.virtualKeyId } });
    const kinds = calls.map((c) => (c.meta as { kind?: string } | null)?.kind ?? 'chat');
    expect(kinds).toContain('embedding');
    const total = calls.reduce((sum, c) => sum + Number(c.costUsd ?? 0), 0);
    const budget = await prisma.budget.findFirstOrThrow({ where: { virtualKeyId: embed.virtualKeyId, period: 'day' } });
    expect(Number(budget.spendUsd)).toBeCloseTo(total, 9);
  });

  it('refuses when the team deleted the widget budget, until the next save recreates it', async () => {
    const { publicId, agentId, ctx } = await arrange();
    const embed = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
    const budget = await prisma.budget.findFirstOrThrow({ where: { virtualKeyId: embed.virtualKeyId } });
    await request(app).delete(`/api/v1/gateway/budgets/${budget.id}`).set(authHeaders(ctx)).expect((r) => expect(r.status).toBeLessThan(300));
    const refused = await send(publicId, { message: 'hi' }, { 'x-acrux-visitor': visitor() });
    expect(refused.status).toBe(503);
    const got = await request(app).get(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).expect(200);
    expect(got.body.keyActive).toBe(false);
    await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({}).expect(200);
    expect(await prisma.budget.count({ where: { virtualKeyId: embed.virtualKeyId, period: 'day' } })).toBe(1);
    fake.onChat(() => ({ content: 'ok' }));
    expect((await send(publicId, { message: 'hi' }, { 'x-acrux-visitor': visitor() })).status).toBe(200);
  });

  it('shows the visitor a fixed message, not the internal one, when the run cannot start', async () => {
    const { publicId } = await arrange({}, 'You help customer {{ customer_id }}.');
    const res = await send(publicId, { message: 'hi' }, { 'x-acrux-visitor': visitor() });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const body = JSON.parse(res.text);
    expect(body.error.message).toBe('Something went wrong. Please try again.');
    expect(res.text).not.toContain('customer_id');
  });

  it('is 404 on every public route for a turned-off embed', async () => {
    const { publicId, agentId, ctx } = await arrange();
    await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ enabled: false }).expect(200);
    expect((await send(publicId, { message: 'hi' }, { 'x-acrux-visitor': visitor() })).status).toBe(404);
    await request(app).options(`/api/v1/embed/${publicId}/messages`).set('Origin', SITE).expect(404);
    await request(app)
      .get(`/api/v1/embed/${publicId}/conversations/00000000-0000-4000-8000-000000000000`)
      .set('Origin', SITE)
      .set('X-Acrux-Visitor', visitor())
      .expect(404);
  });
});

describe('POST /embed/:publicId/feedback', () => {
  async function answered(publicId: string, token: string): Promise<{ runId: string; conversationId: string }> {
    scriptSearchThenAnswer();
    const events = parseSse((await send(publicId, { message: 'Refund?' }, { 'x-acrux-visitor': token })).text);
    return events.find((e) => e.event === 'reply.completed')!.data;
  }

  function feedback(publicId: string, token: string, body: Record<string, unknown>) {
    return request(app).post(`/api/v1/embed/${publicId}/feedback`).set('Origin', SITE).set('X-Acrux-Visitor', token).send(body);
  }

  it('records the thumb and comment as end-user feedback on the answer, one row per answer', async () => {
    const { publicId, ctx } = await arrange();
    const token = visitor();
    const { runId, conversationId } = await answered(publicId, token);

    const down = await feedback(publicId, token, { runId, rating: -1 }).expect(200);
    expect(down.headers['access-control-allow-origin']).toBe(SITE);
    expect(down.body).toEqual({ runId, rating: -1, comment: null });
    await feedback(publicId, token, { runId, rating: -1, comment: '  It ignored the 30-day rule.  ' }).expect(200);
    const up = await feedback(publicId, token, { runId, rating: 1 }).expect(200);
    expect(up.body).toEqual({ runId, rating: 1, comment: 'It ignored the 30-day rule.' });

    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } });
    const rows = await prisma.traceFeedback.findMany({ where: { traceId: run.traceId! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'end_user', rating: 1, comment: 'It ignored the 30-day rule.', createdBy: null, spanId: null });

    const seen = await request(app).get(`/api/v1/traces/${run.traceId}/feedback`).set(authHeaders(ctx)).expect(200);
    expect(seen.body.data).toHaveLength(1);
    const conv = await request(app).get(`/api/v1/embed/${publicId}/conversations/${conversationId}`).set('Origin', SITE).set('X-Acrux-Visitor', token).expect(200);
    expect(conv.body.messages[1]).toMatchObject({ runId, rating: 1 });
  });

  it('settles feedback sent twice at once into one row', async () => {
    const { publicId } = await arrange();
    const token = visitor();
    const { runId } = await answered(publicId, token);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => feedback(publicId, token, { runId, rating: i % 2 ? 1 : -1 })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } });
    expect(await prisma.traceFeedback.count({ where: { traceId: run.traceId! } })).toBe(1);
  });

  it('clears the comment when it is sent empty', async () => {
    const { publicId } = await arrange();
    const token = visitor();
    const { runId } = await answered(publicId, token);
    await feedback(publicId, token, { runId, rating: -1, comment: 'Wrong.' }).expect(200);
    const cleared = await feedback(publicId, token, { runId, rating: -1, comment: '   ' }).expect(200);
    expect(cleared.body.comment).toBeNull();
  });

  it("refuses another visitor's answer, an unknown run and a dashboard run", async () => {
    const { publicId, agentId, ctx } = await arrange();
    const token = visitor();
    const { runId } = await answered(publicId, token);
    await feedback(publicId, visitor(), { runId, rating: 1 }).expect(404);
    await feedback(publicId, token, { runId: randomUUID(), rating: 1 }).expect(404);

    fake.onChat(() => ({ content: 'ok' }));
    const dash = await request(app).post(`/api/v1/agents/${agentId}/runs`).set(authHeaders(ctx)).send({ message: 'hi', newConversation: true }).expect(200);
    await feedback(publicId, token, { runId: dash.body.id, rating: 1 }).expect(404);
    expect(await prisma.traceFeedback.count({ where: { teamId: ctx.teamId } })).toBe(0);
  });

  it("refuses an answer from another team's widget", async () => {
    const mine = await arrange();
    const other = await arrange();
    const token = visitor();
    const { runId } = await answered(other.publicId, token);
    await feedback(mine.publicId, token, { runId, rating: 1 }).expect(404);
  });

  it('validates the rating, the comment, the run id and the visitor token', async () => {
    const { publicId } = await arrange();
    const token = visitor();
    const { runId } = await answered(publicId, token);
    await feedback(publicId, token, { runId, rating: 0 }).expect(400);
    await feedback(publicId, token, { runId }).expect(400);
    await feedback(publicId, token, { runId, rating: 1, comment: 'x'.repeat(2001) }).expect(400);
    await feedback(publicId, token, { runId: 'nope', rating: 1 }).expect(400);
    await request(app).post(`/api/v1/embed/${publicId}/feedback`).set('Origin', SITE).send({ runId, rating: 1 }).expect(400);
    await request(app).post(`/api/v1/embed/${publicId}/feedback`).set('Origin', 'https://evil.com').set('X-Acrux-Visitor', token).send({ runId, rating: 1 }).expect(403);
  });
});

describe('Website conversations in the dashboard', () => {
  it('labels a widget conversation as website and others as app', async () => {
    const { publicId, agentId, ctx } = await arrange();
    scriptSearchThenAnswer();
    await send(publicId, { message: 'Refund?' }, { 'x-acrux-visitor': visitor() });
    fake.onChat(() => ({ content: 'ok' }));
    await request(app).post(`/api/v1/agents/${agentId}/runs`).set(authHeaders(ctx)).send({ message: 'hi', newConversation: true }).expect(200);
    const list = await request(app).get(`/api/v1/agents/${agentId}/conversations`).set(authHeaders(ctx)).expect(200);
    expect(list.body.data.map((c: { source: string }) => c.source).sort()).toEqual(['app', 'website']);
  });
});

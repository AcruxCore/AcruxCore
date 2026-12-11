import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import {
  authedAgent,
  bindTool,
  createPromptWithVersion,
  createTool,
  registerFakeModels,
  startFakeProvider,
  type FakeChatRequest,
  type FakeProvider,
} from '../../test-utils';
import { __resetVisitorLimiter } from '../embed/public/visitor-rate-limiter';
import { AgentRunner } from '../runs/agent-runner';

const app = createApp();
let fake: FakeProvider;
let server: Server;
let base: string;

const SITE = 'https://shop.example.com';
const REPLY = 'Thanks! The team will get back to you.';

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

const last = (req: FakeChatRequest) => req.messages[req.messages.length - 1]!;

/** On a user turn the model calls `capture_lead` with `args`; after the tool result it answers. */
function scriptCapture(args: Record<string, unknown>): void {
  fake.onChat((req) => (last(req).role === 'tool' ? { content: REPLY } : { toolCalls: [{ name: 'capture_lead', arguments: args }] }));
}

/** The latest tool result the model was handed (a continued conversation replays earlier ones). */
function toolResult(): Record<string, unknown> {
  const msg = fake.chatRequests[fake.chatRequests.length - 1]!.messages.filter((m) => m.role === 'tool').at(-1)!;
  return JSON.parse(String(msg.content)) as Record<string, unknown>;
}

/** The `capture_lead` definition the model was offered on the first request. */
function offeredTool(): { description: string; parameters: { properties: Record<string, { description: string }>; required: string[] } } | undefined {
  const t = fake.chatRequests[0]!.tools?.find((x) => x.function.name === 'capture_lead');
  return t?.function as never;
}

/** A team with a chat model and an agent with lead capture set as given. */
async function arrange(lead: { leadCapture?: boolean; leadSettings?: Record<string, unknown> } = { leadCapture: true }) {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const promptId = await createPromptWithVersion(authed.agent, {
    name: `help-${randomUUID().slice(0, 8)}`,
    messages: [{ role: 'system', content: 'You help website visitors.' }],
  });
  const created = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Help desk', promptId, modelId: models.chatModelId, ...lead })
    .expect(201);
  return { ...authed, ...models, promptId, agentId: created.body.id as string };
}

/** One dashboard-style run; continues `conversationId` when given. */
async function run(agent: request.Agent, agentId: string, message: string, conversationId?: string) {
  const res = await agent
    .post(`/api/v1/agents/${agentId}/runs`)
    .send(conversationId ? { message, conversationId } : { message, newConversation: true })
    .expect(200);
  return res.body as { id: string; conversationId: string; traceId: string; output: string };
}

describe('capture_lead from the website widget', () => {
  it('saves the lead, alerts the team, records a span and shows the visitor only the reply', async () => {
    const { agent, agentId, teamId } = await arrange();
    const embed = await agent
      .put(`/api/v1/agents/${agentId}/embed`)
      .send({ enabled: true, allowedDomains: ['shop.example.com'] })
      .expect(200);
    scriptCapture({ email: 'Sara@Example.com', name: 'Sara', topic: 'Wants a refund on order 1042', handoff: true });

    const res = await fetch(`${base}/api/v1/embed/${embed.body.publicId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: SITE, 'x-real-ip': '203.0.113.9', 'x-acrux-visitor': `v_${randomUUID().replace(/-/g, '')}` },
      body: JSON.stringify({ message: 'I want to talk to a human. My email is sara@example.com' }),
    });
    const sse = await res.text();
    expect(res.status).toBe(200);
    expect(sse).toContain(REPLY);
    expect(sse).not.toContain('capture_lead');
    expect(sse).not.toContain('sara@example.com');

    const leads = await prisma.agentLead.findMany({ where: { agentId } });
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ email: 'sara@example.com', phone: null, name: 'Sara', handoff: true, status: 'new' });
    expect(await prisma.emailLog.count({ where: { teamId, type: 'agent_lead' } })).toBe(1);

    const span = await prisma.span.findFirst({ where: { traceId: leads[0]!.traceId!, name: 'capture_lead' } });
    expect(span).toMatchObject({ kind: 'tool', status: 'ok' });
    expect(span!.attributes).toMatchObject({ leadId: leads[0]!.id, created: true, dryRun: false });

    const list = await agent.get(`/api/v1/agents/${agentId}/leads`).expect(200);
    expect(list.body.newCount).toBe(1);
    expect(list.body.data[0]).toMatchObject({ email: 'sara@example.com', source: 'website', handoff: true, conversationId: leads[0]!.conversationId });
  });
});

describe('the tool the model is offered', () => {
  it('follows the contact method and custom fields, and a change applies from the next message', async () => {
    const { agent, agentId } = await arrange({
      leadCapture: true,
      leadSettings: { contact: 'email', fields: [] },
    });
    fake.onChat(() => ({ content: 'hello' }));
    await run(agent, agentId, 'hi');
    let tool = offeredTool()!;
    expect(Object.keys(tool.parameters.properties)).toEqual(['email', 'name', 'topic', 'handoff']);
    expect(tool.parameters.required).toEqual(['email', 'topic', 'handoff']);
    expect(tool.description).toContain('email address');

    await agent
      .patch(`/api/v1/agents/${agentId}`)
      .send({ leadSettings: { contact: 'phone', fields: [{ key: 'company', label: 'Company', hint: "The visitor's company name.", required: true }] } })
      .expect(200);
    fake.reset();
    fake.onChat(() => ({ content: 'hello' }));
    await run(agent, agentId, 'hi again');
    tool = offeredTool()!;
    expect(Object.keys(tool.parameters.properties)).toEqual(['phone', 'name', 'topic', 'handoff', 'company']);
    expect(tool.parameters.required).toEqual(['phone', 'topic', 'handoff', 'company']);
    expect(tool.parameters.properties['company']!.description).toBe("The visitor's company name.");

    await agent.patch(`/api/v1/agents/${agentId}`).send({ leadSettings: { contact: 'either', fields: [] } }).expect(200);
    fake.reset();
    fake.onChat(() => ({ content: 'hello' }));
    await run(agent, agentId, 'and again');
    tool = offeredTool()!;
    expect(Object.keys(tool.parameters.properties)).toEqual(['contact', 'name', 'topic', 'handoff']);
    expect(tool.parameters.required).toEqual(['contact', 'topic', 'handoff']);
    expect(tool.description).toContain('email address or phone number');
  });

  it('is not offered while lead capture is off', async () => {
    const { agent, agentId } = await arrange({ leadCapture: false });
    fake.onChat(() => ({ content: 'hello' }));
    await run(agent, agentId, 'hi');
    expect(offeredTool()).toBeUndefined();
    const got = await agent.get(`/api/v1/agents/${agentId}`).expect(200);
    expect(got.body).toMatchObject({ leadCapture: false, leadSettings: { contact: 'email', fields: [] } });
  });
});

describe('what the server checks', () => {
  it('matches a phone number typed with spaces and dashes, and stores it normalised', async () => {
    const { agent, agentId } = await arrange({ leadCapture: true, leadSettings: { contact: 'phone', fields: [] } });
    scriptCapture({ phone: '+92 300 123-4567', topic: 'Call me about pricing', handoff: false });
    await run(agent, agentId, 'Call me on +92 300 123 4567 please');
    expect(toolResult()).toMatchObject({ saved: true });
    const lead = await prisma.agentLead.findFirstOrThrow({ where: { agentId } });
    expect(lead).toMatchObject({ phone: '+923001234567', email: null });
  });

  it('refuses an email the visitor never typed', async () => {
    const { agent, agentId } = await arrange();
    scriptCapture({ email: 'made.up@example.com', topic: 'x', handoff: true });
    await run(agent, agentId, 'I want a human, my email is real@example.com');
    expect(String(toolResult()['error'])).toMatch(/does not appear in the visitor's messages/);
    expect(await prisma.agentLead.count({ where: { agentId } })).toBe(0);
    const span = await prisma.span.findFirst({ where: { name: 'capture_lead', trace: { teamId: (await prisma.agent.findUniqueOrThrow({ where: { id: agentId } })).teamId } } });
    expect(span).toMatchObject({ status: 'error' });
  });

  it('asks for a contact when "either" gets neither, and for a missing required field by its label', async () => {
    const { agent, agentId } = await arrange({
      leadCapture: true,
      leadSettings: { contact: 'either', fields: [{ key: 'company', label: 'Company', hint: 'Company name', required: true }] },
    });
    scriptCapture({ topic: 'x', handoff: true, company: 'Acme' });
    await run(agent, agentId, 'get me a human');
    expect(String(toolResult()['error'])).toMatch(/No email address or phone number was given/);

    fake.reset();
    scriptCapture({ email: 'a@b.co', topic: 'x', handoff: true });
    await run(agent, agentId, 'a@b.co is my email');
    expect(String(toolResult()['error'])).toBe('Ask the visitor for Company before saving.');
    expect(await prisma.agentLead.count({ where: { agentId } })).toBe(0);
  });

  it('keeps one lead per visitor: a phone first and an email later become one lead and one alert', async () => {
    const { agent, agentId, teamId } = await arrange({
      leadCapture: true,
      leadSettings: { contact: 'either', fields: [{ key: 'company', label: 'Company', hint: 'Company name', required: false }] },
    });
    scriptCapture({ phone: '0300 1234567', topic: 'Wants a demo', handoff: false, company: 'Acme' });
    const first = await run(agent, agentId, 'my number is 0300 1234567');
    fake.reset();
    scriptCapture({ phone: '03001234567', email: 'ali@acme.io', name: 'Ali', topic: 'Wants a demo next week', handoff: true });
    await run(agent, agentId, 'also ali@acme.io', first.conversationId);

    const leads = await prisma.agentLead.findMany({ where: { agentId } });
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ phone: '03001234567', email: 'ali@acme.io', name: 'Ali', topic: 'Wants a demo next week', handoff: true, details: { company: 'Acme' } });
    expect(await prisma.emailLog.count({ where: { teamId, type: 'agent_lead' } })).toBe(1);
  });

  it('saves at most three leads in one conversation', async () => {
    const { agent, agentId } = await arrange();
    let conversationId: string | undefined;
    for (const n of [1, 2, 3, 4]) {
      fake.reset();
      scriptCapture({ email: `p${n}@example.com`, topic: 'x', handoff: false });
      const r = await run(agent, agentId, `p${n}@example.com`, conversationId);
      conversationId = r.conversationId;
    }
    expect(String(toolResult()['error'])).toMatch(/already has 3 sets of contact details/);
    expect(await prisma.agentLead.count({ where: { agentId } })).toBe(3);
  });

  it('saves nothing and sends no alert in an eval run, but still answers the model', async () => {
    const { agentId, teamId } = await arrange();
    scriptCapture({ email: 'eval@example.com', topic: 'x', handoff: true });
    const r = await new AgentRunner().run(teamId, agentId, { message: 'eval@example.com' }, { source: 'eval', gateway: { teamId } });
    expect(r.status).toBe('succeeded');
    expect(toolResult()).toMatchObject({ saved: true });
    expect(await prisma.agentLead.count({ where: { agentId } })).toBe(0);
    expect(await prisma.emailLog.count({ where: { teamId, type: 'agent_lead' } })).toBe(0);
    const span = await prisma.span.findFirst({ where: { traceId: r.traceId!, name: 'capture_lead' } });
    expect(span!.attributes).toMatchObject({ dryRun: true, leadId: null });
  });
});

describe('lead settings', () => {
  it.each([
    ['six fields', { fields: Array.from({ length: 6 }, (_, i) => ({ key: `f${i}`, label: 'L', hint: 'H' })) }, /At most 5/],
    ['a reserved key', { fields: [{ key: 'email', label: 'L', hint: 'H' }] }, /may not be one of/],
    ['the reserved key contact', { fields: [{ key: 'contact', label: 'L', hint: 'H' }] }, /may not be one of/],
    ['a duplicate key', { fields: [{ key: 'a', label: 'L', hint: 'H' }, { key: 'a', label: 'M', hint: 'H' }] }, /unique/],
    ['a bad key', { fields: [{ key: 'Team Size', label: 'L', hint: 'H' }] }, /lowercase letters/],
    ['an unknown contact', { contact: 'fax' }, /email|phone|either/],
  ])('refuses %s with a 400', async (_name, leadSettings, message) => {
    const { agent, agentId } = await arrange();
    const res = await agent.patch(`/api/v1/agents/${agentId}`).send({ leadSettings }).expect(400);
    expect(JSON.stringify(res.body)).toMatch(message);
  });

  it('refuses lead capture beside a prompt tool named capture_lead, on save and at run', async () => {
    const { agent, agentId, promptId } = await arrange({ leadCapture: false });
    const toolId = await createTool(agent, { name: 'capture_lead', executor: { type: 'http', url: 'https://1.1.1.1/x', method: 'POST' } });
    await bindTool(agent, promptId, toolId);
    const save = await agent.patch(`/api/v1/agents/${agentId}`).send({ leadCapture: true }).expect(409);
    expect(save.body.code ?? save.body.error?.code).toBe('AGENT_TOOL_NAME_CLASH');

    // Turned on before the binding existed: the run refuses instead.
    const other = await arrange();
    const t2 = await createTool(other.agent, { name: 'capture_lead', executor: { type: 'http', url: 'https://1.1.1.1/x', method: 'POST' } });
    await bindTool(other.agent, other.promptId, t2);
    await other.agent.post(`/api/v1/agents/${other.agentId}/runs`).send({ message: 'hi' }).expect(409);
  });
});

describe('the Leads tab routes', () => {
  it('updates a status, deletes a lead for good, and deletes the rest with the agent', async () => {
    const { agent, agentId } = await arrange();
    let conversationId: string | undefined;
    for (const e of ['a@x.io', 'b@x.io']) {
      fake.reset();
      scriptCapture({ email: e, topic: 'x', handoff: false });
      conversationId = (await run(agent, agentId, e, conversationId)).conversationId;
    }
    const list = await agent.get(`/api/v1/agents/${agentId}/leads`).expect(200);
    expect(list.body.data.map((l: { email: string }) => l.email)).toEqual(['b@x.io', 'a@x.io']);
    const [b, a] = list.body.data as Array<{ id: string }>;

    const upd = await agent.patch(`/api/v1/agents/${agentId}/leads/${a!.id}`).send({ status: 'contacted' }).expect(200);
    expect(upd.body.status).toBe('contacted');
    const onlyNew = await agent.get(`/api/v1/agents/${agentId}/leads?status=new`).expect(200);
    expect(onlyNew.body).toMatchObject({ newCount: 1, data: [{ id: b!.id }] });

    const page = await agent.get(`/api/v1/agents/${agentId}/leads?limit=1`).expect(200);
    expect(page.body.data.map((l: { id: string }) => l.id)).toEqual([b!.id]);
    const next = await agent.get(`/api/v1/agents/${agentId}/leads?limit=1&cursor=${encodeURIComponent(page.body.nextCursor)}`).expect(200);
    expect(next.body.data.map((l: { id: string }) => l.id)).toEqual([a!.id]);
    await agent.get(`/api/v1/agents/${agentId}/leads?cursor=${a!.id}`).expect(400);
    // Well formed but past the range Postgres timestamps hold.
    const huge = Buffer.from(`9999999999999999999.${randomUUID()}`, 'utf8').toString('base64url');
    await agent.get(`/api/v1/agents/${agentId}/leads?cursor=${huge}`).expect(400);

    await agent.delete(`/api/v1/agents/${agentId}/leads/${b!.id}`).expect(204);
    expect(await prisma.agentLead.findUnique({ where: { id: b!.id } })).toBeNull();
    await agent.delete(`/api/v1/agents/${agentId}/leads/${b!.id}`).expect(404);

    await agent.delete(`/api/v1/agents/${agentId}`).expect(204);
    expect(await prisma.agentLead.count({ where: { agentId } })).toBe(0);
  });

  it("returns 404 for another team's agent on every leads route", async () => {
    const { agent, agentId } = await arrange();
    scriptCapture({ email: 'z@x.io', topic: 'x', handoff: false });
    await run(agent, agentId, 'z@x.io');
    const lead = await prisma.agentLead.findFirstOrThrow({ where: { agentId } });

    const stranger = await authedAgent(app);
    await stranger.agent.get(`/api/v1/agents/${agentId}/leads`).expect(404);
    await stranger.agent.patch(`/api/v1/agents/${agentId}/leads/${lead.id}`).send({ status: 'closed' }).expect(404);
    await stranger.agent.delete(`/api/v1/agents/${agentId}/leads/${lead.id}`).expect(404);
    expect(await prisma.agentLead.findUnique({ where: { id: lead.id } })).not.toBeNull();
  });
});

describe('"email or phone" takes one required contact (issue #959)', () => {
  const either = { leadCapture: true, leadSettings: { contact: 'either', fields: [] } };

  it('saves a phone number passed in contact, as the visitor typed it', async () => {
    const { agent, agentId } = await arrange(either);
    scriptCapture({ contact: '(503) 555-0199', name: 'Dana', topic: 'Wants a call back about a repair', handoff: true });
    await run(agent, agentId, "Sure, I'm Dana, my phone is (503) 555-0199.");
    expect(toolResult()).toMatchObject({ saved: true });
    expect(await prisma.agentLead.findFirstOrThrow({ where: { agentId } })).toMatchObject({ phone: '5035550199', email: null, name: 'Dana' });
  });

  it('saves both when the visitor gave an email and a phone number in one contact', async () => {
    const { agent, agentId } = await arrange(either);
    scriptCapture({ contact: 'ali@acme.io, 0300 1234567', topic: 'Wants a demo', handoff: false });
    await run(agent, agentId, 'Mail ali@acme.io or call 0300 1234567');
    expect(toolResult()).toMatchObject({ saved: true });
    expect(await prisma.agentLead.findFirstOrThrow({ where: { agentId } })).toMatchObject({ email: 'ali@acme.io', phone: '03001234567' });
  });

  it('refuses a contact that is neither, and says to pass it in contact', async () => {
    const { agent, agentId } = await arrange(either);
    scriptCapture({ contact: 'Dana', topic: 'x', handoff: true });
    await run(agent, agentId, "I'm Dana, get me a person");
    expect(String(toolResult()['error'])).toBe(
      '"Dana" is not an email address or phone number. Ask the visitor for their email address or phone number, then call capture_lead again with it in contact.',
    );
    fake.reset();
    scriptCapture({ topic: 'x', handoff: true });
    await run(agent, agentId, 'get me a person');
    expect(String(toolResult()['error'])).toBe(
      'No email address or phone number was given. Ask the visitor for their email address or phone number, then call capture_lead again with it in contact.',
    );
    expect(await prisma.agentLead.count({ where: { agentId } })).toBe(0);
  });
});

describe('review fixes (PR #903)', () => {
  it('refuses a number pieced together from unrelated digits and a cut-short email', async () => {
    const { agent, agentId } = await arrange({ leadCapture: true, leadSettings: { contact: 'either', fields: [] } });
    const msg = 'Order 1234 shipped to 567 Main St, ZIP 890. Call me on 0300 765-4321 or mail a@b.com';
    for (const args of [{ phone: '123-456-7890' }, { phone: '0300765' }, { email: 'a@b.co' }]) {
      fake.reset();
      scriptCapture({ ...args, topic: 'x', handoff: true });
      await run(agent, agentId, msg);
      expect(String(toolResult()['error'])).toMatch(/does not appear in the visitor's messages/);
    }
    expect(await prisma.agentLead.count({ where: { agentId } })).toBe(0);
  });

  it('with "either", saves a valid email when the model also sends a placeholder phone', async () => {
    const { agent, agentId } = await arrange({ leadCapture: true, leadSettings: { contact: 'either', fields: [] } });
    scriptCapture({ email: 'ali@acme.io', phone: 'N/A', topic: 'Wants a demo', handoff: true });
    await run(agent, agentId, 'Reach me at ali@acme.io');
    expect(toolResult()).toMatchObject({ saved: true });
    expect(await prisma.agentLead.findFirstOrThrow({ where: { agentId } })).toMatchObject({ email: 'ali@acme.io', phone: null });
  });

  it('treats the same number with and without a country code as one visitor', async () => {
    const { agent, agentId, teamId } = await arrange({ leadCapture: true, leadSettings: { contact: 'either', fields: [] } });
    scriptCapture({ phone: '0300 1234567', topic: 'Wants a demo', handoff: false });
    const first = await run(agent, agentId, 'call 0300 1234567');
    fake.reset();
    scriptCapture({ phone: '+92 300 1234567', email: 'ali@acme.io', topic: 'Wants a demo', handoff: false });
    await run(agent, agentId, 'or +92 300 1234567, also ali@acme.io', first.conversationId);
    const leads = await prisma.agentLead.findMany({ where: { agentId } });
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ phone: '03001234567', email: 'ali@acme.io' });
    expect(await prisma.emailLog.count({ where: { teamId, type: 'agent_lead' } })).toBe(1);
  });

  it('alerts the team for a lead missing an optional field keyed "constructor"', async () => {
    const { agent, agentId, teamId } = await arrange({
      leadCapture: true,
      leadSettings: { contact: 'email', fields: [{ key: 'constructor', label: 'Constructor', hint: 'Their builder', required: false }] },
    });
    scriptCapture({ email: 'c@x.io', topic: 'x', handoff: false });
    await run(agent, agentId, 'c@x.io');
    expect(toolResult()).toMatchObject({ saved: true });
    expect(await prisma.emailLog.count({ where: { teamId, type: 'agent_lead' } })).toBe(1);
  });

  it('saves nothing when the agent is deleted while its run is under way', async () => {
    const { agent, agentId } = await arrange();
    let deleted = false;
    fake.onChat(async (req) => {
      if (last(req).role === 'tool') return { content: REPLY };
      if (!deleted) {
        deleted = true;
        await agent.delete(`/api/v1/agents/${agentId}`).expect(204);
      }
      return { toolCalls: [{ name: 'capture_lead', arguments: { email: 'late@x.io', topic: 'x', handoff: true } }] };
    });
    await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'late@x.io', newConversation: true });
    expect(await prisma.agentLead.count({ where: { agentId } })).toBe(0);
  });

  it('warns on the agent when a prompt tool named capture_lead clashes with lead capture', async () => {
    const { agent, agentId, promptId } = await arrange();
    const toolId = await createTool(agent, { name: 'capture_lead', executor: { type: 'http', url: 'https://1.1.1.1/x', method: 'POST' } });
    await bindTool(agent, promptId, toolId);
    const got = await agent.get(`/api/v1/agents/${agentId}`).expect(200);
    expect((got.body.warnings as string[]).some((w) => w.includes('capture_lead'))).toBe(true);
  });

  it('pages a status filter without skipping a lead when the cursor lead changes status or is deleted', async () => {
    const { agent, agentId } = await arrange();
    for (const e of ['a@x.io', 'b@x.io', 'c@x.io', 'd@x.io']) {
      fake.reset();
      scriptCapture({ email: e, topic: 'x', handoff: false });
      await run(agent, agentId, e);
    }
    const p1 = await agent.get(`/api/v1/agents/${agentId}/leads?status=new&limit=1`).expect(200);
    expect(p1.body.data[0].email).toBe('d@x.io');
    await agent.patch(`/api/v1/agents/${agentId}/leads/${p1.body.data[0].id}`).send({ status: 'contacted' }).expect(200);
    const p2 = await agent.get(`/api/v1/agents/${agentId}/leads?status=new&limit=1&cursor=${encodeURIComponent(p1.body.nextCursor)}`).expect(200);
    expect(p2.body.data.map((l: { email: string }) => l.email)).toEqual(['c@x.io']);

    await agent.delete(`/api/v1/agents/${agentId}/leads/${p2.body.data[0].id}`).expect(204);
    const p3 = await agent.get(`/api/v1/agents/${agentId}/leads?status=new&limit=1&cursor=${encodeURIComponent(p2.body.nextCursor)}`).expect(200);
    expect(p3.body.data.map((l: { email: string }) => l.email)).toEqual(['b@x.io']);
  });
});

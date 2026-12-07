import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import type request from 'supertest';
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
import { __resetVisitorLimiter } from '../../agents/embed/public/visitor-rate-limiter';
import { closeLiveChatBus, conversationChannel, subscribe, teamChannel } from '../events/live-chat-bus';
import type { LiveChatEvent } from '../live-chat.types';
import { HandoversService } from './handovers.service';

const app = createApp();
let fake: FakeProvider;
let server: Server;
let base: string;

const SITE = 'https://shop.example.com';
const REPLY = 'Someone from the team is on the way.';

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
  await closeLiveChatBus();
  await prisma.$disconnect();
});

const last = (req: FakeChatRequest) => req.messages[req.messages.length - 1]!;

/** On a user turn the model calls `request_human` (`calls` times in one step); after the tool result it answers. */
function scriptRequest(calls = 1): void {
  fake.onChat((req) =>
    last(req).role === 'tool'
      ? { content: REPLY }
      : { toolCalls: Array.from({ length: calls }, () => ({ name: 'request_human', arguments: { reason: 'Wants a refund on order 1042' } })) },
  );
}

/** Every tool result the model was handed in the last request, parsed. */
function toolResults(): Array<Record<string, unknown>> {
  return fake.chatRequests[fake.chatRequests.length - 1]!.messages.filter((m) => m.role === 'tool').map(
    (m) => JSON.parse(String(m.content)) as Record<string, unknown>,
  );
}

/** Names of the tools the model was offered on the first request. */
function offeredNames(): string[] {
  return (fake.chatRequests[0]!.tools ?? []).map((t) => t.function.name);
}

function parseSse(text: string): Array<{ event: string; data: Record<string, unknown> }> {
  const out: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const frame of text.split('\n\n')) {
    let event = 'message';
    let data = '';
    for (const line of frame.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7);
      else if (line.startsWith('data: ')) data += line.slice(6);
    }
    if (data) out.push({ event, data: JSON.parse(data) as Record<string, unknown> });
  }
  return out;
}

/** A team with a chat model, an agent set as given, and its widget switched on. */
async function arrange(settings: { liveChat?: boolean; leadCapture?: boolean; leadSettings?: Record<string, unknown> } = { liveChat: true }) {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const promptId = await createPromptWithVersion(authed.agent, {
    name: `help-${randomUUID().slice(0, 8)}`,
    messages: [{ role: 'system', content: 'You help website visitors.' }],
  });
  const created = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Help desk', promptId, modelId: models.chatModelId, ...settings })
    .expect(201);
  const embed = await authed.agent
    .put(`/api/v1/agents/${created.body.id}/embed`)
    .send({ enabled: true, allowedDomains: ['shop.example.com'] })
    .expect(200);
  return { ...authed, ...models, promptId, agentId: created.body.id as string, publicId: embed.body.publicId as string };
}

/** One widget message; returns the parsed SSE events. */
async function widget(publicId: string, message: string, conversationId?: string) {
  const res = await fetch(`${base}/api/v1/embed/${publicId}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: SITE,
      'x-real-ip': '203.0.113.9',
      'x-acrux-visitor': `v_${randomUUID().replace(/-/g, '')}`,
    },
    body: JSON.stringify(conversationId ? { message, conversationId } : { message }),
  });
  const text = await res.text();
  expect(res.status).toBe(200);
  const events = parseSse(text);
  const done = events.find((e) => e.event === 'reply.completed');
  expect(done).toBeDefined();
  return { events, done: done!.data as { conversationId: string; runId: string; answer: string; mode?: string } };
}

/** One widget message whose run may not answer; returns the parsed SSE events. */
async function widgetEvents(publicId: string, message: string) {
  const res = await fetch(`${base}/api/v1/embed/${publicId}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: SITE,
      'x-real-ip': '203.0.113.9',
      'x-acrux-visitor': `v_${randomUUID().replace(/-/g, '')}`,
    },
    body: JSON.stringify({ message }),
  });
  const text = await res.text();
  expect(res.status).toBe(200);
  return parseSse(text);
}

/** Makes the signed-in teammate Available (switch on, fresh heartbeat). */
async function goAvailable(agent: request.Agent): Promise<void> {
  await agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
}

/** Collects the events published on a channel until the returned stop is called. */
function listen(channel: string): { events: LiveChatEvent[]; stop: () => void } {
  const events: LiveChatEvent[] = [];
  const stop = subscribe(channel, (e) => events.push(e));
  return { events, stop };
}

/** Waits up to 2 s for a predicate over published events. */
async function eventually(check: () => boolean): Promise<void> {
  const until = Date.now() + 2000;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting for a published event');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('the request_human tool', () => {
  it('offers request_human only to widget runs of an agent with live chat on', async () => {
    const off = await arrange({ liveChat: false });
    fake.onChat(() => ({ content: 'hello' }));
    await widget(off.publicId, 'hi');
    expect(offeredNames()).not.toContain('request_human');

    const on = await arrange({ liveChat: true });
    fake.reset();
    fake.onChat(() => ({ content: 'hello' }));
    await widget(on.publicId, 'hi');
    expect(offeredNames()).toContain('request_human');
    const tool = fake.chatRequests[0]!.tools!.find((t) => t.function.name === 'request_human')!;
    expect((tool.function as { parameters?: unknown }).parameters).toMatchObject({ required: ['reason'] });

    fake.reset();
    fake.onChat(() => ({ content: 'hello' }));
    await on.agent.post(`/api/v1/agents/${on.agentId}/runs`).send({ message: 'hi', newConversation: true }).expect(200);
    expect(offeredNames()).not.toContain('request_human');
  });

  it('tells capture_lead to defer to request_human when both are offered', async () => {
    const { agent, agentId, publicId } = await arrange({ liveChat: true, leadCapture: true, leadSettings: { contact: 'email', fields: [] } });
    const leadDescription = () =>
      (fake.chatRequests[0]!.tools!.find((t) => t.function.name === 'capture_lead')!.function as { description?: string }).description ?? '';

    // A widget run gets both tools: asking for an email first would stop the model calling request_human.
    fake.onChat(() => ({ content: 'hello' }));
    await widget(publicId, 'hi');
    expect(offeredNames()).toEqual(expect.arrayContaining(['capture_lead', 'request_human']));
    expect(leadDescription()).toContain('call request_human first');
    expect(leadDescription()).not.toContain('ask for it first');

    // A dashboard run gets no request_human, so capture_lead still asks for the email itself.
    fake.reset();
    fake.onChat(() => ({ content: 'hello' }));
    await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'hi', newConversation: true }).expect(200);
    expect(offeredNames()).not.toContain('request_human');
    expect(leadDescription()).toContain('ask for it first');
  });

  it('tells the model nobody is free and records a missed handover when no one is Available', async () => {
    const { publicId, agentId, teamId } = await arrange({ liveChat: true, leadCapture: true, leadSettings: { contact: 'email', fields: [] } });
    scriptRequest();
    // An open dashboard lists the chat under Missed as it happens.
    const team = listen(teamChannel(teamId));
    const { done } = await widget(publicId, 'Can I talk to a person?');
    try {
      await eventually(() => team.events.some((e) => e.type === 'chat.ended'));
    } finally {
      team.stop();
    }

    expect(toolResults()).toEqual([
      {
        connected: false,
        message: 'Nobody from the team is available right now. Ask the visitor to leave their email so the team can reply.',
      },
    ]);
    expect(done.mode).toBe('agent');
    const handovers = await prisma.agentHandover.findMany({ where: { agentId } });
    expect(handovers).toHaveLength(1);
    expect(handovers[0]).toMatchObject({ status: 'ended', outcome: 'no_one_available', reason: 'Wants a refund on order 1042', runId: done.runId });
    expect(handovers[0]!.endedAt).not.toBeNull();
    expect(team.events).toEqual([{ type: 'chat.ended', handoverId: handovers[0]!.id, outcome: 'no_one_available' }]);
    const conv = await prisma.agentConversation.findUniqueOrThrow({ where: { id: done.conversationId } });
    expect(conv.mode).toBe('agent');
    const rows = await prisma.agentConversationMessage.findMany({ where: { conversationId: done.conversationId } });
    expect(rows).toEqual([
      expect.objectContaining({
        kind: 'event',
        event: 'no_one_available',
        handoverId: handovers[0]!.id,
        content: "Nobody from the team is free right now. Leave your email and we'll get back to you.",
      }),
    ]);
  });

  it('words the missed-handover result for a phone contact and for lead capture off', async () => {
    const phone = await arrange({ liveChat: true, leadCapture: true, leadSettings: { contact: 'phone', fields: [] } });
    scriptRequest();
    await widget(phone.publicId, 'a human please');
    expect(toolResults()[0]!['message']).toBe(
      'Nobody from the team is available right now. Ask the visitor to leave their phone number so the team can reply.',
    );

    const noLeads = await arrange({ liveChat: true, leadCapture: false });
    fake.reset();
    scriptRequest();
    const { done } = await widget(noLeads.publicId, 'a human please');
    expect(toolResults()[0]!['message']).toBe('Nobody from the team is available right now. Ask the visitor to try again later.');
    const row = await prisma.agentConversationMessage.findFirstOrThrow({ where: { conversationId: done.conversationId } });
    expect(row.content).toBe('Nobody from the team is free right now. Please try again later.');
  });

  it('puts the chat in waiting when a teammate is Available', async () => {
    const { agent, publicId, agentId, teamId } = await arrange();
    await goAvailable(agent);
    const team = listen(teamChannel(teamId));
    try {
      // Two calls in one step: the second finds the first's handover instead of opening another.
      scriptRequest(2);
      const { done } = await widget(publicId, 'I need a person, my order is broken');

      const connected = {
        connected: true,
        message: 'A person from the team will join shortly. Tell the visitor to wait here.',
      };
      expect(toolResults()).toEqual([connected, connected]);
      expect(done.mode).toBe('waiting');
      expect(done.answer).toBe(REPLY);

      const handovers = await prisma.agentHandover.findMany({ where: { agentId } });
      expect(handovers).toHaveLength(1);
      expect(handovers[0]).toMatchObject({ status: 'open', outcome: null, conversationId: done.conversationId, runId: done.runId });
      const conv = await prisma.agentConversation.findUniqueOrThrow({ where: { id: done.conversationId } });
      expect(conv).toMatchObject({ mode: 'waiting', assignedUserId: null });
      expect(await prisma.agentConversationMessage.count({ where: { conversationId: done.conversationId } })).toBe(0);

      const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: done.runId } });
      const spans = await prisma.span.findMany({ where: { traceId: run.traceId!, name: 'request_human' } });
      expect(spans).toHaveLength(2);
      expect(spans[0]).toMatchObject({ kind: 'tool', status: 'ok' });
      expect(spans[0]!.attributes).toMatchObject({ handoverId: handovers[0]!.id, connected: true });

      await eventually(() => team.events.some((e) => e.type === 'chat.waiting'));
      expect(team.events.filter((e) => e.type === 'chat.waiting')).toEqual([
        {
          type: 'chat.waiting',
          handoverId: handovers[0]!.id,
          conversationId: done.conversationId,
          agent: 'Help desk',
          reason: 'Wants a refund on order 1042',
          lastVisitorMessage: 'I need a person, my order is broken',
          requestedAt: handovers[0]!.requestedAt.toISOString(),
        },
      ]);
    } finally {
      team.stop();
    }
  });
});

describe('a run that ends without an answer after the handover opened', () => {
  it.each([
    ['the model answers with empty content', 'NO_ANSWER', { content: '' }],
    ['the next model call fails', null, { status: 400, body: { error: { message: 'bad request' } } }],
  ] as const)('still tells the widget the chat is waiting when %s', async (_name, code, after) => {
    const { agent, publicId, agentId } = await arrange();
    await goAvailable(agent);
    fake.onChat((req) =>
      last(req).role === 'tool' ? after : { toolCalls: [{ name: 'request_human', arguments: { reason: 'Wants a person' } }] },
    );
    const events = await widgetEvents(publicId, 'a person please');

    expect(events.map((e) => e.event)).not.toContain('reply.completed');
    const failed = events.find((e) => e.event === 'reply.failed')!;
    expect(failed).toBeDefined();
    expect(failed.data['mode']).toBe('waiting');
    if (code) expect(failed.data['code']).toBe(code);
    const handover = await prisma.agentHandover.findFirstOrThrow({ where: { agentId } });
    expect(handover.status).toBe('open');
  });
});

describe('concurrent requests', () => {
  it('opens one handover when several calls race on one conversation', async () => {
    const { agent, publicId, agentId, teamId } = await arrange();
    fake.onChat(() => ({ content: 'hello' }));
    const { done } = await widget(publicId, 'hi');
    await goAvailable(agent);

    const service = new HandoversService();
    const ctx = {
      teamId,
      agentId,
      agentName: 'Help desk',
      conversationId: done.conversationId,
      runId: done.runId,
      leadCapture: false,
      leadContact: 'email' as const,
      visitorMessage: 'hi',
    };
    const results = await Promise.all(Array.from({ length: 5 }, () => service.request(ctx, 'race')));
    expect(results.every((r) => r.connected)).toBe(true);
    const handovers = await prisma.agentHandover.findMany({ where: { conversationId: done.conversationId } });
    expect(handovers).toHaveLength(1);
    expect(new Set(results.map((r) => r.handoverId))).toEqual(new Set([handovers[0]!.id]));
  });
});

describe('run guards and endings', () => {
  it('refuses a dashboard run on a conversation a teammate is handling', async () => {
    const { agent, publicId, agentId } = await arrange();
    await goAvailable(agent);
    scriptRequest();
    const { done } = await widget(publicId, 'person please');
    fake.reset();
    fake.onChat(() => ({ content: 'I am the agent' }));

    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'hello', conversationId: done.conversationId }).expect(409);
    expect(res.body.code ?? res.body.error?.code).toBe('HANDOVER_ACTIVE');
    expect(JSON.stringify(res.body)).toContain('A teammate is handling this conversation.');
    expect(fake.chatRequests).toHaveLength(0);
    expect(await prisma.agentRun.count({ where: { conversationId: done.conversationId } })).toBe(1);
  });

  it('ends open handovers when live chat is switched off', async () => {
    const { agent, publicId, agentId, teamId } = await arrange();
    await goAvailable(agent);
    scriptRequest();
    const { done } = await widget(publicId, 'person please');
    const team = listen(teamChannel(teamId));
    const conv = listen(conversationChannel(done.conversationId));
    try {
      await agent.patch(`/api/v1/agents/${agentId}`).send({ liveChat: false }).expect(200);

      const handover = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: done.conversationId } });
      expect(handover).toMatchObject({ status: 'ended', outcome: 'closed_by_member' });
      expect(handover.endedAt).not.toBeNull();
      const row = await prisma.agentConversation.findUniqueOrThrow({ where: { id: done.conversationId } });
      expect(row).toMatchObject({ mode: 'agent', assignedUserId: null });
      const events = await prisma.agentConversationMessage.findMany({ where: { conversationId: done.conversationId } });
      expect(events).toEqual([
        expect.objectContaining({ kind: 'event', event: 'ended', handoverId: handover.id, content: 'The chat with the team has ended.' }),
      ]);

      await eventually(() => team.events.some((e) => e.type === 'chat.ended') && conv.events.some((e) => e.type === 'mode'));
      expect(team.events).toContainEqual({ type: 'chat.ended', handoverId: handover.id, outcome: 'closed_by_member' });
      expect(conv.events).toContainEqual({ type: 'mode', conversationId: done.conversationId, mode: 'agent' });

      // The agent answers the conversation again.
      fake.reset();
      fake.onChat(() => ({ content: 'back to you' }));
      await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'hello', conversationId: done.conversationId }).expect(200);
    } finally {
      team.stop();
      conv.stop();
    }
  });

  it('ends a handover left open on an agent already switched off when live chat: false is sent again', async () => {
    const { agent, publicId, agentId } = await arrange();
    await goAvailable(agent);
    scriptRequest();
    const { done } = await widget(publicId, 'person please');
    // A switch-off whose endings never ran: live chat is off but the handover is still open.
    await prisma.agent.update({ where: { id: agentId }, data: { liveChat: false } });

    await agent.patch(`/api/v1/agents/${agentId}`).send({ liveChat: false }).expect(200);
    const handover = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: done.conversationId } });
    expect(handover).toMatchObject({ status: 'ended', outcome: 'closed_by_member' });
    expect(await prisma.agentConversation.findUniqueOrThrow({ where: { id: done.conversationId } })).toMatchObject({ mode: 'agent' });
  });

  it('ends the open handover when the conversation or the agent is deleted, and keeps the rows', async () => {
    const { agent, publicId, agentId } = await arrange();
    await goAvailable(agent);
    scriptRequest();
    const first = await widget(publicId, 'person please');
    fake.reset();
    scriptRequest();
    const second = await widget(publicId, 'person please, again');

    await agent.delete(`/api/v1/agents/${agentId}/conversations/${first.done.conversationId}`).expect(204);
    let h1 = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: first.done.conversationId } });
    expect(h1).toMatchObject({ status: 'ended', outcome: 'closed_by_member' });
    let h2 = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: second.done.conversationId } });
    expect(h2.status).toBe('open');

    await agent.delete(`/api/v1/agents/${agentId}`).expect(204);
    h2 = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: second.done.conversationId } });
    expect(h2).toMatchObject({ status: 'ended', outcome: 'closed_by_member' });
    h1 = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: first.done.conversationId } });
    expect(h1.status).toBe('ended');
    for (const cid of [first.done.conversationId, second.done.conversationId]) {
      expect(await prisma.agentConversation.findUniqueOrThrow({ where: { id: cid } })).toMatchObject({ mode: 'agent' });
      expect(await prisma.agentConversationMessage.count({ where: { conversationId: cid, event: 'ended' } })).toBe(1);
    }
  });

  it('refuses a prompt-bound tool named request_human while live chat is on', async () => {
    const { agent, agentId, promptId } = await arrange({ liveChat: false });
    const toolId = await createTool(agent, { name: 'request_human', executor: { type: 'http', url: 'https://1.1.1.1/x', method: 'POST' } });
    await bindTool(agent, promptId, toolId);
    const save = await agent.patch(`/api/v1/agents/${agentId}`).send({ liveChat: true }).expect(409);
    expect(save.body.code ?? save.body.error?.code).toBe('AGENT_TOOL_NAME_CLASH');

    // Turned on before the binding existed: the agent warns, and a widget run refuses.
    const other = await arrange({ liveChat: true });
    const t2 = await createTool(other.agent, { name: 'request_human', executor: { type: 'http', url: 'https://1.1.1.1/x', method: 'POST' } });
    await bindTool(other.agent, other.promptId, t2);
    const got = await other.agent.get(`/api/v1/agents/${other.agentId}`).expect(200);
    expect((got.body.warnings as string[]).some((w) => w.includes('request_human'))).toBe(true);
    const res = await fetch(`${base}/api/v1/embed/${other.publicId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: SITE, 'x-real-ip': '203.0.113.10', 'x-acrux-visitor': `v_${randomUUID().replace(/-/g, '')}` },
      body: JSON.stringify({ message: 'hi' }),
    });
    expect(res.status).toBe(409);
  });
});

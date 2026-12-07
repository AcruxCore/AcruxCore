import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, createPromptWithVersion, registerFakeModels, startFakeProvider, type FakeChatRequest, type FakeProvider } from '../../test-utils';
import { __resetVisitorLimiter } from '../../agents/embed/public/visitor-rate-limiter';
import { closeLiveChatBus, conversationChannel, subscribe, teamChannel } from '../events/live-chat-bus';
import { markVisitorOnline } from '../events/visitor-presence';
import type { LiveChatEvent } from '../live-chat.types';
import { processLiveChatSweep } from './live-chat-sweep';

const app = createApp();
let fake: FakeProvider;
let server: Server;
let base: string;

const SITE = 'https://shop.example.com';
const last = (req: FakeChatRequest) => req.messages[req.messages.length - 1]!;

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

/** An agent with live chat on and the widget enabled; the signed-in user is Available. */
async function arrange(settings: { leadCapture?: boolean; leadSettings?: Record<string, unknown>; liveChatWaitSeconds?: number } = {}) {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const promptId = await createPromptWithVersion(authed.agent, {
    name: `help-${randomUUID().slice(0, 8)}`,
    messages: [{ role: 'system', content: 'You help website visitors.' }],
  });
  const created = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Help desk', promptId, modelId: models.chatModelId, liveChat: true, ...settings })
    .expect(201);
  const embed = await authed.agent.put(`/api/v1/agents/${created.body.id}/embed`).send({ enabled: true, allowedDomains: ['shop.example.com'] }).expect(200);
  await authed.agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
  return { ...authed, agentId: created.body.id as string, publicId: embed.body.publicId as string };
}

/** The visitor asks for a person through the widget; the fake model calls `request_human`. */
async function waitingChat(a: Awaited<ReturnType<typeof arrange>>) {
  fake.onChat((req) =>
    last(req).role === 'tool' ? { content: 'Someone is on the way.' } : { toolCalls: [{ name: 'request_human', arguments: { reason: 'Wants a refund' } }] },
  );
  const res = await fetch(`${base}/api/v1/embed/${a.publicId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: SITE, 'x-real-ip': '203.0.113.9', 'x-acrux-visitor': `v_${randomUUID().replace(/-/g, '')}` },
    body: JSON.stringify({ message: 'A person please' }),
  });
  const text = await res.text();
  const m = /"conversationId":"([0-9a-f-]{36})"/.exec(text);
  const conversationId = m![1]!;
  const handover = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId } });
  expect(handover.status).toBe('open');
  return { conversationId, handoverId: handover.id, requestedAt: handover.requestedAt };
}

const plus = (d: Date, seconds: number) => new Date(d.getTime() + seconds * 1000);

function listen(channel: string): { events: LiveChatEvent[]; stop: () => void } {
  const events: LiveChatEvent[] = [];
  const stop = subscribe(channel, (e) => events.push(e));
  return { events, stop };
}

async function eventually(check: () => boolean): Promise<void> {
  const until = Date.now() + 2000;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting for a published event');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('processLiveChatSweep', () => {
  it('ends a waiting chat past its wait limit with the leave-a-message event', async () => {
    const a = await arrange({ liveChatWaitSeconds: 120, leadCapture: true, leadSettings: { contact: 'phone', fields: [] } });
    const chat = await waitingChat(a);
    await markVisitorOnline(chat.conversationId);
    const team = listen(teamChannel(a.teamId));
    const conv = listen(conversationChannel(chat.conversationId));
    try {
      await processLiveChatSweep(plus(chat.requestedAt, 119));
      expect((await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).status).toBe('open');

      const result = await processLiveChatSweep(plus(chat.requestedAt, 121));
      expect(result.timedOut).toBeGreaterThanOrEqual(1);

      const h = await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } });
      expect(h).toMatchObject({ status: 'ended', outcome: 'timed_out' });
      expect(h.endedAt).not.toBeNull();
      const c = await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } });
      expect(c).toMatchObject({ mode: 'agent', assignedUserId: null });
      const ev = await prisma.agentConversationMessage.findFirstOrThrow({ where: { handoverId: chat.handoverId, event: 'timed_out' } });
      expect(ev.content).toBe("Nobody from the team is free right now. Leave your phone number and we'll get back to you.");

      await eventually(() => conv.events.some((e) => e.type === 'mode'));
      expect(team.events).toContainEqual({ type: 'chat.ended', handoverId: chat.handoverId, outcome: 'timed_out' });
      // The event row's message goes out before `mode agent`, which ends the widget stream.
      const types = conv.events.map((e) => e.type);
      expect(types.indexOf('message')).toBeGreaterThanOrEqual(0);
      expect(types.indexOf('message')).toBeLessThan(types.indexOf('mode'));
      expect(conv.events.find((e) => e.type === 'mode')).toMatchObject({ mode: 'agent' });

      // Running it again changes nothing.
      await processLiveChatSweep(plus(chat.requestedAt, 130));
      expect(await prisma.agentConversationMessage.count({ where: { handoverId: chat.handoverId, event: 'timed_out' } })).toBe(1);
    } finally {
      team.stop();
      conv.stop();
    }
  });

  it('ends a waiting chat whose visitor left', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const team = listen(teamChannel(a.teamId));
    const conv = listen(conversationChannel(chat.conversationId));
    try {
      await processLiveChatSweep(plus(chat.requestedAt, 59));
      expect((await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).status).toBe('open');

      expect((await processLiveChatSweep(plus(chat.requestedAt, 61))).visitorLeft).toBeGreaterThanOrEqual(1);
      expect(await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).toMatchObject({ status: 'ended', outcome: 'visitor_left' });
      expect(await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } })).toMatchObject({ mode: 'agent' });
      // Nothing the visitor would read.
      expect(await prisma.agentConversationMessage.count({ where: { handoverId: chat.handoverId } })).toBe(0);

      await eventually(() => conv.events.some((e) => e.type === 'mode'));
      expect(conv.events.map((e) => e.type)).toEqual(['mode']);
      expect(team.events).toContainEqual({ type: 'chat.ended', handoverId: chat.handoverId, outcome: 'visitor_left' });

      const missed = await a.agent.get('/api/v1/live-chat/chats?view=missed').expect(200);
      expect(missed.body.data.map((c: { handoverId: string }) => c.handoverId)).not.toContain(chat.handoverId);
    } finally {
      team.stop();
      conv.stop();
    }
  });

  it('counts a visitor gone only from the end of the run that asked for a person', async () => {
    // The widget opens its events stream, which marks the visitor online, only after the reply
    // finishes. A slow final model call must not make a visitor who is still reading look gone.
    const a = await arrange();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    fake.onChat(async (req) => {
      if (last(req).role !== 'tool') return { toolCalls: [{ name: 'request_human', arguments: { reason: 'Wants a refund' } }] };
      await gate;
      return { content: 'Someone is on the way.' };
    });
    const reply = fetch(`${base}/api/v1/embed/${a.publicId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: SITE, 'x-real-ip': '203.0.113.9', 'x-acrux-visitor': `v_${randomUUID().replace(/-/g, '')}` },
      body: JSON.stringify({ message: 'A person please' }),
    }).then((r) => r.text());
    let handover = await prisma.agentHandover.findFirst({ where: { agentId: a.agentId } });
    for (let i = 0; !handover && i < 80; i++) {
      await new Promise((r) => setTimeout(r, 25));
      handover = await prisma.agentHandover.findFirst({ where: { agentId: a.agentId } });
    }
    expect(handover).not.toBeNull();
    const h = handover!;

    // The run is still writing its reply, 61 s after the request in sweep time.
    await processLiveChatSweep(plus(h.requestedAt, 61));
    expect((await prisma.agentHandover.findUniqueOrThrow({ where: { id: h.id } })).status).toBe('open');

    await new Promise((r) => setTimeout(r, 200));
    release();
    await reply;
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: h.runId! } });
    expect(run.endedAt).not.toBeNull();
    // Over 60 s after the request, under 60 s after the reply ended.
    await processLiveChatSweep(plus(run.endedAt!, 59.8));
    expect((await prisma.agentHandover.findUniqueOrThrow({ where: { id: h.id } })).status).toBe('open');
    await processLiveChatSweep(plus(run.endedAt!, 61));
    expect(await prisma.agentHandover.findUniqueOrThrow({ where: { id: h.id } })).toMatchObject({ status: 'ended', outcome: 'visitor_left' });
  });

  it('calls a chat past its wait limit visitor_left when the visitor is also gone', async () => {
    const a = await arrange({ liveChatWaitSeconds: 30 });
    const chat = await waitingChat(a);
    await processLiveChatSweep(plus(chat.requestedAt, 200));
    expect(await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).toMatchObject({ outcome: 'visitor_left' });
  });

  it('times out a short wait limit under 60 s without checking presence', async () => {
    const a = await arrange({ liveChatWaitSeconds: 30 });
    const chat = await waitingChat(a);
    await processLiveChatSweep(plus(chat.requestedAt, 40));
    expect(await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).toMatchObject({ outcome: 'timed_out' });
  });

  it('closes a human chat idle for 30 minutes', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    await a.agent.post(`/api/v1/live-chat/chats/${chat.handoverId}/take`).expect(200);
    const taken = await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } });
    expect(taken.mode).toBe('human');
    const since = taken.lastLiveMessageAt!;
    const team = listen(teamChannel(a.teamId));
    const conv = listen(conversationChannel(chat.conversationId));
    try {
      await processLiveChatSweep(plus(since, 29 * 60));
      expect((await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).status).toBe('taken');

      expect((await processLiveChatSweep(plus(since, 31 * 60))).idleClosed).toBeGreaterThanOrEqual(1);
      expect(await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).toMatchObject({ status: 'ended', outcome: 'idle_closed' });
      expect(await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } })).toMatchObject({ mode: 'agent', assignedUserId: null });
      const ev = await prisma.agentConversationMessage.findFirstOrThrow({ where: { handoverId: chat.handoverId, event: 'ended' } });
      expect(ev.content).toBe('The chat with the team has ended.');

      await eventually(() => conv.events.some((e) => e.type === 'mode'));
      expect(team.events).toContainEqual({ type: 'chat.ended', handoverId: chat.handoverId, outcome: 'idle_closed' });
      const types = conv.events.map((e) => e.type);
      expect(types.indexOf('message')).toBeLessThan(types.indexOf('mode'));
    } finally {
      team.stop();
      conv.stop();
    }
  });

  it('keeps a human chat open while messages keep arriving', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    await a.agent.post(`/api/v1/live-chat/chats/${chat.handoverId}/take`).expect(200);
    const spoke = new Date(Date.now() + 20 * 60_000);
    await prisma.agentConversation.update({ where: { id: chat.conversationId }, data: { lastLiveMessageAt: spoke } });
    await processLiveChatSweep(plus(spoke, 29 * 60));
    expect((await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).status).toBe('taken');
  });

  it('skips a chat taken before the sweep runs', async () => {
    const a = await arrange({ liveChatWaitSeconds: 30 });
    const chat = await waitingChat(a);
    await markVisitorOnline(chat.conversationId);
    await a.agent.post(`/api/v1/live-chat/chats/${chat.handoverId}/take`).expect(200);

    await processLiveChatSweep(plus(chat.requestedAt, 300));
    expect(await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).toMatchObject({ status: 'taken', outcome: null });
    expect(await prisma.agentConversationMessage.count({ where: { handoverId: chat.handoverId, event: 'timed_out' } })).toBe(0);
  });

  it('ends a chat once when two sweeps run at the same time', async () => {
    const a = await arrange({ liveChatWaitSeconds: 30 });
    const chat = await waitingChat(a);
    await markVisitorOnline(chat.conversationId);
    await Promise.all([processLiveChatSweep(plus(chat.requestedAt, 40)), processLiveChatSweep(plus(chat.requestedAt, 40))]);
    expect(await prisma.agentConversationMessage.count({ where: { handoverId: chat.handoverId, event: 'timed_out' } })).toBe(1);
  });
});

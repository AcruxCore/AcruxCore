import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import {
  addUserToTeam,
  authHeaders,
  authedAgent,
  createPromptWithVersion,
  registerFakeModels,
  startFakeProvider,
  type FakeChatRequest,
  type FakeProvider,
} from '../../test-utils';
import { __resetVisitorLimiter } from '../../agents/embed/public/visitor-rate-limiter';
import { closeLiveChatBus, subscribe, teamChannel } from '../events/live-chat-bus';
import { isVisitorOnline, visitorKey } from '../events/visitor-presence';
import { getRedisConnection } from '../../evaluations/queue/connection';
import { __resetWidgetStreams, acquireWidgetStream } from '../events/widget-stream';
import type { LiveChatEvent } from '../live-chat.types';
import { HandoversService } from './handovers.service';

const app = createApp();
let fake: FakeProvider;
let server: Server;
let base: string;

const SITE = 'https://shop.example.com';
const REPLY = 'Someone from the team is on the way.';
const IP = '203.0.113.9';

beforeAll(async () => {
  fake = await startFakeProvider();
  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  fake.reset();
  __resetVisitorLimiter();
  __resetWidgetStreams();
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await fake.close();
  await closeLiveChatBus();
  await prisma.$disconnect();
});

const last = (req: FakeChatRequest) => req.messages[req.messages.length - 1]!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** On a user turn the model calls `request_human`; after the tool result it answers, once `hold` resolves. */
function scriptRequest(hold?: Promise<void>): void {
  fake.onChat(async (req) => {
    if (last(req).role !== 'tool') return { toolCalls: [{ name: 'request_human', arguments: { reason: 'Wants a refund' } }] };
    if (hold) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([hold, new Promise((r) => (timer = setTimeout(r, 5000)))]);
      clearTimeout(timer);
    }
    return { content: REPLY };
  });
}

type SseFrame = { event: string; data: Record<string, unknown> };

function parseSse(text: string): SseFrame[] {
  const out: SseFrame[] = [];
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

const newVisitor = () => `v_${randomUUID().replace(/-/g, '')}`;

function headers(visitor: string, ip = IP): Record<string, string> {
  return { 'content-type': 'application/json', origin: SITE, 'x-real-ip': ip, 'x-acrux-visitor': visitor };
}

/** A team with a chat model, an agent with live chat on, its widget, and a teammate called Sara. */
async function arrange(embedSettings: Record<string, unknown> = {}) {
  const authed = await authedAgent(app);
  await prisma.user.update({ where: { id: authed.userId }, data: { displayName: 'Sara Khan' } });
  const models = await registerFakeModels(authed.agent, fake);
  const promptId = await createPromptWithVersion(authed.agent, {
    name: `help-${randomUUID().slice(0, 8)}`,
    messages: [{ role: 'system', content: 'You help website visitors.' }],
  });
  const created = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Help desk', promptId, modelId: models.chatModelId, liveChat: true })
    .expect(201);
  const embed = await authed.agent
    .put(`/api/v1/agents/${created.body.id}/embed`)
    .send({ enabled: true, allowedDomains: ['shop.example.com'], ...embedSettings })
    .expect(200);
  return { ...authed, agentId: created.body.id as string, publicId: embed.body.publicId as string };
}

/** One widget message; returns the HTTP status and the parsed SSE events (or the JSON error). */
async function post(publicId: string, visitor: string, message: string, conversationId?: string, ip = IP) {
  const res = await fetch(`${base}/api/v1/embed/${publicId}/messages`, {
    method: 'POST',
    headers: headers(visitor, ip),
    body: JSON.stringify(conversationId ? { message, conversationId } : { message }),
  });
  const text = await res.text();
  return { status: res.status, text, events: res.status === 200 ? parseSse(text) : [] };
}

async function goAvailable(agent: supertest.Agent): Promise<void> {
  await agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
}

/** Opens a waiting live chat for a new visitor; returns its ids. */
async function waitingChat(arranged: Awaited<ReturnType<typeof arrange>>) {
  await goAvailable(arranged.agent);
  scriptRequest();
  const visitor = newVisitor();
  const res = await post(arranged.publicId, visitor, 'I need a person');
  const done = res.events.find((e) => e.event === 'reply.completed')!.data as { conversationId: string; mode: string };
  expect(done.mode).toBe('waiting');
  const handover = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: done.conversationId, status: 'open' } });
  return { visitor, conversationId: done.conversationId, handoverId: handover.id };
}

function listen(channel: string): { events: LiveChatEvent[]; stop: () => void } {
  const events: LiveChatEvent[] = [];
  const stop = subscribe(channel, (e) => events.push(e));
  return { events, stop };
}

async function eventually(check: () => boolean, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await sleep(25);
  }
}

/** An open widget events stream, read frame by frame with a real HTTP client. */
async function openStream(publicId: string, visitor: string, conversationId: string, ip = IP) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/v1/embed/${publicId}/conversations/${conversationId}/events`, {
    headers: headers(visitor, ip),
    signal: ctrl.signal,
  });
  const frames: SseFrame[] = [];
  let ended = false;
  if (res.status === 200 && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const cut = buf.lastIndexOf('\n\n');
          if (cut >= 0) {
            frames.push(...parseSse(buf.slice(0, cut + 2)));
            buf = buf.slice(cut + 2);
          }
        }
      } catch {
        // Aborted by the test.
      }
      ended = true;
    })();
  }
  return {
    status: res.status,
    res,
    frames,
    isEnded: () => ended,
    close: () => ctrl.abort(),
  };
}

describe('visitor messages during a live chat', () => {
  it('stores a visitor message during a live chat without a run or a span', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const runs = await prisma.agentRun.count({ where: { agentId: a.agentId } });
    const traces = await prisma.trace.count({ where: { teamId: a.teamId } });
    const team = listen(teamChannel(a.teamId));
    try {
      const res = await post(a.publicId, chat.visitor, 'Are you there?', chat.conversationId);
      expect(res.status).toBe(200);
      expect(res.events).toHaveLength(1);
      expect(res.events[0]!.event).toBe('message.stored');
      const id = res.events[0]!.data['id'] as string;

      const row = await prisma.agentConversationMessage.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({ kind: 'visitor', content: 'Are you there?', conversationId: chat.conversationId, handoverId: chat.handoverId });
      const conv = await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } });
      expect(conv.lastLiveMessageAt).not.toBeNull();
      expect(await prisma.agentRun.count({ where: { agentId: a.agentId } })).toBe(runs);
      await sleep(200);
      expect(await prisma.trace.count({ where: { teamId: a.teamId } })).toBe(traces);
      expect(fake.chatRequests).toHaveLength(2);

      await eventually(() => team.events.some((e) => e.type === 'message'));
      expect(team.events.find((e) => e.type === 'message')).toMatchObject({
        type: 'message',
        conversationId: chat.conversationId,
        id,
        kind: 'visitor',
        content: 'Are you there?',
      });
    } finally {
      team.stop();
    }
  });

  it('accepts live messages after the daily cap is spent', async () => {
    const a = await arrange({ dailyBudgetUsd: 0.01 });
    const chat = await waitingChat(a);
    await new HandoversService().take(a.teamId, a.userId, chat.handoverId);
    const embed = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId: a.agentId } });
    await prisma.budget.updateMany({ where: { virtualKeyId: embed.virtualKeyId }, data: { spendUsd: 1 } });

    const res = await post(a.publicId, chat.visitor, 'Still here', chat.conversationId);
    expect(res.status).toBe(200);
    expect(res.events.map((e) => e.event)).toEqual(['message.stored']);
    expect(await prisma.agentConversationMessage.count({ where: { conversationId: chat.conversationId, kind: 'visitor' } })).toBe(1);
  });

  it('applies 120 messages an hour to live messages, not the agent limit', async () => {
    const a = await arrange({ messagesPerHour: 2 });
    const chat = await waitingChat(a);
    for (let i = 1; i <= 120; i++) {
      const res = await post(a.publicId, chat.visitor, `live ${i}`, chat.conversationId);
      expect(res.status).toBe(200);
    }
    const over = await post(a.publicId, chat.visitor, 'one too many', chat.conversationId);
    expect(over.status).toBe(429);
    expect(JSON.parse(over.text).error.code).toBe('EMBED_RATE_LIMITED');
    expect(await prisma.agentConversationMessage.count({ where: { conversationId: chat.conversationId, kind: 'visitor' } })).toBe(120);

    // The agent limit is its own window: one more agent message fits, the next does not.
    fake.onChat(() => ({ content: 'hi' }));
    expect((await post(a.publicId, newVisitor(), 'new chat')).status).toBe(200);
    expect((await post(a.publicId, newVisitor(), 'another')).status).toBe(429);
  });

  it('keeps the 404 for a conversation that is not this visitor\'s', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const res = await post(a.publicId, newVisitor(), 'hello', chat.conversationId);
    expect(res.status).toBe(404);
    expect(await prisma.agentConversationMessage.count({ where: { conversationId: chat.conversationId } })).toBe(0);
  });

  it('stores a message sent while the handover-opening run is still finishing as live', async () => {
    const a = await arrange();
    await goAvailable(a.agent);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    scriptRequest(hold);
    const team = listen(teamChannel(a.teamId));
    try {
      const visitor = newVisitor();
      const first = post(a.publicId, visitor, 'I need a person');
      await eventually(() => team.events.some((e) => e.type === 'chat.waiting'), 5000);
      const waiting = team.events.find((e) => e.type === 'chat.waiting') as Extract<LiveChatEvent, { type: 'chat.waiting' }>;

      const second = await post(a.publicId, visitor, 'Hello? Anyone?', waiting.conversationId);
      release();
      expect(second.status).toBe(200);
      expect(second.events.map((e) => e.event)).toEqual(['message.stored']);

      const firstRes = await first;
      const done = firstRes.events.find((e) => e.event === 'reply.completed')!.data;
      expect(done['mode']).toBe('waiting');
      expect(await prisma.agentRun.count({ where: { agentId: a.agentId } })).toBe(1);
      const rows = await prisma.agentConversationMessage.findMany({ where: { conversationId: waiting.conversationId } });
      expect(rows).toEqual([expect.objectContaining({ kind: 'visitor', content: 'Hello? Anyone?' })]);
    } finally {
      release();
      team.stop();
    }
  });
});

describe('the widget events stream', () => {
  it('streams mode and member messages to the visitor', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const stream = await openStream(a.publicId, chat.visitor, chat.conversationId);
    try {
      expect(stream.status).toBe(200);
      expect(stream.res.headers.get('access-control-allow-origin')).toBe(SITE);
      await eventually(() => stream.frames.length >= 1);
      expect(stream.frames[0]).toEqual({ event: 'mode', data: { mode: 'waiting' } });
      expect(await isVisitorOnline(chat.conversationId)).toBe(true);

      const handovers = new HandoversService();
      await handovers.take(a.teamId, a.userId, chat.handoverId);
      await eventually(() => stream.frames.length >= 3);
      expect(stream.frames[1]).toEqual({ event: 'mode', data: { mode: 'human', member: { firstName: 'Sara' } } });
      expect(stream.frames[2]).toMatchObject({ event: 'message', data: { kind: 'event', content: 'Sara joined the chat' } });

      // The visitor's own message is not echoed back to the widget.
      await post(a.publicId, chat.visitor, 'Hi Sara', chat.conversationId);
      await handovers.postMessage(a.teamId, a.userId, chat.handoverId, 'Hi, how can I help?');
      await eventually(() => stream.frames.length >= 4);
      expect(stream.frames[3]).toMatchObject({
        event: 'message',
        data: { kind: 'member', content: 'Hi, how can I help?', member: { firstName: 'Sara' } },
      });
      expect(stream.frames[3]!.data['conversationId']).toBeUndefined();

      await handovers.endForConversation(a.teamId, chat.conversationId, 'closed_by_member');
      await eventually(() => stream.isEnded());
      // The ending's event line arrives before the `mode` that ends the stream.
      expect(stream.frames.map((f) => f.event)).toEqual(['mode', 'mode', 'message', 'message', 'message', 'mode']);
      expect(stream.frames[4]).toMatchObject({ event: 'message', data: { kind: 'event', content: 'The chat with the team has ended.' } });
      expect(stream.frames[5]!.data).toEqual({ mode: 'agent' });
    } finally {
      stream.close();
    }
  });

  it('refreshes the visitor online marker on every ping', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    process.env.AGENT_SSE_HEARTBEAT_MS = '100';
    const stream = await openStream(a.publicId, chat.visitor, chat.conversationId);
    delete process.env.AGENT_SSE_HEARTBEAT_MS;
    try {
      await eventually(() => stream.frames.length >= 1);
      await getRedisConnection().del(visitorKey(chat.conversationId));
      expect(await isVisitorOnline(chat.conversationId)).toBe(false);
      await sleep(300);
      expect(await isVisitorOnline(chat.conversationId)).toBe(true);
    } finally {
      stream.close();
    }
  });

  it('refuses another visitor token on the events stream', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const other = await openStream(a.publicId, newVisitor(), chat.conversationId);
    expect(other.status).toBe(404);
    const unknown = await openStream(a.publicId, chat.visitor, randomUUID());
    expect(unknown.status).toBe(404);
  });

  it('answers the preflight for the events stream', async () => {
    const a = await arrange();
    const res = await fetch(`${base}/api/v1/embed/${a.publicId}/conversations/${randomUUID()}/events`, {
      method: 'OPTIONS',
      headers: { origin: SITE, 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-acrux-visitor' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-methods')).toContain('GET');
    expect(res.headers.get('access-control-allow-headers')).toContain('X-Acrux-Visitor');
  });

  it('caps open streams at 3 per visitor and conversation', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const open = [] as Array<Awaited<ReturnType<typeof openStream>>>;
    try {
      for (let i = 0; i < 3; i++) open.push(await openStream(a.publicId, chat.visitor, chat.conversationId));
      expect(open.map((s) => s.status)).toEqual([200, 200, 200]);
      const fourth = await openStream(a.publicId, chat.visitor, chat.conversationId);
      expect(fourth.status).toBe(429);
      expect(((await fourth.res.json()) as { error: { code: string } }).error.code).toBe('EMBED_STREAM_LIMIT');

      // Closing one frees its slot.
      open.shift()!.close();
      await sleep(100);
      open.push(await openStream(a.publicId, chat.visitor, chat.conversationId));
      expect(open[open.length - 1]!.status).toBe(200);
    } finally {
      for (const s of open) s.close();
    }
  });

  it('caps open streams at 30 per IP per embed', () => {
    const releases: Array<() => void> = [];
    for (let i = 0; i < 30; i++) {
      const r = acquireWidgetStream(`visitor-${i}:conv`, 'embed-1:ip');
      expect(r).not.toBeNull();
      releases.push(r!);
    }
    expect(acquireWidgetStream('visitor-x:conv', 'embed-1:ip')).toBeNull();
    expect(acquireWidgetStream('visitor-x:conv', 'embed-2:ip')).not.toBeNull();
    releases[0]!();
    releases[0]!(); // idempotent
    expect(acquireWidgetStream('visitor-y:conv', 'embed-1:ip')).not.toBeNull();
    expect(acquireWidgetStream('visitor-z:conv', 'embed-1:ip')).toBeNull();
  });

  it('ends at once when the conversation is back with the agent', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    await new HandoversService().endForConversation(a.teamId, chat.conversationId, 'closed_by_member');
    const stream = await openStream(a.publicId, chat.visitor, chat.conversationId);
    await eventually(() => stream.isEnded());
    expect(stream.frames).toEqual([{ event: 'mode', data: { mode: 'agent' } }]);
    // A stream that ends at once does not mark the visitor online.
    expect(await isVisitorOnline(chat.conversationId)).toBe(false);
  });

  it('ends on the newest mode whatever the order of opening and taking', async () => {
    for (let i = 0; i < 3; i++) {
      const a = await arrange();
      const chat = await waitingChat(a);
      const [stream] = await Promise.all([
        openStream(a.publicId, chat.visitor, chat.conversationId),
        new HandoversService().take(a.teamId, a.userId, chat.handoverId),
      ]);
      try {
        await eventually(() => stream.frames.some((f) => f.event === 'mode' && f.data['mode'] === 'human'));
        const modes = stream.frames.filter((f) => f.event === 'mode');
        expect(modes[modes.length - 1]!.data).toEqual({ mode: 'human', member: { firstName: 'Sara' } });
      } finally {
        stream.close();
      }
    }
  });
});

describe('the widget conversation read', () => {
  it('returns mode and merged messages on conversation read', async () => {
    const a = await arrange();
    scriptRequest();
    const visitor = newVisitor();
    // Nobody Available: a no_one_available row is stored but never shown to the widget.
    const firstRes = await post(a.publicId, visitor, 'A person please');
    const conversationId = (firstRes.events.find((e) => e.event === 'reply.completed')!.data as { conversationId: string }).conversationId;
    expect(await prisma.agentConversationMessage.count({ where: { conversationId, event: 'no_one_available' } })).toBe(1);

    await goAvailable(a.agent);
    const second = await post(a.publicId, visitor, 'Try again please', conversationId);
    expect(second.events.find((e) => e.event === 'reply.completed')!.data['mode']).toBe('waiting');
    const handover = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId, status: 'open' } });

    const read = async () => {
      const res = await fetch(`${base}/api/v1/embed/${a.publicId}/conversations/${conversationId}`, { headers: headers(visitor) });
      expect(res.status).toBe(200);
      return (await res.json()) as { mode: string; member: unknown; messages: Array<Record<string, unknown>> };
    };
    // The widget counts its waiting timer from here, so a reload does not restart it at 0:00.
    expect(await read()).toMatchObject({ mode: 'waiting', member: null, waitingSince: handover.requestedAt.toISOString() });

    await post(a.publicId, visitor, 'Hello?', conversationId);
    const handovers = new HandoversService();
    await handovers.take(a.teamId, a.userId, handover.id);
    await handovers.postMessage(a.teamId, a.userId, handover.id, 'Hi, Sara here.');

    const body = await read();
    expect(body.mode).toBe('human');
    expect(body).toMatchObject({ waitingSince: null });
    expect(body.member).toEqual({ firstName: 'Sara' });
    expect(body.messages.map((m) => ({ role: m['role'], content: m['content'] }))).toEqual([
      { role: 'user', content: 'A person please' },
      { role: 'assistant', content: REPLY },
      { role: 'user', content: 'Try again please' },
      { role: 'assistant', content: REPLY },
      { role: 'user', content: 'Hello?' },
      { role: 'event', content: 'Sara joined the chat' },
      { role: 'member', content: 'Hi, Sara here.' },
    ]);
    expect(body.messages[6]).toEqual({ role: 'member', content: 'Hi, Sara here.', name: 'Sara', id: expect.any(String) });
    expect(body.messages[5]).toEqual({ role: 'event', content: 'Sara joined the chat', id: expect.any(String) });
    expect(body.messages[4]).toEqual({ role: 'user', content: 'Hello?', id: expect.any(String) });
  });
});

describe('HandoversService take and postMessage', () => {
  it('refuses a teammate who is not Available, then a second take, then a message from someone else', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const other = await addUserToTeam(app, a.teamId, 'editor');
    const handovers = new HandoversService();

    await expect(handovers.take(a.teamId, other.userId, chat.handoverId)).rejects.toMatchObject({ statusCode: 409, code: 'NOT_AVAILABLE' });
    await handovers.take(a.teamId, a.userId, chat.handoverId);
    await supertest(app).post('/api/v1/live-chat/presence').set(authHeaders(other)).send({ available: true }).expect(200);
    await expect(handovers.take(a.teamId, other.userId, chat.handoverId)).rejects.toMatchObject({
      statusCode: 409,
      code: 'HANDOVER_ALREADY_TAKEN',
      message: 'Sara already took this chat.',
    });
    await expect(handovers.postMessage(a.teamId, other.userId, chat.handoverId, 'hi')).rejects.toMatchObject({
      statusCode: 409,
      code: 'HANDOVER_NOT_YOURS',
    });

    const h = await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } });
    expect(h).toMatchObject({ status: 'taken', takenBy: a.userId });
    expect(h.takenAt).not.toBeNull();
    const conv = await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } });
    expect(conv).toMatchObject({ mode: 'human', assignedUserId: a.userId });
    const joined = await prisma.agentConversationMessage.findMany({ where: { conversationId: chat.conversationId, event: 'member_joined' } });
    expect(joined).toEqual([expect.objectContaining({ kind: 'event', userId: a.userId, content: 'Sara joined the chat' })]);
  });

  it('never shows a teammate an email address as their name', async () => {
    const a = await arrange();
    // An owner created without a name has their email stored as display_name.
    await prisma.user.update({ where: { id: a.userId }, data: { displayName: 'sara.khan@shop.example.com' } });
    const chat = await waitingChat(a);
    const stream = await openStream(a.publicId, chat.visitor, chat.conversationId);
    try {
      await eventually(() => stream.frames.length >= 1);
      const handovers = new HandoversService();
      await handovers.take(a.teamId, a.userId, chat.handoverId);
      await handovers.postMessage(a.teamId, a.userId, chat.handoverId, 'Hello');
      await eventually(() => stream.frames.length >= 4);
      expect(stream.frames[1]!.data).toEqual({ mode: 'human', member: { firstName: 'Someone from the team' } });
      expect(stream.frames[2]!.data['content']).toBe('Someone from the team joined the chat');
      expect(stream.frames[3]!.data['member']).toEqual({ firstName: 'Someone from the team' });

      const res = await fetch(`${base}/api/v1/embed/${a.publicId}/conversations/${chat.conversationId}`, { headers: headers(chat.visitor) });
      const text = await res.text();
      expect(text).not.toContain('@');
      expect(JSON.parse(text).member).toEqual({ firstName: 'Someone from the team' });
    } finally {
      stream.close();
    }
  });

  it('gives one of two concurrent takes the chat and refuses the other', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const other = await addUserToTeam(app, a.teamId, 'editor');
    await supertest(app).post('/api/v1/live-chat/presence').set(authHeaders(other)).send({ available: true }).expect(200);
    const handovers = new HandoversService();

    const results = await Promise.allSettled([
      handovers.take(a.teamId, a.userId, chat.handoverId),
      handovers.take(a.teamId, other.userId, chat.handoverId),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0]!.reason).toMatchObject({ statusCode: 409, code: 'HANDOVER_ALREADY_TAKEN' });
    expect(await prisma.agentConversationMessage.count({ where: { conversationId: chat.conversationId, event: 'member_joined' } })).toBe(1);
  });

  it('stores no live message once the chat is back with the agent', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const handovers = new HandoversService();
    await handovers.endForConversation(a.teamId, chat.conversationId, 'closed_by_member');
    expect(await handovers.visitorMessage(a.teamId, chat.conversationId, 'too late')).toBeNull();
    expect(await prisma.agentConversationMessage.count({ where: { conversationId: chat.conversationId, kind: 'visitor' } })).toBe(0);
  });

  it('lets an Available teammate take over a chat whose assignee went away', async () => {
    const a = await arrange();
    const chat = await waitingChat(a);
    const handovers = new HandoversService();
    await handovers.take(a.teamId, a.userId, chat.handoverId);
    await a.agent.post('/api/v1/live-chat/presence').send({ available: false }).expect(200);

    const other = await addUserToTeam(app, a.teamId, 'editor');
    await prisma.user.update({ where: { id: other.userId }, data: { displayName: null } });
    await supertest(app).post('/api/v1/live-chat/presence').set(authHeaders(other)).send({ available: true }).expect(200);

    await handovers.take(a.teamId, other.userId, chat.handoverId);
    const conv = await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } });
    expect(conv).toMatchObject({ mode: 'human', assignedUserId: other.userId });
    const joined = await prisma.agentConversationMessage.findMany({
      where: { conversationId: chat.conversationId, event: 'member_joined' },
      orderBy: { createdAt: 'asc' },
    });
    expect(joined.map((r) => r.content)).toEqual(['Sara joined the chat', 'Someone from the team joined the chat']);
    await expect(handovers.postMessage(a.teamId, a.userId, chat.handoverId, 'still me')).rejects.toMatchObject({ code: 'HANDOVER_NOT_YOURS' });
  });
});

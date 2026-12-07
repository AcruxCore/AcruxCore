import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import {
  authedAgent,
  createPromptWithVersion,
  registerFakeModels,
  startFakeProvider,
  type FakeChatRequest,
  type FakeProvider,
} from '../../test-utils';
import { __resetVisitorLimiter } from '../../agents/embed/public/visitor-rate-limiter';
import { closeLiveChatBus } from '../events/live-chat-bus';
import { __resetWidgetStreams } from '../events/widget-stream';
import { TEAM_LINES_NOTE } from '../team-lines';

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
const newVisitor = () => `v_${randomUUID().replace(/-/g, '')}`;

/** On a user turn the model calls `request_human`; after a tool result it answers. */
function scriptRequest(): void {
  fake.onChat((req) => {
    if (last(req).role !== 'tool') return { toolCalls: [{ name: 'request_human', arguments: { reason: 'Wants a refund' } }] };
    return { content: REPLY };
  });
}

/** A team with a chat model, an agent with live chat on, its widget, and a teammate called Sara. */
async function arrange(agentExtras: Record<string, unknown> = {}) {
  const authed = await authedAgent(app);
  await prisma.user.update({ where: { id: authed.userId }, data: { displayName: 'Sara Khan' } });
  const models = await registerFakeModels(authed.agent, fake);
  const promptId = await createPromptWithVersion(authed.agent, {
    name: `help-${randomUUID().slice(0, 8)}`,
    messages: [{ role: 'system', content: 'You help website visitors.' }],
  });
  const created = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Help desk', promptId, modelId: models.chatModelId, liveChat: true, ...agentExtras })
    .expect(201);
  const embed = await authed.agent
    .put(`/api/v1/agents/${created.body.id}/embed`)
    .send({ enabled: true, allowedDomains: ['shop.example.com'] })
    .expect(200);
  return { ...authed, agentId: created.body.id as string, publicId: embed.body.publicId as string };
}

/** One widget message; returns the HTTP status and the raw SSE text. */
async function post(publicId: string, visitor: string, message: string, conversationId?: string) {
  const res = await fetch(`${base}/api/v1/embed/${publicId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: SITE, 'x-real-ip': IP, 'x-acrux-visitor': visitor },
    body: JSON.stringify(conversationId ? { message, conversationId } : { message }),
  });
  const text = await res.text();
  const m = /"conversationId":"([0-9a-f-]{36})"/.exec(text);
  return { status: res.status, text, conversationId: m?.[1] };
}

/** Waiting → taken by Sara → she says one line, the visitor one → she closes. */
async function humanPart(a: Awaited<ReturnType<typeof arrange>>, visitorLine: string) {
  await a.agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
  scriptRequest();
  const visitor = newVisitor();
  const first = await post(a.publicId, visitor, 'I need a person');
  const conversationId = first.conversationId!;
  const handover = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId, status: 'open' } });
  const url = (action: string) => `/api/v1/live-chat/chats/${handover.id}/${action}`;
  await a.agent.post(url('take')).expect(200);
  await a.agent.post(url('messages')).send({ content: 'Your refund is approved' }).expect(201);
  expect((await post(a.publicId, visitor, visitorLine, conversationId)).status).toBe(200);
  await a.agent.post(url('close')).expect(200);
  return { visitor, conversationId, handoverId: handover.id };
}

describe('the agent and the dashboard see the human part of a conversation', () => {
  it('replays the human part to the model after the teammate closes', async () => {
    const a = await arrange();
    const chat = await humanPart(a, 'thanks');

    fake.reset();
    fake.onChat(() => ({ content: 'Anything else?' }));
    const res = await post(a.publicId, chat.visitor, 'one more question', chat.conversationId);
    expect(res.status).toBe(200);

    const msgs = fake.chatRequests[fake.chatRequests.length - 1]!.messages;
    const text = JSON.stringify(msgs);
    expect(msgs).toContainEqual({ role: 'assistant', content: '[Sara from the team]: Your refund is approved' });
    expect(msgs).toContainEqual({ role: 'user', content: 'thanks' });
    expect(text).not.toContain('joined the chat');
    expect(text).not.toContain('left the chat');
    // In time order: the run before the handover, then Sara, then the visitor's reply, then the new question.
    const at = (m: object) => msgs.findIndex((x) => JSON.stringify(x) === JSON.stringify(m));
    expect(at({ role: 'user', content: 'I need a person' })).toBeLessThan(at({ role: 'assistant', content: '[Sara from the team]: Your refund is approved' }));
    expect(at({ role: 'assistant', content: '[Sara from the team]: Your refund is approved' })).toBeLessThan(at({ role: 'user', content: 'thanks' }));
    expect(at({ role: 'user', content: 'thanks' })).toBeLessThan(at({ role: 'user', content: 'one more question' }));
  });

  it('tells the model the teammate lines are not its own, right after the prompt', async () => {
    // Without the note a real model copied the "[Sara from the team]:" label and spoke as Sara.
    const a = await arrange();
    const chat = await humanPart(a, 'thanks');

    fake.reset();
    fake.onChat(() => ({ content: 'Anything else?' }));
    await post(a.publicId, chat.visitor, 'when will it arrive?', chat.conversationId);
    const msgs = fake.chatRequests[fake.chatRequests.length - 1]!.messages;
    expect(msgs[0]!.role).toBe('system');
    expect(msgs[1]).toEqual({ role: 'system', content: TEAM_LINES_NOTE });
    expect(msgs.filter((m) => m.content === TEAM_LINES_NOTE)).toHaveLength(1);

    // A conversation with no teammate line gets no note.
    fake.reset();
    fake.onChat(() => ({ content: 'Hello' }));
    await post(a.publicId, newVisitor(), 'hi');
    expect(JSON.stringify(fake.chatRequests[0]!.messages)).not.toContain(TEAM_LINES_NOTE);
  });

  it('replays timed_out as an assistant turn but not no_one_available or other events', async () => {
    const a = await arrange();
    const chat = await humanPart(a, 'thanks');
    const base = { teamId: a.teamId, conversationId: chat.conversationId, kind: 'event' as const };
    const at = Date.now();
    await prisma.agentConversationMessage.createMany({
      data: [
        { ...base, event: 'timed_out', content: 'Nobody from the team is free right now. Please try again later.', createdAt: new Date(at + 1000) },
        { ...base, event: 'no_one_available', content: 'NOBODY-AVAILABLE-TEXT', createdAt: new Date(at + 2000) },
      ],
    });

    fake.reset();
    fake.onChat(() => ({ content: 'ok' }));
    await post(a.publicId, chat.visitor, 'hello again', chat.conversationId);
    const msgs = fake.chatRequests[fake.chatRequests.length - 1]!.messages;
    expect(msgs).toContainEqual({ role: 'assistant', content: 'Nobody from the team is free right now. Please try again later.' });
    expect(JSON.stringify(msgs)).not.toContain('NOBODY-AVAILABLE-TEXT');
  });

  it('lets capture_lead save an email the visitor typed to the teammate', async () => {
    const a = await arrange({ leadCapture: true });
    const chat = await humanPart(a, 'my email is amy@example.com');

    fake.reset();
    fake.onChat((req) => {
      if (last(req).role === 'tool') return { content: 'Saved.' };
      return { toolCalls: [{ name: 'capture_lead', arguments: { email: 'amy@example.com', topic: 'Refund' } }] };
    });
    expect((await post(a.publicId, chat.visitor, 'please note my details', chat.conversationId)).status).toBe(200);
    const leads = await prisma.agentLead.findMany({ where: { agentId: a.agentId } });
    expect(leads.map((l) => l.email)).toEqual(['amy@example.com']);
  });

  it('shows mode, assignee and every live row on the dashboard, and flags live chats in the list', async () => {
    const a = await arrange();
    const chat = await humanPart(a, 'thanks');
    await prisma.agentConversationMessage.create({
      data: { teamId: a.teamId, conversationId: chat.conversationId, kind: 'event', event: 'no_one_available', content: 'NOBODY-TEXT' },
    });
    // A plain conversation with no handover.
    fake.onChat(() => ({ content: 'hi' }));
    const plain = await post(a.publicId, newVisitor(), 'just a question');

    const got = await a.agent.get(`/api/v1/agents/${a.agentId}/conversations/${chat.conversationId}`).expect(200);
    expect(got.body.mode).toBe('agent');
    expect(got.body.assignee).toBeNull();
    const kinds = (got.body.liveMessages as Array<{ kind: string; event: string | null; content: string; name: string | null }>).map((m) => [m.kind, m.event]);
    expect(kinds).toEqual([
      ['event', 'member_joined'],
      ['member', null],
      ['visitor', null],
      ['event', 'member_left'],
      ['event', 'no_one_available'],
    ]);
    const member = got.body.liveMessages.find((m: { kind: string }) => m.kind === 'member');
    expect(member).toMatchObject({ content: 'Your refund is approved', name: 'Sara Khan' });
    expect(member.id).toEqual(expect.any(String));
    expect(member.createdAt).toEqual(expect.any(String));

    const list = await a.agent.get(`/api/v1/agents/${a.agentId}/conversations`).expect(200);
    const byId = new Map<string, { hasLiveChat: boolean }>(list.body.data.map((c: { id: string; hasLiveChat: boolean }) => [c.id, c]));
    expect(byId.get(chat.conversationId)!.hasLiveChat).toBe(true);
    expect(byId.get(plain.conversationId!)!.hasLiveChat).toBe(false);
  });

  it('shows the assignee while a teammate has the chat', async () => {
    const a = await arrange();
    await a.agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
    scriptRequest();
    const first = await post(a.publicId, newVisitor(), 'I need a person');
    const handover = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: first.conversationId!, status: 'open' } });
    const url = `/api/v1/agents/${a.agentId}/conversations/${first.conversationId}`;
    expect((await a.agent.get(url).expect(200)).body).toMatchObject({ mode: 'waiting', assignee: null });
    await a.agent.post(`/api/v1/live-chat/chats/${handover.id}/take`).expect(200);
    expect((await a.agent.get(url).expect(200)).body).toMatchObject({ mode: 'human', assignee: { id: a.userId, name: 'Sara Khan' } });
  });
});

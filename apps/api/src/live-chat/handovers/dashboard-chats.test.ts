import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import {
  addUserToTeam,
  createPromptWithVersion,
  registerFakeModels,
  signupTestUser,
  startFakeProvider,
  type FakeChatRequest,
  type FakeProvider,
  type TestAuthContext,
} from '../../test-utils';
import { __resetVisitorLimiter } from '../../agents/embed/public/visitor-rate-limiter';
import { closeLiveChatBus, conversationChannel, subscribe, teamChannel } from '../events/live-chat-bus';
import { __resetWidgetStreams } from '../events/widget-stream';
import type { LiveChatEvent } from '../live-chat.types';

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
const newVisitor = () => `v_${randomUUID().replace(/-/g, '')}`;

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

/** A signed-in teammate: their ids, session cookie and a supertest agent carrying it. */
type Member = TestAuthContext & { agent: supertest.Agent };

function asMember(ctx: TestAuthContext): Member {
  const agent = supertest.agent(app);
  agent.set('Cookie', ctx.cookie);
  return { ...ctx, agent };
}

/** On a user turn the model calls `request_human`; after the tool result it answers. */
function scriptRequest(): void {
  fake.onChat((req) =>
    last(req).role === 'tool' ? { content: REPLY } : { toolCalls: [{ name: 'request_human', arguments: { reason: 'Wants a refund' } }] },
  );
}

/** A team whose owner is Sara, with a chat model, an agent with live chat on, and its widget. */
async function arrange() {
  const owner = asMember(await signupTestUser(app));
  await prisma.user.update({ where: { id: owner.userId }, data: { displayName: 'Sara Khan' } });
  const models = await registerFakeModels(owner.agent, fake);
  const promptId = await createPromptWithVersion(owner.agent, {
    name: `help-${randomUUID().slice(0, 8)}`,
    messages: [{ role: 'system', content: 'You help website visitors.' }],
  });
  const created = await owner.agent
    .post('/api/v1/agents')
    .send({ name: 'Help desk', promptId, modelId: models.chatModelId, liveChat: true })
    .expect(201);
  const embed = await owner.agent
    .put(`/api/v1/agents/${created.body.id}/embed`)
    .send({ enabled: true, allowedDomains: ['shop.example.com'] })
    .expect(200);
  return { owner, teamId: owner.teamId, agentId: created.body.id as string, publicId: embed.body.publicId as string };
}
type Arranged = Awaited<ReturnType<typeof arrange>>;

/** Another member of the arranged team, with the given role and display name. */
async function teammate(a: Arranged, role: 'admin' | 'editor' | 'viewer', displayName: string): Promise<Member> {
  const m = asMember(await addUserToTeam(app, a.teamId, role));
  await prisma.user.update({ where: { id: m.userId }, data: { displayName } });
  return m;
}

async function goAvailable(m: Member): Promise<void> {
  await m.agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
}

function widgetHeaders(visitor: string): Record<string, string> {
  return { 'content-type': 'application/json', origin: SITE, 'x-real-ip': IP, 'x-acrux-visitor': visitor };
}

/** One widget message; returns the parsed SSE events. */
async function post(publicId: string, visitor: string, message: string, conversationId?: string) {
  const res = await fetch(`${base}/api/v1/embed/${publicId}/messages`, {
    method: 'POST',
    headers: widgetHeaders(visitor),
    body: JSON.stringify(conversationId ? { message, conversationId } : { message }),
  });
  const text = await res.text();
  expect(res.status).toBe(200);
  return parseSse(text);
}

/** A new visitor asks for a person; returns the chat's ids. Someone must be Available for it to wait. */
async function askForPerson(a: Arranged, message = 'I need a person') {
  scriptRequest();
  const visitor = newVisitor();
  const events = await post(a.publicId, visitor, message);
  const done = events.find((e) => e.event === 'reply.completed')!.data as { conversationId: string; mode: string };
  const handover = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: done.conversationId } });
  return { visitor, conversationId: done.conversationId, handoverId: handover.id, mode: done.mode };
}

function listen(channel: string): { events: LiveChatEvent[]; stop: () => void } {
  const events: LiveChatEvent[] = [];
  const stop = subscribe(channel, (e) => events.push(e));
  return { events, stop };
}

async function eventually(check: () => boolean, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await sleep(25);
  }
}

/** An open SSE response read frame by frame with a real HTTP client. */
async function openStream(url: string, headers: Record<string, string>) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}${url}`, { headers, signal: ctrl.signal });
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
  return { status: res.status, res, frames, isEnded: () => ended, close: () => ctrl.abort() };
}

const chatUrl = (handoverId: string, action: 'take' | 'return' | 'close' | 'messages') => `/api/v1/live-chat/chats/${handoverId}/${action}`;
const codeOf = (res: { body: { error?: { code?: string } } }) => res.body.error?.code;

describe('taking a chat', () => {
  it('lets exactly one of two teammates take a chat', async () => {
    const a = await arrange();
    const ali = await teammate(a, 'editor', 'Ali Raza');
    await goAvailable(a.owner);
    await goAvailable(ali);
    const chat = await askForPerson(a);
    expect(chat.mode).toBe('waiting');

    const [r1, r2] = await Promise.all([a.owner.agent.post(chatUrl(chat.handoverId, 'take')), ali.agent.post(chatUrl(chat.handoverId, 'take'))]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const [won, lost] = r1.status === 200 ? [r1, r2] : [r2, r1];
    const winner = won === r1 ? 'Sara' : 'Ali';
    expect(codeOf(lost)).toBe('HANDOVER_ALREADY_TAKEN');
    expect(lost.body.error.takenBy).toBe(winner);
    expect(lost.body.error.message).toBe(`${winner} already took this chat.`);
    expect(won.body).toMatchObject({ id: chat.handoverId, status: 'taken', conversationId: chat.conversationId });
    expect(await prisma.agentConversationMessage.count({ where: { conversationId: chat.conversationId, event: 'member_joined' } })).toBe(1);
  });

  it('tells the assignee they already have the chat', async () => {
    const a = await arrange();
    await goAvailable(a.owner);
    const chat = await askForPerson(a);
    await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(200);
    const again = await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(409);
    expect(codeOf(again)).toBe('HANDOVER_ALREADY_TAKEN');
    expect(again.body.error.message).toBe('You already have this chat.');
  });

  it('refuses a teammate who is not Available, and an ended chat', async () => {
    const a = await arrange();
    const ali = await teammate(a, 'editor', 'Ali Raza');
    await goAvailable(a.owner);
    const chat = await askForPerson(a);
    const notAvailable = await ali.agent.post(chatUrl(chat.handoverId, 'take')).expect(409);
    expect(codeOf(notAvailable)).toBe('NOT_AVAILABLE');

    await a.owner.agent.patch(`/api/v1/agents/${a.agentId}`).send({ liveChat: false }).expect(200);
    const ended = await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(409);
    expect(codeOf(ended)).toBe('HANDOVER_ENDED');
  });

  it('lets another teammate take over a chat whose assignee is away', async () => {
    const a = await arrange();
    const ali = await teammate(a, 'editor', 'Ali Raza');
    await goAvailable(a.owner);
    await goAvailable(ali);
    const chat = await askForPerson(a);
    await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(200);

    // Sara switches her dashboard to another team she belongs to.
    const elsewhere = await signupTestUser(app);
    await prisma.teamMember.create({ data: { userId: a.owner.userId, teamId: elsewhere.teamId, role: 'editor' } });
    await a.owner.agent.post('/api/v1/auth/switch-team').send({ teamId: elsewhere.teamId }).expect(200);
    const oldRow = await prisma.teamMemberPresence.findUniqueOrThrow({ where: { teamId_userId: { teamId: a.teamId, userId: a.owner.userId } } });
    await sleep(20);
    await a.owner.agent.post('/api/v1/live-chat/presence/heartbeat').send({ lastInputAt: new Date().toISOString() }).expect(200);
    // Her heartbeat lands on the new team and no longer refreshes the old team's row.
    expect(await prisma.teamMemberPresence.findUnique({ where: { teamId_userId: { teamId: elsewhere.teamId, userId: a.owner.userId } } })).not.toBeNull();
    const oldAfter = await prisma.teamMemberPresence.findUniqueOrThrow({ where: { teamId_userId: { teamId: a.teamId, userId: a.owner.userId } } });
    expect(oldAfter.lastSeenAt.getTime()).toBe(oldRow.lastSeenAt.getTime());
    // The chat stays hers meanwhile.
    expect(await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).toMatchObject({ status: 'taken', takenBy: a.owner.userId });
    expect(await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } })).toMatchObject({
      mode: 'human',
      assignedUserId: a.owner.userId,
    });

    // 91 s later, with no heartbeat for the old team, she no longer counts as Available there.
    await prisma.teamMemberPresence.update({
      where: { teamId_userId: { teamId: a.teamId, userId: a.owner.userId } },
      data: { lastSeenAt: new Date(Date.now() - 91_000) },
    });
    const others = await ali.agent.get('/api/v1/live-chat/chats?view=others').expect(200);
    expect(others.body.data).toEqual([
      expect.objectContaining({ handoverId: chat.handoverId, assignee: { id: a.owner.userId, name: 'Sara Khan' }, assigneeAvailable: false }),
    ]);

    await ali.agent.post(chatUrl(chat.handoverId, 'take')).expect(200);
    const conv = await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } });
    expect(conv).toMatchObject({ mode: 'human', assignedUserId: ali.userId });
    const joined = await prisma.agentConversationMessage.findMany({
      where: { conversationId: chat.conversationId, event: 'member_joined' },
      orderBy: { createdAt: 'asc' },
    });
    expect(joined.map((r) => r.content)).toEqual(['Sara joined the chat', 'Ali joined the chat']);

    // Back on the first team, Sara no longer has the chat.
    await a.owner.agent.post('/api/v1/auth/switch-team').send({ teamId: a.teamId }).expect(200);
    const late = await a.owner.agent.post(chatUrl(chat.handoverId, 'messages')).send({ content: 'still me' }).expect(409);
    expect(codeOf(late)).toBe('HANDOVER_NOT_YOURS');
  });
});

describe('the conversation read', () => {
  it('names the handover the actions apply to: the open or taken one, never an ended one', async () => {
    const a = await arrange();
    const read = async (conversationId: string) =>
      (await a.owner.agent.get(`/api/v1/agents/${a.agentId}/conversations/${conversationId}`).expect(200)).body as { activeHandoverId: string | null };

    // Nobody Available: the chat is Missed, and nothing is active.
    const missed = await askForPerson(a, 'Is anyone there?');
    expect(missed.mode).toBe('agent');
    expect((await read(missed.conversationId)).activeHandoverId).toBeNull();

    // The same visitor asks again once Sara is Available: a new handover waits in the same conversation.
    await goAvailable(a.owner);
    scriptRequest();
    await post(a.publicId, missed.visitor, 'Anyone now?', missed.conversationId);
    const fresh = await prisma.agentHandover.findFirstOrThrow({ where: { conversationId: missed.conversationId, status: 'open' } });
    expect(fresh.id).not.toBe(missed.handoverId);
    expect((await read(missed.conversationId)).activeHandoverId).toBe(fresh.id);

    await a.owner.agent.post(chatUrl(fresh.id, 'take')).expect(200);
    expect((await read(missed.conversationId)).activeHandoverId).toBe(fresh.id);
    await a.owner.agent.post(chatUrl(fresh.id, 'close')).expect(200);
    expect((await read(missed.conversationId)).activeHandoverId).toBeNull();
  });
});

describe('the chat lists', () => {
  it('lists waiting, mine, others and missed', async () => {
    const a = await arrange();
    const ali = await teammate(a, 'editor', 'Ali Raza');

    // Nobody Available: two missed chats, one of them from 31 days ago.
    const missed = await askForPerson(a, 'Is anyone there?');
    const old = await askForPerson(a, 'Hello from last month');
    const monthAgo = new Date(Date.now() - 31 * 86_400_000);
    await prisma.agentHandover.update({ where: { id: old.handoverId }, data: { requestedAt: monthAgo, endedAt: monthAgo } });
    // The window is on when it ended: requested long ago but ended today still counts.
    const longWait = await askForPerson(a, 'I asked a while ago');
    await prisma.agentHandover.update({ where: { id: longWait.handoverId }, data: { requestedAt: monthAgo } });

    await goAvailable(a.owner);
    await goAvailable(ali);
    const w1 = await askForPerson(a, 'First person please');
    const w2 = await askForPerson(a, 'Second person please');
    const mine = await askForPerson(a, 'Mine please');
    const theirs = await askForPerson(a, 'Theirs please');
    await a.owner.agent.post(chatUrl(mine.handoverId, 'take')).expect(200);
    await ali.agent.post(chatUrl(theirs.handoverId, 'take')).expect(200);
    await post(a.publicId, w1.visitor, 'Still waiting', w1.conversationId);
    await post(a.publicId, mine.visitor, 'Hello?', mine.conversationId);
    await post(a.publicId, mine.visitor, 'Anyone?', mine.conversationId);

    const list = async (m: Member, query: string) => (await m.agent.get(`/api/v1/live-chat/chats?${query}`).expect(200)).body as {
      data: Array<Record<string, unknown>>;
      nextCursor: string | null;
    };

    const waiting = await list(a.owner, 'view=waiting');
    expect(waiting.data.map((c) => c['handoverId'])).toEqual([w1.handoverId, w2.handoverId]);
    expect(waiting.nextCursor).toBeNull();
    const h1 = await prisma.agentHandover.findUniqueOrThrow({ where: { id: w1.handoverId } });
    expect(waiting.data[0]).toEqual({
      handoverId: w1.handoverId,
      conversationId: w1.conversationId,
      agentId: a.agentId,
      agentName: 'Help desk',
      status: 'open',
      outcome: null,
      reason: 'Wants a refund',
      lastVisitorMessage: 'Still waiting',
      requestedAt: h1.requestedAt.toISOString(),
      takenAt: null,
      assignee: null,
      assigneeAvailable: false,
      visitorOnline: false,
      unread: 0,
    });
    // No live message yet: the run's input is the visitor's last message.
    expect(waiting.data[1]!['lastVisitorMessage']).toBe('Second person please');

    // Pages of one, oldest first.
    const p1 = await list(a.owner, 'view=waiting&limit=1');
    expect(p1.data.map((c) => c['handoverId'])).toEqual([w1.handoverId]);
    const p2 = await list(a.owner, `view=waiting&limit=1&cursor=${p1.nextCursor}`);
    expect(p2.data.map((c) => c['handoverId'])).toEqual([w2.handoverId]);
    const p3 = await list(a.owner, `view=waiting&limit=1&cursor=${p2.nextCursor}`);
    expect(p3).toEqual({ data: [], nextCursor: null });

    const myChats = await list(a.owner, 'view=mine');
    expect(myChats.data).toEqual([
      expect.objectContaining({
        handoverId: mine.handoverId,
        status: 'taken',
        assignee: { id: a.owner.userId, name: 'Sara Khan' },
        assigneeAvailable: true,
        lastVisitorMessage: 'Anyone?',
        unread: 2,
      }),
    ]);
    expect(myChats.data[0]!['takenAt']).toEqual(expect.any(String));
    await a.owner.agent.post(chatUrl(mine.handoverId, 'messages')).send({ content: 'Hi, Sara here.' }).expect(201);
    expect((await list(a.owner, 'view=mine')).data[0]!['unread']).toBe(0);
    await post(a.publicId, mine.visitor, 'Great', mine.conversationId);
    expect((await list(a.owner, 'view=mine')).data[0]!['unread']).toBe(1);

    const others = await list(a.owner, 'view=others');
    expect(others.data).toEqual([
      expect.objectContaining({ handoverId: theirs.handoverId, assignee: { id: ali.userId, name: 'Ali Raza' }, assigneeAvailable: true, unread: 0 }),
    ]);
    expect((await list(ali, 'view=mine')).data.map((c) => c['handoverId'])).toEqual([theirs.handoverId]);

    const missedList = await list(a.owner, 'view=missed');
    expect(missedList.data.map((c) => c['handoverId'])).toEqual([missed.handoverId, longWait.handoverId]);
    expect(missedList.data[0]).toEqual(
      expect.objectContaining({ handoverId: missed.handoverId, status: 'ended', outcome: 'no_one_available', lastVisitorMessage: 'Is anyone there?' }),
    );

    expect((await list(a.owner, `view=waiting&agentId=${a.agentId}`)).data).toHaveLength(2);
    expect((await list(a.owner, `view=waiting&agentId=${randomUUID()}`)).data).toEqual([]);

    await a.owner.agent.get('/api/v1/live-chat/chats?view=everything').expect(400);
    await a.owner.agent.get('/api/v1/live-chat/chats?view=waiting&cursor=not-a-cursor').expect(400);
    // Well formed but past the range Postgres timestamps hold.
    const huge = Buffer.from(`9999999999999999999.${randomUUID()}`, 'utf8').toString('base64url');
    await a.owner.agent.get(`/api/v1/live-chat/chats?view=waiting&cursor=${huge}`).expect(400);
    await a.owner.agent.get('/api/v1/live-chat/chats?view=waiting&limit=101').expect(400);
  });
});

describe('access', () => {
  it('refuses a viewer and another team', async () => {
    const a = await arrange();
    await goAvailable(a.owner);
    const chat = await askForPerson(a);
    const viewer = await teammate(a, 'viewer', 'Vic Viewer');

    const seen = await viewer.agent.get('/api/v1/live-chat/chats?view=waiting').expect(200);
    expect(seen.body.data.map((c: { handoverId: string }) => c.handoverId)).toEqual([chat.handoverId]);
    for (const action of ['take', 'return', 'close', 'messages'] as const) {
      await viewer.agent.post(chatUrl(chat.handoverId, action)).send({ content: 'hi' }).expect(403);
    }

    const other = asMember(await signupTestUser(app));
    await goAvailable(other);
    for (const action of ['take', 'return', 'close', 'messages'] as const) {
      const res = await other.agent.post(chatUrl(chat.handoverId, action)).send({ content: 'hi' });
      expect(`${action} ${res.status}`).toBe(`${action} 404`);
    }
    expect((await other.agent.get('/api/v1/live-chat/chats?view=waiting').expect(200)).body.data).toEqual([]);
    // Naming the first team's agent lists nothing either: the filter only narrows the caller's own team.
    expect((await other.agent.get(`/api/v1/live-chat/chats?view=waiting&agentId=${a.agentId}`).expect(200)).body.data).toEqual([]);
    await other.agent.post('/api/v1/live-chat/chats/not-a-uuid/take').expect(400);

    const h = await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } });
    expect(h.status).toBe('open');
  });

  it('answers 401 to API keys on every live chat route, which are for a signed-in session', async () => {
    const a = await arrange();
    await goAvailable(a.owner);
    const chat = await askForPerson(a);
    const teamKey = (await a.owner.agent.post(`/api/v1/teams/${a.teamId}/api-keys`).send({ name: 'team key' }).expect(201)).body.key as string;
    const personalKey = (await a.owner.agent.post('/api/v1/api-keys').send({ name: 'personal key' }).expect(201)).body.key as string;

    const routes: Array<['get' | 'post', string, Record<string, unknown>?]> = [
      ['get', '/api/v1/live-chat/chats?view=waiting'],
      ['get', '/api/v1/live-chat/presence'],
      ['post', '/api/v1/live-chat/presence', { available: true }],
      ['post', '/api/v1/live-chat/presence/heartbeat', { lastInputAt: new Date().toISOString() }],
      ['post', chatUrl(chat.handoverId, 'take')],
      ['post', chatUrl(chat.handoverId, 'return')],
      ['post', chatUrl(chat.handoverId, 'close')],
      ['post', chatUrl(chat.handoverId, 'messages'), { content: 'hi' }],
      ['get', '/api/v1/live-chat/events'],
    ];
    const seen: string[] = [];
    for (const key of [teamKey, personalKey]) {
      for (const [method, url, body] of routes) {
        const res = await fetch(`${base}${url}`, {
          method: method.toUpperCase(),
          headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        seen.push(`${key === teamKey ? 'team' : 'personal'} ${method.toUpperCase()} ${url.replace(chat.handoverId, ':id')} ${res.status}`);
        await res.body?.cancel();
      }
    }
    expect(seen.filter((line) => !line.endsWith(' 401'))).toEqual([]);
    expect(await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).toMatchObject({ status: 'open' });
  });
});

describe('returning and closing', () => {
  it('returns a chat to the queue and closes it', async () => {
    const a = await arrange();
    const ali = await teammate(a, 'editor', 'Ali Raza');
    await goAvailable(a.owner);
    await goAvailable(ali);
    const chat = await askForPerson(a);
    const before = await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } });
    await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(200);

    expect(codeOf(await ali.agent.post(chatUrl(chat.handoverId, 'return')).expect(409))).toBe('HANDOVER_NOT_YOURS');

    const team = listen(teamChannel(a.teamId));
    const conv = listen(conversationChannel(chat.conversationId));
    try {
      const returned = await a.owner.agent.post(chatUrl(chat.handoverId, 'return')).expect(200);
      expect(returned.body).toMatchObject({ id: chat.handoverId, status: 'open', takenBy: null, takenAt: null });
      const h = await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } });
      expect(h).toMatchObject({ status: 'open', takenBy: null, takenAt: null });
      expect(h.requestedAt.getTime()).toBeGreaterThan(before.requestedAt.getTime());
      expect(await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } })).toMatchObject({
        mode: 'waiting',
        assignedUserId: null,
      });
      const left = await prisma.agentConversationMessage.findMany({ where: { conversationId: chat.conversationId, event: 'member_left' } });
      expect(left).toEqual([expect.objectContaining({ kind: 'event', userId: a.owner.userId, content: 'Sara left the chat', handoverId: chat.handoverId })]);

      await eventually(() => team.events.some((e) => e.type === 'chat.waiting') && conv.events.some((e) => e.type === 'mode'));
      expect(team.events).toContainEqual({ type: 'chat.returned', handoverId: chat.handoverId });
      expect(team.events).toContainEqual({
        type: 'chat.waiting',
        handoverId: chat.handoverId,
        conversationId: chat.conversationId,
        agent: 'Help desk',
        reason: 'Wants a refund',
        lastVisitorMessage: 'I need a person',
        requestedAt: h.requestedAt.toISOString(),
      });
      expect(conv.events.map((e) => (e.type === 'message' ? `message:${e.content}` : e.type === 'mode' ? `mode:${e.mode}` : e.type))).toEqual([
        'message:Sara left the chat',
        'mode:waiting',
      ]);

      expect(codeOf(await a.owner.agent.post(chatUrl(chat.handoverId, 'messages')).send({ content: 'hi' }).expect(409))).toBe('HANDOVER_NOT_YOURS');
      // A waiting chat has nobody to close it.
      expect(codeOf(await ali.agent.post(chatUrl(chat.handoverId, 'close')).expect(409))).toBe('HANDOVER_NOT_YOURS');

      await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(200);
      // Sara is Available, so Ali may not close her chat.
      expect(codeOf(await ali.agent.post(chatUrl(chat.handoverId, 'close')).expect(409))).toBe('HANDOVER_NOT_YOURS');

      team.events.length = 0;
      conv.events.length = 0;
      const closed = await a.owner.agent.post(chatUrl(chat.handoverId, 'close')).expect(200);
      expect(closed.body).toMatchObject({ id: chat.handoverId, status: 'ended', outcome: 'closed_by_member' });
      const ended = await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } });
      expect(ended).toMatchObject({ status: 'ended', outcome: 'closed_by_member' });
      expect(ended.endedAt).not.toBeNull();
      expect(await prisma.agentConversation.findUniqueOrThrow({ where: { id: chat.conversationId } })).toMatchObject({
        mode: 'agent',
        assignedUserId: null,
      });
      expect(await prisma.agentConversationMessage.count({ where: { conversationId: chat.conversationId, event: 'member_left' } })).toBe(2);

      await eventually(() => team.events.some((e) => e.type === 'chat.ended') && conv.events.some((e) => e.type === 'mode'));
      expect(team.events).toContainEqual({ type: 'chat.ended', handoverId: chat.handoverId, outcome: 'closed_by_member' });
      expect(conv.events.map((e) => (e.type === 'message' ? `message:${e.content}` : e.type === 'mode' ? `mode:${e.mode}` : e.type))).toEqual([
        'message:Sara left the chat',
        'mode:agent',
      ]);

      expect(codeOf(await a.owner.agent.post(chatUrl(chat.handoverId, 'close')).expect(409))).toBe('HANDOVER_ENDED');
      expect(codeOf(await a.owner.agent.post(chatUrl(chat.handoverId, 'return')).expect(409))).toBe('HANDOVER_ENDED');
    } finally {
      team.stop();
      conv.stop();
    }
  });

  it('lets an Available teammate close a chat whose assignee is away', async () => {
    const a = await arrange();
    const ali = await teammate(a, 'editor', 'Ali Raza');
    await goAvailable(a.owner);
    await goAvailable(ali);
    const chat = await askForPerson(a);
    await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(200);
    await a.owner.agent.post('/api/v1/live-chat/presence').send({ available: false }).expect(200);

    await ali.agent.post(chatUrl(chat.handoverId, 'close')).expect(200);
    expect(await prisma.agentHandover.findUniqueOrThrow({ where: { id: chat.handoverId } })).toMatchObject({
      status: 'ended',
      outcome: 'closed_by_member',
    });
    const left = await prisma.agentConversationMessage.findMany({ where: { conversationId: chat.conversationId, event: 'member_left' } });
    expect(left).toEqual([expect.objectContaining({ content: 'Sara left the chat', userId: a.owner.userId })]);
  });

  it('validates a teammate message', async () => {
    const a = await arrange();
    await goAvailable(a.owner);
    const chat = await askForPerson(a);
    await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(200);
    await a.owner.agent.post(chatUrl(chat.handoverId, 'messages')).send({ content: '' }).expect(400);
    await a.owner.agent.post(chatUrl(chat.handoverId, 'messages')).send({ content: 'x'.repeat(2001) }).expect(400);
    await a.owner.agent.post(chatUrl(chat.handoverId, 'messages')).send({}).expect(400);
    const ok = await a.owner.agent.post(chatUrl(chat.handoverId, 'messages')).send({ content: 'x'.repeat(2000) }).expect(201);
    expect(ok.body).toMatchObject({ conversationId: chat.conversationId, kind: 'member', content: 'x'.repeat(2000) });
    expect(ok.body.id).toEqual(expect.any(String));
  });
});

describe('the dashboard event stream', () => {
  it('pushes chat.waiting to the dashboard stream', async () => {
    const a = await arrange();
    const stream = await openStream('/api/v1/live-chat/events', { Cookie: a.owner.cookie });
    const other = asMember(await signupTestUser(app));
    const otherStream = await openStream('/api/v1/live-chat/events', { Cookie: other.cookie });
    try {
      expect(stream.status).toBe(200);
      expect(stream.res.headers.get('content-type')).toContain('text/event-stream');
      await eventually(() => stream.frames.length >= 1);
      expect(stream.frames[0]).toEqual({ event: 'presence', data: { availableCount: 0 } });

      await goAvailable(a.owner);
      await eventually(() => stream.frames.some((f) => f.event === 'presence' && f.data['availableCount'] === 1));

      const chat = await askForPerson(a, 'Can I talk to someone?');
      await eventually(() => stream.frames.some((f) => f.event === 'chat.waiting'));
      expect(stream.frames.find((f) => f.event === 'chat.waiting')!.data).toMatchObject({
        handoverId: chat.handoverId,
        conversationId: chat.conversationId,
        agent: 'Help desk',
        lastVisitorMessage: 'Can I talk to someone?',
      });

      // The visitor opens and closes their chat window.
      const widget = await openStream(`/api/v1/embed/${a.publicId}/conversations/${chat.conversationId}/events`, widgetHeaders(chat.visitor));
      await eventually(() => stream.frames.some((f) => f.event === 'visitor'));
      expect(stream.frames.find((f) => f.event === 'visitor')!.data).toEqual({ conversationId: chat.conversationId, online: true, since: null });
      const listed = await a.owner.agent.get('/api/v1/live-chat/chats?view=waiting').expect(200);
      expect(listed.body.data[0]).toMatchObject({ handoverId: chat.handoverId, visitorOnline: true });
      widget.close();
      await eventually(() => stream.frames.some((f) => f.event === 'visitor' && f.data['online'] === false));
      const gone = stream.frames.find((f) => f.event === 'visitor' && f.data['online'] === false)!;
      expect(gone.data['conversationId']).toBe(chat.conversationId);
      expect(Number.isNaN(Date.parse(String(gone.data['since'])))).toBe(false);

      await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(200);
      await eventually(() => stream.frames.some((f) => f.event === 'chat.taken'));
      expect(stream.frames.find((f) => f.event === 'chat.taken')!.data).toEqual({ handoverId: chat.handoverId, by: 'Sara' });

      // Another team's stream sees none of it.
      await sleep(100);
      expect(otherStream.frames.map((f) => f.event)).toEqual(['presence']);
    } finally {
      stream.close();
      otherStream.close();
    }
  });

  it('says the visitor left only when their last window closes, or when the chat ends', async () => {
    const a = await arrange();
    await goAvailable(a.owner);
    const chat = await askForPerson(a);
    const team = listen(teamChannel(a.teamId));
    const visitorEvents = () => team.events.filter((e) => e.type === 'visitor') as Array<Extract<LiveChatEvent, { type: 'visitor' }>>;
    const w1 = await openStream(`/api/v1/embed/${a.publicId}/conversations/${chat.conversationId}/events`, widgetHeaders(chat.visitor));
    const w2 = await openStream(`/api/v1/embed/${a.publicId}/conversations/${chat.conversationId}/events`, widgetHeaders(chat.visitor));
    try {
      await eventually(() => visitorEvents().length >= 2);
      w1.close();
      await sleep(300);
      // Another window is still open.
      expect(visitorEvents().filter((e) => !e.online)).toEqual([]);
      w2.close();
      await eventually(() => visitorEvents().some((e) => !e.online));
      expect(visitorEvents().filter((e) => !e.online)).toHaveLength(1);

      // A window that the chat's ending closes also says so.
      team.events.length = 0;
      const w3 = await openStream(`/api/v1/embed/${a.publicId}/conversations/${chat.conversationId}/events`, widgetHeaders(chat.visitor));
      await eventually(() => visitorEvents().some((e) => e.online));
      await a.owner.agent.post(chatUrl(chat.handoverId, 'take')).expect(200);
      await a.owner.agent.post(chatUrl(chat.handoverId, 'close')).expect(200);
      await eventually(() => w3.isEnded());
      await eventually(() => visitorEvents().some((e) => !e.online));
      expect(visitorEvents().find((e) => !e.online)).toMatchObject({ conversationId: chat.conversationId, since: expect.any(String) });
    } finally {
      w1.close();
      w2.close();
      team.stop();
    }
  });

  it('opens the dashboard stream for a signed-in session only', async () => {
    const a = await arrange();
    const anonymous = await fetch(`${base}/api/v1/live-chat/events`);
    expect(anonymous.status).toBe(401);
    const key = await a.owner.agent.post('/api/v1/api-keys').send({ name: 'stream key' }).expect(201);
    const withKey = await fetch(`${base}/api/v1/live-chat/events`, { headers: { Authorization: `Bearer ${key.body.key}` } });
    expect(withKey.status).toBe(401);

    const viewer = await teammate(a, 'viewer', 'Vic Viewer');
    const viewerStream = await openStream('/api/v1/live-chat/events', { Cookie: viewer.cookie });
    try {
      expect(viewerStream.status).toBe(200);
      await eventually(() => viewerStream.frames.length >= 1);
      expect(viewerStream.frames[0]!.event).toBe('presence');
    } finally {
      viewerStream.close();
    }
  });

  describe('once the member loses access', () => {
    beforeEach(() => {
      process.env.AGENT_SSE_HEARTBEAT_MS = '100';
    });
    afterEach(() => {
      delete process.env.AGENT_SSE_HEARTBEAT_MS;
    });

    it('ends the stream of a member removed from the team, before any more team messages reach them', async () => {
      const a = await arrange();
      const ali = await teammate(a, 'editor', 'Ali Raza');
      const stream = await openStream('/api/v1/live-chat/events', { Cookie: ali.cookie });
      try {
        await eventually(() => stream.frames.length >= 1);
        await a.owner.agent.delete(`/api/v1/teams/${a.teamId}/members/${ali.userId}`).expect(204);

        await eventually(() => stream.isEnded(), 3000);
        await goAvailable(a.owner);
        await askForPerson(a, 'My email is jo@example.com');
        await sleep(200);
        expect(stream.frames.map((f) => f.event)).toEqual(['presence']);
      } finally {
        stream.close();
      }
    });

    it('ends the stream of a member who signed out', async () => {
      const a = await arrange();
      const stream = await openStream('/api/v1/live-chat/events', { Cookie: a.owner.cookie });
      try {
        await eventually(() => stream.frames.length >= 1);
        await a.owner.agent.post('/api/v1/auth/sign-out').expect(200);
        await eventually(() => stream.isEnded(), 3000);
      } finally {
        stream.close();
      }
    });

    it('keeps the stream of a member who still has access open', async () => {
      const a = await arrange();
      const stream = await openStream('/api/v1/live-chat/events', { Cookie: a.owner.cookie });
      try {
        await eventually(() => stream.frames.length >= 1);
        await sleep(500);
        expect(stream.isEnded()).toBe(false);
        await goAvailable(a.owner);
        await eventually(() => stream.frames.some((f) => f.event === 'presence' && f.data['availableCount'] === 1));
      } finally {
        stream.close();
      }
    });
  });
});

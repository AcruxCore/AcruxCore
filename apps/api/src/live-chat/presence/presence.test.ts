import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import request from 'supertest';
import { authedAgent, addUserToTeam, authHeaders, createPromptWithVersion } from '../../test-utils';
import { PresenceService } from './presence.service';
import { firstName } from '../member-name';
import { closeLiveChatBus, subscribeReady, teamChannel } from '../events/live-chat-bus';
import type { LiveChatEvent } from '../live-chat.types';

const app = createApp();

afterAll(async () => {
  await closeLiveChatBus();
  await prisma.$disconnect();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('live chat agent settings', () => {
  it('saves live chat settings and refuses a wait outside 30-600', async () => {
    const { agent } = await authedAgent(app);
    const promptId = await createPromptWithVersion(agent, {
      name: 'support',
      messages: [{ role: 'system', content: 'You answer support questions.' }],
    });
    const created = await agent.post('/api/v1/agents').send({ name: 'Live', promptId }).expect(201);
    expect(created.body.liveChat).toBe(false);
    expect(created.body.liveChatWaitSeconds).toBe(120);

    const saved = await agent.patch(`/api/v1/agents/${created.body.id}`).send({ liveChat: true, liveChatWaitSeconds: 90 }).expect(200);
    expect(saved.body.liveChat).toBe(true);
    expect(saved.body.liveChatWaitSeconds).toBe(90);

    await agent.patch(`/api/v1/agents/${created.body.id}`).send({ liveChatWaitSeconds: 20 }).expect(400);
    await agent.patch(`/api/v1/agents/${created.body.id}`).send({ liveChatWaitSeconds: 601 }).expect(400);

    const row = await prisma.agent.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(row.liveChat).toBe(true);
    expect(row.liveChatWaitSeconds).toBe(90);
  });
});

describe('live chat presence', () => {
  const service = new PresenceService();

  it('counts a teammate only while switched on, seen in 90 s and active in 30 min', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const on = await agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
    expect(on.body).toEqual({ available: true, availableCount: 1 });
    expect(await service.availableUserIds(teamId)).toContain(userId);

    const now = Date.now();
    await prisma.teamMemberPresence.update({
      where: { teamId_userId: { teamId, userId } },
      data: { lastSeenAt: new Date(now - 91_000) },
    });
    expect(await service.availableUserIds(teamId)).not.toContain(userId);
    const stale = await agent.get('/api/v1/live-chat/presence').expect(200);
    expect(stale.body).toEqual({ me: { available: false }, availableCount: 0 });

    await prisma.teamMemberPresence.update({
      where: { teamId_userId: { teamId, userId } },
      data: { lastSeenAt: new Date(), lastInputAt: new Date(now - 31 * 60_000) },
    });
    expect(await service.availableUserIds(teamId)).not.toContain(userId);
  });

  it('turns the switch off when every tab has been idle 30 minutes', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    await agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);

    const idle = new Date(Date.now() - 31 * 60_000).toISOString();
    // An older input than the stored one never moves it back, but this one is already older than 30 min only after the stored value ages.
    await prisma.teamMemberPresence.update({
      where: { teamId_userId: { teamId, userId } },
      data: { lastInputAt: new Date(idle) },
    });
    const off = await agent.post('/api/v1/live-chat/presence/heartbeat').send({ lastInputAt: idle }).expect(200);
    expect(off.body.available).toBe(false);

    const again = await agent
      .post('/api/v1/live-chat/presence/heartbeat')
      .send({ lastInputAt: new Date().toISOString() })
      .expect(200);
    expect(again.body.available).toBe(false);

    const before = (await prisma.teamMemberPresence.findUniqueOrThrow({ where: { teamId_userId: { teamId, userId } } })).lastInputAt;
    await agent.post('/api/v1/live-chat/presence/heartbeat').send({ lastInputAt: idle }).expect(200);
    const after = (await prisma.teamMemberPresence.findUniqueOrThrow({ where: { teamId_userId: { teamId, userId } } })).lastInputAt;
    expect(after.getTime()).toBe(before.getTime());

    const future = new Date(Date.now() + 3_600_000).toISOString();
    await agent.post('/api/v1/live-chat/presence/heartbeat').send({ lastInputAt: future }).expect(200);
    const clamped = (await prisma.teamMemberPresence.findUniqueOrThrow({ where: { teamId_userId: { teamId, userId } } })).lastInputAt;
    expect(clamped.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('leaves a teammate Away when a heartbeat arrives after no tab was open for 90 s', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    await agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
    // The browser was closed: no heartbeat for 91 s. Then the dashboard opens again.
    await prisma.teamMemberPresence.update({
      where: { teamId_userId: { teamId, userId } },
      data: { lastSeenAt: new Date(Date.now() - 91_000) },
    });
    const back = await agent.post('/api/v1/live-chat/presence/heartbeat').send({ lastInputAt: new Date().toISOString() }).expect(200);
    expect(back.body).toEqual({ available: false, availableCount: 0 });
    const row = await prisma.teamMemberPresence.findUniqueOrThrow({ where: { teamId_userId: { teamId, userId } } });
    expect(row.available).toBe(false);
    expect(row.lastSeenAt.getTime()).toBeGreaterThan(Date.now() - 5_000);

    // A heartbeat inside the 90 s keeps a switched-on teammate Available.
    await agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
    await prisma.teamMemberPresence.update({
      where: { teamId_userId: { teamId, userId } },
      data: { lastSeenAt: new Date(Date.now() - 60_000) },
    });
    const kept = await agent.post('/api/v1/live-chat/presence/heartbeat').send({ lastInputAt: new Date().toISOString() }).expect(200);
    expect(kept.body).toEqual({ available: true, availableCount: 1 });
  });

  it('publishes presence only when the Available count changes', async () => {
    const { agent, teamId } = await authedAgent(app);
    const events: LiveChatEvent[] = [];
    const stop = await subscribeReady(teamChannel(teamId), (e) => events.push(e));
    try {
      await agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
      await agent.post('/api/v1/live-chat/presence/heartbeat').send({ lastInputAt: new Date().toISOString() }).expect(200);
      await agent.post('/api/v1/live-chat/presence/heartbeat').send({ lastInputAt: new Date().toISOString() }).expect(200);
      // Switching on again while already on changes nothing either.
      await agent.post('/api/v1/live-chat/presence').send({ available: true }).expect(200);
      await agent.post('/api/v1/live-chat/presence').send({ available: false }).expect(200);
      await sleep(300);
      expect(events.filter((e) => e.type === 'presence')).toEqual([
        { type: 'presence', availableCount: 1 },
        { type: 'presence', availableCount: 0 },
      ]);
    } finally {
      stop();
    }
  });

  it('refuses Available to a viewer', async () => {
    const { teamId } = await authedAgent(app);
    const viewer = await addUserToTeam(app, teamId, 'viewer');
    await request(app).post('/api/v1/live-chat/presence').set(authHeaders(viewer)).send({ available: true }).expect(403);
    await request(app).get('/api/v1/live-chat/presence').set(authHeaders(viewer)).expect(200);
  });

  it('firstName uses the first word or the fallback', () => {
    expect(firstName('Sara Khan')).toBe('Sara');
    expect(firstName(null)).toBe('Someone from the team');
    expect(firstName('  ')).toBe('Someone from the team');
  });
});

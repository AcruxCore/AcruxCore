import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { addUserToTeam, authHeaders, createPromptWithVersion, signupTestUser, type TestAuthContext } from '../../test-utils';
import { originAllowed, normalizeDomain } from './embed-domains';

const app = createApp();

afterAll(async () => {
  await prisma.$disconnect();
});

async function arrange(): Promise<{ ctx: TestAuthContext; agentId: string }> {
  const ctx = await signupTestUser(app);
  const agent = request.agent(app);
  agent.set('Cookie', ctx.cookie);
  const promptId = await createPromptWithVersion(agent, { name: `p-${Date.now()}`, messages: [{ role: 'system', content: 'Help.' }] });
  const res = await agent.post('/api/v1/agents').send({ name: 'Help desk', promptId }).expect(201);
  return { ctx, agentId: res.body.id as string };
}

describe('originAllowed', () => {
  it('matches an exact host and ignores the port', () => {
    expect(originAllowed('https://shop.example.com:8443', ['shop.example.com'])).toBe(true);
  });
  it('matches subdomains for a *. entry but not the bare domain', () => {
    expect(originAllowed('https://example.com', ['*.example.com'])).toBe(false);
    expect(originAllowed('https://a.b.example.com', ['*.example.com'])).toBe(true);
  });
  it('refuses an opaque or malformed origin', () => {
    expect(originAllowed('null', ['example.com'])).toBe(false);
    expect(originAllowed('not a url', ['example.com'])).toBe(false);
  });
  it('does not match a host that only ends with the domain text', () => {
    expect(originAllowed('https://evilexample.com', ['*.example.com'])).toBe(false);
    expect(originAllowed('https://evilexample.com', ['example.com'])).toBe(false);
  });
});

describe('normalizeDomain', () => {
  it('strips a scheme, path and port and lowercases', () => {
    expect(normalizeDomain('https://Shop.Example.com:8080/help')).toBe('shop.example.com');
  });
  it('refuses a value that is not a host name', () => {
    expect(() => normalizeDomain('exa mple')).toThrow();
    expect(() => normalizeDomain('*.')).toThrow();
    expect(() => normalizeDomain('a.*.com')).toThrow();
  });
});

describe('GET/PUT /agents/:id/embed', () => {
  it('returns the defaults before the first save', async () => {
    const { ctx, agentId } = await arrange();
    const res = await request(app).get(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).expect(200);
    expect(res.body).toMatchObject({ publicId: null, enabled: false, allowedDomains: [], messagesPerHour: 20, dailyBudgetUsd: 5, spentTodayUsd: 0 });
  });

  it('refuses to turn the widget on with no allowed domain', async () => {
    const { ctx, agentId } = await arrange();
    const res = await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ enabled: true, allowedDomains: [] }).expect(400);
    expect(res.body.error.message).toMatch(/domain/i);
  });

  it('saves, mints a public id, a virtual key and a daily budget, and keeps them on the next save', async () => {
    const { ctx, agentId } = await arrange();
    const first = await request(app)
      .put(`/api/v1/agents/${agentId}/embed`)
      .set(authHeaders(ctx))
      .send({ enabled: true, allowedDomains: ['https://Shop.Example.com/help', '*.example.org'], greeting: 'Hi!' })
      .expect(200);
    expect(first.body.allowedDomains).toEqual(['shop.example.com', '*.example.org']);
    expect(first.body.publicId).toMatch(/^emb_[A-Za-z0-9]{24}$/);
    expect(first.body).toMatchObject({ enabled: true, greeting: 'Hi!', keyActive: true, dailyBudgetUsd: 5 });

    const row = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
    const key = await prisma.virtualKey.findUniqueOrThrow({ where: { id: row.virtualKeyId! } });
    expect(key.name).toBe('Website widget: Help desk');
    const budgets = await prisma.budget.findMany({ where: { virtualKeyId: key.id } });
    expect(budgets).toHaveLength(1);
    expect(budgets[0].period).toBe('day');
    expect(Number(budgets[0].limitUsd)).toBe(5);

    const second = await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ dailyBudgetUsd: 2 }).expect(200);
    expect(second.body.publicId).toBe(first.body.publicId);
    expect(second.body.allowedDomains).toEqual(['shop.example.com', '*.example.org']);
    const after = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
    expect(after.virtualKeyId).toBe(key.id);
    const budgetsAfter = await prisma.budget.findMany({ where: { virtualKeyId: key.id } });
    expect(budgetsAfter).toHaveLength(1);
    expect(Number(budgetsAfter[0].limitUsd)).toBe(2);
  });

  it('reports a revoked key and mints a new one on the next save', async () => {
    const { ctx, agentId } = await arrange();
    await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ enabled: true, allowedDomains: ['example.com'] }).expect(200);
    const row = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
    await request(app).delete(`/api/v1/gateway/keys/${row.virtualKeyId}`).set(authHeaders(ctx)).expect((r) => expect(r.status).toBeLessThan(300));

    const got = await request(app).get(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).expect(200);
    expect(got.body.keyActive).toBe(false);

    const saved = await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({}).expect(200);
    expect(saved.body.keyActive).toBe(true);
    const after = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
    expect(after.virtualKeyId).not.toBe(row.virtualKeyId);
  });

  it('settles two first saves at once into one embed and one active key', async () => {
    const { ctx, agentId } = await arrange();
    const body = { enabled: true, allowedDomains: ['example.com'] };
    const [a, b] = await Promise.all([
      request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send(body),
      request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send(body),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.publicId).toBe(b.body.publicId);
    const keys = await prisma.virtualKey.findMany({ where: { teamId: ctx.teamId, name: 'Website widget: Help desk', revokedAt: null } });
    expect(keys).toHaveLength(1);
  });

  // Keys and budgets are owner/admin only. Revoking the widget's key is how an admin stops a
  // widget at once, so an editor's save must not mint a new key or change the cap; before
  // this, an editor turned a revoked widget back on with a $10,000 cap.
  describe('an editor cannot reopen the widget or move its cap', () => {
    it('refuses an editor the first save, which would create the key', async () => {
      const { ctx, agentId } = await arrange();
      const editor = await addUserToTeam(app, ctx.teamId, 'editor');
      const res = await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(editor)).send({ enabled: false, greeting: 'Hi' }).expect(403);
      expect(res.body.error.message).toMatch(/owner or admin/);
      expect(await prisma.agentEmbed.findUnique({ where: { agentId } })).toBeNull();
    });

    it('refuses an editor a save after an admin revoked the key, and leaves the key revoked', async () => {
      const { ctx, agentId } = await arrange();
      await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ enabled: true, allowedDomains: ['example.com'] }).expect(200);
      const row = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
      await request(app).delete(`/api/v1/gateway/keys/${row.virtualKeyId}`).set(authHeaders(ctx)).expect((r) => expect(r.status).toBeLessThan(300));
      const editor = await addUserToTeam(app, ctx.teamId, 'editor');

      await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(editor)).send({ dailyBudgetUsd: 10000 }).expect(403);
      await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(editor)).send({ greeting: 'Hello again' }).expect(403);
      const after = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
      expect(after.virtualKeyId).toBe(row.virtualKeyId);
      expect(await prisma.virtualKey.count({ where: { teamId: ctx.teamId, revokedAt: null, name: { startsWith: 'Website widget' } } })).toBe(0);
    });

    it('refuses an editor a save after an admin deleted the cap', async () => {
      const { ctx, agentId } = await arrange();
      await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ enabled: true, allowedDomains: ['example.com'] }).expect(200);
      const row = await prisma.agentEmbed.findUniqueOrThrow({ where: { agentId } });
      await prisma.budget.deleteMany({ where: { virtualKeyId: row.virtualKeyId! } });
      const editor = await addUserToTeam(app, ctx.teamId, 'editor');
      await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(editor)).send({ greeting: 'Hi' }).expect(403);
      expect(await prisma.budget.count({ where: { virtualKeyId: row.virtualKeyId! } })).toBe(0);
    });

    it('refuses an editor a new cap but lets them change everything else on a live widget', async () => {
      const { ctx, agentId } = await arrange();
      await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ enabled: true, allowedDomains: ['example.com'], dailyBudgetUsd: 3 }).expect(200);
      const editor = await addUserToTeam(app, ctx.teamId, 'editor');

      await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(editor)).send({ dailyBudgetUsd: 10000 }).expect(403);
      const saved = await request(app)
        .put(`/api/v1/agents/${agentId}/embed`)
        .set(authHeaders(editor))
        .send({ enabled: false, allowedDomains: ['shop.example.com'], greeting: 'Hi', color: '#000000', messagesPerHour: 5, dailyBudgetUsd: 3 })
        .expect(200);
      expect(saved.body).toMatchObject({ enabled: false, allowedDomains: ['shop.example.com'], greeting: 'Hi', messagesPerHour: 5, dailyBudgetUsd: 3, keyActive: true });

      const admin = await addUserToTeam(app, ctx.teamId, 'admin');
      const raised = await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(admin)).send({ dailyBudgetUsd: 20 }).expect(200);
      expect(raised.body.dailyBudgetUsd).toBe(20);
    });
  });

  it('refuses a viewer and another team', async () => {
    const { ctx, agentId } = await arrange();
    const viewer = await addUserToTeam(app, ctx.teamId, 'viewer');
    await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(viewer)).send({ enabled: false }).expect(403);
    const other = await signupTestUser(app);
    await request(app).get(`/api/v1/agents/${agentId}/embed`).set(authHeaders(other)).expect(404);
  });

  it('validates the colour, the limit and the cap', async () => {
    const { ctx, agentId } = await arrange();
    await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ color: 'red' }).expect(400);
    await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ messagesPerHour: 0 }).expect(400);
    await request(app).put(`/api/v1/agents/${agentId}/embed`).set(authHeaders(ctx)).send({ dailyBudgetUsd: 0 }).expect(400);
    await request(app)
      .put(`/api/v1/agents/${agentId}/embed`)
      .set(authHeaders(ctx))
      .send({ allowedDomains: Array.from({ length: 21 }, (_, i) => `d${i}.com`) })
      .expect(400);
  });
});

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createApp } from '../../app';
import prisma from '../shared/db/client';
import {
  addUserToTeam,
  authHeaders,
  authedAgent,
  createPromptWithVersion,
  registerFakeModels,
  signupTestUserWithApiKey,
  startFakeProvider,
  type FakeProvider,
} from '../test-utils';
import { processKbCrawl } from '../knowledge/website/crawl.processor';
import { processKbIngest } from '../knowledge/ingest/ingest.processor';
import { toSiteUrl } from './website-setup.types';

const app = createApp();
let fake: FakeProvider;
let site: Server;
let origin = '';
let host = '';
const routes = new Map<string, { status?: number; type: string; body: string }>();

const VARS = ['PLATFORM_OPENROUTER_API_KEY', 'FREE_PLAN_BASE_URL', 'FREE_PLAN_WEBSITE_PAGES'] as const;
let saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  fake = await startFakeProvider(); // also lets the SSRF guard reach loopback while it runs
  site = createServer((req, res) => {
    const r = routes.get(req.url ?? '/');
    if (!r) return void res.writeHead(404, { 'content-type': 'text/html' }).end('<html><body>Not found</body></html>');
    res.writeHead(r.status ?? 200, { 'content-type': r.type }).end(r.body);
  });
  await new Promise<void>((resolve) => site.listen(0, resolve));
  host = 'localhost';
  origin = `http://${host}:${(site.address() as AddressInfo).port}`;
});
beforeEach(() => {
  fake.reset();
  routes.clear();
  saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));
  for (const v of VARS) delete process.env[v];
  process.env.PLATFORM_OPENROUTER_API_KEY = 'sk-or-platform-test-KEY9';
  process.env.FREE_PLAN_BASE_URL = fake.baseUrl;
});
afterEach(() => {
  for (const v of VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});
afterAll(async () => {
  await new Promise((r) => site.close(r));
  await fake.close();
  await prisma.$disconnect();
});

const filler = (t: string) => Array.from({ length: 12 }, (_, i) => `Sentence ${i} about ${t} explains one more detail a customer may ask about.`).join(' ');
const pageHtml = (t: string) => `<!doctype html><html><head><title>${t}</title></head><body><main><article><h1>${t}</h1><p>${filler(t)}</p></article></main></body></html>`;
const urlset = (paths: string[]) =>
  `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`;

/** Two pages and a sitemap at `sitemapPath` listing them. */
function serveSite(sitemapPath = '/sitemap.xml'): void {
  routes.set('/opening-hours', { type: 'text/html', body: pageHtml('Opening hours') });
  routes.set('/returns', { type: 'text/html', body: pageHtml('Returns policy') });
  routes.set(sitemapPath, { type: 'application/xml', body: urlset(['/opening-hours', '/returns']) });
}

const activeCounts = async (teamId: string) => ({
  bases: await prisma.knowledgeBase.count({ where: { teamId, deletedAt: null } }),
  prompts: await prisma.prompt.count({ where: { teamId, deletedAt: null } }),
  agents: await prisma.agent.count({ where: { teamId, deletedAt: null } }),
  sitemaps: await prisma.knowledgeSitemap.count({ where: { teamId } }),
});

describe('POST /api/v1/website-setup/discover', () => {
  it('finds the sitemap a robots.txt names', async () => {
    serveSite('/maps/pages.xml');
    routes.set('/robots.txt', { type: 'text/plain', body: `User-agent: *\nAllow: /\nSitemap: ${origin}/maps/pages.xml\n` });
    const { agent } = await authedAgent(app);

    const res = await agent.post('/api/v1/website-setup/discover').send({ url: origin }).expect(200);

    expect(res.body).toEqual({ sitemapUrl: `${origin}/maps/pages.xml`, tried: [`${origin}/robots.txt`, `${origin}/maps/pages.xml`] });
  });

  it('falls back to /sitemap.xml when robots.txt names none', async () => {
    serveSite();
    const { agent } = await authedAgent(app);

    const res = await agent.post('/api/v1/website-setup/discover').send({ url: `${origin}/about` }).expect(200);

    expect(res.body.sitemapUrl).toBe(`${origin}/sitemap.xml`);
    expect(res.body.tried).toEqual([`${origin}/about`, `${origin}/robots.txt`, `${origin}/sitemap.xml`]);
  });

  it('finds the sitemap of a site that lives under a path, before looking at the domain root', async () => {
    // A GitHub Pages project site: the shop is at /bike-shop/, and the root has nothing.
    serveSite('/bike-shop/sitemap.xml');
    const { agent } = await authedAgent(app);

    const home = await agent.post('/api/v1/website-setup/discover').send({ url: `${origin}/bike-shop/` }).expect(200);
    expect(home.body).toEqual({
      sitemapUrl: `${origin}/bike-shop/sitemap.xml`,
      tried: [`${origin}/bike-shop/`, `${origin}/bike-shop/sitemap.xml`],
    });

    // A page deeper in the site finds it too, from the nearest folder outwards.
    const deep = await agent.post('/api/v1/website-setup/discover').send({ url: `${origin}/bike-shop/repairs/prices.html` }).expect(200);
    expect(deep.body).toEqual({
      sitemapUrl: `${origin}/bike-shop/sitemap.xml`,
      tried: [
        `${origin}/bike-shop/repairs/prices.html`,
        `${origin}/bike-shop/repairs/sitemap.xml`,
        `${origin}/bike-shop/repairs/sitemap_index.xml`,
        `${origin}/bike-shop/sitemap.xml`,
      ],
    });
  });

  it('accepts a sitemap URL as the address', async () => {
    serveSite('/feeds/all.xml');
    const { agent } = await authedAgent(app);

    const res = await agent.post('/api/v1/website-setup/discover').send({ url: `${origin}/feeds/all.xml` }).expect(200);

    expect(res.body).toEqual({ sitemapUrl: `${origin}/feeds/all.xml`, tried: [`${origin}/feeds/all.xml`] });
  });

  it('returns null when no sitemap is found, and a page that is not a sitemap does not count', async () => {
    // A single-page app answers every path with its HTML shell and a 200.
    routes.set('/sitemap.xml', { type: 'text/html', body: pageHtml('Home') });
    const { agent } = await authedAgent(app);

    const res = await agent.post('/api/v1/website-setup/discover').send({ url: origin }).expect(200);

    expect(res.body).toEqual({
      sitemapUrl: null,
      tried: [`${origin}/robots.txt`, `${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`],
    });
  });

  it('a host that is not a host name is refused, and nothing is requested', async () => {
    const { agent } = await authedAgent(app);

    const res = await agent.post('/api/v1/website-setup/discover').send({ url: 'https://{{7*7}}.com' }).expect(400);

    expect(res.body.error).toEqual({ code: 'VALIDATION_ERROR', message: 'Enter a website address such as example.com.' });
  });

  it('a robots.txt that names a metadata address is not followed', async () => {
    // The guard refuses 169.254.169.254, so the line is a miss: no sitemap, and no request is made.
    routes.set('/robots.txt', { type: 'text/plain', body: 'User-agent: *\nSitemap: http://169.254.169.254/sitemap.xml\n' });
    const { agent } = await authedAgent(app);

    const res = await agent.post('/api/v1/website-setup/discover').send({ url: origin }).expect(200);

    expect(res.body.sitemapUrl).toBeNull();
    // The address was listed and tried; the guard refused it, so nothing was sent to it.
    expect(res.body.tried).toContain('http://169.254.169.254/sitemap.xml');
  });

  it('an API-key caller is refused', async () => {
    const ctx = await signupTestUserWithApiKey(app);
    const res = await request(app).post('/api/v1/website-setup/discover').set('Authorization', `Bearer ${ctx.apiKey}`).send({ url: origin }).expect(403);
    expect(res.body.error.code).toBe('SESSION_REQUIRED');
  });
});

describe('the address a person types', () => {
  it('gets https when it has no scheme, and keeps a scheme it has', () => {
    expect(toSiteUrl('example.com')).toBe('https://example.com/');
    expect(toSiteUrl('  Example.com/help ')).toBe('https://example.com/help');
    expect(toSiteUrl('http://example.com')).toBe('http://example.com/');
  });
});

describe('POST /api/v1/website-setup', () => {
  it('builds the base, its sitemap, the prompt, the agent and the widget, and the first crawl indexes the site', async () => {
    serveSite();
    const a = await authedAgent(app);

    const res = await a.agent.post('/api/v1/website-setup').send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` }).expect(201);
    const { agentId, knowledgeBaseId, promptId, embed } = res.body;

    const managed = await prisma.gatewayModel.findMany({ where: { teamId: a.teamId, managed: true } });
    const freeChat = managed.find((m) => m.kind === 'chat')!;
    const freeEmbedding = managed.find((m) => m.kind === 'embedding')!;

    const kb = (await a.agent.get(`/api/v1/knowledge-bases/${knowledgeBaseId}`).expect(200)).body;
    expect(kb).toMatchObject({ name: `${host} website`, embeddingModelId: freeEmbedding.id });

    const sitemap = (await a.agent.get(`/api/v1/knowledge-bases/${knowledgeBaseId}/sitemap`).expect(200)).body;
    expect(sitemap).toMatchObject({ url: `${origin}/sitemap.xml`, maxPages: 200, refreshHours: 168, status: 'queued' });

    const prompt = (await a.agent.get(`/api/v1/prompts/${promptId}`).expect(200)).body;
    expect(prompt.name).toBe(`${host} assistant`);
    const production = (await a.agent.get('/api/v1/prompt-versions').query({ name: prompt.name, alias: 'production' }).expect(200)).body;
    expect(production.messages).toEqual([{ role: 'system', content: expect.stringContaining(host) }]);
    // The assistant speaks as the business, never about "the owner of <host>" from outside.
    const system = String(production.messages[0].content);
    expect(system).toContain('Speak as the business');
    expect(system).toContain('not its web address');
    expect(system).not.toContain('owner of');
    expect(system.split(host)).toHaveLength(2);
    expect(system).toContain('If you can take their contact details or pass them to a person, offer that');
    // A page that does not mention something is not a "no" (issue #975).
    expect(system).toContain('A page not mentioning something does not mean we do not do it');

    const agentRow = (await a.agent.get(`/api/v1/agents/${agentId}`).expect(200)).body;
    expect(agentRow).toMatchObject({ name: `${host} assistant`, promptId, promptAlias: 'production', modelId: freeChat.id });
    expect(agentRow.knowledgeBases.map((k: { id: string }) => k.id)).toEqual([knowledgeBaseId]);

    expect(embed).toMatchObject({ enabled: true, allowedDomains: [host, `www.${host}`], keyActive: true });
    expect(embed.publicId).toEqual(expect.any(String));
    expect((await a.agent.get(`/api/v1/agents/${agentId}/embed`).expect(200)).body).toEqual(embed);

    // The crawl the setup queued reads both pages into the base, on the free embedding model.
    const sm = await prisma.knowledgeSitemap.findUniqueOrThrow({ where: { knowledgeBaseId } });
    await processKbCrawl({ teamId: a.teamId, sitemapId: sm.id });
    for (const d of await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId, status: 'pending' } })) {
      await processKbIngest({ teamId: a.teamId, documentId: d.id });
    }
    const docs = await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId }, select: { sourceUrl: true, status: true } });
    expect(docs.map((d) => d.sourceUrl).sort()).toEqual([`${origin}/opening-hours`, `${origin}/returns`]);
    expect(docs.every((d) => d.status === 'ready')).toBe(true);
  });

  it('sets the page limit to what is left of the free allowance', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '7';
    serveSite();
    const a = await authedAgent(app);

    const res = await a.agent.post('/api/v1/website-setup').send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` }).expect(201);

    const sitemap = (await a.agent.get(`/api/v1/knowledge-bases/${res.body.knowledgeBaseId}/sitemap`).expect(200)).body;
    expect(sitemap.maxPages).toBe(7);
  });

  it('a second setup for the same site gets -2 names', async () => {
    serveSite();
    const a = await authedAgent(app);
    const body = { siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` };

    await a.agent.post('/api/v1/website-setup').send(body).expect(201);
    const second = (await a.agent.post('/api/v1/website-setup').send(body).expect(201)).body;

    expect((await a.agent.get(`/api/v1/knowledge-bases/${second.knowledgeBaseId}`).expect(200)).body.name).toBe(`${host} website-2`);
    expect((await a.agent.get(`/api/v1/prompts/${second.promptId}`).expect(200)).body.name).toBe(`${host} assistant-2`);
    expect((await a.agent.get(`/api/v1/agents/${second.agentId}`).expect(200)).body.name).toBe(`${host} assistant-2`);
  });

  it.each([
    ['a knowledge base', 'base'],
    ['an agent', 'agent'],
  ])('%s that takes the name while the setup runs makes it retry with -2 names', async (_label, what) => {
    serveSite();
    const a = await authedAgent(app);
    const freeEmbedding = (await prisma.gatewayModel.findMany({ where: { teamId: a.teamId, managed: true, kind: 'embedding' } }))[0];
    const embeddingModelId = freeEmbedding?.id ?? (await a.agent.get('/api/v1/gateway/models').expect(200)).body.find((m: { managed: boolean; kind: string }) => m.managed && m.kind === 'embedding').id;
    // The setup's base probe waits until another request has taken the name it picked.
    let release!: () => void;
    const taken = new Promise<void>((r) => (release = r));
    let probes = 0;
    fake.onEmbed(async (t) => {
      if (++probes === 1) await taken;
      return Array.from({ length: 32 }, (_, i) => (t.length + i) % 7);
    });

    const setup = a.agent.post('/api/v1/website-setup').send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` }).then((r) => r);
    while (probes === 0) await new Promise((r) => setTimeout(r, 10));
    if (what === 'base') {
      await a.agent.post('/api/v1/knowledge-bases').send({ name: `${host} website`, embeddingModelId }).expect(201);
    } else {
      const promptId = await createPromptWithVersion(a.agent, { name: 'Other prompt', messages: [{ role: 'system', content: 'Be brief.' }] });
      await a.agent.post('/api/v1/agents').send({ name: `${host} assistant`, promptId }).expect(201);
    }
    release();
    const res = await setup;

    expect(res.status).toBe(201);
    expect((await a.agent.get(`/api/v1/knowledge-bases/${res.body.knowledgeBaseId}`).expect(200)).body.name).toBe(`${host} website-2`);
    expect((await a.agent.get(`/api/v1/agents/${res.body.agentId}`).expect(200)).body.name).toBe(`${host} assistant-2`);
    expect((await a.agent.get(`/api/v1/prompts/${res.body.promptId}`).expect(200)).body.name).toBe(`${host} assistant-2`);
    // The first attempt's rows were undone.
    expect(await activeCounts(a.teamId)).toMatchObject({ bases: what === 'base' ? 2 : 1, agents: what === 'agent' ? 2 : 1, sitemaps: 1 });
  });

  it('an API-key caller is refused and nothing is created', async () => {
    const ctx = await signupTestUserWithApiKey(app);
    const res = await request(app)
      .post('/api/v1/website-setup')
      .set('Authorization', `Bearer ${ctx.apiKey}`)
      .send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` })
      .expect(403);
    expect(res.body.error.code).toBe('SESSION_REQUIRED');
    expect(await activeCounts(ctx.teamId)).toEqual({ bases: 0, prompts: 0, agents: 0, sitemaps: 0 });
  });

  it('a user whose email is not verified is refused', async () => {
    const a = await authedAgent(app);
    await prisma.user.update({ where: { id: a.userId }, data: { emailVerified: false } });

    const res = await a.agent.post('/api/v1/website-setup').send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` }).expect(403);

    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('an editor is refused before anything is created', async () => {
    serveSite();
    const owner = await authedAgent(app);
    const editor = await addUserToTeam(app, owner.teamId, 'editor');

    const res = await request(app)
      .post('/api/v1/website-setup')
      .set(authHeaders(editor))
      .send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` })
      .expect(403);

    expect(res.body.error).toEqual({ code: 'FORBIDDEN', message: 'Insufficient role for this action.' });
    expect(await activeCounts(owner.teamId)).toEqual({ bases: 0, prompts: 0, agents: 0, sitemaps: 0 });
    // No embedding probe was spent either: the refusal comes before the knowledge base.
    expect(fake.embedRequests).toHaveLength(0);
  });

  it('a failure at the widget step leaves no base, sitemap, prompt or agent behind', async () => {
    // A label that starts with a hyphen is a valid URL host but not a domain the widget can allow,
    // so the last step fails after the other four exist.
    serveSite();
    const owner = await authedAgent(app);

    const res = await owner.agent.post('/api/v1/website-setup').send({ siteUrl: 'https://-shop.example.com', sitemapUrl: `${origin}/sitemap.xml` }).expect(400);

    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('is not a domain') });
    expect(await activeCounts(owner.teamId)).toEqual({ bases: 0, prompts: 0, agents: 0, sitemaps: 0 });
    // The rows were really made, then deleted.
    expect(await prisma.knowledgeBase.count({ where: { teamId: owner.teamId, name: '-shop.example.com website' } })).toBe(1);
    expect(await prisma.agent.count({ where: { teamId: owner.teamId, name: '-shop.example.com assistant' } })).toBe(1);
  });

  it.each(['https://{{7*7}}.com', 'https://my_shop.example.com'])('the host of %s is refused before anything is created', async (siteUrl) => {
    serveSite();
    const owner = await authedAgent(app);

    const res = await owner.agent.post('/api/v1/website-setup').send({ siteUrl, sitemapUrl: `${origin}/sitemap.xml` }).expect(400);

    expect(res.body.error).toEqual({ code: 'VALIDATION_ERROR', message: 'Enter a website address such as example.com.' });
    expect(await activeCounts(owner.teamId)).toEqual({ bases: 0, prompts: 0, agents: 0, sitemaps: 0 });
    expect(await prisma.knowledgeBase.count({ where: { teamId: owner.teamId } })).toBe(0);
    expect(fake.embedRequests).toHaveLength(0);
  });

  it('a failure at the sitemap step leaves no base, prompt or agent behind', async () => {
    // A real database failure at that step, with nothing replaced: a trigger refuses the sitemap row
    // for one address. It is dropped in `finally`, and no other test uses that address.
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION fail_setup_sitemap() RETURNS trigger AS $$
      BEGIN
        IF NEW.url LIKE '%/fail-the-sitemap-step.xml' THEN RAISE EXCEPTION 'sitemap refused by test'; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER fail_setup_sitemap BEFORE INSERT ON knowledge_sitemaps FOR EACH ROW EXECUTE FUNCTION fail_setup_sitemap()');
    try {
      const owner = await authedAgent(app);

      const res = await owner.agent
        .post('/api/v1/website-setup')
        .send({ siteUrl: origin, sitemapUrl: `${origin}/fail-the-sitemap-step.xml` });

      expect(res.status).toBe(500);
      expect(await activeCounts(owner.teamId)).toEqual({ bases: 0, prompts: 0, agents: 0, sitemaps: 0 });
      // The base was really made (its embedding probe ran), then deleted.
      expect(fake.embedRequests).toHaveLength(1);
      expect(await prisma.knowledgeBase.count({ where: { teamId: owner.teamId, name: `${host} website` } })).toBe(1);
      // The prompt and agent come after the sitemap, so they were never made.
      expect(await prisma.prompt.count({ where: { teamId: owner.teamId } })).toBe(0);
      expect(await prisma.agent.count({ where: { teamId: owner.teamId } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS fail_setup_sitemap ON knowledge_sitemaps');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS fail_setup_sitemap()');
    }
  });

  it('a team on its own keys, with no free models on the server, uses its own chat and embedding models', async () => {
    delete process.env.PLATFORM_OPENROUTER_API_KEY;
    serveSite();
    const a = await authedAgent(app);
    const models = await registerFakeModels(a.agent, fake);

    const res = await a.agent.post('/api/v1/website-setup').send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` }).expect(201);

    expect((await a.agent.get(`/api/v1/agents/${res.body.agentId}`).expect(200)).body.modelId).toBe(models.chatModelId);
    expect((await a.agent.get(`/api/v1/knowledge-bases/${res.body.knowledgeBaseId}`).expect(200)).body.embeddingModelId).toBe(models.embedModelId);
    const sitemap = (await a.agent.get(`/api/v1/knowledge-bases/${res.body.knowledgeBaseId}/sitemap`).expect(200)).body;
    expect(sitemap.maxPages).toBe(1000);
  });

  it('a team with no chat model is told to add one, and nothing is created', async () => {
    delete process.env.PLATFORM_OPENROUTER_API_KEY;
    const a = await authedAgent(app);

    const res = await a.agent.post('/api/v1/website-setup').send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` }).expect(400);

    expect(res.body.error).toMatchObject({ code: 'NO_CHAT_MODEL', message: 'Add a chat model first, or connect a provider key.' });
    expect(await activeCounts(a.teamId)).toEqual({ bases: 0, prompts: 0, agents: 0, sitemaps: 0 });
  });

  it('a team with a chat model but no embedding model is told to add one, and nothing is created', async () => {
    delete process.env.PLATFORM_OPENROUTER_API_KEY;
    const a = await authedAgent(app);
    const models = await registerFakeModels(a.agent, fake);
    await prisma.gatewayModel.delete({ where: { id: models.embedModelId } });

    const res = await a.agent.post('/api/v1/website-setup').send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` }).expect(400);

    expect(res.body.error.code).toBe('NO_EMBEDDING_MODEL');
    expect(await activeCounts(a.teamId)).toEqual({ bases: 0, prompts: 0, agents: 0, sitemaps: 0 });
  });

  it('a viewer is refused on both routes', async () => {
    const owner = await authedAgent(app);
    const viewer = await addUserToTeam(app, owner.teamId, 'viewer');
    await request(app).post('/api/v1/website-setup').set(authHeaders(viewer)).send({ siteUrl: origin, sitemapUrl: `${origin}/sitemap.xml` }).expect(403);
    await request(app).post('/api/v1/website-setup/discover').set(authHeaders(viewer)).send({ url: origin }).expect(403);
  });
});

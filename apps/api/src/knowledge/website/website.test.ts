import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { addUserToTeam, authHeaders, authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { processKbIngest } from '../ingest/ingest.processor';
import { getKbIngestQueue } from '../ingest/ingest.queue';
import { finishCrawl, processKbCrawl, queueDueCrawls } from './crawl.processor';

const app = createApp();
let fake: FakeProvider;

/** A small website the crawler reads: each path answers with a status, a type and a body. */
type Route = { status?: number; type?: string; body: string | Buffer; headers?: Record<string, string>; before?: () => Promise<void> };
const routes = new Map<string, Route>();
const hits = new Map<string, number>();
let site: Server;
let origin = '';

beforeAll(async () => {
  fake = await startFakeProvider(); // also lets the SSRF guard reach loopback while it runs
  site = createServer(async (req, res) => {
    const path = req.url ?? '/';
    hits.set(path, (hits.get(path) ?? 0) + 1);
    const r = routes.get(path);
    if (!r) {
      res.writeHead(404, { 'content-type': 'text/html' }).end('<html><body>Not found</body></html>');
      return;
    }
    // Something that happens while the crawler waits for this page (the team deletes the sitemap, say).
    if (r.before) await r.before();
    res.writeHead(r.status ?? 200, { 'content-type': r.type ?? 'text/html; charset=utf-8', ...r.headers }).end(r.body);
  });
  await new Promise<void>((resolve) => site.listen(0, resolve));
  origin = `http://localhost:${(site.address() as AddressInfo).port}`;
});
beforeEach(() => {
  fake.reset();
  routes.clear();
  hits.clear();
});
afterAll(async () => {
  await new Promise((r) => site.close(r));
  await fake.close();
  await prisma.$disconnect();
});

const filler = (topic: string) =>
  Array.from({ length: 12 }, (_, i) => `Sentence ${i} about ${topic} explains one more detail a customer may ask about.`).join(' ');

function page(title: string, body: string): string {
  return `<!doctype html><html><head><title>${title}</title></head><body>
<nav><a href="/">Home</a> <a href="/tents">Tents</a> <a href="/help">Help centre</a></nav>
<main><article><h1>${title}</h1><p>${body}</p><p>${filler(title)}</p></article></main>
<footer>Copyright Gear Shop</footer></body></html>`;
}

function sitemap(entries: Array<{ path: string; lastmod?: string } | string>): string {
  const urls = entries
    .map((e) => (typeof e === 'string' ? { path: e } : e))
    .map((e) => `<url><loc>${e.path.startsWith('http') ? e.path : origin + e.path}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ''}</url>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`;
}

const JS_ONLY = '<!doctype html><html><head><title>Size guide</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>';

type Doc = { id: string; filename: string; status: string; source: string; sourceUrl: string | null; error: string | null; contentHash: string };

/** A signed-in team with a documents base on the fake embedding model. */
async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent
    .post('/api/v1/knowledge-bases')
    .send({ name: 'Gear shop site', embeddingModelId: models.embedModelId, chunkSize: 200, chunkOverlap: 0 })
    .expect(201);
  const kbId = kb.body.id as string;
  const base = `/api/v1/knowledge-bases/${kbId}`;
  const docs = async (): Promise<Doc[]> => (await authed.agent.get(`${base}/documents`).expect(200)).body.data;
  const byUrl = async (path: string): Promise<Doc | undefined> => (await docs()).find((d) => d.sourceUrl === origin + path);
  /** Runs the crawl job the API queued, then ingests what it left pending, as the worker would. */
  const crawl = async () => {
    const sm = await prisma.knowledgeSitemap.findUniqueOrThrow({ where: { knowledgeBaseId: kbId } });
    await processKbCrawl({ teamId: authed.teamId, sitemapId: sm.id });
    for (const d of await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId: kbId, status: 'pending' } })) {
      await processKbIngest({ teamId: authed.teamId, documentId: d.id });
    }
    return (await authed.agent.get(`${base}/sitemap`).expect(200)).body;
  };
  const search = async (query: string) =>
    ((await authed.agent.post(`${base}/search`).send({ query }).expect(200)).body.data as Array<{ content: string }>).map((h) => h.content);
  return { ...authed, kbId, base, docs, byUrl, crawl, search };
}

describe('a website in a knowledge base', () => {
  it('reads every listed page of the sitemap, and search finds their text', async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', {
      type: 'application/xml',
      body: sitemap([
        { path: '/returns', lastmod: '2026-11-01' },
        '/shipping',
        '/size-guide',
        '/gone',
        'http://other.example/elsewhere', // another host: never fetched
      ]),
    });
    routes.set('/returns', { body: page('Returns policy', 'Used tents are refunded at 80% of the price paid.') });
    routes.set('/shipping', { body: page('Shipping', 'Orders over 50 EUR ship free within the EU.') });
    routes.set('/size-guide', { body: JS_ONLY });

    const saved = await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
    expect(saved.body).toMatchObject({ url: `${origin}/sitemap.xml`, maxPages: 200, refreshHours: null, status: 'queued', lastSummary: null });

    const after = await t.crawl();
    expect(after).toMatchObject({ status: 'idle', lastError: null });
    expect(after.lastSummary).toEqual({
      listed: 4,
      withoutLastmod: 3,
      added: 2,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      removed: 0,
      needsContent: 1,
      failed: 1,
    });
    expect(after.finishedAt).not.toBeNull();

    const returns = await t.byUrl('/returns');
    expect(returns).toMatchObject({ filename: 'Returns policy', status: 'ready', source: 'sitemap' });
    const sizeGuide = await t.byUrl('/size-guide');
    expect(sizeGuide).toMatchObject({ status: 'needs_content', source: 'sitemap' });
    expect(sizeGuide!.error).toMatch(/too little text/i);
    const gone = await t.byUrl('/gone');
    expect(gone).toMatchObject({ status: 'failed' });
    expect(gone!.error).toMatch(/404/);
    expect(hits.get('/elsewhere')).toBeUndefined();

    const text = (await t.agent.get(`${t.base}/documents/${returns!.id}`).expect(200)).body.text as string;
    expect(text).toMatch(/^# Returns policy/);
    expect(text).not.toContain('Copyright Gear Shop');
    expect((await t.search('Used tents refunded')).join(' ')).toContain('80% of the price paid');
    const found = (await t.agent.post(`${t.base}/search`).send({ query: 'Used tents refunded' }).expect(200)).body.data;
    expect(found.find((h: { filename: string }) => h.filename === 'Returns policy')).toMatchObject({ sourceUrl: `${origin}/returns` });
  });

  it('a refresh fetches only new pages and pages with a newer lastmod, and removes pages that left the sitemap', async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', {
      body: sitemap([{ path: '/a', lastmod: '2026-11-01' }, '/b', { path: '/c', lastmod: '2026-11-01' }]),
      type: 'text/xml',
    });
    routes.set('/a', { body: page('Page A', 'Alpha version one.') });
    routes.set('/b', { body: page('Page B', 'Bravo version one.') });
    routes.set('/c', { body: page('Page C', 'Charlie version one.') });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml`, refreshHours: 24 }).expect(200);
    await t.crawl();
    const embedsAfterFirst = fake.embedRequests.length;

    // A changed with a newer lastmod; B changed with no lastmod; C left the sitemap; D is new.
    routes.set('/sitemap.xml', {
      body: sitemap([{ path: '/a', lastmod: '2026-11-20' }, '/b', { path: '/d', lastmod: '2026-11-20' }]),
      type: 'text/xml',
    });
    routes.set('/a', { body: page('Page A', 'Alpha version two.') });
    routes.set('/b', { body: page('Page B', 'Bravo version two.') });
    routes.set('/d', { body: page('Page D', 'Delta version one.') });
    hits.clear();

    await t.agent.post(`${t.base}/sitemap/crawl`).send({}).expect(202);
    const refreshed = await t.crawl();
    expect(refreshed.lastSummary).toEqual({
      listed: 3,
      withoutLastmod: 1,
      added: 1,
      updated: 1,
      unchanged: 0,
      skipped: 1,
      removed: 1,
      needsContent: 0,
      failed: 0,
    });
    expect(hits.get('/a')).toBe(1);
    expect(hits.get('/b')).toBeUndefined();
    expect(await t.byUrl('/c')).toBeUndefined();
    expect(await t.byUrl('/d')).toMatchObject({ status: 'ready' });
    const bText = async () => (await t.agent.get(`${t.base}/documents/${(await t.byUrl('/b'))!.id}`).expect(200)).body.text as string;
    expect(await bText()).toContain('Bravo version one.');

    // Re-crawl whole site: B is fetched and updated; A and D are fetched but unchanged, so not re-embedded.
    hits.clear();
    const embedsBeforeFull = fake.embedRequests.length;
    await t.agent.post(`${t.base}/sitemap/crawl`).send({ full: true }).expect(202);
    const full = await t.crawl();
    expect(full.lastSummary).toMatchObject({ listed: 3, added: 0, updated: 1, unchanged: 2, skipped: 0, removed: 0 });
    expect(hits.get('/b')).toBe(1);
    expect(await bText()).toContain('Bravo version two.');
    expect(embedsBeforeFull).toBeGreaterThan(embedsAfterFirst);
    // Only B's chunks were embedded again.
    const embedded = fake.embedRequests.slice(embedsBeforeFull).flatMap((r) => r.input).join(' ');
    expect(embedded).toContain('Bravo version two.');
    expect(embedded).not.toContain('Alpha');
  });

  it('indexes a short page of plain HTML, and search finds it', async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', { body: sitemap(['/contact', '/size-guide']), type: 'application/xml' });
    routes.set('/contact', {
      body: `<!doctype html><html><head><title>Contact us</title></head><body>
<nav><a href="/">Home</a> <a href="/tents">Tents</a></nav>
<main><h1>Contact us</h1><p>Visit us at 214 Alder Street, Millbrook. Call (503) 555-0142.</p></main>
<footer>Copyright Gear Shop</footer></body></html>`,
    });
    routes.set('/size-guide', { body: JS_ONLY });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);

    const after = await t.crawl();
    expect(after.lastSummary).toMatchObject({ listed: 2, added: 1, needsContent: 1 });
    expect(await t.byUrl('/contact')).toMatchObject({ status: 'ready', source: 'sitemap' });
    expect(await t.byUrl('/size-guide')).toMatchObject({ status: 'needs_content' });
    expect((await t.search('Alder Street')).join(' ')).toContain('214 Alder Street');
  });

  it('lists a page it cannot read, and the team pushes that page by URL; crawls leave a pushed page alone', async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', { body: sitemap(['/size-guide', '/returns']), type: 'application/xml' });
    routes.set('/size-guide', { body: JS_ONLY });
    routes.set('/returns', { body: page('Returns policy', 'Used tents are refunded at 80% of the price paid.') });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
    await t.crawl();
    const before = (await t.byUrl('/size-guide'))!;
    expect(before.status).toBe('needs_content');

    const pushed = await t.agent
      .post(`${t.base}/documents`)
      .send({ sourceUrl: `${origin}/size-guide`, text: '# Size guide\n\nOur tents fit two adults; the XL fits three with luggage.' })
      .expect(200);
    expect(pushed.body.data[0]).toMatchObject({ id: before.id, source: 'push', status: 'pending', sourceUrl: `${origin}/size-guide`, filename: 'Size guide' });
    await processKbIngest({ teamId: t.teamId, documentId: before.id });
    expect((await t.search('XL fits three')).join(' ')).toContain('the XL fits three');

    // The same text again: nothing to re-embed.
    const same = await t.agent.post(`${t.base}/documents`).send({ sourceUrl: `${origin}/size-guide`, text: '# Size guide\n\nOur tents fit two adults; the XL fits three with luggage.' }).expect(200);
    expect(same.body.data[0].status).toBe('ready');

    hits.clear();
    await t.agent.post(`${t.base}/sitemap/crawl`).send({ full: true }).expect(202);
    const full = await t.crawl();
    expect(hits.get('/size-guide')).toBeUndefined();
    expect(full.lastSummary).toMatchObject({ listed: 2, skipped: 1, unchanged: 1 });
    expect(await t.byUrl('/size-guide')).toMatchObject({ source: 'push', status: 'ready' });

    // A pushed page for a URL the sitemap does not list is a new document.
    const extra = await t.agent.post(`${t.base}/documents`).send({ sourceUrl: 'https://help.gear.example/faq', filename: 'FAQ', text: 'Opening hours are 9 to 5.' }).expect(201);
    expect(extra.body.data[0]).toMatchObject({ filename: 'FAQ', source: 'push', sourceUrl: 'https://help.gear.example/faq' });

    // Removing the sitemap removes the pages it added and keeps the pushed ones.
    await t.agent.delete(`${t.base}/sitemap`).expect(204);
    expect(await t.agent.get(`${t.base}/sitemap`).expect(200).then((r) => r.body)).toBeNull();
    const left = (await t.docs()).map((d) => d.sourceUrl).sort();
    expect(left).toEqual([`${origin}/size-guide`, 'https://help.gear.example/faq'].sort());
  });

  it('reads a gzipped sitemap index, keeps the first pages up to the limit, and obeys robots.txt', async () => {
    const t = await arrange();
    routes.set('/robots.txt', { type: 'text/plain', body: 'User-agent: *\nDisallow: /private/\n' });
    routes.set('/sitemap_index.xml', {
      type: 'application/xml',
      body: `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${origin}/pages.xml.gz</loc></sitemap><sitemap><loc>${origin}/more.xml</loc></sitemap></sitemapindex>`,
    });
    routes.set('/pages.xml.gz', { type: 'application/gzip', body: gzipSync(Buffer.from(sitemap(['/p1', '/private/p2']))) });
    routes.set('/more.xml', { type: 'application/xml', body: sitemap(['/p3', '/p4']) });
    for (const p of ['/p1', '/private/p2', '/p3', '/p4']) routes.set(p, { body: page(`Page ${p}`, `Text of ${p}.`) });

    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap_index.xml`, maxPages: 3 }).expect(200);
    const done = await t.crawl();
    expect(done.lastSummary).toMatchObject({ listed: 3, added: 2, failed: 1 });
    expect(hits.get('/private/p2')).toBeUndefined();
    expect((await t.byUrl('/private/p2'))!.error).toMatch(/robots\.txt/);
    expect(hits.get('/p4')).toBeUndefined();
  });

  it("obeys the robots.txt of each page's own origin, not only the sitemap's", async () => {
    const t = await arrange();
    // The same host on another port: the same site to the crawler, but another origin, with
    // its own robots.txt (as https://www.example.com is beside https://example.com).
    const otherHits = new Map<string, number>();
    const other = createServer((req, res) => {
      const path = req.url ?? '/';
      otherHits.set(path, (otherHits.get(path) ?? 0) + 1);
      if (path === '/robots.txt') res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: AcruxCoreBot\nDisallow: /private/\n');
      else res.writeHead(200, { 'content-type': 'text/html' }).end(page(`Page ${path}`, `Text of ${path}.`));
    });
    await new Promise<void>((resolve) => other.listen(0, resolve));
    const otherOrigin = `http://localhost:${(other.address() as AddressInfo).port}`;
    try {
      routes.set('/sitemap.xml', { body: sitemap([`${otherOrigin}/private/secret`, `${otherOrigin}/open`]), type: 'application/xml' });
      await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
      const done = await t.crawl();
      expect(done.lastSummary).toMatchObject({ listed: 2, added: 1, failed: 1 });
      expect(otherHits.get('/private/secret')).toBeUndefined();
      const secret = (await t.docs()).find((d) => d.sourceUrl === `${otherOrigin}/private/secret`)!;
      expect(secret.error).toMatch(/robots\.txt/);
      expect(otherHits.get('/open')).toBe(1);
    } finally {
      await new Promise((r) => other.close(r));
    }
  });

  it('crawls nothing on a site whose robots.txt answers a server error, and everything when it has none', async () => {
    const t = await arrange();
    routes.set('/robots.txt', { status: 503, type: 'text/plain', body: 'down for maintenance' });
    routes.set('/sitemap.xml', { body: sitemap(['/returns']), type: 'application/xml' });
    routes.set('/returns', { body: page('Returns policy', 'Used tents are refunded at 80% of the price paid.') });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
    const blocked = await t.crawl();
    expect(blocked.lastSummary).toMatchObject({ listed: 1, added: 0, failed: 1 });
    expect(hits.get('/returns')).toBeUndefined();
    expect((await t.byUrl('/returns'))!.error).toMatch(/robots\.txt/);

    // A 404 (no robots.txt) allows every page.
    routes.delete('/robots.txt');
    await t.agent.post(`${t.base}/sitemap/crawl`).send({}).expect(202);
    const allowed = await t.crawl();
    expect(allowed.lastSummary).toMatchObject({ listed: 1, updated: 1, failed: 0 });
    expect(await t.byUrl('/returns')).toMatchObject({ status: 'ready' });
  });

  it('reads several sitemaps in order under one page limit, and a refresh keeps the pages of each', async () => {
    const t = await arrange();
    routes.set('/sitemap-pages.xml', { body: sitemap(['/about', '/contact']), type: 'application/xml' });
    routes.set('/sitemap-jobs.xml', { body: sitemap(['/jobs/1', '/contact', '/jobs/2']), type: 'application/xml' });
    for (const p of ['/about', '/contact', '/jobs/1', '/jobs/2']) routes.set(p, { body: page(`Page ${p}`, `Text of ${p}.`) });

    const urls = [`${origin}/sitemap-pages.xml`, `${origin}/sitemap-jobs.xml`];
    const saved = await t.agent.put(`${t.base}/sitemap`).send({ urls, maxPages: 3 }).expect(200);
    expect(saved.body).toMatchObject({ urls, url: urls[0], maxPages: 3, status: 'queued' });

    // The first sitemap's pages come first; /contact, listed twice, counts once; /jobs/2 is past the limit.
    const first = await t.crawl();
    expect(first).toMatchObject({ lastError: null, lastSummary: expect.objectContaining({ listed: 3, added: 3 }) });
    expect((await t.docs()).map((d) => d.sourceUrl).sort()).toEqual([origin + '/about', origin + '/contact', origin + '/jobs/1']);

    await t.agent.post(`${t.base}/sitemap/crawl`).send({}).expect(202);
    const refresh = await t.crawl();
    expect(refresh.lastSummary).toMatchObject({ listed: 3, skipped: 3, removed: 0 });

    // Saving the same list again changes nothing; a new order is a new list and crawls in full.
    const same = await t.agent.put(`${t.base}/sitemap`).send({ urls, maxPages: 3 }).expect(200);
    expect(same.body.status).toBe('idle');
    const swapped = await t.agent.put(`${t.base}/sitemap`).send({ urls: [...urls].reverse(), maxPages: 3 }).expect(200);
    expect(swapped.body.status).toBe('queued');
    const after = await t.crawl();
    expect(after.lastSummary).toMatchObject({ listed: 3, removed: 1 });
    expect((await t.docs()).map((d) => d.sourceUrl).sort()).toEqual([origin + '/contact', origin + '/jobs/1', origin + '/jobs/2']);

    // The single-URL form still works, and is a one-item list.
    const one = await t.agent.put(`${t.base}/sitemap`).send({ url: urls[0] }).expect(200);
    expect(one.body).toMatchObject({ url: urls[0], urls: [urls[0]] });
  });

  it('keeps a saved list of sitemaps when an older client sends back the first one as url', async () => {
    const t = await arrange();
    routes.set('/a.xml', { body: sitemap(['/a']), type: 'application/xml' });
    routes.set('/b.xml', { body: sitemap(['/b']), type: 'application/xml' });
    routes.set('/a', { body: page('Page A', 'Alpha.') });
    routes.set('/b', { body: page('Page B', 'Bravo.') });
    const urls = [`${origin}/a.xml`, `${origin}/b.xml`];
    await t.agent.put(`${t.base}/sitemap`).send({ urls, maxPages: 10 }).expect(200);
    await t.crawl();

    // An older client reads the sitemap (it sees `url`, the first one) and writes it back with a new limit.
    const read = await t.agent.get(`${t.base}/sitemap`).expect(200);
    const raised = await t.agent.put(`${t.base}/sitemap`).send({ url: read.body.url, maxPages: 20 }).expect(200);
    expect(raised.body).toMatchObject({ urls, maxPages: 20 });
    const after = await t.crawl();
    expect(after.lastSummary).toMatchObject({ listed: 2, removed: 0 });
    expect(await t.byUrl('/b')).toMatchObject({ status: 'ready' });

    // Another single URL still replaces the list, as it always did.
    const moved = await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/b.xml` }).expect(200);
    expect(moved.body).toMatchObject({ urls: [`${origin}/b.xml`] });
  });

  it('reads every sitemap of an index that repeats pages an earlier sitemap listed, up to the page limit', async () => {
    const t = await arrange();
    // As with Yoast: a post sitemap, then the index that lists it beside the page sitemap.
    routes.set('/post-sitemap.xml', { body: sitemap(['/x1', '/x2', '/x3']), type: 'application/xml' });
    routes.set('/page-sitemap.xml', { body: sitemap(['/y1']), type: 'application/xml' });
    routes.set('/sitemap_index.xml', {
      type: 'application/xml',
      body: `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${origin}/post-sitemap.xml</loc></sitemap><sitemap><loc>${origin}/page-sitemap.xml</loc></sitemap></sitemapindex>`,
    });
    for (const p of ['/x1', '/x2', '/x3', '/y1']) routes.set(p, { body: page(`Page ${p}`, `Text of ${p}.`) });

    await t.agent
      .put(`${t.base}/sitemap`)
      .send({ urls: [`${origin}/post-sitemap.xml`, `${origin}/sitemap_index.xml`], maxPages: 4 })
      .expect(200);
    const done = await t.crawl();
    expect(done.lastSummary).toMatchObject({ listed: 4, added: 4 });
    expect(await t.byUrl('/y1')).toMatchObject({ status: 'ready' });
  });

  it('keeps every page, and names the sitemap, when one of several sitemaps cannot be read', async () => {
    const t = await arrange();
    routes.set('/a.xml', { body: sitemap(['/a']), type: 'application/xml' });
    routes.set('/b.xml', { body: sitemap(['/b']), type: 'application/xml' });
    routes.set('/a', { body: page('Page A', 'Alpha.') });
    routes.set('/b', { body: page('Page B', 'Bravo.') });
    await t.agent.put(`${t.base}/sitemap`).send({ urls: [`${origin}/a.xml`, `${origin}/b.xml`] }).expect(200);
    await t.crawl();

    routes.set('/b.xml', { status: 500, body: 'oops' });
    await t.agent.post(`${t.base}/sitemap/crawl`).send({ full: true }).expect(202);
    const failed = await t.crawl();
    expect(failed.lastError).toBe(`The sitemap ${origin}/b.xml answered HTTP 500.`);
    expect(await t.byUrl('/a')).toMatchObject({ status: 'ready' });
    expect(await t.byUrl('/b')).toMatchObject({ status: 'ready' });

    // A sitemap with no page on its own site is named too, even when another sitemap has pages.
    routes.set('/b.xml', { body: sitemap(['https://new-home.example/b']), type: 'application/xml' });
    await t.agent.post(`${t.base}/sitemap/crawl`).send({ full: true }).expect(202);
    const elsewhere = await t.crawl();
    expect(elsewhere.lastError).toBe(
      `The sitemap ${origin}/b.xml lists no pages on its own site (localhost). Its pages are on new-home.example: use that site's sitemap instead.`,
    );
    expect(await t.byUrl('/b')).toMatchObject({ status: 'ready' });
  });

  it('keeps every page when the sitemap cannot be read', async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', { body: sitemap(['/returns']), type: 'application/xml' });
    routes.set('/returns', { body: page('Returns policy', 'Used tents are refunded at 80%.') });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
    await t.crawl();

    routes.set('/sitemap.xml', { status: 500, body: 'oops' });
    await t.agent.post(`${t.base}/sitemap/crawl`).send({ full: true }).expect(202);
    const failed = await t.crawl();
    expect(failed.status).toBe('idle');
    expect(failed.lastError).toMatch(/500/);
    expect(await t.byUrl('/returns')).toMatchObject({ status: 'ready' });
  });

  it("says where the pages are when a sitemap lists only another site's pages", async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', { body: sitemap(['https://new-home.example/a', 'https://new-home.example/b']), type: 'application/xml' });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
    const done = await t.crawl();
    expect(done.lastError).toBe(
      "The sitemap lists no pages on its own site (localhost). Its pages are on new-home.example: use that site's sitemap instead.",
    );
    expect(await t.docs()).toEqual([]);
  });

  it('refuses private addresses, for the sitemap and for a redirect', async () => {
    const t = await arrange();
    const bad = await t.agent.put(`${t.base}/sitemap`).send({ url: 'http://10.0.0.7/sitemap.xml' }).expect(400);
    expect(bad.body.error.message).toMatch(/address/i);

    routes.set('/sitemap.xml', { body: sitemap(['/moved']), type: 'application/xml' });
    routes.set('/moved', { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' }, body: '' });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
    await t.crawl();
    const moved = (await t.byUrl('/moved'))!;
    expect(moved.status).toBe('failed');
    expect(moved.error).toMatch(/refused/i);
  });

  it('validates input, and only editors of the team may change the sitemap', async () => {
    const t = await arrange();
    const tables = await t.agent.post('/api/v1/knowledge-bases').send({ name: 'Orders', kind: 'tables' }).expect(201);
    const kind = await t.agent.put(`/api/v1/knowledge-bases/${tables.body.id}/sitemap`).send({ url: 'https://shop.example/sitemap.xml' }).expect(400);
    expect(kind.body.error.code).toBe('KB_KIND_MISMATCH');

    await t.agent.put(`${t.base}/sitemap`).send({ url: 'ftp://shop.example/sitemap.xml' }).expect(400);
    await t.agent.put(`${t.base}/sitemap`).send({ url: 'https://shop.example/sitemap.xml', maxPages: 1001 }).expect(400);
    await t.agent.put(`${t.base}/sitemap`).send({ url: 'https://shop.example/sitemap.xml', refreshHours: 5 }).expect(400);
    await t.agent.put(`${t.base}/sitemap`).send({}).expect(400);
    await t.agent.put(`${t.base}/sitemap`).send({ urls: [] }).expect(400);
    const both = await t.agent.put(`${t.base}/sitemap`).send({ url: 'https://shop.example/a.xml', urls: ['https://shop.example/b.xml'] }).expect(400);
    expect(both.body.error.message).toMatch(/url or urls/i);
    const dup = await t.agent.put(`${t.base}/sitemap`).send({ urls: ['https://shop.example/a.xml', ' https://shop.example/a.xml'] }).expect(400);
    expect(dup.body.error.message).toMatch(/twice/i);
    const many = Array.from({ length: 11 }, (_, i) => `https://shop.example/s${i}.xml`);
    await t.agent.put(`${t.base}/sitemap`).send({ urls: many }).expect(400);
    await t.agent.put(`${t.base}/sitemap`).send({ urls: ['https://shop.example/a.xml', 'http://10.0.0.7/b.xml'] }).expect(400);
    await t.agent.post(`${t.base}/sitemap/crawl`).send({}).expect(404);
    await t.agent.post(`${t.base}/documents`).send({ sourceUrl: 'not a url', text: 'x' }).expect(400);

    const viewer = await addUserToTeam(app, t.teamId, 'viewer');
    await request(app).put(`${t.base}/sitemap`).set(authHeaders(viewer)).send({ url: 'https://shop.example/sitemap.xml' }).expect(403);

    const other = await authedAgent(app);
    await other.agent.put(`${t.base}/sitemap`).send({ url: 'https://shop.example/sitemap.xml' }).expect(404);
    await other.agent.get(`${t.base}/sitemap`).expect(404);
  });

  it('queues the bases whose refresh is due, and a crawl left running by a dead worker', async () => {
    const t = await arrange();
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
    const make = async (data: { refreshHours: number | null; status?: 'idle' | 'running' | 'queued'; finishedAt?: Date; startedAt?: Date; requestedAt?: Date }) => {
      const kb = await prisma.knowledgeBase.create({ data: { teamId: t.teamId, name: `kb ${Math.random()}`, kind: 'documents', dimensions: 32 } });
      return prisma.knowledgeSitemap.create({ data: { teamId: t.teamId, knowledgeBaseId: kb.id, urls: ['https://shop.example/sitemap.xml'], ...data } });
    };
    const due = await make({ refreshHours: 24, finishedAt: hoursAgo(25) });
    const notYet = await make({ refreshHours: 24, finishedAt: hoursAgo(2) });
    const manual = await make({ refreshHours: null, finishedAt: hoursAgo(500) });
    const stuck = await make({ refreshHours: null, status: 'running', startedAt: hoursAgo(3), requestedAt: hoursAgo(3) });
    const lost = await make({ refreshHours: null, status: 'queued', requestedAt: hoursAgo(3) });
    const busy = await make({ refreshHours: 24, status: 'running', startedAt: hoursAgo(0.5), finishedAt: hoursAgo(30) });

    await queueDueCrawls(new Date());
    const status = async (id: string) => (await prisma.knowledgeSitemap.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(due.id)).toBe('queued');
    expect(await status(notYet.id)).toBe('idle');
    expect(await status(manual.id)).toBe('idle');
    expect(await status(stuck.id)).toBe('queued');
    expect(await status(lost.id)).toBe('queued');
    expect(await status(busy.id)).toBe('running');
  });

  it('deleting the knowledge base removes its sitemap, so the due check never crawls it again', async () => {
    const t = await arrange();
    await t.agent.put(`${t.base}/sitemap`).send({ url: 'https://shop.example/sitemap.xml', refreshHours: 24 }).expect(200);
    const sm = await prisma.knowledgeSitemap.findUniqueOrThrow({ where: { knowledgeBaseId: t.kbId } });
    // Its last crawl ended long ago, so a refresh would be due.
    await prisma.knowledgeSitemap.update({ where: { id: sm.id }, data: { status: 'idle', finishedAt: new Date(Date.now() - 48 * 3_600_000) } });

    await t.agent.delete(t.base).expect(204);
    await queueDueCrawls(new Date());
    // Gone, not `queued` for a crawl of a base nobody can see.
    expect(await prisma.knowledgeSitemap.findUnique({ where: { id: sm.id }, select: { status: true } })).toBeNull();
  });

  it('a page a dead crawl left pending is fetched and queued again by the next crawl', async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', { body: sitemap([{ path: '/a', lastmod: '2026-11-01' }]), type: 'application/xml' });
    routes.set('/a', { body: page('Page A', 'Alpha text.') });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
    // What a crawl killed between storing a page and queueing it leaves: a `pending` page with
    // no ingest job, last touched an hour ago. The due check re-queues such a crawl as a refresh.
    const sm = await prisma.knowledgeSitemap.findUniqueOrThrow({ where: { knowledgeBaseId: t.kbId } });
    await prisma.knowledgeSitemap.update({ where: { id: sm.id }, data: { fullRequested: false } });
    const left = await prisma.knowledgeDocument.create({
      data: {
        teamId: t.teamId,
        knowledgeBaseId: t.kbId,
        source: 'sitemap',
        sourceUrl: `${origin}/a`,
        filename: 'Page A',
        mimeType: 'text/markdown',
        sizeBytes: 8,
        text: '# Page A',
        contentHash: 'left-by-a-dead-crawl',
        status: 'pending',
        sitemapLastmod: new Date('2026-11-01'),
      },
    });
    await prisma.$executeRaw`UPDATE knowledge_documents SET updated_at = now() - interval '1 hour' WHERE id = ${left.id}::uuid`;

    await processKbCrawl({ teamId: t.teamId, sitemapId: sm.id });
    const after = await prisma.knowledgeSitemap.findUniqueOrThrow({ where: { id: sm.id } });
    expect(after.lastSummary).toMatchObject({ listed: 1, updated: 1, skipped: 0 });
    expect(hits.get('/a')).toBe(1);
    const queued = await getKbIngestQueue().getJobs(['waiting', 'delayed', 'prioritized']);
    expect(queued.some((j) => j.data.documentId === left.id)).toBe(true);
    await processKbIngest({ teamId: t.teamId, documentId: left.id });
    expect(await t.byUrl('/a')).toMatchObject({ status: 'ready' });
  });

  it('deleting the sitemap during a crawl stops it, and the deleted pages do not come back', async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', { body: sitemap(['/p1', '/p2', '/p3', '/p4']), type: 'application/xml' });
    for (const p of ['/p1', '/p2', '/p3', '/p4']) routes.set(p, { body: page(`Page ${p}`, `Text of ${p}.`) });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
    // The team deletes the website while the crawler waits for its first page.
    routes.get('/p1')!.before = async () => {
      await t.agent.delete(`${t.base}/sitemap`).expect(204);
    };

    await t.crawl();
    expect(await t.docs()).toEqual([]);
    expect(await prisma.knowledgeSitemap.findFirst({ where: { knowledgeBaseId: t.kbId } })).toBeNull();
    // It stopped: the pages after the first two were never fetched.
    expect(hits.get('/p3')).toBeUndefined();
    expect(hits.get('/p4')).toBeUndefined();
  });

  it('a crawl stops at its time limit, keeps what it read, and says how many pages it did not reach', async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', { body: sitemap(['/a', '/b', '/c', '/d']), type: 'application/xml' });
    for (const p of ['/a', '/b', '/c', '/d']) routes.set(p, { body: page(`Page ${p}`, `Text of ${p}.`) });
    // A slow site: the first page takes longer than the whole (shortened) limit.
    routes.get('/a')!.before = () => new Promise((r) => setTimeout(r, 1200));
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);

    process.env.KB_CRAWL_TIME_BUDGET_SECONDS = '1';
    try {
      const done = await t.crawl();
      expect(done.status).toBe('idle');
      expect(done.lastSummary).toMatchObject({ listed: 4, added: 2 });
      expect(done.lastError).toMatch(/time limit.*2 of the 4 listed pages/);
    } finally {
      delete process.env.KB_CRAWL_TIME_BUDGET_SECONDS;
    }
    expect(hits.get('/c')).toBeUndefined();
    expect(hits.get('/d')).toBeUndefined();
    expect(await t.byUrl('/a')).toMatchObject({ status: 'ready' });

    // The next crawl, a refresh, reads the pages the first one did not reach.
    routes.get('/a')!.before = undefined;
    await t.agent.post(`${t.base}/sitemap/crawl`).send({}).expect(202);
    const next = await t.crawl();
    expect(next).toMatchObject({ lastError: null, lastSummary: expect.objectContaining({ added: 2, skipped: 2 }) });
  });

  it('a crawl asked for while one runs is run when it ends', async () => {
    const t = await arrange();
    routes.set('/sitemap.xml', { body: sitemap(['/a']), type: 'application/xml' });
    routes.set('/a', { body: page('Page A', 'Alpha.') });
    await t.agent.put(`${t.base}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
    const sm = await prisma.knowledgeSitemap.findUniqueOrThrow({ where: { knowledgeBaseId: t.kbId } });
    // A crawl started a second ago and is still running.
    const startedAt = new Date(Date.now() - 1000);
    await prisma.knowledgeSitemap.update({ where: { id: sm.id }, data: { status: 'running', startedAt, fullRequested: false } });

    const asked = await t.agent.post(`${t.base}/sitemap/crawl`).send({ full: true }).expect(202);
    expect(asked.body.status).toBe('running');

    // The running crawl ends, sees the newer request, and queues the next crawl as a full one.
    expect(await finishCrawl(sm.id, startedAt, { summary: null, error: null })).toBe(true);
    expect(await prisma.knowledgeSitemap.findUniqueOrThrow({ where: { id: sm.id } })).toMatchObject({ status: 'queued', fullRequested: true });
    const done = await t.crawl();
    expect(done).toMatchObject({ status: 'idle', lastSummary: expect.objectContaining({ added: 1 }) });
    expect(await finishCrawl(sm.id, new Date(), { summary: null, error: null })).toBe(false);
  });
});

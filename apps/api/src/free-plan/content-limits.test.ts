import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import prisma from '../shared/db/client';
import { createApp } from '../../app';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../test-utils';
import { processKbCrawl } from '../knowledge/website/crawl.processor';
import { markDocumentFailed, processKbIngest } from '../knowledge/ingest/ingest.processor';
import { shutdownSqlPool } from '../knowledge/tables';

const app = createApp();
let fake: FakeProvider;
let site: Server;
let origin = '';
const routes = new Map<string, { type: string; body: string; delayMs?: number }>();

const VARS = [
  'PLATFORM_OPENROUTER_API_KEY',
  'FREE_PLAN_BASE_URL',
  'FREE_PLAN_WEBSITE_PAGES',
  'FREE_PLAN_DOCUMENTS',
  'FREE_PLAN_PDF_PAGES',
  'FREE_PLAN_SPREADSHEET_FILES',
  'KB_CRAWL_TIME_BUDGET_SECONDS',
] as const;
let saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  fake = await startFakeProvider(); // also lets the SSRF guard reach loopback while it runs
  site = createServer((req, res) => {
    const r = routes.get(req.url ?? '/');
    if (!r) return void res.writeHead(404, { 'content-type': 'text/html' }).end('<html><body>Not found</body></html>');
    setTimeout(() => res.writeHead(200, { 'content-type': r.type }).end(r.body), r.delayMs ?? 0);
  });
  await new Promise<void>((resolve) => site.listen(0, resolve));
  origin = `http://localhost:${(site.address() as AddressInfo).port}`;
});
beforeEach(() => {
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
  await shutdownSqlPool();
  await prisma.$disconnect();
});

type Authed = Awaited<ReturnType<typeof authedAgent>>;

const filler = (t: string) => Array.from({ length: 12 }, (_, i) => `Sentence ${i} about ${t} explains one more detail a customer may ask about.`).join(' ');
const pageHtml = (t: string) => `<!doctype html><html><head><title>${t}</title></head><body><main><article><h1>${t}</h1><p>${filler(t)}</p></article></main></body></html>`;

/** A site with `n` pages and a sitemap listing them all. */
function serveSite(n: number): void {
  const paths = Array.from({ length: n }, (_, i) => `/p${i + 1}`);
  for (const p of paths) routes.set(p, { type: 'text/html; charset=utf-8', body: pageHtml(`Page ${p.slice(2)}`) });
  routes.set('/sitemap.xml', {
    type: 'application/xml',
    body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`,
  });
}

async function docsBase(a: Authed, name: string, embedModelId: string): Promise<string> {
  const res = await a.agent.post('/api/v1/knowledge-bases').send({ name, embeddingModelId: embedModelId, chunkSize: 200, chunkOverlap: 0 }).expect(201);
  return res.body.id as string;
}

async function tablesBase(a: Authed): Promise<string> {
  return (await a.agent.post('/api/v1/knowledge-bases').send({ kind: 'tables', name: 'Sales', description: 'Sales tables' }).expect(201)).body.id as string;
}

/**
 * A signed-in team and the embedding model a team on its plan uses: the free plan's own
 * `free-embedding` while the platform key is set (an embedding call on a key of the team's own
 * would verify that key and lift the limits), else a fake model on the team's own key.
 */
async function arrange() {
  const a = await authedAgent(app);
  const free = await prisma.gatewayModel.findFirst({ where: { teamId: a.teamId, managed: true, kind: 'embedding' } });
  const embedModelId = free ? free.id : (await registerFakeModels(a.agent, fake)).embedModelId;
  return { ...a, embedModelId };
}

/** Saves the sitemap, runs the crawl the API queued, and returns the sitemap as the API shows it. */
async function crawl(a: Authed, kbId: string, again = false) {
  if (again) await a.agent.post(`/api/v1/knowledge-bases/${kbId}/sitemap/crawl`).send({ full: true }).expect(202);
  else await a.agent.put(`/api/v1/knowledge-bases/${kbId}/sitemap`).send({ url: `${origin}/sitemap.xml` }).expect(200);
  const sm = await prisma.knowledgeSitemap.findUniqueOrThrow({ where: { knowledgeBaseId: kbId } });
  await processKbCrawl({ teamId: a.teamId, sitemapId: sm.id });
  return (await a.agent.get(`/api/v1/knowledge-bases/${kbId}/sitemap`).expect(200)).body;
}

/** Runs the ingest jobs a crawl or push queued for the base. */
async function ingestPending(a: Authed, kbId: string): Promise<void> {
  for (const d of await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId: kbId, status: 'pending' } })) {
    await processKbIngest({ teamId: a.teamId, documentId: d.id });
  }
}

/**
 * A base holding a crawled page that failed (no chunks, so it holds no allowance) and one pushed
 * page, indexed: one page used.
 */
async function failedPageAndOnePushed(a: Authed & { embedModelId: string }) {
  routes.set('/sitemap.xml', {
    type: 'application/xml',
    body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/gone</loc></url></urlset>`,
  });
  const kbId = await docsBase(a, 'Site A', a.embedModelId);
  await crawl(a, kbId);
  const failed = await prisma.knowledgeDocument.findFirstOrThrow({ where: { knowledgeBaseId: kbId, status: 'failed' } });
  await a.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ sourceUrl: `${origin}/pushed`, text: filler('pushed') }).expect(201);
  await ingestPending(a, kbId);
  expect((await a.agent.get('/api/v1/plan').expect(200)).body.usage.websitePages).toBe(1);
  return { kbId, failedId: failed.id };
}

const pageCount = (kbId: string) => prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } });

/** Marks a connection of the team's own as verified, the way a working key is. */
async function giveOwnKey(a: Authed): Promise<void> {
  const conn = await a.agent.post('/api/v1/gateway/connections').send({ provider: 'openai', label: 'Mine', apiKey: 'sk-test-abcdAB12', config: {} }).expect(201);
  await prisma.providerConnection.update({ where: { id: conn.body.id }, data: { verifiedAt: new Date() } });
}

function upload(a: Authed, kbId: string, files: Array<{ buffer: Buffer; filename: string }>) {
  let req = a.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`);
  for (const f of files) req = req.attach('files', f.buffer, { filename: f.filename });
  return req;
}

const txt = (name: string) => ({ buffer: Buffer.from(`Notes in ${name}. ${filler(name)}`), filename: name });

/** A PDF with `pages` pages, each holding a line of text. */
function pdfWithPages(pages: number): Buffer {
  const objects: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const kids: number[] = [];
  for (let i = 0; i < pages; i++) {
    const pageId = 3 + i * 2;
    kids.push(pageId);
    const stream = `BT /F1 24 Tf 72 700 Td (Page ${i + 1} text) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageId + 1} 0 R /Resources << /Font << /F1 ${3 + pages * 2} 0 R >> >> >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${pages} >>`;
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function twoSheetWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Orders').addRows([['id', 'amount'], [1, 5]]);
  wb.addWorksheet('Customers').addRows([['id', 'name'], [1, 'Alice']]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('free plan: content limits', () => {
  it('crawl stops at the team allowance across two bases', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '3';
    serveSite(5);
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);
    const b = await docsBase(t, 'Site B', t.embedModelId);

    const first = await crawl(t, a);
    expect(await pageCount(a)).toBe(3);
    expect(first.limitedBy).toBe('free_plan');

    const second = await crawl(t, b);
    expect(await pageCount(b)).toBe(0);
    expect(second.limitedBy).toBe('free_plan');
    const plan = (await t.agent.get('/api/v1/plan').expect(200)).body;
    expect(plan.usage.websitePages).toBe(3);
  });

  it('nothing indexed is removed when the limit drops', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '3';
    serveSite(5);
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);
    await crawl(t, a);
    expect(await pageCount(a)).toBe(3);

    process.env.FREE_PLAN_WEBSITE_PAGES = '1';
    const again = await crawl(t, a, true);
    expect(await pageCount(a)).toBe(3);
    expect(again.limitedBy).toBe('free_plan');
  });

  it('failed pages, a PDF over the page cap included, do not count against the allowance', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '4';
    process.env.FREE_PLAN_PDF_PAGES = '1';
    serveSite(2);
    routes.set('/big.pdf', { type: 'application/pdf', body: pdfWithPages(2).toString('latin1') });
    routes.set('/sitemap.xml', {
      type: 'application/xml',
      body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/p1', '/p2', '/gone', '/big.pdf'].map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`,
    });
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);

    const first = await crawl(t, a);
    expect(first.lastSummary).toMatchObject({ failed: 2 });
    const statuses = await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId: a }, select: { sourceUrl: true, status: true } });
    expect(statuses.filter((d) => d.status === 'failed').map((d) => d.sourceUrl).sort()).toEqual([`${origin}/big.pdf`, `${origin}/gone`]);
    expect((await t.agent.get('/api/v1/plan').expect(200)).body.usage.websitePages).toBe(2);

    // The failed pages held no allowance, so reading them again takes the two free slots; the
    // two new pages wait, and the team ends at its limit, not past it.
    serveSite(4);
    routes.set('/sitemap.xml', {
      type: 'application/xml',
      body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/p1', '/p2', '/gone', '/big.pdf', '/p3', '/p4'].map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`,
    });
    process.env.FREE_PLAN_PDF_PAGES = '5';
    routes.set('/gone', { type: 'text/html; charset=utf-8', body: pageHtml('Back again') });
    const second = await crawl(t, a, true);
    expect(second.limitedBy).toBe('free_plan');
    expect((await t.agent.get('/api/v1/plan').expect(200)).body.usage.websitePages).toBe(4);
  });

  it('reprocessing a failed page needs allowance, since the failed page held none', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '1';
    routes.set('/sitemap.xml', {
      type: 'application/xml',
      body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/gone</loc></url></urlset>`,
    });
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);
    await crawl(t, a);
    const failed = await prisma.knowledgeDocument.findFirstOrThrow({ where: { knowledgeBaseId: a, status: 'failed' } });
    await t.agent.post(`/api/v1/knowledge-bases/${a}/documents`).send({ sourceUrl: `${origin}/pushed`, text: filler('pushed') }).expect(201);

    const refused = await t.agent.post(`/api/v1/knowledge-bases/${a}/documents/${failed.id}/reprocess`).expect(403);
    expect(refused.body.error).toMatchObject({ code: 'FREE_PLAN_LIMIT', message: '1 of 1 page used on the free embedding model. Move this knowledge base to your own key, or create one on your own embedding model, to add more.' });
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: failed.id } })).status).toBe('failed');
  });

  it('with FREE_PLAN_WEBSITE_PAGES=0 no page is allowed, and the refusal says so', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '0';
    serveSite(2);
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);

    const sitemap = await crawl(t, a);
    expect(sitemap.limitedBy).toBe('free_plan');
    expect(await pageCount(a)).toBe(0);
    const pushed = await t.agent.post(`/api/v1/knowledge-bases/${a}/documents`).send({ sourceUrl: `${origin}/one`, text: filler('one') }).expect(403);
    expect(pushed.body.error).toMatchObject({ code: 'FREE_PLAN_LIMIT', message: '0 of 0 pages used on the free embedding model. Move this knowledge base to your own key, or create one on your own embedding model, to add more.' });
  });

  it('with FREE_PLAN_WEBSITE_PAGES=unlimited the crawl has no cap', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = 'unlimited';
    serveSite(6);
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);

    const sitemap = await crawl(t, a);
    expect(sitemap.limitedBy).toBeNull();
    expect(await pageCount(a)).toBe(6);
    await t.agent.post(`/api/v1/knowledge-bases/${a}/documents`).send({ sourceUrl: `${origin}/extra`, text: filler('extra') }).expect(201);
    const plan = (await t.agent.get('/api/v1/plan').expect(200)).body;
    expect(plan.plan).toBe('free');
    expect(plan.usage.websitePages).toBe(7);
  });

  it('a PDF over the page cap uses no crawl slot: a later new page is read, and the crawl is not limited', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '2';
    process.env.FREE_PLAN_PDF_PAGES = '1';
    serveSite(2);
    routes.set('/big.pdf', { type: 'application/pdf', body: pdfWithPages(2).toString('latin1') });
    routes.set('/sitemap.xml', {
      type: 'application/xml',
      body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/big.pdf', '/p1', '/p2'].map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`,
    });
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);

    const sitemap = await crawl(t, a);
    const docs = await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId: a }, select: { sourceUrl: true, status: true } });
    expect(docs.filter((d) => d.status !== 'failed').map((d) => d.sourceUrl).sort()).toEqual([`${origin}/p1`, `${origin}/p2`]);
    expect(sitemap.limitedBy).toBeNull();
    expect((await t.agent.get('/api/v1/plan').expect(200)).body.usage.websitePages).toBe(2);
  });

  it('a page that fails a refresh keeps its chunks, so it keeps counting and is read again freely', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '1';
    serveSite(1);
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);
    await crawl(t, a);
    await ingestPending(t, a);
    const page = await prisma.knowledgeDocument.findFirstOrThrow({ where: { knowledgeBaseId: a } });
    expect(await prisma.knowledgeChunk.count({ where: { documentId: page.id } })).toBeGreaterThan(0);

    routes.delete('/p1'); // the refresh now gets a 404
    await crawl(t, a, true);
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: page.id } })).status).toBe('failed');
    expect((await t.agent.get('/api/v1/plan').expect(200)).body.usage.websitePages).toBe(1);
    // Another page cannot take its place.
    await t.agent.post(`/api/v1/knowledge-bases/${a}/documents`).send({ sourceUrl: `${origin}/other`, text: filler('other') }).expect(403);
    // It is reprocessed without new allowance.
    await t.agent.post(`/api/v1/knowledge-bases/${a}/documents/${page.id}/reprocess`).expect(200);
  });

  it('a push to a failed page with no chunks takes allowance', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '1';
    const t = await arrange();
    const a = await failedPageAndOnePushed(t);

    const refused = await t.agent.post(`/api/v1/knowledge-bases/${a.kbId}/documents`).send({ sourceUrl: `${origin}/gone`, text: filler('gone') }).expect(403);
    expect(refused.body.error.code).toBe('FREE_PLAN_LIMIT');
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: a.failedId } })).status).toBe('failed');
  });

  it('a chunk-settings change requeues a failed page with no chunks only while allowance remains', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '1';
    const t = await arrange();
    const a = await failedPageAndOnePushed(t);

    const patched = await t.agent.patch(`/api/v1/knowledge-bases/${a.kbId}`).send({ chunkSize: 300 }).expect(200);
    expect(patched.body.reingesting).toBe(1);
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: a.failedId } })).status).toBe('failed');
    expect((await t.agent.get('/api/v1/plan').expect(200)).body.usage.websitePages).toBe(1);

    process.env.FREE_PLAN_WEBSITE_PAGES = '2';
    await ingestPending(t, a.kbId);
    const again = await t.agent.patch(`/api/v1/knowledge-bases/${a.kbId}`).send({ chunkSize: 400 }).expect(200);
    expect(again.body.reingesting).toBe(2);
  });

  it('new text for a failed document with no chunks takes allowance', async () => {
    process.env.FREE_PLAN_DOCUMENTS = '1';
    const t = await arrange();
    const a = await docsBase(t, 'Docs', t.embedModelId);
    const first = (await t.agent.post(`/api/v1/knowledge-bases/${a}/documents`).send({ filename: 'one.md', text: filler('one') }).expect(201)).body.data[0].id as string;
    // The provider fails every attempt, so the worker's failed handler marks it failed with no chunks.
    fake.onEmbed(() => null);
    await expect(processKbIngest({ teamId: t.teamId, documentId: first })).rejects.toThrow();
    await markDocumentFailed(t.teamId, first, 'Provider error (500)');
    fake.reset();
    expect(await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: first } })).toMatchObject({ status: 'failed', chunkCount: 0 });
    await upload(t, a, [txt('two.txt')]).expect(201);
    expect((await t.agent.get('/api/v1/plan').expect(200)).body.usage.documents).toBe(1);

    const refused = await t.agent.patch(`/api/v1/knowledge-bases/${a}/documents/${first}`).send({ text: filler('one again') }).expect(403);
    expect(refused.body.error.code).toBe('FREE_PLAN_LIMIT');
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: first } })).status).toBe('failed');
    expect((await t.agent.get('/api/v1/plan').expect(200)).body.usage.documents).toBe(1);
  });

  it('at the time limit, pages left out for the allowance are not counted as not reached', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '1';
    process.env.KB_CRAWL_TIME_BUDGET_SECONDS = '1';
    serveSite(5);
    routes.get('/p1')!.delayMs = 1200; // the first page outlasts the whole (shortened) limit
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);

    const sitemap = await crawl(t, a);
    expect(await pageCount(a)).toBe(1);
    expect(sitemap.limitedBy).toBe('free_plan');
    expect(sitemap.lastSummary).toMatchObject({ listed: 1 });
    // The other four pages could not have been read on the free plan, so none counts as not reached.
    expect(sitemap.lastError).toBeNull();
  });

  it('a crawl under the limit is not marked as limited', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '10';
    serveSite(2);
    const t = await arrange();
    const a = await docsBase(t, 'Site A', t.embedModelId);
    const sitemap = await crawl(t, a);
    expect(await pageCount(a)).toBe(2);
    expect(sitemap.limitedBy).toBeNull();
  });

  it('pages sent through the API count as website pages', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '1';
    const t = await arrange();
    const a = await docsBase(t, 'Pushed', t.embedModelId);
    const push = (path: string) => t.agent.post(`/api/v1/knowledge-bases/${a}/documents`).send({ sourceUrl: `${origin}${path}`, text: filler(path) });
    await push('/one').expect(201);
    const refused = await push('/two').expect(403);
    expect(refused.body.error).toMatchObject({ code: 'FREE_PLAN_LIMIT', message: '1 of 1 page used on the free embedding model. Move this knowledge base to your own key, or create one on your own embedding model, to add more.' });
    expect(await pageCount(a)).toBe(1);
  });

  it('upload over the documents limit is refused', async () => {
    process.env.FREE_PLAN_DOCUMENTS = '1';
    const t = await arrange();
    const a = await docsBase(t, 'Docs', t.embedModelId);
    const res = await upload(t, a, [txt('one.txt'), txt('two.txt')]).expect(403);
    expect(res.body.error).toMatchObject({ code: 'FREE_PLAN_LIMIT', message: '0 of 1 document used on the free embedding model. Move this knowledge base to your own key, or create one on your own embedding model, to add more.' });
    expect(await pageCount(a)).toBe(0);

    await upload(t, a, [txt('one.txt')]).expect(201);
    const next = await upload(t, a, [txt('two.txt')]).expect(403);
    expect(next.body.error.message).toBe('1 of 1 document used on the free embedding model. Move this knowledge base to your own key, or create one on your own embedding model, to add more.');
    expect(await pageCount(a)).toBe(1);
  });

  it('a PDF over the free page cap is refused', async () => {
    process.env.FREE_PLAN_PDF_PAGES = '1';
    const t = await arrange();
    const a = await docsBase(t, 'Docs', t.embedModelId);
    const refused = await upload(t, a, [{ buffer: pdfWithPages(2), filename: 'two.pdf' }]).expect(403);
    expect(refused.body.error.code).toBe('FREE_PLAN_LIMIT');
    expect(refused.body.error.message).toMatch(/it has 2 pages; at most 1 can be read/);
    expect(await pageCount(a)).toBe(0);
    await upload(t, a, [{ buffer: pdfWithPages(1), filename: 'one.pdf' }]).expect(201);
  });

  it('with an own key, a PDF over the cap in a base on the free model is refused, and the message names the free embedding model', async () => {
    process.env.FREE_PLAN_PDF_PAGES = '1';
    const t = await arrange();
    await giveOwnKey(t);
    const a = await docsBase(t, 'Docs', t.embedModelId);
    const refused = await upload(t, a, [{ buffer: pdfWithPages(2), filename: 'two.pdf' }]).expect(403);
    expect(refused.body.error.code).toBe('FREE_PLAN_LIMIT');
    expect(refused.body.error.message).toContain('free embedding model');
    expect(refused.body.error.message).not.toContain('Connect your own provider key');
  });

  it('an XLSX with two sheets counts as two tables', async () => {
    process.env.FREE_PLAN_SPREADSHEET_FILES = '1';
    const t = await arrange();
    const kb = await tablesBase(t);
    const res = await upload(t, kb, [{ buffer: await twoSheetWorkbook(), filename: 'book.xlsx' }]).expect(403);
    expect(res.body.error).toMatchObject({ code: 'FREE_PLAN_LIMIT', message: '0 of 1 table used on the free plan. Connect your own provider key to add more.' });
    expect(await pageCount(kb)).toBe(0);
  });

  it('the total spreadsheet size is limited', async () => {
    process.env.FREE_PLAN_SPREADSHEET_MB = '1';
    try {
      const t = await arrange();
      const kb = await tablesBase(t);
      const big = 'id,txt\n' + ('1,' + 'x'.repeat(998) + '\n').repeat(1100);
      const res = await upload(t, kb, [{ buffer: Buffer.from(big), filename: 'big.csv' }]).expect(403);
      expect(res.body.error).toMatchObject({ code: 'FREE_PLAN_LIMIT', message: expect.stringContaining('of 1.0 MB used on the free plan') });
    } finally {
      delete process.env.FREE_PLAN_SPREADSHEET_MB;
    }
  });

  it('daily refresh is locked on the free plan', async () => {
    const t = await arrange();
    const a = await docsBase(t, 'Site', t.embedModelId);
    const res = await t.agent.put(`/api/v1/knowledge-bases/${a}/sitemap`).send({ url: `${origin}/sitemap.xml`, refreshHours: 24 }).expect(403);
    expect(res.body.error).toMatchObject({ code: 'FREE_PLAN_LOCKED', message: 'Daily refresh needs this knowledge base on your own embedding model.' });
    expect(await prisma.knowledgeSitemap.count({ where: { knowledgeBaseId: a } })).toBe(0);
  });

  it('weekly refresh is allowed', async () => {
    const t = await arrange();
    const a = await docsBase(t, 'Site', t.embedModelId);
    const res = await t.agent.put(`/api/v1/knowledge-bases/${a}/sitemap`).send({ url: `${origin}/sitemap.xml`, refreshHours: 168 }).expect(200);
    expect(res.body.refreshHours).toBe(168);
    await t.agent.put(`/api/v1/knowledge-bases/${a}/sitemap`).send({ url: `${origin}/sitemap.xml`, refreshHours: null }).expect(200);
  });

  it('with an own key, a base on the free model keeps the shared page limit, and a new free base draws from the same pool', async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '2';
    serveSite(3);
    const t = await arrange();
    await giveOwnKey(t);
    const a = await docsBase(t, 'Site A', t.embedModelId);
    const sitemap = await crawl(t, a);
    expect(await pageCount(a)).toBe(2);
    expect(sitemap.limitedBy).toBe('free_plan');

    const b = await docsBase(t, 'Site B', t.embedModelId);
    await crawl(t, b);
    expect(await pageCount(b)).toBe(0);
    const pushed = await t.agent.post(`/api/v1/knowledge-bases/${b}/documents`).send({ sourceUrl: `${origin}/pushed`, text: filler('pushed') }).expect(403);
    expect(pushed.body.error.code).toBe('FREE_PLAN_LIMIT');
    expect(pushed.body.error.message).toContain('free embedding model');

    const daily = await t.agent.put(`/api/v1/knowledge-bases/${a}/sitemap`).send({ url: `${origin}/sitemap.xml`, refreshHours: 24 }).expect(403);
    expect(daily.body.error.code).toBe('FREE_PLAN_LOCKED');
  });

  it("a base on the team's own embedding model has no page, document or PDF limit, and may refresh daily", async () => {
    process.env.FREE_PLAN_WEBSITE_PAGES = '1';
    process.env.FREE_PLAN_DOCUMENTS = '1';
    process.env.FREE_PLAN_PDF_PAGES = '1';
    serveSite(3);
    const t = await arrange();
    const own = (await registerFakeModels(t.agent, fake)).embedModelId;
    const a = await docsBase(t, 'Site A', own);
    const sitemap = await crawl(t, a);
    expect(await pageCount(a)).toBe(3);
    expect(sitemap.limitedBy).toBeNull();

    const docs = await docsBase(t, 'Docs', own);
    await upload(t, docs, [txt('one.txt'), txt('two.txt')]).expect(201);
    await upload(t, docs, [{ buffer: pdfWithPages(2), filename: 'two.pdf' }]).expect(201);

    const daily = await t.agent.put(`/api/v1/knowledge-bases/${a}/sitemap`).send({ url: `${origin}/sitemap.xml`, refreshHours: 24 }).expect(200);
    expect(daily.body.refreshHours).toBe(24);
    const usage = (await t.agent.get('/api/v1/plan').expect(200)).body.usage;
    expect(usage.websitePages).toBe(0);
    expect(usage.documents).toBe(0);
  });

  it('with an own key, spreadsheets are not limited', async () => {
    process.env.FREE_PLAN_SPREADSHEET_FILES = '1';
    const t = await arrange();
    await giveOwnKey(t);
    const kb = await tablesBase(t);
    await upload(t, kb, [{ buffer: await twoSheetWorkbook(), filename: 'book.xlsx' }]).expect(201);
  });

  it('GET /plan counts the bases on the free model, and each base says whether it is on it', async () => {
    const t = await arrange();
    const own = (await registerFakeModels(t.agent, fake)).embedModelId;
    const free = await docsBase(t, 'Free base', t.embedModelId);
    const mine = await docsBase(t, 'Own base', own);
    await tablesBase(t);
    expect((await t.agent.get('/api/v1/plan').expect(200)).body.basesOnFreeModel).toBe(1);
    expect((await t.agent.get(`/api/v1/knowledge-bases/${free}`).expect(200)).body.onFreeModel).toBe(true);
    expect((await t.agent.get(`/api/v1/knowledge-bases/${mine}`).expect(200)).body.onFreeModel).toBe(false);
  });

  it('with the platform key unset, nothing is limited', async () => {
    delete process.env.PLATFORM_OPENROUTER_API_KEY;
    process.env.FREE_PLAN_DOCUMENTS = '1';
    const t = await arrange();
    const docs = await docsBase(t, 'Docs', t.embedModelId);
    await upload(t, docs, [txt('one.txt'), txt('two.txt')]).expect(201);
    await t.agent.put(`/api/v1/knowledge-bases/${docs}/sitemap`).send({ url: `${origin}/sitemap.xml`, refreshHours: 24 }).expect(200);
  });
});

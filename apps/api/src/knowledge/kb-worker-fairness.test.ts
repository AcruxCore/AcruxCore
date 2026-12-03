import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Worker } from 'bullmq';
import { createApp } from '../../app';
import prisma from '../shared/db/client';
import { getQueuePrefix, getRedisConnection } from '../evaluations/queue';
import { authedAgent, registerFakeModels, startFakeProvider, wordVector, type FakeProvider } from '../test-utils';
import { getKbIngestQueue, KB_INGEST_QUEUE, kbIngestWorkerProcessor } from './ingest';
import { getKbCrawlQueue, KB_CRAWL_QUEUE, kbCrawlWorkerProcessor } from './website';

/*
 * The knowledge-base ingest and crawl queues are shared by every team. These tests run the
 * processors apps/worker runs, on real BullMQ workers at concurrency 2, and check that one
 * team's backlog of slow jobs does not hold another team's job back.
 */

const app = createApp();
let fake: FakeProvider;
let site: Server;
let origin = '';
/** How long each site path waits before answering, in ms. */
const pathDelayMs = new Map<string, number>();
const hits: Array<{ path: string; at: number }> = [];
const workers: Worker[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const words = (topic: string) =>
  Array.from({ length: 12 }, (_, i) => `Sentence ${i} about ${topic} explains one more detail a customer may ask about.`).join(' ');

beforeAll(async () => {
  fake = await startFakeProvider(); // also lets the SSRF guard reach loopback while it runs
  site = createServer((req, res) => {
    const path = req.url ?? '/';
    hits.push({ path, at: Date.now() });
    const answer = () => {
      if (path.endsWith('.xml')) {
        const pages = path === '/b.xml' ? ['/b-page'] : [`${path.slice(0, -4)}-1`, `${path.slice(0, -4)}-2`];
        res
          .writeHead(200, { 'content-type': 'application/xml' })
          .end(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`);
        return;
      }
      if (path === '/robots.txt') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' }).end(`<html><body><main><h1>${path}</h1><p>${words(path)}</p></main></body></html>`);
    };
    const delay = [...pathDelayMs].find(([prefix]) => path.startsWith(prefix))?.[1] ?? 0;
    setTimeout(answer, delay);
  });
  await new Promise<void>((resolve) => site.listen(0, resolve));
  origin = `http://localhost:${(site.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  fake.reset();
  pathDelayMs.clear();
  hits.length = 0;
  await Promise.all([getKbIngestQueue().obliterate({ force: true }), getKbCrawlQueue().obliterate({ force: true })]);
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.close(true)));
});

afterAll(async () => {
  await new Promise((r) => site.close(r));
  await fake.close();
});

/** A signed-in team with one documents base per name, on the fake embedding model. */
async function team(...names: string[]) {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kbIds: string[] = [];
  for (const name of names) {
    const kb = await authed.agent
      .post('/api/v1/knowledge-bases')
      .send({ name, embeddingModelId: models.embedModelId, chunkSize: 200, chunkOverlap: 0 })
      .expect(201);
    kbIds.push(kb.body.id as string);
  }
  return { ...authed, kbIds };
}

async function waitFor<T>(read: () => Promise<T> | T, done: (v: T) => boolean, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await sleep(25);
  }
}

describe('knowledge-base queues: per-team fairness', () => {
  it("one team's slow uploads do not hold another team's document back", async () => {
    const concurrency = 2;
    // Team A's documents embed slowly (a slow embedding endpoint of its own, say).
    fake.onEmbed(async (text) => {
      if (text.includes('Slowteam')) await sleep(1500);
      return wordVector(text);
    });
    const a = await team('A docs');
    for (let i = 0; i < 4; i++) {
      await a.agent.post(`/api/v1/knowledge-bases/${a.kbIds[0]}/documents`).send({ filename: `a${i}.md`, text: `Slowteam note ${i}.` }).expect(201);
    }
    const b = await team('B docs');

    const worker = new Worker(KB_INGEST_QUEUE, kbIngestWorkerProcessor(concurrency, { retryDelayMs: 300 }), {
      connection: getRedisConnection(),
      prefix: getQueuePrefix(),
      concurrency,
    });
    workers.push(worker);
    // Let team A's documents take the worker first.
    await waitFor(() => fake.embedRequests.filter((r) => r.input.some((t) => t.includes('Slowteam'))).length, (n) => n >= 1, 5000);
    await sleep(100);

    const pushedAt = Date.now();
    const pushed = await b.agent.post(`/api/v1/knowledge-bases/${b.kbIds[0]}/documents`).send({ filename: 'b.md', text: 'Team B note.' }).expect(201);
    const docId = pushed.body.data[0].id as string;
    const status = await waitFor(
      async () => (await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: docId } })).status,
      (s) => s === 'ready',
      8000,
    );
    expect(status).toBe('ready');
    // Two of team A's 1.5 s documents at a time would hold B back about 1.5 s.
    expect(Date.now() - pushedAt).toBeLessThan(800);
  });

  it("one team's slow website crawls do not hold another team's crawl back", async () => {
    const concurrency = 2;
    // Team A crawls two slow sites, one per base; team B one quick site.
    pathDelayMs.set('/a', 1500);
    const a = await team('A site 1', 'A site 2');
    const b = await team('B site');
    const worker = new Worker(KB_CRAWL_QUEUE, kbCrawlWorkerProcessor(concurrency, { retryDelayMs: 300 }), {
      connection: getRedisConnection(),
      prefix: getQueuePrefix(),
      concurrency,
    });
    workers.push(worker);

    await a.agent.put(`/api/v1/knowledge-bases/${a.kbIds[0]}/sitemap`).send({ url: `${origin}/a1.xml` }).expect(200);
    await a.agent.put(`/api/v1/knowledge-bases/${a.kbIds[1]}/sitemap`).send({ url: `${origin}/a2.xml` }).expect(200);
    // Let team A's crawls take the worker first.
    await waitFor(() => hits.filter((h) => h.path.startsWith('/a')).length, (n) => n >= 1, 5000);
    await sleep(100);

    const askedAt = Date.now();
    await b.agent.put(`/api/v1/knowledge-bases/${b.kbIds[0]}/sitemap`).send({ url: `${origin}/b.xml` }).expect(200);
    const done = await waitFor(
      async () => (await b.agent.get(`/api/v1/knowledge-bases/${b.kbIds[0]}/sitemap`).expect(200)).body,
      (s) => s.status === 'idle',
      15000,
    );
    expect(done).toMatchObject({ status: 'idle', lastSummary: expect.objectContaining({ added: 1 }) });
    // Team A's two crawls, each about 3 s of slow fetches, would hold B back for seconds.
    expect(Date.now() - askedAt).toBeLessThan(1000);
  });
});

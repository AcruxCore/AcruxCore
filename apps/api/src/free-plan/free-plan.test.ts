import request from 'supertest';
import { createApp } from '../../app';
import prisma from '../shared/db/client';
import { authedAgent, startFakeProvider, type FakeProvider } from '../test-utils';
import { shutdownSqlPool } from '../knowledge/tables';
import { assertFreePlanConfig, loadFreePlanConfig } from './free-plan.config';

const app = createApp();
let fake: FakeProvider;

/** Every env var the free plan reads; each test's changes are undone after it. */
const FREE_PLAN_VARS = [
  'PLATFORM_OPENROUTER_API_KEY',
  'FREE_PLAN_CHAT_MODEL',
  'FREE_PLAN_EMBEDDING_MODEL',
  'FREE_PLAN_ANSWERS_PER_MONTH',
  'FREE_PLAN_WEBSITE_PAGES',
  'FREE_PLAN_DOCUMENTS',
  'FREE_PLAN_PDF_PAGES',
  'FREE_PLAN_SPREADSHEET_FILES',
  'FREE_PLAN_SPREADSHEET_MB',
  'FREE_PLAN_BASE_URL',
] as const;
let saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => {
  saved = Object.fromEntries(FREE_PLAN_VARS.map((v) => [v, process.env[v]]));
  for (const v of FREE_PLAN_VARS) delete process.env[v];
});
afterEach(() => {
  for (const v of FREE_PLAN_VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});
afterAll(async () => {
  await fake.close();
  await shutdownSqlPool();
  await prisma.$disconnect();
});

/** Turns the free plan on, sending the platform key to the fake provider. */
/** The per-base limits every team has, whatever its plan: 1000 pages, 20 files of 10 MB, 5000 PDF pages, 20 tables, 50 MB. */
const BASE_LIMITS = {
  sitemapPages: 1000,
  filesPerUpload: 20,
  fileBytes: 10 * 1024 * 1024,
  pdfPages: 5000,
  tableFiles: 20,
  tablesBytes: 50 * 1024 * 1024,
};

function enableFreePlan(): void {
  process.env.PLATFORM_OPENROUTER_API_KEY = 'sk-or-platform-test';
  process.env.FREE_PLAN_BASE_URL = fake.baseUrl;
}

describe('free-plan settings', () => {
  it('reads defaults when only the key is set', () => {
    process.env.PLATFORM_OPENROUTER_API_KEY = 'sk-or-platform-test';
    expect(loadFreePlanConfig()).toEqual({
      apiKey: 'sk-or-platform-test',
      chatModel: 'deepseek/deepseek-v4-flash:floor',
      embeddingModel: 'openai/text-embedding-3-small',
      baseUrl: 'https://openrouter.ai/api/v1',
      limits: {
        answersPerMonth: 100,
        websitePages: 200,
        documents: 20,
        pdfPages: 50,
        spreadsheetFiles: 5,
        spreadsheetBytes: 5 * 1024 * 1024,
      },
    });
  });

  it('is off when the key is unset or blank', () => {
    expect(loadFreePlanConfig()).toBeNull();
    process.env.PLATFORM_OPENROUTER_API_KEY = '   ';
    expect(loadFreePlanConfig()).toBeNull();
  });

  it('reads a blank value, as Docker Compose passes `${VAR:-}`, as unset', () => {
    for (const v of FREE_PLAN_VARS) process.env[v] = '';
    expect(loadFreePlanConfig()).toBeNull();
    expect(() => assertFreePlanConfig()).not.toThrow();

    process.env.PLATFORM_OPENROUTER_API_KEY = 'sk-or-platform-test';
    expect(loadFreePlanConfig()).toEqual({
      apiKey: 'sk-or-platform-test',
      chatModel: 'deepseek/deepseek-v4-flash:floor',
      embeddingModel: 'openai/text-embedding-3-small',
      baseUrl: 'https://openrouter.ai/api/v1',
      limits: { answersPerMonth: 100, websitePages: 200, documents: 20, pdfPages: 50, spreadsheetFiles: 5, spreadsheetBytes: 5 * 1024 * 1024 },
    });
  });

  it('"unlimited" turns one limit off and 0 is kept', () => {
    process.env.PLATFORM_OPENROUTER_API_KEY = 'sk-or-platform-test';
    process.env.FREE_PLAN_DOCUMENTS = 'unlimited';
    process.env.FREE_PLAN_WEBSITE_PAGES = '0';
    process.env.FREE_PLAN_SPREADSHEET_MB = 'unlimited';
    const limits = loadFreePlanConfig()!.limits;
    expect(limits.documents).toBeNull();
    expect(limits.websitePages).toBe(0);
    expect(limits.spreadsheetBytes).toBeNull();
    expect(limits.answersPerMonth).toBe(100);
  });

  it('assertFreePlanConfig names the bad variable', () => {
    process.env.FREE_PLAN_DOCUMENTS = 'lots';
    expect(() => assertFreePlanConfig()).toThrow(/FREE_PLAN_DOCUMENTS/);
    process.env.FREE_PLAN_DOCUMENTS = '20';
    process.env.FREE_PLAN_SPREADSHEET_MB = '2.5';
    expect(() => assertFreePlanConfig()).toThrow(/FREE_PLAN_SPREADSHEET_MB/);
    process.env.FREE_PLAN_SPREADSHEET_MB = '-1';
    expect(() => assertFreePlanConfig()).toThrow(/FREE_PLAN_SPREADSHEET_MB/);
    delete process.env.FREE_PLAN_SPREADSHEET_MB;
    process.env.FREE_PLAN_BASE_URL = 'not a url';
    expect(() => assertFreePlanConfig()).toThrow(/FREE_PLAN_BASE_URL/);
    delete process.env.FREE_PLAN_BASE_URL;
    expect(() => assertFreePlanConfig()).not.toThrow();
  });
});

describe('GET /api/v1/plan', () => {
  it('GET /plan is "none" without the key', async () => {
    const { agent } = await authedAgent(app);
    const res = await agent.get('/api/v1/plan').expect(200);
    expect(res.body).toEqual({
      plan: 'none',
      limits: null,
      usage: { answersThisMonth: 0, websitePages: 0, documents: 0, spreadsheetFiles: 0, spreadsheetBytes: 0 },
      ownConnection: null,
      agentsOnFreeModel: 0,
      basesOnFreeModel: 0,
      baseLimits: BASE_LIMITS,
    });
  });

  it('GET /plan returns the limits that apply to every team, with and without the key', async () => {
    const { agent } = await authedAgent(app);
    const without = await agent.get('/api/v1/plan').expect(200);
    expect(without.body.plan).toBe('none');
    expect(without.body.baseLimits).toEqual(BASE_LIMITS);

    enableFreePlan();
    const withKey = await agent.get('/api/v1/plan').expect(200);
    expect(withKey.body.plan).toBe('free');
    expect(withKey.body.baseLimits).toEqual(BASE_LIMITS);
  });

  it('GET /plan is "free" for a new team and counts usage', async () => {
    enableFreePlan();
    const { agent, teamId } = await authedAgent(app);
    const fresh = await agent.get('/api/v1/plan').expect(200);
    expect(fresh.body).toMatchObject({
      plan: 'free',
      limits: { answersPerMonth: 100, websitePages: 200, documents: 20, pdfPages: 50, spreadsheetFiles: 5, spreadsheetBytes: 5 * 1024 * 1024 },
      usage: { answersThisMonth: 0, websitePages: 0, documents: 0, spreadsheetFiles: 0, spreadsheetBytes: 0 },
      ownConnection: null,
    });

    // One uploaded document, two website pages and one CSV table, each counted on its own line.
    // The base embeds on free-embedding, as a free team's does: an embedding call on a key of the
    // team's own would verify that key and take the team off the free plan.
    const freeEmbedding = await prisma.gatewayModel.findFirstOrThrow({ where: { teamId, managed: true, kind: 'embedding' } });
    const docs = await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Docs', embeddingModelId: freeEmbedding.id })
      .expect(201);
    await agent.post(`/api/v1/knowledge-bases/${docs.body.id}/documents`).send({ filename: 'faq.md', text: 'Hello' }).expect(201);
    for (const path of ['a', 'b']) {
      await agent
        .post(`/api/v1/knowledge-bases/${docs.body.id}/documents`)
        .send({ sourceUrl: `https://shop.example/${path}`, filename: path, text: `Page ${path}` })
        .expect(201);
    }
    const csv = 'id,name\n1,Alice\n';
    const tables = await agent.post('/api/v1/knowledge-bases').send({ name: 'Sheets', kind: 'tables' }).expect(201);
    await agent
      .post(`/api/v1/knowledge-bases/${tables.body.id}/documents`)
      .attach('files', Buffer.from(csv, 'utf8'), { filename: 'people.csv', contentType: 'text/csv' })
      .expect(201);

    const used = await agent.get('/api/v1/plan').expect(200);
    expect(used.body.plan).toBe('free');
    expect(used.body.usage).toEqual({
      answersThisMonth: 0,
      websitePages: 2,
      documents: 1,
      spreadsheetFiles: 1,
      spreadsheetBytes: Buffer.byteLength(csv),
    });
  });

  it('is "own_key" once a connection of the team\'s own is verified', async () => {
    enableFreePlan();
    const { agent } = await authedAgent(app);
    const conn = await agent
      .post('/api/v1/gateway/connections')
      .send({ provider: 'openai', label: 'Mine', apiKey: 'sk-test-abcdAB12', config: {} })
      .expect(201);
    // Verification on save arrives in a later task; mark it as a successful test call would.
    await prisma.providerConnection.update({ where: { id: conn.body.id }, data: { verifiedAt: new Date() } });

    const res = await agent.get('/api/v1/plan').expect(200);
    expect(res.body.plan).toBe('own_key');
    expect(res.body.ownConnection).toEqual({ id: conn.body.id, provider: 'openai', label: 'Mine' });
  });

  it('rejects an unauthenticated caller', async () => {
    await request(app).get('/api/v1/plan').expect(401);
  });
});

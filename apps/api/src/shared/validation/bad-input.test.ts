import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../db/client';
import { authHeaders, resetAuthTables, signupTestUserWithApiKey } from '../../test-utils';
import { MAX_PAGE } from './page-param';

const app = createApp();

beforeEach(async () => {
  await resetAuthTables();
});

afterAll(async () => {
  await resetAuthTables();
  await prisma.$disconnect();
});

/** Asserts the response is the API's ordinary 400, not a 500 from the database. */
function expectValidationError(res: request.Response, label: string): void {
  // The label travels into the failure message, so a red run names the route.
  expect({ label, status: res.status, code: res.body?.error?.code }).toEqual({
    label,
    status: 400,
    code: 'VALIDATION_ERROR',
  });
}

// A page number too large for Postgres' bigint (or Prisma's 64-bit `skip`) reached
// the query and came back as a 500. These are the routes a production probe hit,
// plus one nested list, which a probe with a random parent id cannot reach.
describe('page numbers past MAX_PAGE', () => {
  const HUGE = '999999999999999999999999';

  it('are refused with a 400 on every paginated list', async () => {
    const ctx = await signupTestUserWithApiKey(app);
    const prompt = await request(app)
      .post('/api/v1/prompts')
      .set(authHeaders(ctx))
      .send({ name: `paged-${Date.now()}` })
      .expect(201);

    const paths = [
      '/api/v1/traces',
      '/api/v1/sessions',
      '/api/v1/traces/feedback',
      '/api/v1/gateway/requests',
      '/api/v1/prompts',
      '/api/v1/tools',
      '/api/v1/runs',
      `/api/v1/prompts/${prompt.body.id}/versions`,
    ];
    for (const path of paths) {
      const res = await request(app)
        .get(`${path}?page=${HUGE}&limit=1`)
        .set('Authorization', `Bearer ${ctx.apiKey}`);
      expectValidationError(res, path);
    }
  });

  it('still serves the last allowed page', async () => {
    const ctx = await signupTestUserWithApiKey(app);
    const res = await request(app)
      .get(`/api/v1/traces?page=${MAX_PAGE}&limit=1`)
      .set('Authorization', `Bearer ${ctx.apiKey}`)
      .expect(200);
    expect(res.body.data).toEqual([]);
  });
});

// Postgres refuses U+0000 (and a lone UTF-16 surrogate) in any text or jsonb value,
// so one in a search box or a JSON field failed the whole query with a 500.
describe('text Postgres cannot store', () => {
  it('in a query string is refused with a 400', async () => {
    const ctx = await signupTestUserWithApiKey(app);
    const cases = [
      '/api/v1/traces?q=%00',
      '/api/v1/sessions?q=%00',
      '/api/v1/traces/feedback?q=%00',
      '/api/v1/prompts?search=%00',
      '/api/v1/tools?search=a%00b',
    ];
    for (const path of cases) {
      const res = await request(app).get(path).set('Authorization', `Bearer ${ctx.apiKey}`);
      expectValidationError(res, path);
    }
  });

  it('in a JSON body is refused with a 400 and writes nothing', async () => {
    const ctx = await signupTestUserWithApiKey(app);

    for (const body of [{ name: 'a\u0000b' }, { name: 'fine', description: 'half an emoji \ud83d' }]) {
      const res = await request(app).post('/api/v1/prompts').set(authHeaders(ctx)).send(body);
      expectValidationError(res, JSON.stringify(body));
    }
    expect(await prisma.prompt.count({ where: { teamId: ctx.teamId } })).toBe(0);

    const span = {
      spanId: 's1',
      name: 'chat',
      kind: 'llm',
      status: 'ok',
      startTime: new Date().toISOString(),
      endTime: new Date().toISOString(),
      input: 'hello',
      output: 'bad\u0000output',
    };
    const ingest = await request(app)
      .post('/api/v1/traces')
      .set('Authorization', `Bearer ${ctx.apiKey}`)
      .send({ traces: [{ name: 't', spans: [span] }] });
    expectValidationError(ingest, 'POST /api/v1/traces');
    expect(await prisma.trace.count({ where: { teamId: ctx.teamId } })).toBe(0);
  });

  it('in a deeply nested JSON body is refused with a 400, not a 500', async () => {
    // 5,000 levels is a 10 KB body. A recursive walk of it overflowed the stack.
    const ctx = await signupTestUserWithApiKey(app);
    const deep = '['.repeat(5000) + ']'.repeat(5000);
    const res = await request(app)
      .post('/api/v1/prompts')
      .set(authHeaders(ctx))
      .set('Content-Type', 'application/json')
      .send(deep);
    expectValidationError(res, 'POST /api/v1/prompts, 5,000 levels deep');

    // Trace ingest takes bodies up to 10 MB, so it allows far deeper nesting.
    const deeper = await request(app)
      .post('/api/v1/traces')
      .set('Authorization', `Bearer ${ctx.apiKey}`)
      .set('Content-Type', 'application/json')
      .send(`{"traces":${'['.repeat(200_000)}${']'.repeat(200_000)}}`);
    expectValidationError(deeper, 'POST /api/v1/traces, 200,000 levels deep');
  });

  it('is still accepted by render and preview, which store nothing', async () => {
    // Text pulled out of a PDF often holds a NUL. Rendering it into a prompt
    // writes nothing to the database, so there is nothing to refuse.
    const ctx = await signupTestUserWithApiKey(app);
    const bearer = { Authorization: `Bearer ${ctx.apiKey}` };
    const name = `render-nul-${Date.now()}`;
    const prompt = await request(app).post('/api/v1/prompts').set(bearer).send({ name }).expect(201);
    await request(app)
      .post(`/api/v1/prompts/${prompt.body.id}/versions`)
      .set(bearer)
      .send({ messages: [{ role: 'user', content: 'Summarise: {{ doc }}' }] })
      .expect(201);

    const rendered = await request(app)
      .post(`/api/v1/prompts/${name}/production/render`)
      .set(bearer)
      .send({ variables: { doc: 'page1\u0000page2' } });
    expect({ status: rendered.status, content: rendered.body.messages?.[0]?.content }).toEqual({
      status: 200,
      content: 'Summarise: page1\u0000page2',
    });

    const previewed = await request(app)
      .post(`/api/v1/prompts/${prompt.body.id}/preview`)
      .set(bearer)
      .send({ messages: [{ role: 'user', content: 'Summarise: {{ doc }}' }], variables: { doc: 'page1\u0000page2' } });
    expect(previewed.status).toBe(200);
  });

  it('does not touch ordinary text, emoji included', async () => {
    const ctx = await signupTestUserWithApiKey(app);
    await request(app)
      .post('/api/v1/prompts')
      .set(authHeaders(ctx))
      .send({ name: 'emoji-ok', description: 'whole emoji \u{1F600} is fine' })
      .expect(201);
    await request(app)
      .get('/api/v1/prompts?search=emoji')
      .set('Authorization', `Bearer ${ctx.apiKey}`)
      .expect(200);
  });
});

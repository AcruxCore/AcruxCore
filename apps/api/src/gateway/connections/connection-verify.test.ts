import { randomUUID } from 'node:crypto';
import prisma from '../../shared/db/client';
import { createApp } from '../../../app';
import { authedAgent, startFakeProvider, type FakeProvider } from '../../test-utils';
import { shutdownSqlPool } from '../../knowledge/tables';
import { processKbIngest } from '../../knowledge/ingest/ingest.processor';

const app = createApp();
let fake: FakeProvider;
let saved: string | undefined;

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => {
  fake.reset();
  saved = process.env.PLATFORM_OPENROUTER_API_KEY;
  process.env.PLATFORM_OPENROUTER_API_KEY = 'sk-or-platform-test';
  process.env.FREE_PLAN_BASE_URL = fake.baseUrl;
});
afterEach(() => {
  if (saved === undefined) delete process.env.PLATFORM_OPENROUTER_API_KEY;
  else process.env.PLATFORM_OPENROUTER_API_KEY = saved;
  delete process.env.FREE_PLAN_BASE_URL;
});
afterAll(async () => {
  await fake.close();
  await shutdownSqlPool();
  await prisma.$disconnect();
});

const REJECTED = { status: 401, body: { error: { message: 'Incorrect API key provided' } } };

type Agent = Awaited<ReturnType<typeof authedAgent>>['agent'];
const NO_MODEL = 'Add a model on this key, then test it again.';
/** The note when the connection has a model but its call answered neither a pass nor 401/403. */
const UNFINISHED = 'Could not finish the key test. The key will count after its first successful call.';

/** Registers a chat model on the connection, so the key can be proven by a call. */
async function addChatModel(agent: Agent, credentialId: string): Promise<string> {
  const model = await agent
    .post('/api/v1/gateway/models')
    .send({ kind: 'chat', publicName: `m-${randomUUID().slice(0, 8)}`, upstreamModel: 'fake-chat', credentialId, inputPricePerM: 1, outputPricePerM: 1 })
    .expect(201);
  return model.body.publicName as string;
}

function connectionBody(label = 'Mine') {
  return { provider: 'openai_compatible', label, apiKey: 'sk-mine-0000000AB12', config: { base_url: fake.baseUrl } };
}

/** Registers a model of `kind` on the connection and returns its id. */
async function addModel(agent: Agent, credentialId: string, kind: 'embedding' | 'rerank', upstreamModel: string): Promise<string> {
  const model = await agent
    .post('/api/v1/gateway/models')
    .send({ kind, publicName: `${kind}-${randomUUID().slice(0, 8)}`, upstreamModel, credentialId, inputPricePerM: 0.02, outputPricePerM: 0 })
    .expect(201);
  return model.body.id as string;
}

/** Waits for the connection's `verifiedAt`, written after the call that proved the key. */
async function verifiedAtOf(id: string): Promise<Date | null> {
  let verifiedAt: Date | null = null;
  for (let i = 0; i < 40 && !verifiedAt; i++) {
    verifiedAt = (await prisma.providerConnection.findUniqueOrThrow({ where: { id } })).verifiedAt;
    if (!verifiedAt) await new Promise((r) => setTimeout(r, 50));
  }
  return verifiedAt;
}

describe('testing a key when it is saved', () => {
  it('a key with only an embedding model is proven by one embedding call', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    await addModel(agent, conn.body.id, 'embedding', 'fake-embed');
    fake.reset();

    const res = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
    expect(res.body).toEqual({ verified: true, error: null, note: null });
    expect(fake.embedRequests.map((r) => r.model)).toEqual(['fake-embed']);
    expect(fake.chatRequests).toHaveLength(0);
  });

  it('a key with only a rerank model is proven by one rerank call', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    await addModel(agent, conn.body.id, 'rerank', 'fake-rerank');
    fake.reset();

    const res = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
    expect(res.body).toEqual({ verified: true, error: null, note: null });
    expect(fake.rerankRequests).toHaveLength(1);
  });

  it('a successful embedding call verifies an untested connection', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    const embeddingModelId = await addModel(agent, conn.body.id, 'embedding', 'fake-embed');
    expect(conn.body.verifiedAt).toBeNull();

    // Creating a base embeds one probe on the model.
    await agent.post('/api/v1/knowledge-bases').send({ name: `kb-${randomUUID().slice(0, 8)}`, embeddingModelId }).expect(201);

    expect(await verifiedAtOf(conn.body.id)).not.toBeNull();
  });

  it('a successful rerank call verifies an untested connection', async () => {
    const { agent, teamId } = await authedAgent(app);
    // The base embeds on the free model, so only the rerank call touches the new connection.
    const freeEmbedding = await prisma.gatewayModel.findFirstOrThrow({ where: { teamId, managed: true, kind: 'embedding' } });
    const kb = await agent.post('/api/v1/knowledge-bases').send({ name: `kb-${randomUUID().slice(0, 8)}`, embeddingModelId: freeEmbedding.id }).expect(201);
    await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).send({ filename: 'a.md', text: 'Refunds within 30 days.' }).expect(201);
    const doc = await prisma.knowledgeDocument.findFirstOrThrow({ where: { knowledgeBaseId: kb.body.id } });
    await processKbIngest({ teamId, documentId: doc.id });
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    const rerankModelId = await addModel(agent, conn.body.id, 'rerank', 'fake-rerank');

    await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/search`).send({ query: 'refund', rerankModelId }).expect(200);

    expect(fake.rerankRequests).toHaveLength(1);
    expect(await verifiedAtOf(conn.body.id)).not.toBeNull();
  });

  it('a key is verified by a call on its model, once the connection has one', async () => {
    const { agent } = await authedAgent(app);
    const res = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    expect(res.body.managed).toBe(false);
    expect(res.body.verifiedAt).toBeNull();
    // Nothing to test with yet: a neutral note, not a failure.
    expect(res.body.verifyError).toBeNull();
    expect(res.body.verifyNote).toBe(NO_MODEL);

    await addChatModel(agent, res.body.id);
    const ok = await agent.post(`/api/v1/gateway/connections/${res.body.id}/verify`).expect(200);
    expect(ok.body).toEqual({ verified: true, error: null, note: null });
    expect(fake.chatRequests.at(-1)?.model).toBe('fake-chat');
    // The check asks for one output token: the cheapest call that proves the key.
    expect(fake.chatRequests.at(-1)?.max_tokens).toBe(1);

    const got = await agent.get(`/api/v1/gateway/connections/${res.body.id}`).expect(200);
    expect(new Date(got.body.verifiedAt).getTime()).toBeGreaterThan(0);
    expect(got.body.verifyError).toBeNull();
    const plan = await agent.get('/api/v1/plan').expect(200);
    expect(plan.body.plan).toBe('own_key');
  });

  it('a public model list does not verify a key: with no chat model it stays unverified', async () => {
    // The fake lists models for any bearer, like a host whose list needs no key.
    const { agent } = await authedAgent(app);
    const res = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    expect(res.body.verifiedAt).toBeNull();
    expect(res.body.verifyError).toBeNull();
    expect(res.body.verifyNote).toBe(NO_MODEL);
    const again = await agent.post(`/api/v1/gateway/connections/${res.body.id}/verify`).expect(200);
    expect(again.body).toEqual({ verified: false, error: null, note: NO_MODEL });
    const plan = await agent.get('/api/v1/plan').expect(200);
    expect(plan.body.plan).toBe('free');
  });

  it('a key the provider rejects is saved but not verified, and the team stays on the free plan', async () => {
    fake.onChat(() => ({ status: 401, body: { error: { message: 'Incorrect API key provided' } } }));
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    await addChatModel(agent, conn.body.id);
    const res = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
    expect(res.body.verified).toBe(false);
    expect(res.body.error).toContain('401');

    const listed = await agent.get('/api/v1/gateway/connections').expect(200);
    const mine = listed.body.find((c: { id: string }) => c.id === conn.body.id);
    expect(mine.verifiedAt).toBeNull();
    expect(mine.verifyError).toBeNull();
    const plan = await agent.get('/api/v1/plan').expect(200);
    expect(plan.body.plan).toBe('free');
  });

  it('a probe answered with a status other than 401 or 403 is an unfinished test, not a rejected key', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    await addChatModel(agent, conn.body.id);
    const outcomes: unknown[] = [];
    for (const status of [400, 404, 422, 429, 500]) {
      // A reasoning model refusing `max_tokens: 1`, an unknown route, a rate limit, an outage.
      fake.onChat(() => ({ status, body: { error: { message: `max_tokens too small (${status})` } } }));
      outcomes.push((await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200)).body);
    }
    expect(outcomes).toEqual(outcomes.map(() => ({ verified: false, error: null, note: UNFINISHED })));

    fake.onChat(() => ({ status: 400, body: { error: { message: 'max_tokens must be at least 16' } } }));
    const rotated = await agent.patch(`/api/v1/gateway/connections/${conn.body.id}`).send({ apiKey: 'sk-rotated-0000000CD34' }).expect(200);
    expect([rotated.body.verifiedAt, rotated.body.verifyError, rotated.body.verifyNote]).toEqual([null, null, UNFINISHED]);

    fake.onChat(() => ({ status: 403, body: { error: { message: 'Key disabled' } } }));
    const forbidden = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
    expect(forbidden.body.verified).toBe(false);
    expect(forbidden.body.error).toContain('403');
  });

  it('a refusal that echoes the key never returns the key', async () => {
    // OpenAI's own model list proves the key (it goes through global fetch); this one answers
    // 401 with the Authorization header it was sent, as some hosts do.
    const secret = 'sk-echoed-secret-000000EE77';
    const sent: string[] = [];
    const spy = jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const auth = new Headers(input instanceof Request ? input.headers : init?.headers).get('authorization') ?? '';
      sent.push(auth);
      return new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${auth}` } }), { status: 401, headers: { 'content-type': 'application/json' } });
    });
    try {
      const { agent } = await authedAgent(app);
      const conn = await agent.post('/api/v1/gateway/connections').send({ provider: 'openai', label: 'OAI', apiKey: secret, config: {} }).expect(201);
      const verified = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
      const rotated = await agent.patch(`/api/v1/gateway/connections/${conn.body.id}`).send({ apiKey: secret }).expect(200);

      expect(sent).toEqual([`Bearer ${secret}`, `Bearer ${secret}`, `Bearer ${secret}`]);
      for (const error of [conn.body.verifyError, verified.body.error, rotated.body.verifyError]) {
        expect(error).toContain('Incorrect API key provided: Bearer [redacted]');
      }
      expect(JSON.stringify([conn.body, verified.body, rotated.body])).not.toContain(secret);
      const row = await prisma.providerConnection.findUniqueOrThrow({ where: { id: conn.body.id } });
      expect(JSON.stringify({ ...row, secretCiphertext: null })).not.toContain(secret);
    } finally {
      spy.mockRestore();
    }
  });

  it('the model list of a connection does not echo its key either', async () => {
    const secret = 'sk-listed-secret-000000FF88';
    const spy = jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const auth = new Headers(input instanceof Request ? input.headers : init?.headers).get('authorization') ?? '';
      return new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${auth}` } }), { status: 401, headers: { 'content-type': 'application/json' } });
    });
    try {
      const { agent } = await authedAgent(app);
      const conn = await agent.post('/api/v1/gateway/connections').send({ provider: 'openai', label: 'OAI', apiKey: secret, config: {} }).expect(201);
      const listed = await agent.get(`/api/v1/gateway/connections/${conn.body.id}/models`).expect(200);
      expect(listed.body.ok).toBe(false);
      expect(listed.body.error).toContain('Bearer [redacted]');
      expect(JSON.stringify(listed.body)).not.toContain(secret);
    } finally {
      spy.mockRestore();
    }
  });

  it('on a provider whose list proves the key, only a 401 or 403 list rejects it; a 429, a 5xx or a network error is unfinished', async () => {
    let answer: () => Response = () => new Response('{}', { status: 200 });
    const spy = jest.spyOn(global, 'fetch').mockImplementation(async () => answer());
    try {
      const { agent } = await authedAgent(app);
      const conn = await agent.post('/api/v1/gateway/connections').send({ provider: 'openai', label: 'OAI', apiKey: 'sk-oai-0000000000CD34', config: {} }).expect(201);
      const outcomes: unknown[] = [];
      for (const status of [429, 500, 503]) {
        answer = () => new Response(JSON.stringify({ error: { message: `busy (${status})` } }), { status, headers: { 'content-type': 'application/json' } });
        outcomes.push((await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200)).body);
      }
      answer = () => {
        throw new TypeError('fetch failed');
      };
      outcomes.push((await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200)).body);
      expect(outcomes).toEqual(outcomes.map(() => ({ verified: false, error: null, note: UNFINISHED })));

      answer = () => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), { status: 401, headers: { 'content-type': 'application/json' } });
      const rejected = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
      expect(rejected.body.verified).toBe(false);
      expect(rejected.body.error).toContain('401');
    } finally {
      spy.mockRestore();
    }
  });

  it('verify passes once the provider accepts the key', async () => {
    fake.onChat(() => ({ status: 401, body: { error: { message: 'nope' } } }));
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    await addChatModel(agent, conn.body.id);
    const failed = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
    expect(failed.body.verified).toBe(false);

    fake.onChat(() => ({ content: 'ok' }));
    const ok = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
    expect(ok.body).toEqual({ verified: true, error: null, note: null });
    const row = await prisma.providerConnection.findUniqueOrThrow({ where: { id: conn.body.id } });
    expect(row.verifiedAt).not.toBeNull();
  });

  it('changing the key clears the check and tests the new key', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    await addChatModel(agent, conn.body.id);
    await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);

    fake.onChat(() => ({ status: 401, body: { error: { message: 'bad key' } } }));
    const bad = await agent.patch(`/api/v1/gateway/connections/${conn.body.id}`).send({ apiKey: 'sk-new-bad-00000ZZ99' }).expect(200);
    expect(bad.body.keyLastFour).toBe('ZZ99');
    expect(bad.body.verifiedAt).toBeNull();
    expect(bad.body.verifyError).toContain('401');
    const plan = await agent.get('/api/v1/plan').expect(200);
    expect(plan.body.plan).toBe('free');

    fake.onChat(() => ({ content: 'ok' }));
    const good = await agent.patch(`/api/v1/gateway/connections/${conn.body.id}`).send({ apiKey: 'sk-new-good-0000YY88' }).expect(200);
    expect(good.body.verifiedAt).not.toBeNull();
    expect(good.body.verifyError).toBeNull();

    // A label-only edit neither resets nor retests.
    const renamed = await agent.patch(`/api/v1/gateway/connections/${conn.body.id}`).send({ label: 'Renamed' }).expect(200);
    expect(renamed.body.verifiedAt).toBe(good.body.verifiedAt);
  });

  it('a successful gateway call verifies an untested connection', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    expect(conn.body.verifiedAt).toBeNull();
    const publicName = await addChatModel(agent, conn.body.id);

    await agent
      .post('/api/v1/gateway/chat/completions')
      .send({ model: publicName, messages: [{ role: 'user', content: 'hi' }] })
      .expect(200);

    // The hook is fire-and-forget, so wait for it.
    let verifiedAt: Date | null = null;
    for (let i = 0; i < 40 && !verifiedAt; i++) {
      verifiedAt = (await prisma.providerConnection.findUniqueOrThrow({ where: { id: conn.body.id } })).verifiedAt;
      if (!verifiedAt) await new Promise((r) => setTimeout(r, 50));
    }
    expect(verifiedAt).not.toBeNull();
    const plan = await agent.get('/api/v1/plan').expect(200);
    expect(plan.body.plan).toBe('own_key');
  });

  it('a made-up key whose completion is refused is not verified, even though the list answers', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    await addChatModel(agent, conn.body.id);
    fake.onChat(() => ({ status: 401, body: { error: { message: 'Incorrect API key provided' } } }));
    const bogus = await agent.patch(`/api/v1/gateway/connections/${conn.body.id}`).send({ apiKey: 'sk-made-up-0000000ZZ99' }).expect(200);
    expect(bogus.body.verifiedAt).toBeNull();
    expect(bogus.body.verifyError).toContain('401');
  });

  it('a host with no model-list route is verified by a call on its registered chat model', async () => {
    const { agent } = await authedAgent(app);
    fake.onModels(() => ({ status: 404, body: { error: { message: 'not found' } } }));
    const conn = await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    await addChatModel(agent, conn.body.id);
    const res = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
    expect(res.body).toEqual({ verified: true, error: null, note: null });
  });

  it('on a provider whose list proves the key, a 404 list falls through to a call on its chat model', async () => {
    // openai on its own host goes through global fetch, so this answers both routes locally.
    const calls: string[] = [];
    const spy = jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(url);
      if (url.endsWith('/models')) return new Response('{"error":{"message":"no such route"}}', { status: 404, headers: { 'content-type': 'application/json' } });
      return new Response(
        JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'gpt-4o-mini', choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    try {
      const { agent } = await authedAgent(app);
      const conn = await agent.post('/api/v1/gateway/connections').send({ provider: 'openai', label: 'OAI', apiKey: 'sk-oai-0000000000AB12', config: {} }).expect(201);
      expect(conn.body.verifiedAt).toBeNull();
      await agent
        .post('/api/v1/gateway/models')
        .send({ kind: 'chat', publicName: 'gpt-4o-mini', upstreamModel: 'gpt-4o-mini', credentialId: conn.body.id, inputPricePerM: 1, outputPricePerM: 1 })
        .expect(201);
      const res = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
      expect(res.body).toEqual({ verified: true, error: null, note: null });
      expect(calls.some((u) => u.endsWith('/models'))).toBe(true);
      expect(calls.some((u) => u.endsWith('/chat/completions'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('the managed connection is never verified or re-verified', async () => {
    const { agent } = await authedAgent(app);
    const listed = await agent.get('/api/v1/gateway/connections').expect(200);
    const managed = listed.body.find((c: { managed: boolean }) => c.managed);
    expect(managed.verifiedAt).toBeNull();
    const res = await agent.post(`/api/v1/gateway/connections/${managed.id}/verify`).expect(403);
    expect(res.body.error.code).toBe('MANAGED_READ_ONLY');
  });

  it('onboarding does not count the managed connection', async () => {
    const { agent } = await authedAgent(app);
    const res = await agent.get('/api/v1/onboarding').expect(200);
    expect(res.body.credential).toBe(false);
    await agent.post('/api/v1/gateway/connections').send(connectionBody()).expect(201);
    const after = await agent.get('/api/v1/onboarding').expect(200);
    expect(after.body.credential).toBe(true);
  });
});
